use std::path::Path;
use std::process::Command;
use tempfile::TempDir;
use tuhdoo_core::{ActiveAgent, EpicStatus, Priority, TaskStatus};
use tuhdoo_store::{
    CreateTaskInput, Store, StoreError, StorePaths, TaskFilter, UpdateTaskInput, UpsertEpicInput,
};

fn init_git_repo(dir: &Path) {
    std::fs::create_dir_all(dir).unwrap();
    let run = |args: &[&str]| {
        let out = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_AUTHOR_NAME", "tester")
            .env("GIT_AUTHOR_EMAIL", "tester@local")
            .env("GIT_COMMITTER_NAME", "tester")
            .env("GIT_COMMITTER_EMAIL", "tester@local")
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    };
    run(&["init", "-b", "main", "--quiet"]);
    std::fs::write(dir.join("README.md"), "# demo\n").unwrap();
    run(&["add", "README.md"]);
    run(&["commit", "-m", "init", "--quiet"]);
}

#[test]
fn auto_register_crud_fts_cas_and_disposable_cache_rebuild() {
    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("my-app");
    init_git_repo(&repo_dir);
    let nested = repo_dir.join("src").join("nested");
    std::fs::create_dir_all(&nested).unwrap();

    let store_dir = tmp.path().join("tuhdoo-state");
    let paths = StorePaths::in_dir(&store_dir);
    let store = Store::open_offline(paths.clone()).unwrap();

    // Auto-register from a nested subdir path
    let repo_id = store.resolve_repo_id(nested.to_str().unwrap()).unwrap();
    assert_eq!(repo_id, "my-app");
    assert_eq!(store.list_repos().unwrap().len(), 1);

    // Create an epic
    let epic = store
        .upsert_epic(
            &repo_id,
            UpsertEpicInput {
                title: Some("Rust Daemon".into()),
                description: Some("Core HTTP + MCP server".into()),
                status: Some(EpicStatus::Active),
                priority: Some(Some(Priority::High)),
                color: Some(Some("#a855f7".into())),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(epic.total_count, 0);

    // Create two tasks under the epic
    let t1 = store
        .create_task(
            &repo_id,
            CreateTaskInput {
                title: "Implement Streamable HTTP MCP".into(),
                description: "Expose seven minimal tools over localhost".into(),
                status: Some(TaskStatus::Ready),
                priority: Some(Priority::Urgent),
                epic_id: Some(epic.id.clone()),
                blocked_reason: None,
                blocked_by: Vec::new(),
            },
        )
        .unwrap();
    assert_eq!(t1.task.display_id, "MYA-1");

    let t2 = store
        .create_task(
            &repo_id,
            CreateTaskInput {
                title: "Wire FTS5 search index".into(),
                description: "Rebuild disposable sqlite cache".into(),
                status: Some(TaskStatus::Done),
                priority: Some(Priority::Medium),
                epic_id: Some(epic.id.clone()),
                blocked_reason: None,
                blocked_by: Vec::new(),
            },
        )
        .unwrap();
    assert_eq!(t2.task.display_id, "MYA-2");

    // Epic progress counts reflect 1/2 done, 1 active
    let epics = store.list_epics(Some(&repo_id)).unwrap();
    assert_eq!(epics[0].done_count, 1);
    assert_eq!(epics[0].total_count, 2);
    assert_eq!(epics[0].active_count, 1);

    // Atomic CAS: claim t1 succeeds when expected_status == Ready & expected_active_agent == None
    let claimed = store
        .update_task(
            Some(&repo_id),
            "mya-1",
            UpdateTaskInput {
                status: Some(TaskStatus::InProgress),
                active_agent: Some(Some(ActiveAgent {
                    name: "claude".into(),
                    machine: "mac".into(),
                    started_at: 12345,
                })),
                expected_status: Some(TaskStatus::Ready),
                expected_active_agent: Some(None),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(claimed.task.status, TaskStatus::InProgress);

    // Second agent trying to claim with stale expected_status fails with Conflict
    let cas_err = store
        .update_task(
            Some(&repo_id),
            "MYA-1",
            UpdateTaskInput {
                status: Some(TaskStatus::InProgress),
                expected_status: Some(TaskStatus::Ready),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert!(matches!(cas_err, StoreError::Conflict(_)));

    // Add a note and search via FTS5 across note body
    store
        .add_note(
            Some(&repo_id),
            "MYA-1",
            "claude",
            true,
            "Benchmarked quantum-fast SSE broadcast",
        )
        .unwrap();

    let found = store
        .list_tasks(&TaskFilter {
            repo_id: Some(repo_id.clone()),
            query: Some("quantum".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].display_id, "MYA-1");
    assert_eq!(found[0].note_count, 1);

    // Delete cache.db completely and reopen Store -> full rebuild from refs/tuhdoo/data
    drop(store);
    std::fs::remove_file(&paths.cache_db_path).unwrap();
    let _ = std::fs::remove_file(paths.cache_db_path.with_extension("db-wal"));
    let _ = std::fs::remove_file(paths.cache_db_path.with_extension("db-shm"));

    let rebuilt = Store::open_offline(paths).unwrap();
    let detail = rebuilt.get_task(Some(&repo_id), "MYA-1").unwrap().unwrap();
    assert_eq!(detail.task.title, "Implement Streamable HTTP MCP");
    assert_eq!(detail.task.status, TaskStatus::InProgress);
    assert_eq!(detail.notes.len(), 1);
    assert!(detail.notes[0].body.contains("quantum-fast"));

    // FTS5 works immediately after rebuild
    let fts_after = rebuilt
        .list_tasks(&TaskFilter {
            query: Some("Streamable".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(fts_after.len(), 1);
}

#[tokio::test]
async fn daemon_level_private_ledger_mapping_keeps_public_repo_clean() {
    let tmp = TempDir::new().unwrap();
    let public_repo = tmp.path().join("public-repo");
    init_git_repo(&public_repo);

    let private_remote = tmp.path().join("private-ledger.git");
    std::fs::create_dir_all(&private_remote).unwrap();
    let out = Command::new("git")
        .arg("-C")
        .arg(&private_remote)
        .args(["init", "--bare", "--quiet"])
        .output()
        .unwrap();
    assert!(out.status.success());

    let paths = StorePaths::in_dir(&tmp.path().join("daemon"));
    let store = Store::open_offline(paths).unwrap();
    let repo_id = store
        .resolve_repo_id(public_repo.to_str().unwrap())
        .unwrap();

    // Map public-repo to private-ledger.git without touching public-repo files
    store
        .set_ledger_mapping(&repo_id, Some(private_remote.to_str().unwrap().to_string()))
        .unwrap();

    store
        .create_task(
            &repo_id,
            CreateTaskInput {
                title: "Secret roadmap item".into(),
                ..Default::default()
            },
        )
        .unwrap();

    store.sync_repo(&repo_id).await.unwrap();

    // Private remote now carries refs/tuhdoo/data, while public_repo has ZERO tuhdoo refs or files
    let priv_ref = Command::new("git")
        .arg("-C")
        .arg(&private_remote)
        .args(["rev-parse", "--verify", "refs/tuhdoo/data"])
        .output()
        .unwrap();
    assert!(priv_ref.status.success());

    let pub_ref = Command::new("git")
        .arg("-C")
        .arg(&public_repo)
        .args(["rev-parse", "--verify", "--quiet", "refs/tuhdoo/data"])
        .output()
        .unwrap();
    assert!(!pub_ref.status.success());
    assert!(!public_repo.join(".tuhdoo").exists());
}

#[tokio::test]
async fn auto_fetch_on_first_attach_pulls_existing_remote_backlog() {
    let tmp = TempDir::new().unwrap();
    let origin = tmp.path().join("origin.git");
    std::fs::create_dir_all(&origin).unwrap();
    assert!(
        Command::new("git")
            .arg("-C")
            .arg(&origin)
            .args(["init", "--bare", "--quiet"])
            .status()
            .unwrap()
            .success()
    );

    let clone_a = tmp.path().join("clone-a");
    init_git_repo(&clone_a);
    for args in [
        vec!["remote", "add", "origin", origin.to_str().unwrap()],
        vec!["push", "-u", "origin", "main", "--quiet"],
    ] {
        assert!(
            Command::new("git")
                .arg("-C")
                .arg(&clone_a)
                .args(&args)
                .status()
                .unwrap()
                .success()
        );
    }

    // Machine A creates a task and syncs refs/tuhdoo/data to origin
    let store_a = Store::open_offline(StorePaths::in_dir(&tmp.path().join("daemon-a"))).unwrap();
    let repo_a = store_a.resolve_repo_id(clone_a.to_str().unwrap()).unwrap();
    store_a
        .create_task(
            &repo_a,
            CreateTaskInput {
                title: "Existing remote task".into(),
                status: Some(TaskStatus::Ready),
                ..Default::default()
            },
        )
        .unwrap();
    store_a.sync_repo(&repo_a).await.unwrap();

    // Machine B makes a fresh clone and auto-attaches -> should fetch refs/tuhdoo/data immediately!
    let clone_b = tmp.path().join("clone-b");
    assert!(
        Command::new("git")
            .args([
                "clone",
                "--quiet",
                origin.to_str().unwrap(),
                clone_b.to_str().unwrap(),
            ])
            .status()
            .unwrap()
            .success()
    );

    let store_b = Store::open_offline(StorePaths::in_dir(&tmp.path().join("daemon-b"))).unwrap();
    let repo_b = store_b.resolve_repo_id(clone_b.to_str().unwrap()).unwrap();
    let tasks = store_b
        .list_tasks(&TaskFilter {
            repo_id: Some(repo_b),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0].title, "Existing remote task");
}

#[test]
fn v1_import_replays_events_maps_statuses_and_is_idempotent() {
    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("legacy-repo");
    init_git_repo(&repo_dir);

    let git = |args: &[&str]| {
        let out = Command::new("git")
            .arg("-C")
            .arg(&repo_dir)
            .args(args)
            .env("GIT_AUTHOR_NAME", "tester")
            .env("GIT_AUTHOR_EMAIL", "tester@local")
            .env("GIT_COMMITTER_NAME", "tester")
            .env("GIT_COMMITTER_EMAIL", "tester@local")
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    };

    // Build an orphan `tuhdoo` v1 event branch with realistic v1 JSON events
    git(&["checkout", "--orphan", "tuhdoo", "--quiet"]);
    git(&["rm", "-rf", "--quiet", "."]);
    let ev_dir = repo_dir.join("events/2026/01/01");
    std::fs::create_dir_all(&ev_dir).unwrap();

    std::fs::write(
        ev_dir.join("01ARZ3NDEKTSV4RRFFQ69G5FAV.json"),
        r#"{
  "id": "01ARZ3NDEKTSV4RRFFQ69G5FAV",
  "type": "task.created",
  "actor": "you",
  "machine": "laptop",
  "task": "t-01ARZ3NDEKTSV4RRFFQ69G5FAV",
  "data": {
    "title": "Build core engine",
    "description": "Original v1 spec",
    "status": "open",
    "priority": 1
  }
}"#,
    )
    .unwrap();
    std::fs::write(
        ev_dir.join("01ARZ3NDEKTSV4RRFFQ69G5FAW.json"),
        r#"{
  "id": "01ARZ3NDEKTSV4RRFFQ69G5FAW",
  "type": "task.created",
  "actor": "you",
  "machine": "laptop",
  "task": "t-01ARZ3NDEKTSV4RRFFQ69G5FAW",
  "data": {
    "title": "Ship release",
    "status": "held",
    "priority": 2,
    "depends_on": ["t-01ARZ3NDEKTSV4RRFFQ69G5FAV"]
  }
}"#,
    )
    .unwrap();
    std::fs::write(
        ev_dir.join("01ARZ3NDEKTSV4RRFFQ69G5FAX.json"),
        r#"{
  "id": "01ARZ3NDEKTSV4RRFFQ69G5FAX",
  "type": "task.updated",
  "actor": "you",
  "machine": "laptop",
  "task": "t-01ARZ3NDEKTSV4RRFFQ69G5FAV",
  "data": {
    "status": "done",
    "priority": 0
  }
}"#,
    )
    .unwrap();
    std::fs::write(
        ev_dir.join("01ARZ3NDEKTSV4RRFFQ69G5FAY.json"),
        r#"{
  "id": "01ARZ3NDEKTSV4RRFFQ69G5FAY",
  "type": "note.added",
  "actor": "you",
  "machine": "laptop",
  "task": "t-01ARZ3NDEKTSV4RRFFQ69G5FAV",
  "data": { "text": "Migrated from v1" }
}"#,
    )
    .unwrap();
    std::fs::write(
        ev_dir.join("01ARZ3NDEKTSV4RRFFQ69G5FAZ.json"),
        r#"{
  "id": "01ARZ3NDEKTSV4RRFFQ69G5FAZ",
  "type": "run.finished",
  "actor": "agent/claude",
  "machine": "laptop",
  "task": "t-01ARZ3NDEKTSV4RRFFQ69G5FAV",
  "data": { "outcome": "completed", "summary": "All v1 tests green" }
}"#,
    )
    .unwrap();

    git(&["add", "events"]);
    git(&["commit", "-m", "v1 events", "--quiet"]);
    git(&["checkout", "main", "--quiet"]);

    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let repo_id = store.resolve_repo_id(repo_dir.to_str().unwrap()).unwrap();

    // Dry run reports counts without modifying v2 state
    let dry = store
        .import_v1(&repo_id, None, "refs/heads/tuhdoo", true)
        .unwrap();
    assert_eq!(dry.events_read, 5);
    assert_eq!(dry.tasks_imported, 2);
    assert_eq!(dry.notes_imported, 2);
    assert!(
        store
            .list_tasks(&TaskFilter {
                repo_id: Some(repo_id.clone()),
                ..Default::default()
            })
            .unwrap()
            .is_empty()
    );

    // Real import writes into refs/tuhdoo/data
    let report = store
        .import_v1(&repo_id, None, "refs/heads/tuhdoo", false)
        .unwrap();
    assert_eq!(report.tasks_imported, 2);

    let t1 = store
        .get_task(Some(&repo_id), "01ARZ3NDEKTSV4RRFFQ69G5FAV")
        .unwrap()
        .unwrap();
    assert_eq!(t1.task.title, "Build core engine");
    assert_eq!(t1.task.status, TaskStatus::Done);
    assert_eq!(t1.task.priority, Some(Priority::Urgent));
    assert_eq!(t1.notes.len(), 2);
    assert!(t1.notes.iter().any(|n| n.body == "Migrated from v1"));
    assert!(
        t1.notes
            .iter()
            .any(|n| n.body.contains("[v1 run: completed] All v1 tests green"))
    );

    let t2 = store
        .get_task(Some(&repo_id), "01ARZ3NDEKTSV4RRFFQ69G5FAW")
        .unwrap()
        .unwrap();
    assert_eq!(t2.task.status, TaskStatus::OnHold);
    assert_eq!(t2.task.priority, Some(Priority::Medium));
    assert_eq!(
        t2.task.blocked_by,
        vec!["01ARZ3NDEKTSV4RRFFQ69G5FAV".to_string()]
    );

    // Running import a second time is idempotent (no duplicate tasks or notes)
    store
        .import_v1(&repo_id, None, "refs/heads/tuhdoo", false)
        .unwrap();
    let all_tasks = store
        .list_tasks(&TaskFilter {
            repo_id: Some(repo_id.clone()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(all_tasks.len(), 2);
    let t1_again = store
        .get_task(Some(&repo_id), "01ARZ3NDEKTSV4RRFFQ69G5FAV")
        .unwrap()
        .unwrap();
    assert_eq!(t1_again.notes.len(), 2);
}

#[tokio::test]
async fn hosted_remote_url_attach_pulls_and_syncs_bare_mirror() {
    let tmp = TempDir::new().unwrap();
    let origin = tmp.path().join("hosted-origin.git");
    std::fs::create_dir_all(&origin).unwrap();
    assert!(
        Command::new("git")
            .arg("-C")
            .arg(&origin)
            .args(["init", "--bare", "--quiet"])
            .status()
            .unwrap()
            .success()
    );

    // Seed remote origin with one task from a local checkout
    let seed_clone = tmp.path().join("seed-clone");
    init_git_repo(&seed_clone);
    for args in [
        vec!["remote", "add", "origin", origin.to_str().unwrap()],
        vec!["push", "-u", "origin", "main", "--quiet"],
    ] {
        assert!(
            Command::new("git")
                .arg("-C")
                .arg(&seed_clone)
                .args(&args)
                .status()
                .unwrap()
                .success()
        );
    }
    let local_store =
        Store::open_offline(StorePaths::in_dir(&tmp.path().join("local-daemon"))).unwrap();
    let local_id = local_store
        .resolve_repo_id(seed_clone.to_str().unwrap())
        .unwrap();
    local_store
        .create_task(
            &local_id,
            CreateTaskInput {
                title: "Seeded from laptop".into(),
                status: Some(TaskStatus::Ready),
                ..Default::default()
            },
        )
        .unwrap();
    local_store.sync_repo(&local_id).await.unwrap();

    // Hosted daemon attaches strictly by `file://` remote URL (zero local source checkout)
    let remote_url = format!("file://{}", origin.display());
    let hosted_store =
        Store::open_offline(StorePaths::in_dir(&tmp.path().join("hosted-daemon"))).unwrap();
    let hosted_repo = hosted_store
        .ensure_repo_by_path_or_remote(&remote_url)
        .unwrap();
    assert_eq!(
        hosted_repo.ledger_remote.as_deref(),
        Some(remote_url.as_str())
    );

    let pulled = hosted_store
        .list_tasks(&TaskFilter {
            repo_id: Some(hosted_repo.id.clone()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(pulled.len(), 1);
    assert_eq!(pulled[0].title, "Seeded from laptop");

    // Hosted daemon writes a new task and pushes back to origin
    hosted_store
        .create_task(
            &hosted_repo.id,
            CreateTaskInput {
                title: "Created on hosted daemon".into(),
                status: Some(TaskStatus::Inbox),
                ..Default::default()
            },
        )
        .unwrap();
    hosted_store.sync_repo(&hosted_repo.id).await.unwrap();

    // Local checkout pulls the hosted task
    local_store.sync_repo(&local_id).await.unwrap();
    let local_tasks = local_store
        .list_tasks(&TaskFilter {
            repo_id: Some(local_id),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(local_tasks.len(), 2);
    assert!(
        local_tasks
            .iter()
            .any(|t| t.title == "Created on hosted daemon")
    );
}
