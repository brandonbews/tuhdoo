use std::path::Path;
use std::process::Command;
use std::time::Duration;
use tempfile::TempDir;
use tuhdoo_core::{ActiveAgent, EntityId, Epic, Hlc, Note, Priority, RepoState, Task, TaskStatus};
use tuhdoo_git::{
    BackgroundSyncer, DATA_REF, GitRepo, SyncOutcome, SyncOutcomeKind, ensure_ledger_mirror,
    sync_once,
};

fn run_git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_AUTHOR_NAME", "tester")
        .env("GIT_AUTHOR_EMAIL", "tester@local")
        .env("GIT_COMMITTER_NAME", "tester")
        .env("GIT_COMMITTER_EMAIL", "tester@local")
        .output()
        .expect("git invocation failed");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn setup_origin_and_clones() -> (TempDir, GitRepo, GitRepo, std::path::PathBuf) {
    let tmp = TempDir::new().unwrap();
    let origin = tmp.path().join("origin.git");
    let clone_a = tmp.path().join("replica-a");
    let clone_b = tmp.path().join("replica-b");

    std::fs::create_dir_all(&origin).unwrap();
    run_git(&origin, &["init", "--bare", "--quiet"]);

    // Seed an initial code commit on `main`
    std::fs::create_dir_all(&clone_a).unwrap();
    run_git(&clone_a, &["init", "-b", "main", "--quiet"]);
    std::fs::write(clone_a.join("README.md"), "# demo\n").unwrap();
    run_git(&clone_a, &["add", "README.md"]);
    run_git(&clone_a, &["commit", "-m", "init code", "--quiet"]);
    run_git(
        &clone_a,
        &["remote", "add", "origin", origin.to_str().unwrap()],
    );
    run_git(&clone_a, &["push", "-u", "origin", "main", "--quiet"]);

    // Clone B
    let out = Command::new("git")
        .args([
            "clone",
            "--quiet",
            origin.to_str().unwrap(),
            clone_b.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(out.status.success());

    let repo_a = GitRepo::discover(&clone_a).unwrap();
    let repo_b = GitRepo::discover(&clone_b).unwrap();
    (tmp, repo_a, repo_b, origin)
}

#[test]
fn zero_worktree_write_keeps_checkout_and_branches_clean() {
    let (_tmp, repo_a, _repo_b, _origin) = setup_origin_and_clones();

    let mut state = RepoState::new("TUH");
    let ts = Hlc::new(1_700_000_000_000, 0, "a");
    let epic = Epic::new(
        EntityId::from_parts(1_700_000_000_000, 1),
        "Core",
        ts.clone(),
    );
    state.epics.insert(epic.id, epic.clone());

    let (seq, key) = state.meta.allocate_seq();
    let mut task = Task::new(
        EntityId::from_parts(1_700_000_000_000, 2),
        seq,
        key,
        "Hidden ref write",
        TaskStatus::Ready,
        ts.clone(),
    );
    task.epic_id
        .set(Some(epic.id), Hlc::new(ts.wall_ms + 1, 0, "a"));
    state.tasks.insert(task.id, task.clone());
    state.add_note(Note::new(
        EntityId::from_parts(1_700_000_000_005, 3),
        task.id,
        "you",
        false,
        "initial note",
        1_700_000_000_005,
    ));

    let oid = repo_a
        .write_state(&state, &[], "initial tuhdoo state")
        .unwrap();
    let (read_oid, read_back) = repo_a.read_local_state().unwrap().expect("ref exists");
    assert_eq!(oid, read_oid);
    assert_eq!(read_back, state);

    // Working tree completely untouched, zero extra worktrees, zero refs/heads/tuhdoo
    assert!(
        run_git(repo_a.path(), &["status", "--porcelain"])
            .trim()
            .is_empty()
    );
    let branches = run_git(
        repo_a.path(),
        &["for-each-ref", "--format=%(refname)", "refs/heads/"],
    );
    assert_eq!(branches.trim(), "refs/heads/main");
    let worktrees = run_git(repo_a.path(), &["worktree", "list", "--porcelain"]);
    assert_eq!(worktrees.matches("worktree ").count(), 1);
}

#[test]
fn two_replicas_converge_across_offline_edits_and_display_id_clash() {
    let (_tmp, repo_a, repo_b, origin) = setup_origin_and_clones();

    // 1. Replica A creates base task TUH-1 and pushes
    let mut base = RepoState::new("TUH");
    let t0 = Hlc::new(10_000, 0, "a");
    let (seq1, key1) = base.meta.allocate_seq();
    let id1 = EntityId::from_parts(10_000, 1);
    let mut task1 = Task::new(
        id1,
        seq1,
        key1,
        "Shared task",
        TaskStatus::Ready,
        t0.clone(),
    );
    task1.description.set("Initial spec".into(), t0);
    base.tasks.insert(id1, task1);

    let base_oid = repo_a.write_state(&base, &[], "seed TUH-1").unwrap();
    assert_eq!(sync_once(&repo_a, None).unwrap(), SyncOutcome::Pushed);

    // Verify origin hides refs/tuhdoo/data from refs/heads/*
    let origin_heads = run_git(
        &origin,
        &["for-each-ref", "--format=%(refname)", "refs/heads/"],
    );
    assert!(!origin_heads.contains("tuhdoo"));
    assert!(run_git(&origin, &["rev-parse", "--verify", DATA_REF]).trim() == base_oid);

    // 2. Replica B fast-forwards to base
    let ff = sync_once(&repo_b, None).unwrap();
    assert_eq!(ff, SyncOutcome::FastForwarded(base.clone()));

    // 3. Offline divergence on both replicas:
    //    - A starts TUH-1 (status + agent + description A) and creates offline TUH-2 (earlier)
    let mut state_a = base.clone();
    let ta = Hlc::new(20_000, 0, "a");
    {
        let t = state_a.tasks.get_mut(&id1).unwrap();
        t.status.set(TaskStatus::InProgress, ta.clone());
        t.active_agent.set(
            Some(ActiveAgent {
                name: "claude".into(),
                machine: "a".into(),
                started_at: 20_000,
            }),
            ta.clone(),
        );
        t.description.set("Spec revised on A".into(), ta.clone());
    }
    let (seq_a2, key_a2) = state_a.meta.allocate_seq();
    let id_a2 = EntityId::from_parts(20_100, 10);
    state_a.tasks.insert(
        id_a2,
        Task::new(
            id_a2,
            seq_a2,
            key_a2,
            "Offline task from A",
            TaskStatus::Inbox,
            Hlc::new(20_100, 0, "a"),
        ),
    );
    repo_a
        .write_state(&state_a, &[&base_oid], "offline edits on A")
        .unwrap();

    //    - B sets priority + description B on TUH-1 and also creates offline TUH-2 (later)
    let mut state_b = base.clone();
    let tb = Hlc::new(25_000, 0, "b");
    {
        let t = state_b.tasks.get_mut(&id1).unwrap();
        t.priority.set(Some(Priority::Urgent), tb.clone());
        t.description.set("Spec revised on B".into(), tb.clone());
    }
    let (seq_b2, key_b2) = state_b.meta.allocate_seq();
    let id_b2 = EntityId::from_parts(25_100, 20);
    state_b.tasks.insert(
        id_b2,
        Task::new(
            id_b2,
            seq_b2,
            key_b2,
            "Offline task from B",
            TaskStatus::Ready,
            Hlc::new(25_100, 0, "b"),
        ),
    );
    repo_b
        .write_state(&state_b, &[&base_oid], "offline edits on B")
        .unwrap();

    // 4. A pushes first, then B syncs (3-way merge + push), then A fast-forwards
    assert_eq!(sync_once(&repo_a, None).unwrap(), SyncOutcome::Pushed);
    let merged = match sync_once(&repo_b, None).unwrap() {
        SyncOutcome::Merged(s) => s,
        other => panic!("expected Merged on B, got {other:?}"),
    };
    let synced_a = match sync_once(&repo_a, None).unwrap() {
        SyncOutcome::FastForwarded(s) => s,
        other => panic!("expected FastForwarded on A, got {other:?}"),
    };
    assert_eq!(merged, synced_a);

    // Verify all fields merged cleanly:
    let t1 = &merged.tasks[&id1];
    assert_eq!(t1.status.value, TaskStatus::InProgress);
    assert_eq!(t1.active_agent.value.as_ref().unwrap().name, "claude");
    assert_eq!(t1.priority.value, Some(Priority::Urgent));
    assert_eq!(t1.description.value, "Spec revised on B");
    // Losing description from A preserved as conflict note
    let t1_notes = &merged.notes[&id1];
    assert_eq!(t1_notes.len(), 1);
    assert!(t1_notes[0].body.contains("Spec revised on A"));

    // Verify display-ID collision resolved: A's earlier task keeps TUH-2, B's renumbered to TUH-3
    assert_eq!(merged.tasks[&id_a2].display_id.value, "TUH-2");
    assert_eq!(merged.tasks[&id_b2].display_id.value, "TUH-3");
    assert_eq!(merged.meta.next_seq, 4);

    // Subsequent syncs are no-ops
    assert_eq!(sync_once(&repo_a, None).unwrap(), SyncOutcome::UpToDate);
    assert_eq!(sync_once(&repo_b, None).unwrap(), SyncOutcome::UpToDate);
}

#[test]
fn private_ledger_bare_mirror_syncs_without_checkout() {
    let tmp = TempDir::new().unwrap();
    let remote_ledger = tmp.path().join("private-ledger.git");
    std::fs::create_dir_all(&remote_ledger).unwrap();
    run_git(&remote_ledger, &["init", "--bare", "--quiet"]);

    let mirrors_a = tmp.path().join("mirrors-a");
    let mirrors_b = tmp.path().join("mirrors-b");

    let mirror_a = ensure_ledger_mirror(&mirrors_a, remote_ledger.to_str().unwrap()).unwrap();
    let mirror_b = ensure_ledger_mirror(&mirrors_b, remote_ledger.to_str().unwrap()).unwrap();
    assert!(mirror_a.is_bare());

    let mut state = RepoState::new("PRV");
    let (seq, key) = state.meta.allocate_seq();
    let id = EntityId::from_parts(30_000, 99);
    state.tasks.insert(
        id,
        Task::new(
            id,
            seq,
            key,
            "Private task",
            TaskStatus::Ready,
            Hlc::new(30_000, 0, "a"),
        ),
    );
    mirror_a
        .write_state(&state, &[], "seed private ledger")
        .unwrap();
    assert_eq!(sync_once(&mirror_a, None).unwrap(), SyncOutcome::Pushed);

    let fetched = sync_once(&mirror_b, None).unwrap();
    assert_eq!(fetched, SyncOutcome::FastForwarded(state));
}

#[tokio::test]
async fn background_syncer_debounces_and_pushes() {
    let (_tmp, repo_a, repo_b, _origin) = setup_origin_and_clones();
    let syncer = BackgroundSyncer::spawn(Duration::from_millis(80));
    let mut rx = syncer.subscribe();

    let mut state = RepoState::new("TUH");
    let (seq, key) = state.meta.allocate_seq();
    let id = EntityId::from_parts(40_000, 1);
    state.tasks.insert(
        id,
        Task::new(
            id,
            seq,
            key,
            "Debounced write",
            TaskStatus::Inbox,
            Hlc::new(40_000, 0, "a"),
        ),
    );
    repo_a.write_state(&state, &[], "debounced write").unwrap();

    syncer.mark_dirty("repo-a", repo_a.clone());
    let ev = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .expect("timed out waiting for background sync")
        .expect("broadcast closed");
    assert_eq!(ev.repo_id, "repo-a");
    assert_eq!(ev.outcome.unwrap(), SyncOutcomeKind::Pushed);

    let pulled = syncer.force_sync("repo-b", repo_b).await.unwrap();
    assert_eq!(pulled, SyncOutcome::FastForwarded(state));
}

#[test]
fn linked_worktree_discovers_primary_repo_root() {
    let (tmp, repo_a, _repo_b, _origin) = setup_origin_and_clones();
    let wt_path = tmp.path().join("linked-wt");
    run_git(
        repo_a.path(),
        &[
            "worktree",
            "add",
            "-b",
            "feat-wt",
            wt_path.to_str().unwrap(),
        ],
    );

    let discovered_from_wt = GitRepo::discover(&wt_path).unwrap();
    assert_eq!(discovered_from_wt.path(), repo_a.path());
    assert!(!discovered_from_wt.is_bare());
}
