use std::path::Path;
use std::process::Command;
use std::time::Duration;
use tempfile::TempDir;
use tuhdoo_core::{
    ActiveAgent, DATA_REF, EntityId, Epic, EpicStatus, Hlc, Priority, RepoState, Task, TaskStatus,
    system_now_ms,
};
use tuhdoo_git::GitRepo;
use tuhdoo_store::{
    CacheDb, CreateTaskInput, DaemonConfig, Store, StoreError, StoreEvent, StorePaths, TaskFilter,
    UpdateTaskInput, UpsertEpicInput,
};

fn git_cmd() -> Command {
    let null_dev = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let mut cmd = Command::new("git");
    cmd.args(["-c", "init.defaultBranch=main"])
        .env("GIT_CONFIG_GLOBAL", null_dev)
        .env("GIT_CONFIG_SYSTEM", null_dev)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env_remove("GIT_CONFIG")
        .env_remove("GIT_CONFIG_PARAMETERS")
        .env_remove("GIT_CONFIG_COUNT")
        .env("GIT_AUTHOR_NAME", "tester")
        .env("GIT_AUTHOR_EMAIL", "tester@local")
        .env("GIT_COMMITTER_NAME", "tester")
        .env("GIT_COMMITTER_EMAIL", "tester@local");
    cmd
}

fn run_git(dir: &Path, args: &[&str]) {
    let out = git_cmd().arg("-C").arg(dir).args(args).output().unwrap();
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
}

fn init_git_repo(dir: &Path) {
    std::fs::create_dir_all(dir).unwrap();
    run_git(dir, &["init", "-b", "main", "--quiet"]);
    std::fs::write(dir.join("README.md"), "# demo\n").unwrap();
    run_git(dir, &["add", "README.md"]);
    run_git(dir, &["commit", "-m", "init", "--quiet"]);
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
    run_git(&private_remote, &["init", "--bare", "--quiet"]);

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
    let priv_ref = git_cmd()
        .arg("-C")
        .arg(&private_remote)
        .args(["rev-parse", "--verify", "refs/tuhdoo/data"])
        .output()
        .unwrap();
    assert!(priv_ref.status.success());

    let pub_ref = git_cmd()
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
    run_git(&origin, &["init", "--bare", "--quiet"]);

    let clone_a = tmp.path().join("clone-a");
    init_git_repo(&clone_a);
    run_git(
        &clone_a,
        &["remote", "add", "origin", origin.to_str().unwrap()],
    );
    run_git(&clone_a, &["push", "-u", "origin", "main", "--quiet"]);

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
        git_cmd()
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

    let git = |args: &[&str]| run_git(&repo_dir, args);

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
    run_git(&origin, &["init", "--bare", "--quiet"]);

    // Seed remote origin with one task from a local checkout
    let seed_clone = tmp.path().join("seed-clone");
    init_git_repo(&seed_clone);
    run_git(
        &seed_clone,
        &["remote", "add", "origin", origin.to_str().unwrap()],
    );
    run_git(&seed_clone, &["push", "-u", "origin", "main", "--quiet"]);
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
    run_git(&origin, &["init", "--bare", "--quiet"]);

    let clone_a = tmp.path().join("clone-a");
    let clone_b = tmp.path().join("clone-b");
    init_git_repo(&clone_a);
    run_git(
        &clone_a,
        &["remote", "add", "origin", origin.to_str().unwrap()],
    );
    run_git(&clone_a, &["push", "-u", "origin", "main", "--quiet"]);
    assert!(
        git_cmd()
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
    run_git(&clone_b, &["config", "user.name", "Test"]);
    run_git(&clone_b, &["config", "user.email", "test@example.com"]);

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

    let git = |args: &[&str]| run_git(&repo_dir, args);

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

#[test]
fn failed_write_state_does_not_poison_in_memory_state_across_all_mutations() {
    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("tx-repo");
    init_git_repo(&repo_dir);

    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let repo_id = store.resolve_repo_id(repo_dir.to_str().unwrap()).unwrap();

    // Seed baseline epic, label, and task
    let epic = store
        .upsert_epic(
            &repo_id,
            UpsertEpicInput {
                title: Some("Baseline Epic".into()),
                ..Default::default()
            },
        )
        .unwrap();
    store
        .upsert_label(&repo_id, "keep", Some("#10b981"))
        .unwrap();
    let task = store
        .create_task(
            &repo_id,
            CreateTaskInput {
                title: "Baseline Task".into(),
                status: Some(TaskStatus::Ready),
                labels: vec!["keep".into()],
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(task.task.display_id, "TXR-1");

    // Advance refs/tuhdoo/data externally so every Store CAS write fails
    let git_repo = GitRepo::discover(&repo_dir).unwrap();
    let (original_oid, external_state) = git_repo.read_local_state().unwrap().unwrap();
    let _external_oid = git_repo
        .write_state(&external_state, &[&original_oid], "external bump")
        .unwrap();

    // Exercise all 6 mutation methods while write_state fails
    assert!(
        store
            .upsert_label(&repo_id, "poison-label", Some("#ef4444"))
            .is_err()
    );
    assert!(store.delete_label(&repo_id, "keep").is_err());
    assert!(
        store
            .upsert_epic(
                &repo_id,
                UpsertEpicInput {
                    id: Some(epic.id.clone()),
                    title: Some("Poisoned Epic".into()),
                    ..Default::default()
                },
            )
            .is_err()
    );
    assert!(
        store
            .create_task(
                &repo_id,
                CreateTaskInput {
                    title: "Poisoned Task".into(),
                    ..Default::default()
                },
            )
            .is_err()
    );
    assert!(
        store
            .update_task(
                Some(&repo_id),
                &task.task.id,
                UpdateTaskInput {
                    title: Some("Poisoned Title".into()),
                    status: Some(TaskStatus::Done),
                    ..Default::default()
                },
            )
            .is_err()
    );
    assert!(
        store
            .add_note(Some(&repo_id), &task.task.id, "you", false, "poison note")
            .is_err()
    );

    // Restore refs/tuhdoo/data back to original_oid so the next write succeeds.
    // If loaded.state had been mutated in place before write_state failed, the poisoned
    // changes (and bumped seq) would now leak into Git and SQLite!
    run_git(&repo_dir, &["update-ref", DATA_REF, &original_oid]);

    let clean_task = store
        .create_task(
            &repo_id,
            CreateTaskInput {
                title: "Clean Next Task".into(),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(clean_task.task.display_id, "TXR-2");

    let tasks = store
        .list_tasks(&TaskFilter {
            repo_id: Some(repo_id.clone()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(tasks.len(), 2);
    assert!(!tasks.iter().any(|t| t.title == "Poisoned Task"));

    let baseline_after = store
        .get_task(Some(&repo_id), &task.task.id)
        .unwrap()
        .unwrap();
    assert_eq!(baseline_after.task.title, "Baseline Task");
    assert_eq!(baseline_after.task.status, TaskStatus::Ready);
    assert_eq!(baseline_after.task.labels, vec!["keep"]);
    assert!(baseline_after.notes.is_empty());

    let epic_after = store.get_epic(Some(&repo_id), &epic.id).unwrap().unwrap();
    assert_eq!(epic_after.epic.title, "Baseline Epic");

    let labels = store.list_labels(Some(&repo_id)).unwrap();
    assert!(labels.iter().any(|l| l.name == "keep"));
    assert!(!labels.iter().any(|l| l.name == "poison-label"));
}

#[test]
fn clock_skew_local_updates_succeed_for_task_and_epic_fields_and_import_v0() {
    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("skew-repo");
    init_git_repo(&repo_dir);

    let git_repo = GitRepo::discover(&repo_dir).unwrap();
    let now = system_now_ms();
    // Simulate a remote replica whose clock is 10 days in the future
    let skewed_ts = Hlc::new(now + 10 * 24 * 60 * 60 * 1_000, 5, "zzz-future-node");
    let normal_ts = Hlc::new(now.saturating_sub(10_000), 0, "local");

    let mut state = RepoState::new("SKE");
    let epic1_id = EntityId::from_parts(now.saturating_sub(5_000), 1);
    let epic2_id = EntityId::from_parts(now.saturating_sub(4_000), 2);
    let (epic1_seq, epic1_disp) = state.meta.allocate_epic_seq();
    let mut epic1 = Epic::new(
        epic1_id,
        epic1_seq,
        epic1_disp,
        "Skewed Epic",
        normal_ts.clone(),
    );
    epic1.priority.set(Some(Priority::Low), skewed_ts.clone());
    epic1.color.set(Some("#10b981".into()), skewed_ts.clone());
    epic1.status.set(EpicStatus::Paused, skewed_ts.clone());
    state.epics.insert(epic1_id, epic1);
    let (epic2_seq, epic2_disp) = state.meta.allocate_epic_seq();
    state.epics.insert(
        epic2_id,
        Epic::new(
            epic2_id,
            epic2_seq,
            epic2_disp,
            "Target Epic",
            normal_ts.clone(),
        ),
    );

    let dep_id = EntityId::from_parts(now.saturating_sub(3_000), 3);
    let (seq1, disp1) = state.meta.allocate_seq();
    state.tasks.insert(
        dep_id,
        Task::new(
            dep_id,
            seq1,
            disp1,
            "Dep task",
            TaskStatus::Ready,
            normal_ts.clone(),
        ),
    );

    let task_id = EntityId::from_parts(now.saturating_sub(2_000), 4);
    let (seq2, disp2) = state.meta.allocate_seq();
    let mut task = Task::new(
        task_id,
        seq2,
        disp2,
        "Skewed task",
        TaskStatus::Ready,
        normal_ts.clone(),
    );
    // Stamp ONLY non-title/status/description/labels fields with the far-future HLC
    task.priority.set(Some(Priority::Low), skewed_ts.clone());
    task.epic_id.set(Some(epic1_id), skewed_ts.clone());
    task.blocked_by.set(vec![dep_id], skewed_ts.clone());
    task.active_agent.set(
        Some(ActiveAgent {
            name: "old-agent".into(),
            machine: "remote".into(),
            started_at: now,
        }),
        skewed_ts,
    );
    state.tasks.insert(task_id, task);

    git_repo
        .write_state(&state, &[], "seed skewed remote state")
        .unwrap();

    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let repo_id = store.resolve_repo_id(repo_dir.to_str().unwrap()).unwrap();

    // Update all skewed Task fields -> must overwrite cleanly
    let updated_task = store
        .update_task(
            Some(&repo_id),
            &task_id.to_string(),
            UpdateTaskInput {
                priority: Some(Some(Priority::Urgent)),
                epic_id: Some(Some(epic2_id.to_string())),
                blocked_by: Some(Vec::new()),
                active_agent: Some(Some(ActiveAgent {
                    name: "new-agent".into(),
                    machine: "local".into(),
                    started_at: now + 1,
                })),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(updated_task.task.priority, Some(Priority::Urgent));
    assert_eq!(
        updated_task.task.epic_id.as_deref(),
        Some(epic2_id.to_string().as_str())
    );
    assert!(updated_task.task.blocked_by.is_empty());
    assert_eq!(
        updated_task
            .task
            .active_agent
            .as_ref()
            .map(|a| a.name.as_str()),
        Some("new-agent")
    );

    // Update all skewed Epic fields -> must overwrite cleanly
    let updated_epic = store
        .upsert_epic(
            &repo_id,
            UpsertEpicInput {
                id: Some(epic1_id.to_string()),
                status: Some(EpicStatus::Active),
                priority: Some(Some(Priority::Urgent)),
                color: Some(Some("#3b82f6".into())),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(updated_epic.status, EpicStatus::Active);
    assert_eq!(updated_epic.priority, Some(Priority::Urgent));
    assert_eq!(updated_epic.color.as_deref(), Some("#3b82f6"));

    // Also test import_v0 with a future-stamped v0 event
    let v0_repo = tmp.path().join("skew-v0-repo");
    init_git_repo(&v0_repo);
    run_git(&v0_repo, &["checkout", "--orphan", "tuhdoo", "--quiet"]);
    run_git(&v0_repo, &["rm", "-rf", "--quiet", "."]);
    let ev_dir = v0_repo.join("events/2035/01/01");
    std::fs::create_dir_all(&ev_dir).unwrap();
    let future_ulid = EntityId::from_parts(now + 30 * 24 * 60 * 60 * 1_000, 99);
    std::fs::write(
        ev_dir.join(format!("{future_ulid}.json")),
        format!(
            r#"{{"id":"{future_ulid}","type":"task.created","actor":"you","machine":"future","task":"t-{future_ulid}","data":{{"title":"Future imported task","status":"open","priority":3}}}}"#
        ),
    )
    .unwrap();
    run_git(&v0_repo, &["add", "events"]);
    run_git(&v0_repo, &["commit", "-m", "future v0 event", "--quiet"]);
    run_git(&v0_repo, &["checkout", "main", "--quiet"]);

    let v0_store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state-v0"))).unwrap();
    let v0_id = v0_store.resolve_repo_id(v0_repo.to_str().unwrap()).unwrap();
    v0_store
        .import_v0(&v0_id, None, "refs/heads/tuhdoo", false)
        .unwrap();

    let updated_imported = v0_store
        .update_task(
            Some(&v0_id),
            &future_ulid.to_string(),
            UpdateTaskInput {
                title: Some("Locally updated imported task".into()),
                priority: Some(Some(Priority::Urgent)),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(updated_imported.task.title, "Locally updated imported task");
    assert_eq!(updated_imported.task.priority, Some(Priority::Urgent));
}

#[cfg(unix)]
#[tokio::test]
async fn failed_push_after_diverged_merge_reloads_head_so_local_writes_succeed() {
    use std::os::unix::fs::PermissionsExt;

    let tmp = TempDir::new().unwrap();
    let origin = tmp.path().join("origin-failpush.git");
    std::fs::create_dir_all(&origin).unwrap();
    run_git(&origin, &["init", "--bare", "--quiet"]);
    run_git(&origin, &["config", "core.hooksPath", "hooks"]);

    let clone_a = tmp.path().join("clone-a");
    init_git_repo(&clone_a);
    run_git(
        &clone_a,
        &["remote", "add", "origin", origin.to_str().unwrap()],
    );
    run_git(&clone_a, &["push", "-u", "origin", "main", "--quiet"]);

    let clone_b = tmp.path().join("clone-b");
    assert!(
        git_cmd()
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

    let store_a = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state-a"))).unwrap();
    let id_a = store_a.resolve_repo_id(clone_a.to_str().unwrap()).unwrap();
    let seed = store_a
        .create_task(
            &id_a,
            CreateTaskInput {
                title: "Shared baseline".into(),
                ..Default::default()
            },
        )
        .unwrap();
    store_a.sync_repo(&id_a).await.unwrap();

    // Clone B pulls baseline
    let store_b = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state-b"))).unwrap();
    let id_b = store_b.resolve_repo_id(clone_b.to_str().unwrap()).unwrap();

    // Diverged edits: A creates & pushes, B creates locally
    store_a
        .create_task(
            &id_a,
            CreateTaskInput {
                title: "Remote diverged task".into(),
                ..Default::default()
            },
        )
        .unwrap();
    store_a.sync_repo(&id_a).await.unwrap();

    store_b
        .create_task(
            &id_b,
            CreateTaskInput {
                title: "Local diverged task".into(),
                ..Default::default()
            },
        )
        .unwrap();

    // Install a pre-receive hook on origin that rejects pushes (fetch still succeeds)
    let hook_path = origin.join("hooks/pre-receive");
    std::fs::write(
        &hook_path,
        "#!/bin/sh\necho 'push rejected for test' >&2\nexit 1\n",
    )
    .unwrap();
    std::fs::set_permissions(&hook_path, std::fs::Permissions::from_mode(0o755)).unwrap();

    // Sync fails on push AFTER committing the local 3-way merge
    assert!(store_b.sync_repo(&id_b).await.is_err());

    // Store B must have reloaded the local merge commit (seeing remote task) and NOT be wedged
    let tasks = store_b
        .list_tasks(&TaskFilter {
            repo_id: Some(id_b.clone()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(tasks.len(), 3);
    assert!(tasks.iter().any(|t| t.title == "Remote diverged task"));

    // Subsequent local create_task and update_task must succeed cleanly (no CAS mismatch)
    let after_create = store_b
        .create_task(
            &id_b,
            CreateTaskInput {
                title: "Post-merge local task".into(),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(after_create.task.title, "Post-merge local task");

    let after_update = store_b
        .update_task(
            Some(&id_b),
            &seed.task.id,
            UpdateTaskInput {
                status: Some(TaskStatus::Done),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(after_update.task.status, TaskStatus::Done);

    // Also verify the background sync bridge path (Store::open_with_syncer)
    let clone_c = tmp.path().join("clone-c");
    assert!(
        git_cmd()
            .args([
                "clone",
                "--quiet",
                origin.to_str().unwrap(),
                clone_c.to_str().unwrap(),
            ])
            .status()
            .unwrap()
            .success()
    );
    let paths_c = StorePaths::in_dir(&tmp.path().join("state-c"));
    let cfg_c = DaemonConfig {
        sync_debounce_ms: 50,
        ..Default::default()
    };
    cfg_c.save(&paths_c.config_path).unwrap();

    // Temporarily disable hook so A can push one more task after C attaches
    std::fs::remove_file(&hook_path).unwrap();
    let store_c = Store::open_with_syncer(paths_c).unwrap();
    let id_c = store_c.resolve_repo_id(clone_c.to_str().unwrap()).unwrap();
    let mut rx_c = store_c.subscribe();

    store_a
        .create_task(
            &id_a,
            CreateTaskInput {
                title: "Remote task for bridge".into(),
                ..Default::default()
            },
        )
        .unwrap();
    store_a.sync_repo(&id_a).await.unwrap();

    // Re-enable rejecting hook before C creates a task and triggers background debounced sync
    std::fs::write(
        &hook_path,
        "#!/bin/sh\necho 'push rejected for bridge' >&2\nexit 1\n",
    )
    .unwrap();
    std::fs::set_permissions(&hook_path, std::fs::Permissions::from_mode(0o755)).unwrap();

    store_c
        .create_task(
            &id_c,
            CreateTaskInput {
                title: "Local bridge diverged task".into(),
                ..Default::default()
            },
        )
        .unwrap();

    // Wait for SyncUpdated { ok: false, .. } from the background bridge
    let sync_ev = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match rx_c.recv().await {
                Ok(StoreEvent::SyncUpdated { repo_id, ok, .. }) if repo_id == id_c && !ok => {
                    return true;
                }
                Ok(_) => continue,
                Err(_) => return false,
            }
        }
    })
    .await
    .expect("timed out waiting for background SyncUpdated error");
    assert!(sync_ev);

    // Bridge must have reloaded the merged head on error so local writes succeed
    let tasks_c = store_c
        .list_tasks(&TaskFilter {
            repo_id: Some(id_c.clone()),
            ..Default::default()
        })
        .unwrap();
    assert!(tasks_c.iter().any(|t| t.title == "Remote task for bridge"));
    store_c
        .create_task(
            &id_c,
            CreateTaskInput {
                title: "Post-bridge-error write".into(),
                ..Default::default()
            },
        )
        .unwrap();
}

#[cfg(unix)]
#[test]
fn config_save_preserves_0600_and_0700_permissions_on_unix() {
    use std::os::unix::fs::PermissionsExt;

    let tmp = TempDir::new().unwrap();
    let cfg_dir = tmp.path().join("restricted-config-dir");
    let cfg_path = cfg_dir.join("config.toml");

    let mut cfg = DaemonConfig {
        auth_token: Some("super-secret-token".into()),
        ..Default::default()
    };
    cfg.save(&cfg_path).unwrap();

    let dir_mode = std::fs::metadata(&cfg_dir).unwrap().permissions().mode() & 0o777;
    assert_eq!(dir_mode, 0o700);
    let file_mode = std::fs::metadata(&cfg_path).unwrap().permissions().mode() & 0o777;
    assert_eq!(file_mode, 0o600);

    // Subsequent save must still preserve 0600 and leave no temp files behind
    cfg.sync_debounce_ms = 500;
    cfg.save(&cfg_path).unwrap();
    let file_mode_after = std::fs::metadata(&cfg_path).unwrap().permissions().mode() & 0o777;
    assert_eq!(file_mode_after, 0o600);

    let entries: Vec<_> = std::fs::read_dir(&cfg_dir)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0], "config.toml");
}

#[tokio::test]
async fn sync_bridge_drops_cleanly_without_arc_cycle() {
    let tmp = TempDir::new().unwrap();
    let paths = StorePaths::in_dir(&tmp.path().join("state"));
    let store = Store::open_with_syncer(paths).unwrap();
    let mut rx = store.subscribe();

    drop(store);

    let closed = tokio::time::timeout(Duration::from_secs(2), async {
        matches!(
            rx.recv().await,
            Err(tokio::sync::broadcast::error::RecvError::Closed)
        )
    })
    .await
    .expect("bridge task leaked Store/events sender after Store drop");
    assert!(closed);
}

#[tokio::test]
async fn set_ledger_mapping_validates_url_before_saving_and_cancels_pending_sync() {
    let tmp = TempDir::new().unwrap();
    let public_origin = tmp.path().join("public-origin.git");
    std::fs::create_dir_all(&public_origin).unwrap();
    run_git(&public_origin, &["init", "--bare", "--quiet"]);

    let private_ledger = tmp.path().join("private-ledger.git");
    std::fs::create_dir_all(&private_ledger).unwrap();
    run_git(&private_ledger, &["init", "--bare", "--quiet"]);

    let work_repo = tmp.path().join("work-repo");
    init_git_repo(&work_repo);
    run_git(
        &work_repo,
        &["remote", "add", "origin", public_origin.to_str().unwrap()],
    );
    run_git(&work_repo, &["push", "-u", "origin", "main", "--quiet"]);

    let paths = StorePaths::in_dir(&tmp.path().join("state"));
    let cfg = DaemonConfig {
        sync_debounce_ms: 300,
        ..Default::default()
    };
    cfg.save(&paths.config_path).unwrap();

    let store = Store::open_with_syncer(paths.clone()).unwrap();
    let repo_id = store.resolve_repo_id(work_repo.to_str().unwrap()).unwrap();

    // Invalid remote URLs rejected without modifying config.toml
    assert!(
        store
            .set_ledger_mapping(&repo_id, Some("ext::sh -c echo".into()))
            .is_err()
    );
    assert!(
        store
            .set_ledger_mapping(&repo_id, Some("--upload-pack=evil".into()))
            .is_err()
    );
    assert!(store.ensure_repo_by_remote("ext::sh -c echo").is_err());
    assert!(store.ensure_repo_by_remote("--upload-pack=evil").is_err());

    let disk_cfg = DaemonConfig::load_or_create(&paths.config_path).unwrap();
    assert_eq!(disk_cfg.repos.len(), 1);
    assert_eq!(disk_cfg.repos[0].ledger_remote, None);

    // Create a task (queues debounced push to public_origin), then immediately remap to private ledger
    store
        .create_task(
            &repo_id,
            CreateTaskInput {
                title: "Do not leak to public origin".into(),
                ..Default::default()
            },
        )
        .unwrap();
    store
        .set_ledger_mapping(&repo_id, Some(private_ledger.to_str().unwrap().to_string()))
        .unwrap();

    // Wait past the 300ms debounce -> cancelled sync must NOT have pushed to public_origin
    tokio::time::sleep(Duration::from_millis(500)).await;
    let pub_ref = git_cmd()
        .arg("-C")
        .arg(&public_origin)
        .args(["rev-parse", "--verify", "--quiet", DATA_REF])
        .output()
        .unwrap();
    assert!(
        !pub_ref.status.success(),
        "cancelled pending sync leaked refs/tuhdoo/data to public origin"
    );

    // New private task syncs to private_ledger while public_origin stays clean
    store
        .create_task(
            &repo_id,
            CreateTaskInput {
                title: "Private ledger task".into(),
                ..Default::default()
            },
        )
        .unwrap();
    store.sync_repo(&repo_id).await.unwrap();

    let priv_ref = git_cmd()
        .arg("-C")
        .arg(&private_ledger)
        .args(["rev-parse", "--verify", "--quiet", DATA_REF])
        .output()
        .unwrap();
    assert!(priv_ref.status.success());
}

#[test]
fn fts_query_handles_punctuation_delimiters_and_punctuation_only_queries() {
    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("fts-repo");
    init_git_repo(&repo_dir);

    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let repo_id = store.resolve_repo_id(repo_dir.to_str().unwrap()).unwrap();

    let t_auth = store
        .create_task(
            &repo_id,
            CreateTaskInput {
                title: "Harden auth middleware".into(),
                labels: vec!["area:auth".into()],
                ..Default::default()
            },
        )
        .unwrap();
    let t_ver = store
        .create_task(
            &repo_id,
            CreateTaskInput {
                title: "Ship v1.0 release".into(),
                ..Default::default()
            },
        )
        .unwrap();
    let t_path = store
        .create_task(
            &repo_id,
            CreateTaskInput {
                title: "Tune busy timeout".into(),
                description: "Update transaction handling in src/cache.rs".into(),
                ..Default::default()
            },
        )
        .unwrap();

    let q = |raw: &str| {
        store
            .list_tasks(&TaskFilter {
                repo_id: Some(repo_id.clone()),
                query: Some(raw.into()),
                ..Default::default()
            })
            .unwrap()
    };

    let res_auth = q("area:auth");
    assert_eq!(res_auth.len(), 1);
    assert_eq!(res_auth[0].id, t_auth.task.id);

    let res_ver = q("v1.0");
    assert_eq!(res_ver.len(), 1);
    assert_eq!(res_ver[0].id, t_ver.task.id);

    let res_path = q("src/cache.rs");
    assert_eq!(res_path.len(), 1);
    assert_eq!(res_path[0].id, t_path.task.id);

    // Punctuation-only queries must return 0 tasks rather than matching everything
    assert!(q("!!!").is_empty());
    assert!(q("--- ::: ///").is_empty());
}

#[test]
fn cache_db_concurrent_open_succeeds_with_transactional_schema_init() {
    let tmp = TempDir::new().unwrap();
    let db_path = tmp.path().join("concurrent/cache.db");

    let handles: Vec<_> = (0..8)
        .map(|_| {
            let p = db_path.clone();
            std::thread::spawn(move || {
                let db = CacheDb::open(&p).expect("concurrent CacheDb::open failed");
                let tasks = db
                    .query_tasks(&TaskFilter::default())
                    .expect("query after concurrent open failed");
                assert!(tasks.is_empty());
            })
        })
        .collect();

    for h in handles {
        h.join().unwrap();
    }
}

#[cfg(unix)]
#[test]
fn nested_repo_worktree_canonical_mirror_and_no_redundant_reloads() {
    use std::os::unix::fs::MetadataExt;

    let tmp = TempDir::new().unwrap();
    let parent_repo = tmp.path().join("parent-repo");
    init_git_repo(&parent_repo);
    let parent_src = parent_repo.join("src");
    std::fs::create_dir_all(&parent_src).unwrap();

    // Nested git repository inside parent_repo
    let nested_repo = parent_repo.join("nested-sub");
    init_git_repo(&nested_repo);
    let nested_dir = nested_repo.join("pkg");
    std::fs::create_dir_all(&nested_dir).unwrap();

    // Linked worktree of parent_repo
    let worktree_dir = tmp.path().join("parent-wt");
    run_git(
        &parent_repo,
        &[
            "worktree",
            "add",
            "--quiet",
            worktree_dir.to_str().unwrap(),
            "-b",
            "wt-branch",
        ],
    );

    let paths = StorePaths::in_dir(&tmp.path().join("state"));
    let store = Store::open_offline(paths.clone()).unwrap();

    // Attach parent first, then nested repo -> nested repo must NOT be shadowed by parent
    let parent_id = store
        .resolve_repo_id(parent_repo.to_str().unwrap())
        .unwrap();
    assert_eq!(parent_id, "parent-repo");

    let nested_id = store
        .resolve_repo_id(nested_repo.to_str().unwrap())
        .unwrap();
    assert_eq!(nested_id, "nested-sub");
    assert_eq!(
        store.resolve_repo_id(nested_dir.to_str().unwrap()).unwrap(),
        "nested-sub"
    );
    assert_eq!(
        store.resolve_repo_id(parent_src.to_str().unwrap()).unwrap(),
        "parent-repo"
    );

    // Linked worktree resolves to parent_repo without rewriting config.toml or broadcasting RepoUpdated
    let mut rx = store.subscribe();
    let ino_before = std::fs::metadata(&paths.config_path).unwrap().ino();

    let wt_id = store
        .resolve_repo_id(worktree_dir.to_str().unwrap())
        .unwrap();
    assert_eq!(wt_id, parent_id);
    let wt_view = store.ensure_repo_by_path(&worktree_dir).unwrap();
    assert_eq!(wt_view.id, parent_id);

    let ino_after = std::fs::metadata(&paths.config_path).unwrap().ino();
    assert_eq!(
        ino_before, ino_after,
        "config.toml must not be rewritten for an already-loaded repo"
    );
    assert!(
        rx.try_recv().is_err(),
        "RepoUpdated must not be broadcast for an already-loaded repo"
    );

    // Remote mirror path is stored canonicalized
    let bare = tmp.path().join("bare-origin.git");
    std::fs::create_dir_all(&bare).unwrap();
    run_git(&bare, &["init", "--bare", "--quiet"]);
    let remote_url = format!("file://{}", bare.display());
    let remote_view = store.ensure_repo_by_remote(&remote_url).unwrap();
    let stored_path = Path::new(&remote_view.local_path);
    assert_eq!(stored_path, stored_path.canonicalize().unwrap().as_path());
}

#[test]
fn epic_color_validation_and_deleted_epic_join_filter() {
    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("epic-opt-repo");
    init_git_repo(&repo_dir);

    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let repo_id = store.resolve_repo_id(repo_dir.to_str().unwrap()).unwrap();

    // Invalid hex colors rejected
    assert!(
        store
            .upsert_epic(
                &repo_id,
                UpsertEpicInput {
                    title: Some("Bad Color".into()),
                    color: Some(Some("url(javascript:alert(1))".into())),
                    ..Default::default()
                },
            )
            .is_err()
    );
    assert!(
        store
            .upsert_epic(
                &repo_id,
                UpsertEpicInput {
                    title: Some("Bad Color 2".into()),
                    color: Some(Some("blue".into())),
                    ..Default::default()
                },
            )
            .is_err()
    );

    // Valid hex color accepted and joined onto tasks
    let epic = store
        .upsert_epic(
            &repo_id,
            UpsertEpicInput {
                title: Some("Live Epic".into()),
                color: Some(Some("#a855f7".into())),
                ..Default::default()
            },
        )
        .unwrap();
    let task = store
        .create_task(
            &repo_id,
            CreateTaskInput {
                title: "Task under epic".into(),
                epic_id: Some(epic.id.clone()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(task.task.epic_title.as_deref(), Some("Live Epic"));
    assert_eq!(task.task.epic_color.as_deref(), Some("#a855f7"));

    // Soft-delete the epic in Git and reload -> query_tasks & get_task omit deleted epic metadata
    let git_repo = GitRepo::discover(&repo_dir).unwrap();
    let (head, mut state) = git_repo.read_local_state().unwrap().unwrap();
    let epic_ulid: EntityId = epic.id.parse().unwrap();
    let now = system_now_ms();
    state
        .epics
        .get_mut(&epic_ulid)
        .unwrap()
        .deleted_at
        .set(Some(now), Hlc::new(now + 10_000, 0, "deleter"));
    git_repo
        .write_state(&state, &[&head], "soft-delete epic")
        .unwrap();
    store.reload_repo_from_git(&repo_id).unwrap();

    let listed = store
        .list_tasks(&TaskFilter {
            repo_id: Some(repo_id.clone()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].epic_title, None);
    assert_eq!(listed[0].epic_color, None);

    let detail = store
        .get_task(Some(&repo_id), &task.task.id)
        .unwrap()
        .unwrap();
    assert_eq!(detail.task.epic_title, None);
    assert_eq!(detail.task.epic_color, None);
}

#[test]
fn find_repo_id_and_resolve_local_repo_id_respect_boundaries() {
    let tmp = TempDir::new().unwrap();
    let parent_repo = tmp.path().join("parent-ro");
    init_git_repo(&parent_repo);
    let nested_unreg = parent_repo.join("vendor").join("nested-unreg");
    init_git_repo(&nested_unreg);
    let worktree_dir = tmp.path().join("parent-ro-wt");
    run_git(
        &parent_repo,
        &[
            "worktree",
            "add",
            "--quiet",
            worktree_dir.to_str().unwrap(),
            "-b",
            "ro-wt",
        ],
    );
    let bare = tmp.path().join("bare-ro.git");
    std::fs::create_dir_all(&bare).unwrap();
    run_git(&bare, &["init", "--bare", "--quiet"]);
    let remote_url = format!("file://{}", bare.display());

    let paths = StorePaths::in_dir(&tmp.path().join("state"));
    let store = Store::open_offline(paths.clone()).unwrap();

    // Unregistered local repo and remote URL are rejected by find_repo_id without writing config or mirrors.
    assert!(matches!(
        store.find_repo_id(parent_repo.to_str().unwrap()),
        Err(StoreError::RepoNotFound(_))
    ));
    assert!(matches!(
        store.find_repo_id(&remote_url),
        Err(StoreError::RepoNotFound(_))
    ));
    assert!(matches!(
        store.resolve_local_repo_id(&remote_url),
        Err(StoreError::RepoNotFound(_))
    ));
    assert!(store.list_repos().unwrap().is_empty());
    assert!(!paths.mirrors_dir.exists());

    // Local auto-attach registers parent_repo.
    let parent_id = store
        .resolve_local_repo_id(parent_repo.to_str().unwrap())
        .unwrap();
    assert_eq!(parent_id, "parent-ro");

    // find_repo_id resolves slug, root, subdir, and linked worktree.
    let subdir = parent_repo.join("src");
    std::fs::create_dir_all(&subdir).unwrap();
    assert_eq!(store.find_repo_id(&parent_id).unwrap(), parent_id);
    assert_eq!(
        store.find_repo_id(parent_repo.to_str().unwrap()).unwrap(),
        parent_id
    );
    assert_eq!(
        store.find_repo_id(subdir.to_str().unwrap()).unwrap(),
        parent_id
    );
    assert_eq!(
        store.find_repo_id(worktree_dir.to_str().unwrap()).unwrap(),
        parent_id
    );

    // Unregistered nested git repo inside parent_repo must NOT match parent_repo in find_repo_id.
    assert!(matches!(
        store.find_repo_id(nested_unreg.to_str().unwrap()),
        Err(StoreError::RepoNotFound(_))
    ));
    assert_eq!(store.list_repos().unwrap().len(), 1);

    // Once remote is explicitly attached, both find_repo_id and resolve_local_repo_id resolve it.
    let remote_view = store.ensure_repo_by_remote(&remote_url).unwrap();
    assert_eq!(store.find_repo_id(&remote_url).unwrap(), remote_view.id);
    assert_eq!(
        store.resolve_local_repo_id(&remote_url).unwrap(),
        remote_view.id
    );
}

#[tokio::test]
async fn repo_color_crud_validation_persistence_and_sync() {
    let tmp = TempDir::new().unwrap();
    let origin = tmp.path().join("origin-color.git");
    std::fs::create_dir_all(&origin).unwrap();
    run_git(&origin, &["init", "--bare", "--quiet"]);

    let clone_a = tmp.path().join("color-a");
    let clone_b = tmp.path().join("color-b");
    init_git_repo(&clone_a);
    run_git(
        &clone_a,
        &["remote", "add", "origin", origin.to_str().unwrap()],
    );
    run_git(&clone_a, &["push", "-u", "origin", "main", "--quiet"]);
    assert!(
        git_cmd()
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
    run_git(&clone_b, &["config", "user.name", "Test"]);
    run_git(&clone_b, &["config", "user.email", "test@example.com"]);

    let paths_a = StorePaths::in_dir(&tmp.path().join("state-a"));
    let store_a = Store::open_offline(paths_a.clone()).unwrap();
    let id_a = store_a.resolve_repo_id(clone_a.to_str().unwrap()).unwrap();

    // Default color is None
    assert_eq!(store_a.get_repo_view(&id_a).unwrap().color, None);
    assert_eq!(store_a.list_repos().unwrap()[0].color, None);

    // Invalid hex values are rejected with InvalidInput
    for bad in ["nope", "red", "#12", "#12345", "#1234567", "#gggggg"] {
        assert!(
            matches!(
                store_a.set_repo_color(&id_a, Some(bad)),
                Err(StoreError::InvalidInput(_))
            ),
            "expected InvalidInput for {bad:?}"
        );
    }

    // Valid hex color (with surrounding whitespace) persists and emits RepoUpdated
    let mut rx = store_a.subscribe();
    let updated = store_a.set_repo_color(&id_a, Some("  #a855f7  ")).unwrap();
    assert_eq!(updated.color.as_deref(), Some("#a855f7"));
    assert_eq!(
        store_a.list_repos().unwrap()[0].color.as_deref(),
        Some("#a855f7")
    );
    let ev = rx.try_recv().unwrap();
    assert!(matches!(ev, StoreEvent::RepoUpdated { ref repo_id } if repo_id == &id_a));

    // Short #RGB hex is also accepted
    let short = store_a.set_repo_color(&id_a, Some("#0f8")).unwrap();
    assert_eq!(short.color.as_deref(), Some("#0f8"));

    // Set final color, delete cache, and reopen -> rebuilt cleanly from refs/tuhdoo/data
    store_a.set_repo_color(&id_a, Some("#10b981")).unwrap();
    store_a.sync_repo(&id_a).await.unwrap();
    drop(store_a);
    std::fs::remove_file(&paths_a.cache_db_path).unwrap();
    let _ = std::fs::remove_file(paths_a.cache_db_path.with_extension("db-wal"));
    let _ = std::fs::remove_file(paths_a.cache_db_path.with_extension("db-shm"));

    let reopened_a = Store::open_offline(paths_a).unwrap();
    assert_eq!(
        reopened_a.get_repo_view(&id_a).unwrap().color.as_deref(),
        Some("#10b981")
    );
    assert_eq!(
        reopened_a.list_repos().unwrap()[0].color.as_deref(),
        Some("#10b981")
    );

    // Replica B fetches color on attach, clears it with empty string, and syncs back
    let store_b = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state-b"))).unwrap();
    let id_b = store_b.resolve_repo_id(clone_b.to_str().unwrap()).unwrap();
    assert_eq!(
        store_b.get_repo_view(&id_b).unwrap().color.as_deref(),
        Some("#10b981")
    );

    let cleared = store_b.set_repo_color(&id_b, Some("   ")).unwrap();
    assert_eq!(cleared.color, None);
    store_b.sync_repo(&id_b).await.unwrap();

    reopened_a.sync_repo(&id_a).await.unwrap();
    assert_eq!(reopened_a.get_repo_view(&id_a).unwrap().color, None);
}

#[test]
fn task_latest_note_tracks_newest_note_in_list_and_detail() {
    let tmp = TempDir::new().unwrap();
    let cache_path = tmp.path().join("cache.db");
    let mut cache = CacheDb::open(&cache_path).unwrap();

    let mut state = RepoState::new("TST");
    let ts = Hlc::new(1_000, 0, "node-a");
    let task_id = EntityId::from_parts(1_000, 1);
    let task = Task::new(
        task_id,
        1,
        "TST-1",
        "Check latest note",
        TaskStatus::Ready,
        ts,
    );
    state.tasks.insert(task_id, task);

    // 1. No notes -> latest_note is None in both query_tasks and get_task
    cache.rebuild_repo("repo-1", Some("oid-1"), &state).unwrap();
    let listed = cache.query_tasks(&TaskFilter::default()).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].note_count, 0);
    assert_eq!(listed[0].latest_note, None);
    let detail = cache.get_task(Some("repo-1"), "TST-1").unwrap().unwrap();
    assert_eq!(detail.task.latest_note, None);
    assert!(detail.notes.is_empty());

    // 2. Two notes with distinct timestamps -> latest_note is the newer note (reverse of detail order)
    let first = tuhdoo_core::Note::new(
        EntityId::from_parts(2_000, 10),
        task_id,
        "you",
        false,
        "First note",
        2_000,
    );
    let second = tuhdoo_core::Note::new(
        EntityId::from_parts(3_000, 5),
        task_id,
        "claude",
        true,
        "Second note newest needle",
        3_000,
    );
    state.add_note(first.clone());
    state.add_note(second.clone());
    cache.rebuild_repo("repo-1", Some("oid-2"), &state).unwrap();

    let listed = cache.query_tasks(&TaskFilter::default()).unwrap();
    assert_eq!(listed[0].note_count, 2);
    assert_eq!(listed[0].latest_note.as_ref(), Some(&second));

    let detail = cache.get_task(Some("repo-1"), "TST-1").unwrap().unwrap();
    assert_eq!(detail.notes, vec![first.clone(), second.clone()]);
    assert_eq!(detail.task.latest_note.as_ref(), detail.notes.last());

    // 3. Same-millisecond tie-break: higher ULID wins, matching detail.notes.last()
    let tie_higher = tuhdoo_core::Note::new(
        EntityId::from_parts(3_000, 99),
        task_id,
        "codex",
        true,
        "Tie-breaker winner",
        3_000,
    );
    state.add_note(tie_higher.clone());
    cache.rebuild_repo("repo-1", Some("oid-3"), &state).unwrap();

    let listed = cache
        .query_tasks(&TaskFilter {
            query: Some("needle".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].note_count, 3);
    assert_eq!(listed[0].latest_note.as_ref(), Some(&tie_higher));

    let detail = cache.get_task(Some("repo-1"), "TST-1").unwrap().unwrap();
    assert_eq!(detail.notes, vec![first, second, tie_higher.clone()]);
    assert_eq!(detail.task.latest_note.as_ref(), detail.notes.last());
}

#[test]
fn epic_display_ids_crud_lookup_and_legacy_backfill() {
    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("epic-demo");
    init_git_repo(&repo_dir);

    // Seed a legacy refs/tuhdoo/data commit with two epics that have NO seq/display_id
    let git_repo = GitRepo::discover(&repo_dir).unwrap();
    let legacy_meta: tuhdoo_core::Meta =
        serde_json::from_str(r#"{"schema_version":1,"prefix":"EPI","next_seq":1}"#).unwrap();
    let legacy_e2: Epic = serde_json::from_str(
        r#"{
            "id": "01ARZ3NDEKTSV4RRFFQ69G5FAZ",
            "created_at": 2000,
            "title": { "value": "Legacy Second", "ts": { "wall_ms": 2000, "logical": 0, "node": "old" } },
            "description": { "value": "Second spec", "ts": { "wall_ms": 2000, "logical": 0, "node": "old" } },
            "status": { "value": "active", "ts": { "wall_ms": 2000, "logical": 0, "node": "old" } },
            "priority": { "value": null, "ts": { "wall_ms": 2000, "logical": 0, "node": "old" } },
            "color": { "value": null, "ts": { "wall_ms": 2000, "logical": 0, "node": "old" } },
            "deleted_at": { "value": null, "ts": { "wall_ms": 2000, "logical": 0, "node": "old" } }
        }"#,
    )
    .unwrap();
    let legacy_e1: Epic = serde_json::from_str(
        r#"{
            "id": "01ARZ3NDEKTSV4RRFFQ69G5FAA",
            "created_at": 1000,
            "title": { "value": "Legacy First", "ts": { "wall_ms": 1000, "logical": 0, "node": "old" } },
            "description": { "value": "First spec", "ts": { "wall_ms": 1000, "logical": 0, "node": "old" } },
            "status": { "value": "active", "ts": { "wall_ms": 1000, "logical": 0, "node": "old" } },
            "priority": { "value": null, "ts": { "wall_ms": 1000, "logical": 0, "node": "old" } },
            "color": { "value": null, "ts": { "wall_ms": 1000, "logical": 0, "node": "old" } },
            "deleted_at": { "value": null, "ts": { "wall_ms": 1000, "logical": 0, "node": "old" } }
        }"#,
    )
    .unwrap();
    let mut legacy_state = RepoState {
        meta: legacy_meta,
        epics: std::collections::BTreeMap::from([
            (legacy_e2.id, legacy_e2.clone()),
            (legacy_e1.id, legacy_e1.clone()),
        ]),
        tasks: std::collections::BTreeMap::new(),
        notes: std::collections::BTreeMap::new(),
    };
    git_repo
        .write_state(&legacy_state, &[], "legacy seed without epic display ids")
        .unwrap();

    // Open Store -> read-time backfill assigns EPI-E1 / EPI-E2 deterministically before any write
    let paths = StorePaths::in_dir(&tmp.path().join("store-state"));
    let store = Store::open_offline(paths).unwrap();
    let repo_id = store.resolve_repo_id(repo_dir.to_str().unwrap()).unwrap();

    let epics = store.list_epics(Some(&repo_id)).unwrap();
    assert_eq!(epics.len(), 2);
    assert_eq!(epics[0].id, legacy_e1.id.to_string());
    assert_eq!(epics[0].seq, 1);
    assert_eq!(epics[0].display_id, "EPI-E1");
    assert_eq!(epics[1].id, legacy_e2.id.to_string());
    assert_eq!(epics[1].seq, 2);
    assert_eq!(epics[1].display_id, "EPI-E2");

    // Get epic by ULID, case-insensitive display ID, and title
    let by_key = store.get_epic(Some(&repo_id), "epi-e1").unwrap().unwrap();
    assert_eq!(by_key.epic.id, legacy_e1.id.to_string());
    assert_eq!(by_key.epic.display_id, "EPI-E1");
    let by_ulid = store
        .get_epic(Some(&repo_id), &legacy_e2.id.to_string())
        .unwrap()
        .unwrap();
    assert_eq!(by_ulid.epic.display_id, "EPI-E2");

    // Creating a new epic allocates EPI-E3 and persists the backfilled IDs cleanly
    let created_epic = store
        .upsert_epic(
            &repo_id,
            UpsertEpicInput {
                title: Some("New Epic".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(created_epic.seq, 3);
    assert_eq!(created_epic.display_id, "EPI-E3");

    // Update existing epic via case-insensitive display ID
    let updated_epic = store
        .upsert_epic(
            &repo_id,
            UpsertEpicInput {
                id: Some("epi-e3".into()),
                title: Some("Renamed Epic".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(updated_epic.id, created_epic.id);
    assert_eq!(updated_epic.display_id, "EPI-E3");
    assert_eq!(updated_epic.title, "Renamed Epic");

    // Create task linking epic by case-insensitive display ID
    let t1 = store
        .create_task(
            &repo_id,
            CreateTaskInput {
                title: "Linked by pretty epic id".into(),
                epic_id: Some("epi-e1".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(
        t1.task.epic_id.as_deref(),
        Some(legacy_e1.id.to_string().as_str())
    );
    assert_eq!(t1.task.epic_display_id.as_deref(), Some("EPI-E1"));
    assert_eq!(t1.task.epic_title.as_deref(), Some("Legacy First"));

    // Update task epic_id via case-insensitive display ID
    let t1_moved = store
        .update_task(
            Some(&repo_id),
            &t1.task.display_id,
            UpdateTaskInput {
                epic_id: Some(Some("EPI-E3".into())),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(
        t1_moved.task.epic_id.as_deref(),
        Some(created_epic.id.as_str())
    );
    assert_eq!(t1_moved.task.epic_display_id.as_deref(), Some("EPI-E3"));

    // Filter tasks by epic_id using both ULID and case-insensitive display ID
    let by_disp = store
        .list_tasks(&TaskFilter {
            repo_id: Some(repo_id.clone()),
            epic_id: Some("epi-e3".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(by_disp.len(), 1);
    assert_eq!(by_disp[0].id, t1.task.id);
    assert_eq!(by_disp[0].epic_display_id.as_deref(), Some("EPI-E3"));

    let by_ulid_filter = store
        .list_tasks(&TaskFilter {
            repo_id: Some(repo_id.clone()),
            epic_id: Some(created_epic.id.clone()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(by_ulid_filter.len(), 1);
    assert_eq!(by_ulid_filter[0].id, t1.task.id);

    // Full-text search matches tasks by epic display ID
    let by_fts = store
        .list_tasks(&TaskFilter {
            repo_id: Some(repo_id.clone()),
            query: Some("EPI-E3".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(by_fts.len(), 1);
    assert_eq!(by_fts[0].id, t1.task.id);

    // Add note to epic using pretty display ID (both with and without explicit repo)
    let note1 = store
        .add_note(Some(&repo_id), "epi-e3", "you", false, "Note via pretty id")
        .unwrap();
    assert_eq!(note1.entity_id.to_string(), created_epic.id);

    let note2 = store
        .add_note(None, "EPI-E3", "claude", true, "Note without explicit repo")
        .unwrap();
    assert_eq!(note2.entity_id.to_string(), created_epic.id);

    let detail = store.get_epic(Some(&repo_id), "EPI-E3").unwrap().unwrap();
    assert_eq!(detail.notes.len(), 2);
    assert_eq!(detail.tasks.len(), 1);
    assert_eq!(detail.tasks[0].epic_display_id.as_deref(), Some("EPI-E3"));

    // Verify persisted Git state now holds next_epic_seq == 4 and backfilled legacy epic IDs
    let (_, persisted) = git_repo.read_local_state().unwrap().unwrap();
    assert_eq!(persisted.meta.next_epic_seq, 4);
    assert_eq!(persisted.epics[&legacy_e1.id].display_id.value, "EPI-E1");
    assert_eq!(persisted.epics[&legacy_e2.id].display_id.value, "EPI-E2");
    let _ = legacy_state.backfill_missing_epic_ids();
    assert_eq!(
        legacy_state.epics[&legacy_e1.id].display_id.value,
        persisted.epics[&legacy_e1.id].display_id.value
    );
}
