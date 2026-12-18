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
                labels: Vec::new(),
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
                labels: Vec::new(),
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
fn v0_import_replays_events_maps_statuses_and_is_idempotent() {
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
        .import_v0(&repo_id, None, "refs/heads/tuhdoo", true)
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
        .import_v0(&repo_id, None, "refs/heads/tuhdoo", false)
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
            .any(|n| n.body.contains("[v0 run: completed] All v1 tests green"))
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
        .import_v0(&repo_id, None, "refs/heads/tuhdoo", false)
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

#[test]
fn repo_labels_catalog_filtering_and_deletion() {
    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("labeled-repo");
    init_git_repo(&repo_dir);

    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let repo_id = store.resolve_repo_id(repo_dir.to_str().unwrap()).unwrap();

    // Creating tasks auto-registers normalized labels in repo catalog
    let t_human = store
        .create_task(
            &repo_id,
            CreateTaskInput {
                title: "Review pricing deck".into(),
                status: Some(TaskStatus::Ready),
                labels: vec!["Human".into(), "  Pricing ".into(), "human".into()],
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(t_human.task.labels, vec!["human", "pricing"]);

    let t_agent = store
        .create_task(
            &repo_id,
            CreateTaskInput {
                title: "Refactor sync loop".into(),
                status: Some(TaskStatus::Ready),
                labels: vec!["ops".into()],
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(t_agent.task.labels, vec!["ops"]);

    let catalog = store.list_labels(Some(&repo_id)).unwrap();
    assert_eq!(catalog.len(), 3);
    assert_eq!(catalog[0].name, "human");
    assert_eq!(catalog[0].task_count, 1);

    // Include filter
    let only_human = store
        .list_tasks(&TaskFilter {
            repo_id: Some(repo_id.clone()),
            labels: Some(vec!["human".into()]),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(only_human.len(), 1);
    assert_eq!(only_human[0].id, t_human.task.id);

    // Exclude filter (agent claims non-human ready work)
    let agent_ready = store
        .list_tasks(&TaskFilter {
            repo_id: Some(repo_id.clone()),
            statuses: Some(vec![TaskStatus::Ready]),
            exclude_labels: Some(vec!["human".into()]),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(agent_ready.len(), 1);
    assert_eq!(agent_ready[0].id, t_agent.task.id);

    // Punctuation-only label filter matches nothing rather than returning all tasks
    let empty_invalid_filter = store
        .list_tasks(&TaskFilter {
            repo_id: Some(repo_id.clone()),
            labels: Some(vec!["!!!".into()]),
            ..Default::default()
        })
        .unwrap();
    assert!(empty_invalid_filter.is_empty());

    // FTS5 full-text query matches tasks by label
    let fts_by_label = store
        .list_tasks(&TaskFilter {
            repo_id: Some(repo_id.clone()),
            query: Some("pricing".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(fts_by_label.len(), 1);
    assert_eq!(fts_by_label[0].id, t_human.task.id);

    // Invalid hex color is rejected
    assert!(
        store
            .upsert_label(&repo_id, "human", Some("url(javascript:alert(1))"))
            .is_err()
    );

    // Upsert label color & verify persistence on repo view
    let recolored = store
        .upsert_label(&repo_id, "human", Some("#ec4899"))
        .unwrap();
    assert_eq!(recolored.color, "#ec4899");
    let repo_view = store.get_repo_view(&repo_id).unwrap();
    assert_eq!(
        repo_view
            .labels
            .iter()
            .find(|l| l.name == "human")
            .unwrap()
            .color,
        "#ec4899"
    );

    // Delete label strips it from catalog and tasks
    store.delete_label(&repo_id, "pricing").unwrap();
    let refreshed = store
        .get_task(Some(&repo_id), &t_human.task.display_id)
        .unwrap()
        .unwrap();
    assert_eq!(refreshed.task.labels, vec!["human"]);
    assert!(
        !store
            .list_labels(Some(&repo_id))
            .unwrap()
            .iter()
            .any(|l| l.name == "pricing")
    );
}

#[tokio::test]
async fn deleted_label_stays_deleted_across_diverged_crdt_merge_and_can_be_readded() {
    let tmp = TempDir::new().unwrap();
    let origin = tmp.path().join("origin-labels.git");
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
    let clone_b = tmp.path().join("clone-b");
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
    assert!(
        Command::new("git")
            .args([
                "clone",
                "--quiet",
                origin.to_str().unwrap(),
                clone_b.to_str().unwrap()
            ])
            .status()
            .unwrap()
            .success()
    );
    for args in [
        vec!["config", "user.name", "Test"],
        vec!["config", "user.email", "test@example.com"],
    ] {
        assert!(
            Command::new("git")
                .arg("-C")
                .arg(&clone_b)
                .args(&args)
                .status()
                .unwrap()
                .success()
        );
    }

    let store_a = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state-a"))).unwrap();
    let store_b = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state-b"))).unwrap();
    let id_a = store_a.resolve_repo_id(clone_a.to_str().unwrap()).unwrap();

    // Seed shared label `legacy` and push to origin
    store_a
        .create_task(
            &id_a,
            CreateTaskInput {
                title: "Seeded task".into(),
                status: Some(TaskStatus::Ready),
                labels: vec!["legacy".into()],
                ..Default::default()
            },
        )
        .unwrap();
    store_a.sync_repo(&id_a).await.unwrap();

    // Replica B pulls initial state (has `legacy`)
    let id_b = store_b.resolve_repo_id(clone_b.to_str().unwrap()).unwrap();
    assert!(
        store_b
            .list_labels(Some(&id_b))
            .unwrap()
            .iter()
            .any(|l| l.name == "legacy")
    );

    // Diverged offline edits: A deletes `legacy` and pushes; B adds an unrelated task while offline
    store_a.delete_label(&id_a, "legacy").unwrap();
    store_a.sync_repo(&id_a).await.unwrap();

    store_b
        .create_task(
            &id_b,
            CreateTaskInput {
                title: "Unrelated offline task".into(),
                status: Some(TaskStatus::Inbox),
                ..Default::default()
            },
        )
        .unwrap();

    // B merges with origin -> `legacy` must stay deleted (not resurrected)
    store_b.sync_repo(&id_b).await.unwrap();
    assert!(
        !store_b
            .list_labels(Some(&id_b))
            .unwrap()
            .iter()
            .any(|l| l.name == "legacy")
    );

    // A syncs and confirms `legacy` is still deleted
    store_a.sync_repo(&id_a).await.unwrap();
    assert!(
        !store_a
            .list_labels(Some(&id_a))
            .unwrap()
            .iter()
            .any(|l| l.name == "legacy")
    );

    // Re-creating `legacy` later clears the tombstone and propagates cleanly
    store_b
        .upsert_label(&id_b, "legacy", Some("#3b82f6"))
        .unwrap();
    store_b.sync_repo(&id_b).await.unwrap();
    store_a.sync_repo(&id_a).await.unwrap();
    let readded = store_a
        .list_labels(Some(&id_a))
        .unwrap()
        .into_iter()
        .find(|l| l.name == "legacy")
        .expect("re-added label should appear after sync");
    assert_eq!(readded.color, "#3b82f6");
}

#[test]
fn import_v0_handles_run_finished_escalations_labels_and_priority_clear() {
    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("legacy-rich");
    init_git_repo(&repo_dir);

    let git = |args: &[&str]| {
        assert!(
            Command::new("git")
                .arg("-C")
                .arg(&repo_dir)
                .args(args)
                .status()
                .unwrap()
                .success(),
            "git {:?} failed",
            args
        );
    };

    git(&["checkout", "--orphan", "tuhdoo", "--quiet"]);
    git(&["rm", "-rf", ".", "--quiet"]);

    let ev_dir = repo_dir.join("events/2026/08/01");
    let lease_dir = repo_dir.join("leases");
    std::fs::create_dir_all(&ev_dir).unwrap();
    std::fs::create_dir_all(&lease_dir).unwrap();

    // Task A: claimed and closed via run.finished(outcome: "done") with commits + labels
    let id_a = "01ARZ3NDEKTSV4RRFFQ69G5FA1";
    // Task B: open with unanswered blocking escalation -> should become Blocked
    let id_b = "01ARZ3NDEKTSV4RRFFQ69G5FA2";
    // Task C: open with answered blocking escalation + v4 priority: null clear -> Ready, priority None
    let id_c = "01ARZ3NDEKTSV4RRFFQ69G5FA3";
    // Task D: holder claims and releases, then a voided race loser posts run.finished(done) -> must stay Ready
    let id_d = "01ARZ3NDEKTSV4RRFFQ69G5FA4";

    let write_ev = |id: &str, body: &str| {
        std::fs::write(ev_dir.join(format!("{id}.json")), body).unwrap();
    };

    // 1. Create A, B, C
    write_ev(
        "01ARZ3NDEKTSV4RRFFQ69G5F01",
        &format!(
            r#"{{"id":"01ARZ3NDEKTSV4RRFFQ69G5F01","v":2,"type":"task.created","actor":"alice","machine":"m1","task":"tuh-{id_a}","data":{{"title":"Closed by run","status":"open","priority":1,"labels":["backend","ops"]}}}}"#
        ),
    );
    write_ev(
        "01ARZ3NDEKTSV4RRFFQ69G5F02",
        &format!(
            r#"{{"id":"01ARZ3NDEKTSV4RRFFQ69G5F02","v":2,"type":"task.created","actor":"alice","machine":"m1","task":"tuh-{id_b}","data":{{"title":"Needs decision","status":"open","priority":2,"labels":["human"]}}}}"#
        ),
    );
    write_ev(
        "01ARZ3NDEKTSV4RRFFQ69G5F03",
        &format!(
            r#"{{"id":"01ARZ3NDEKTSV4RRFFQ69G5F03","v":2,"type":"task.created","actor":"alice","machine":"m1","task":"tuh-{id_c}","data":{{"title":"Answered question","status":"open","priority":1}}}}"#
        ),
    );

    // 2. Claim A by impl-1 with active lease, competing claim by impl-2 (superseded), then impl-1 finishes done
    let claim_a1 = "01ARZ3NDEKTSV4RRFFQ69G5F04";
    write_ev(
        claim_a1,
        &format!(
            r#"{{"id":"{claim_a1}","v":1,"type":"claim.made","actor":"alice/impl-1","machine":"m1","task":"tuh-{id_a}","data":{{}}}}"#
        ),
    );
    std::fs::write(
        lease_dir.join(format!("{claim_a1}.json")),
        r#"{"expires":"2099-01-01T00:00:00Z"}"#,
    )
    .unwrap();
    write_ev(
        "01ARZ3NDEKTSV4RRFFQ69G5F05",
        &format!(
            r#"{{"id":"01ARZ3NDEKTSV4RRFFQ69G5F05","v":1,"type":"claim.made","actor":"alice/impl-2","machine":"m2","task":"tuh-{id_a}","data":{{}}}}"#
        ),
    );
    write_ev(
        "01ARZ3NDEKTSV4RRFFQ69G5F06",
        &format!(
            r#"{{"id":"01ARZ3NDEKTSV4RRFFQ69G5F06","v":1,"type":"run.finished","actor":"alice/impl-1","machine":"m1","task":"tuh-{id_a}","data":{{"outcome":"done","summary":"Shipped feature","branch":"feat/x","commits":["abc1234"],"merged_as":["def5678"]}}}}"#
        ),
    );

    // 3. Blocking escalation on B (unanswered) + claim.released with reason
    write_ev(
        "01ARZ3NDEKTSV4RRFFQ69G5F07",
        &format!(
            r#"{{"id":"01ARZ3NDEKTSV4RRFFQ69G5F07","v":1,"type":"escalation.raised","actor":"alice/impl-1","machine":"m1","task":"tuh-{id_b}","data":{{"blocking":true,"question":"What body limit should /api enforce?","context":"Current default is 1MB."}}}}"#
        ),
    );
    write_ev(
        "01ARZ3NDEKTSV4RRFFQ69G5F08",
        &format!(
            r#"{{"id":"01ARZ3NDEKTSV4RRFFQ69G5F08","v":1,"type":"claim.released","actor":"alice/impl-1","machine":"m1","task":"tuh-{id_b}","data":{{"reason":"waiting on escalation"}}}}"#
        ),
    );

    // 4. Blocking escalation on C (answered by human, relayed by agent) + v4 priority: null clear
    let esc_c = "01ARZ3NDEKTSV4RRFFQ69G5F09";
    write_ev(
        esc_c,
        &format!(
            r#"{{"id":"{esc_c}","v":1,"type":"escalation.raised","actor":"alice/impl-1","machine":"m1","task":"tuh-{id_c}","data":{{"blocking":true,"question":"Use strict mode?"}}}}"#
        ),
    );
    write_ev(
        "01ARZ3NDEKTSV4RRFFQ69G5F0A",
        &format!(
            r#"{{"id":"01ARZ3NDEKTSV4RRFFQ69G5F0A","v":1,"type":"escalation.answered","actor":"alice/impl-1","machine":"m1","task":"tuh-{id_c}","data":{{"escalation":"{esc_c}","answer":"Yes, strict by default.","answered_by":"alice"}}}}"#
        ),
    );
    write_ev(
        "01ARZ3NDEKTSV4RRFFQ69G5F0B",
        &format!(
            r#"{{"id":"01ARZ3NDEKTSV4RRFFQ69G5F0B","v":4,"type":"task.updated","actor":"alice","machine":"m1","task":"tuh-{id_c}","data":{{"priority":null}}}}"#
        ),
    );

    // 5. Task D: impl-1 claims with active lease, impl-2 claims (voided), impl-1 releases,
    //    then voided impl-2 posts run.finished(outcome: "done") -> must NOT close Task D.
    write_ev(
        "01ARZ3NDEKTSV4RRFFQ69G5F0C",
        &format!(
            r#"{{"id":"01ARZ3NDEKTSV4RRFFQ69G5F0C","v":2,"type":"task.created","actor":"alice","machine":"m1","task":"tuh-{id_d}","data":{{"title":"Race loser finish","status":"open"}}}}"#
        ),
    );
    let claim_d1 = "01ARZ3NDEKTSV4RRFFQ69G5F0D";
    write_ev(
        claim_d1,
        &format!(
            r#"{{"id":"{claim_d1}","v":1,"type":"claim.made","actor":"alice/impl-1","machine":"m1","task":"tuh-{id_d}","data":{{}}}}"#
        ),
    );
    std::fs::write(
        lease_dir.join(format!("{claim_d1}.json")),
        r#"{"expires":"2099-01-01T00:00:00Z"}"#,
    )
    .unwrap();
    write_ev(
        "01ARZ3NDEKTSV4RRFFQ69G5F0E",
        &format!(
            r#"{{"id":"01ARZ3NDEKTSV4RRFFQ69G5F0E","v":1,"type":"claim.made","actor":"alice/impl-2","machine":"m2","task":"tuh-{id_d}","data":{{}}}}"#
        ),
    );
    write_ev(
        "01ARZ3NDEKTSV4RRFFQ69G5F0F",
        &format!(
            r#"{{"id":"01ARZ3NDEKTSV4RRFFQ69G5F0F","v":1,"type":"claim.released","actor":"alice/impl-1","machine":"m1","task":"tuh-{id_d}","data":{{"reason":"handing back"}}}}"#
        ),
    );
    write_ev(
        "01ARZ3NDEKTSV4RRFFQ69G5F0G",
        &format!(
            r#"{{"id":"01ARZ3NDEKTSV4RRFFQ69G5F0G","v":1,"type":"run.finished","actor":"alice/impl-2","machine":"m2","task":"tuh-{id_d}","data":{{"outcome":"done","summary":"Stale race loser run"}}}}"#
        ),
    );

    git(&["add", "events", "leases"]);
    git(&["commit", "-m", "rich v0 events", "--quiet"]);
    git(&["checkout", "main", "--quiet"]);

    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let repo_id = store.resolve_repo_id(repo_dir.to_str().unwrap()).unwrap();
    let report = store
        .import_v0(&repo_id, None, "refs/heads/tuhdoo", false)
        .unwrap();
    assert_eq!(report.tasks_imported, 4);
    assert_eq!(report.escalations_imported, 2);
    assert_eq!(report.labels_imported, 3);

    // Task A: Done via run.finished, closed_at set, labels imported, commit metadata preserved, legacy tuh- lookup works
    let a = store
        .get_task(Some(&repo_id), &format!("tuh-{id_a}"))
        .unwrap()
        .unwrap();
    assert_eq!(a.task.status, TaskStatus::Done);
    assert!(a.task.closed_at.is_some());
    assert_eq!(a.task.labels, vec!["backend", "ops"]);
    assert!(a.notes.iter().any(|n| {
        n.body.contains("[v0 run: done] Shipped feature")
            && n.body.contains("abc1234")
            && n.body.contains("def5678")
    }));

    // Task B: Blocked by open blocking escalation, notes contain question + context + release reason
    let b = store.get_task(Some(&repo_id), id_b).unwrap().unwrap();
    assert_eq!(b.task.status, TaskStatus::Blocked);
    assert_eq!(
        b.task.blocked_reason.as_deref(),
        Some("What body limit should /api enforce?")
    );
    assert_eq!(b.task.labels, vec!["human"]);
    assert!(
        b.notes
            .iter()
            .any(|n| n.body.contains("[v0 escalation (blocking)]") && n.body.contains("1MB"))
    );
    assert!(
        b.notes
            .iter()
            .any(|n| n.body.contains("[v0 claim released] waiting on escalation"))
    );

    // Task C: Ready (escalation answered), priority cleared by v4 null, human answer attributed to alice
    let c = store.get_task(Some(&repo_id), id_c).unwrap().unwrap();
    assert_eq!(c.task.status, TaskStatus::Ready);
    assert_eq!(c.task.blocked_reason, None);
    assert_eq!(c.task.priority, None);
    let ans = c
        .notes
        .iter()
        .find(|n| n.body.contains("Yes, strict by default."))
        .expect("answer note missing");
    assert_eq!(ans.actor, "alice");
    assert!(!ans.is_agent);

    // Task D: non-holder race loser's run.finished(done) after holder release must NOT close the task
    let d = store.get_task(Some(&repo_id), id_d).unwrap().unwrap();
    assert_eq!(d.task.status, TaskStatus::Ready);
    assert_eq!(d.task.closed_at, None);
    assert!(
        d.notes
            .iter()
            .any(|n| n.body.contains("Stale race loser run"))
    );
}
