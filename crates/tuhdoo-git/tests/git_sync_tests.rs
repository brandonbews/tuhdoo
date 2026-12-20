use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;
use tempfile::TempDir;
use tuhdoo_core::{ActiveAgent, EntityId, Epic, Hlc, Note, Priority, RepoState, Task, TaskStatus};
use tuhdoo_git::{
    BackgroundSyncer, DATA_REF, GitError, GitRepo, PushOutcome, SyncOutcome, SyncOutcomeKind,
    ensure_ledger_mirror, import_v0_branch, mirror_dir_for_remote, sync_once, validate_git_arg,
    validate_remote_url,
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

fn run_git(dir: &Path, args: &[&str]) -> String {
    let out = git_cmd()
        .arg("-C")
        .arg(dir)
        .args(args)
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
    run_git(&origin, &["config", "core.hooksPath", "hooks"]);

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
    let out = git_cmd()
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
    let (epic_seq, epic_key) = state.meta.allocate_epic_seq();
    let epic = Epic::new(
        EntityId::from_parts(1_700_000_000_000, 1),
        epic_seq,
        epic_key,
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

#[test]
fn read_tree_blobs_handles_over_2000_objects_without_pipe_deadlock() {
    let tmp = TempDir::new().unwrap();
    let bare = tmp.path().join("many.git");
    std::fs::create_dir_all(&bare).unwrap();
    run_git(&bare, &["init", "--bare", "--quiet"]);

    // Populate 2,500 distinct blobs (~250 KB stdout, >100 KB stdin OIDs) via fast-import
    // so both stdin and stdout Unix pipe buffers (~64 KB) are exceeded simultaneously.
    let count = 2_500usize;
    let mut fast_import = git_cmd()
        .arg("-C")
        .arg(&bare)
        .args(["fast-import", "--quiet"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn git fast-import");

    {
        let mut stdin = fast_import.stdin.take().unwrap();
        writeln!(stdin, "commit refs/heads/bulk").unwrap();
        writeln!(stdin, "committer tester <tester@local> 1700000000 +0000").unwrap();
        writeln!(stdin, "data 10\nbulk seed\n").unwrap();
        for i in 0..count {
            let body = format!(
                "{{\"id\":{i:04},\"payload\":\"blob-content-padding-for-pipe-pressure-{i:04}\"}}\n"
            );
            writeln!(stdin, "M 100644 inline items/item-{i:04}.json").unwrap();
            writeln!(stdin, "data {}", body.len()).unwrap();
            stdin.write_all(body.as_bytes()).unwrap();
            writeln!(stdin).unwrap();
        }
        writeln!(stdin, "done").unwrap();
    }
    let out = fast_import.wait_with_output().unwrap();
    assert!(
        out.status.success(),
        "fast-import failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );

    let repo = GitRepo::from_bare_path(bare);
    let blobs = repo.read_tree_blobs("refs/heads/bulk").unwrap();
    assert_eq!(blobs.len(), count);
    assert_eq!(blobs[0].0, "items/item-0000.json");
    assert_eq!(
        String::from_utf8(blobs[0].1.clone()).unwrap(),
        "{\"id\":0000,\"payload\":\"blob-content-padding-for-pipe-pressure-0000\"}\n"
    );
    assert_eq!(blobs[count - 1].0, "items/item-2499.json");
    assert_eq!(
        String::from_utf8(blobs[count - 1].1.clone()).unwrap(),
        "{\"id\":2499,\"payload\":\"blob-content-padding-for-pipe-pressure-2499\"}\n"
    );
}

#[test]
fn unborn_ref_second_write_fails_cas_cleanly() {
    let (_tmp, repo_a, _repo_b, _origin) = setup_origin_and_clones();

    let state1 = RepoState::new("ONE");
    let state2 = RepoState::new("TWO");

    let first_oid = repo_a
        .write_state(&state1, &[], "first unborn write")
        .unwrap();

    // A concurrent writer that also observed an unborn ref (parents = &[]) must fail CAS
    // instead of silently overwriting `first_oid`.
    let err = repo_a
        .write_state(&state2, &[], "racing unborn write")
        .unwrap_err();
    assert!(
        matches!(err, GitError::Command { ref cmd, .. } if cmd == "update-ref"),
        "expected update-ref CAS failure, got: {err:?}"
    );

    // Direct `update_ref(..., None)` must likewise reject overwriting an existing ref.
    let err2 = repo_a.update_ref(DATA_REF, &first_oid, None).unwrap_err();
    assert!(matches!(err2, GitError::Command { ref cmd, .. } if cmd == "update-ref"));

    let (current_oid, current_state) = repo_a.read_local_state().unwrap().expect("ref exists");
    assert_eq!(current_oid, first_oid);
    assert_eq!(current_state.meta.prefix, "ONE");
}

#[test]
fn git_arg_and_remote_url_validation_blocks_injection() {
    for bad in [
        "",
        "   ",
        "-u",
        "--upload-pack=touch /tmp/pwn",
        "origin\n--upload-pack=evil",
        "origin\rbad",
        "origin\0bad",
    ] {
        assert!(
            matches!(
                validate_git_arg(bad, "test"),
                Err(GitError::InvalidArgument(_))
            ),
            "validate_git_arg should reject {bad:?}"
        );
        assert!(
            matches!(validate_remote_url(bad), Err(GitError::InvalidArgument(_))),
            "validate_remote_url should reject {bad:?}"
        );
    }

    for bad_remote in [
        "ext::sh -c touch /tmp/pwn",
        "EXT::sh -c id",
        "  ext::sh -c id",
        "fd::3/repo",
        "FD::0/repo",
    ] {
        assert!(
            matches!(
                validate_remote_url(bad_remote),
                Err(GitError::InvalidArgument(_))
            ),
            "validate_remote_url should reject {bad_remote:?}"
        );
    }

    for good_remote in [
        "origin",
        "https://github.com/org/repo.git",
        "git@github.com:org/repo.git",
        "ssh://[2001:db8::1]/org/repo.git",
        "file:///tmp/my repo/ledger.git",
        "/tmp/ledger.git",
    ] {
        validate_remote_url(good_remote)
            .unwrap_or_else(|e| panic!("expected {good_remote:?} to be valid, got {e:?}"));
    }

    let (tmp, repo_a, _repo_b, _origin) = setup_origin_and_clones();
    assert!(matches!(
        repo_a.fetch_data_ref("--upload-pack=sh"),
        Err(GitError::InvalidArgument(_))
    ));
    assert!(matches!(
        repo_a.fetch_data_ref("ext::sh -c exit 1"),
        Err(GitError::InvalidArgument(_))
    ));
    assert!(matches!(
        repo_a.push_data_ref("--receive-pack=sh"),
        Err(GitError::InvalidArgument(_))
    ));
    assert!(matches!(
        repo_a.read_tree_blobs("--full-tree"),
        Err(GitError::InvalidArgument(_))
    ));
    assert!(matches!(
        import_v0_branch(&repo_a, "--all", "TUH"),
        Err(GitError::InvalidArgument(_))
    ));
    assert!(matches!(
        sync_once(&repo_a, Some("--upload-pack=sh")),
        Err(GitError::InvalidArgument(_))
    ));
    assert!(matches!(
        ensure_ledger_mirror(&tmp.path().join("mirrors"), "--template=/tmp/evil"),
        Err(GitError::InvalidArgument(_))
    ));
    assert!(matches!(
        ensure_ledger_mirror(&tmp.path().join("mirrors"), "ext::sh -c id"),
        Err(GitError::InvalidArgument(_))
    ));

    // Leading '-' in remote repo name must be stripped from mirror directory slug.
    let mirror_path = mirror_dir_for_remote(tmp.path(), "https://example.com/org/--evil.git");
    let file_name = mirror_path.file_name().unwrap().to_str().unwrap();
    assert!(
        !file_name.starts_with('-'),
        "mirror dir name must not start with '-': {file_name}"
    );
    assert!(file_name.starts_with("evil-"), "got {file_name}");

    let all_dashes = mirror_dir_for_remote(tmp.path(), "https://example.com/org/---.git");
    let dash_name = all_dashes.file_name().unwrap().to_str().unwrap();
    assert!(dash_name.starts_with("ledger-"), "got {dash_name}");
}

#[test]
fn ensure_ledger_mirror_recovers_missing_origin_and_updates_stale_url() {
    let tmp = TempDir::new().unwrap();
    let remote_ledger = tmp.path().join("private-ledger.git");
    std::fs::create_dir_all(&remote_ledger).unwrap();
    run_git(&remote_ledger, &["init", "--bare", "--quiet"]);
    let remote_str = remote_ledger.to_str().unwrap();

    let mirrors = tmp.path().join("mirrors");
    let mirror = ensure_ledger_mirror(&mirrors, remote_str).unwrap();
    assert_eq!(
        mirror.remote_url("origin").unwrap().as_deref(),
        Some(remote_str)
    );

    // Simulate a bare mirror whose `origin` remote was removed or never added.
    run_git(mirror.path(), &["remote", "remove", "origin"]);
    assert_eq!(mirror.remote_url("origin").unwrap(), None);

    let recovered = ensure_ledger_mirror(&mirrors, remote_str).unwrap();
    assert_eq!(
        recovered.remote_url("origin").unwrap().as_deref(),
        Some(remote_str)
    );

    // Simulate a stale `origin` URL and verify it gets updated.
    run_git(
        mirror.path(),
        &["remote", "set-url", "origin", "/nonexistent/stale.git"],
    );
    let updated = ensure_ledger_mirror(&mirrors, remote_str).unwrap();
    assert_eq!(
        updated.remote_url("origin").unwrap().as_deref(),
        Some(remote_str)
    );

    // Corrupt config must propagate an error instead of silently ignoring it.
    std::fs::write(mirror.path().join("config"), "[broken\n").unwrap();
    let err = ensure_ledger_mirror(&mirrors, remote_str).unwrap_err();
    assert!(
        matches!(err, GitError::Command { .. }),
        "expected git command error on corrupt mirror config, got: {err:?}"
    );
}

#[cfg(unix)]
#[test]
fn push_data_ref_does_not_misclassify_hook_rejection_as_non_fast_forward() {
    use std::os::unix::fs::PermissionsExt;

    let (_tmp, repo_a, repo_b, origin) = setup_origin_and_clones();

    // Install a pre-receive hook whose stderr explicitly contains `[rejected]`
    // so a regression re-matching generic `[rejected]` fails this test.
    let hook_path = origin.join("hooks").join("pre-receive");
    std::fs::write(
        &hook_path,
        "#!/bin/sh\necho '[rejected] policy hook declined' >&2\nexit 1\n",
    )
    .unwrap();
    let mut perms = std::fs::metadata(&hook_path).unwrap().permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&hook_path, perms).unwrap();

    let state = RepoState::new("TUH");
    repo_a.write_state(&state, &[], "hook test").unwrap();

    let err = repo_a.push_data_ref("origin").unwrap_err();
    assert!(
        matches!(
            err,
            GitError::Command { ref stderr, .. }
                if stderr.contains("[rejected]") && stderr.contains("policy hook declined")
        ),
        "expected policy rejection containing `[rejected]` to return GitError::Command, got: {err:?}"
    );

    // Remove the hook and verify real non-fast-forward still returns RejectedNonFastForward.
    std::fs::remove_file(&hook_path).unwrap();
    assert_eq!(repo_a.push_data_ref("origin").unwrap(), PushOutcome::Pushed);

    let diverged = RepoState::new("DIV");
    repo_b.write_state(&diverged, &[], "diverged root").unwrap();
    assert_eq!(
        repo_b.push_data_ref("origin").unwrap(),
        PushOutcome::RejectedNonFastForward
    );
}

#[tokio::test]
async fn background_syncer_cancel_drops_pending_push() {
    let (_tmp, repo_a, _repo_b, origin) = setup_origin_and_clones();
    let syncer = BackgroundSyncer::spawn(Duration::from_millis(200));
    let mut rx = syncer.subscribe();

    let state = RepoState::new("TUH");
    repo_a.write_state(&state, &[], "cancelled write").unwrap();

    syncer.mark_dirty("repo-a", repo_a.clone());
    syncer.cancel("repo-a");

    // Wait past the debounce window and verify no sync ran or pushed to origin.
    tokio::time::sleep(Duration::from_millis(350)).await;
    assert!(
        rx.try_recv().is_err(),
        "cancelled repo must not emit a sync event"
    );
    let origin_repo = GitRepo::from_bare_path(origin);
    assert_eq!(origin_repo.resolve_ref(DATA_REF).unwrap(), None);
}

#[cfg(unix)]
#[tokio::test]
async fn background_syncer_runs_different_repos_concurrently_without_hol_blocking() {
    use std::os::unix::fs::PermissionsExt;

    let (tmp1, repo_1, _repo_1b, origin_1) = setup_origin_and_clones();
    let (_tmp2, repo_2, _repo_2b, _origin_2) = setup_origin_and_clones();

    let started = tmp1.path().join("hook-started");
    let release = tmp1.path().join("hook-release");
    let hook_path = origin_1.join("hooks").join("pre-receive");
    let hook_script = format!(
        "#!/bin/sh\ntouch \"{}\"\ni=0\nwhile [ ! -f \"{}\" ] && [ $i -lt 200 ]; do\n  sleep 0.05\n  i=$((i + 1))\ndone\nexit 0\n",
        started.display(),
        release.display()
    );
    std::fs::write(&hook_path, hook_script).unwrap();
    let mut perms = std::fs::metadata(&hook_path).unwrap().permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&hook_path, perms).unwrap();

    repo_1
        .write_state(&RepoState::new("ONE"), &[], "slow repo write")
        .unwrap();
    repo_2
        .write_state(&RepoState::new("TWO"), &[], "fast repo write")
        .unwrap();

    let syncer = BackgroundSyncer::spawn(Duration::from_millis(50));
    let syncer_1 = syncer.clone();
    let slow_task = tokio::spawn(async move { syncer_1.force_sync("repo-1", repo_1).await });

    // Wait until repo-1 is actively blocked inside its remote pre-receive hook.
    let mut waited = 0;
    while !started.exists() && waited < 100 {
        tokio::time::sleep(Duration::from_millis(25)).await;
        waited += 1;
    }
    assert!(
        started.exists(),
        "repo-1 sync did not enter pre-receive hook in time"
    );

    // While repo-1 is blocked, repo-2 must sync immediately without waiting for repo-1.
    let fast_res =
        tokio::time::timeout(Duration::from_secs(3), syncer.force_sync("repo-2", repo_2))
            .await
            .expect("repo-2 was head-of-line blocked by repo-1")
            .unwrap();
    assert_eq!(fast_res, SyncOutcome::Pushed);
    assert!(
        !slow_task.is_finished(),
        "repo-1 should still be blocked in pre-receive hook"
    );

    // Release repo-1 and confirm it also completes cleanly.
    std::fs::write(&release, b"go").unwrap();
    let slow_res = tokio::time::timeout(Duration::from_secs(5), slow_task)
        .await
        .expect("timed out waiting for repo-1")
        .expect("repo-1 task panicked")
        .unwrap();
    assert_eq!(slow_res, SyncOutcome::Pushed);
}

#[cfg(unix)]
#[tokio::test]
async fn background_syncer_serializes_same_repo_and_cancel_suppresses_inflight_stale_event() {
    use std::os::unix::fs::PermissionsExt;

    let (tmp, repo_a, _repo_b, origin) = setup_origin_and_clones();
    let started = tmp.path().join("hook-started");
    let release = tmp.path().join("hook-release");
    let hook_path = origin.join("hooks").join("pre-receive");
    let hook_script = format!(
        "#!/bin/sh\ntouch \"{}\"\ni=0\nwhile [ ! -f \"{}\" ] && [ $i -lt 200 ]; do\n  sleep 0.05\n  i=$((i + 1))\ndone\nexit 0\n",
        started.display(),
        release.display()
    );
    std::fs::write(&hook_path, hook_script).unwrap();
    let mut perms = std::fs::metadata(&hook_path).unwrap().permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&hook_path, perms).unwrap();

    repo_a
        .write_state(&RepoState::new("SER"), &[], "first push")
        .unwrap();

    let syncer = BackgroundSyncer::spawn(Duration::from_millis(20));
    let mut rx = syncer.subscribe();

    // Start a debounced background sync and wait until it is actively in-flight in the hook.
    syncer.mark_dirty("repo-a", repo_a.clone());
    let mut waited = 0;
    while !started.exists() && waited < 100 {
        tokio::time::sleep(Duration::from_millis(25)).await;
        waited += 1;
    }
    assert!(started.exists(), "background sync did not start in time");

    // Queue a forced sync for the SAME repo while the first sync is in-flight.
    let syncer_clone = syncer.clone();
    let repo_clone = repo_a.clone();
    let queued_force =
        tokio::spawn(async move { syncer_clone.force_sync("repo-a", repo_clone).await });

    // Give the event loop a moment to process ForceSync and confirm it is serialized (waiting).
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert!(
        !queued_force.is_finished(),
        "second sync for the same repo_id must wait until the in-flight sync completes"
    );

    // Cancel repo-a while the first sync is in-flight:
    // - the queued forced sync must fail promptly with cancellation
    // - when the in-flight sync finishes after release, its stale SyncEvent must be suppressed
    syncer.cancel("repo-a");
    let queued_err = tokio::time::timeout(Duration::from_secs(2), queued_force)
        .await
        .expect("cancelled queued force_sync should not hang")
        .expect("queued force_sync task panicked")
        .unwrap_err();
    assert!(
        matches!(queued_err, GitError::Parse(ref m) if m.contains("cancelled")),
        "expected cancellation error, got: {queued_err:?}"
    );

    std::fs::write(&release, b"go").unwrap();
    // Wait deterministically for the released push to complete and be processed by
    // run_sync_loop: a subsequent force_sync on `repo-a` can only finish after the
    // stale in-flight run has completed, and the only SyncEvent observed must be the
    // follow-up `UpToDate` (never `Pushed` from the cancelled run).
    let follow_up = tokio::time::timeout(
        Duration::from_secs(5),
        syncer.force_sync("repo-a", repo_a.clone()),
    )
    .await
    .expect("follow-up force_sync timed out")
    .unwrap();
    assert_eq!(follow_up, SyncOutcome::UpToDate);

    let ev = tokio::time::timeout(Duration::from_secs(1), rx.recv())
        .await
        .expect("expected SyncEvent for follow-up force_sync")
        .expect("broadcast closed");
    assert_eq!(ev.repo_id, "repo-a");
    assert_eq!(ev.outcome.unwrap(), SyncOutcomeKind::UpToDate);
    assert!(
        rx.try_recv().is_err(),
        "stale in-flight background sync after cancel must not emit SyncEvent"
    );
}
