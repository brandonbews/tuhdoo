//! Zero-worktree Git object plumbing for `refs/tuhdoo/data`.

use crate::error::GitError;
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::str::FromStr;
use tuhdoo_core::codec::{
    EPICS_DIR, META_PATH, NOTES_DIR, TASKS_DIR, decode_epic, decode_meta, decode_notes_jsonl,
    decode_task, encode_epic, encode_meta, encode_notes_jsonl, encode_task,
};
use tuhdoo_core::{DATA_REF, EntityId, Meta, RepoState};

/// Temporary local tracking ref used when fetching the remote hidden ref.
pub const REMOTE_TRACKING_REF: &str = "refs/tuhdoo/remote";

/// Result of pushing `refs/tuhdoo/data` to a remote.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PushOutcome {
    Pushed,
    RejectedNonFastForward,
}

/// Handle to a Git repository (working checkout or bare mirror) manipulated
/// strictly through Git object plumbing without ever touching a worktree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitRepo {
    path: PathBuf,
    is_bare: bool,
}

impl GitRepo {
    /// Discover the Git repository containing `path` (supports normal checkouts,
    /// linked worktrees — normalized back to the primary repository root via
    /// `--git-common-dir` — and bare repositories).
    pub fn discover(path: &Path) -> Result<Self, GitError> {
        let out = Command::new("git")
            .arg("-C")
            .arg(path)
            .args([
                "rev-parse",
                "--path-format=absolute",
                "--is-bare-repository",
                "--git-common-dir",
            ])
            .output()?;
        if !out.status.success() {
            return Err(GitError::NotAGitRepo(path.display().to_string()));
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        let mut lines = stdout.lines();
        let is_bare = lines.next().map(|l| l.trim() == "true").unwrap_or(false);
        let common_dir_raw = lines
            .next()
            .ok_or_else(|| GitError::Parse("missing --git-common-dir output".into()))?
            .trim();
        let common_dir = PathBuf::from(common_dir_raw);
        let common_canon = common_dir.canonicalize().unwrap_or(common_dir);

        if is_bare {
            return Ok(Self {
                path: common_canon,
                is_bare: true,
            });
        }

        // For both the main checkout and any linked worktree, `--git-common-dir`
        // points to `<primary-root>/.git`. Normalize to `<primary-root>` so
        // parallel worktree agents share one registered repo entry.
        if common_canon.file_name().and_then(|n| n.to_str()) == Some(".git")
            && let Some(primary_root) = common_canon.parent()
        {
            return Ok(Self {
                path: primary_root.to_path_buf(),
                is_bare: false,
            });
        }

        // Worktree attached to a bare repository -> operate directly on the bare common dir.
        Ok(Self {
            path: common_canon,
            is_bare: true,
        })
    }

    /// Construct a handle directly for a known bare repository directory.
    pub fn from_bare_path(path: PathBuf) -> Self {
        Self {
            path,
            is_bare: true,
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn is_bare(&self) -> bool {
        self.is_bare
    }

    fn git_cmd(&self) -> Command {
        let mut cmd = Command::new("git");
        cmd.arg("-C").arg(&self.path);
        cmd
    }

    /// Return the OID currently pointed to by `refname`, or `None` if absent.
    pub fn resolve_ref(&self, refname: &str) -> Result<Option<String>, GitError> {
        let out = self
            .git_cmd()
            .args(["rev-parse", "--verify", "--quiet", refname])
            .output()?;
        if out.status.success() {
            let oid = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if oid.is_empty() {
                Ok(None)
            } else {
                Ok(Some(oid))
            }
        } else {
            Ok(None)
        }
    }

    /// Update a ref atomically, optionally verifying `old_oid` (CAS).
    pub fn update_ref(
        &self,
        refname: &str,
        new_oid: &str,
        old_oid: Option<&str>,
    ) -> Result<(), GitError> {
        let mut cmd = self.git_cmd();
        cmd.args(["update-ref", refname, new_oid]);
        if let Some(old) = old_oid {
            cmd.arg(old);
        }
        run_checked(cmd, "update-ref")?;
        Ok(())
    }

    /// Return the default remote name (prefers `"origin"`, otherwise the first configured remote).
    pub fn default_remote(&self) -> Result<Option<String>, GitError> {
        let out = run_checked(
            {
                let mut c = self.git_cmd();
                c.arg("remote");
                c
            },
            "remote",
        )?;
        let remotes: Vec<String> = out
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(ToOwned::to_owned)
            .collect();
        if remotes.iter().any(|r| r == "origin") {
            Ok(Some("origin".to_string()))
        } else {
            Ok(remotes.into_iter().next())
        }
    }

    /// Return the configured fetch URL for `remote`, if present.
    pub fn remote_url(&self, remote: &str) -> Result<Option<String>, GitError> {
        let out = self
            .git_cmd()
            .args(["remote", "get-url", remote])
            .output()?;
        if out.status.success() {
            let url = String::from_utf8_lossy(&out.stdout).trim().to_string();
            Ok((!url.is_empty()).then_some(url))
        } else {
            Ok(None)
        }
    }

    /// Return `true` if `ancestor` is an ancestor of (or equal to) `descendant`.
    pub fn is_ancestor(&self, ancestor: &str, descendant: &str) -> Result<bool, GitError> {
        let status = self
            .git_cmd()
            .args(["merge-base", "--is-ancestor", ancestor, descendant])
            .status()?;
        match status.code() {
            Some(0) => Ok(true),
            Some(1) => Ok(false),
            code => Err(GitError::Command {
                cmd: "merge-base --is-ancestor".into(),
                code,
                stderr: String::new(),
            }),
        }
    }

    /// Return the common merge base commit OID between `a` and `b`, or `None` if unrelated histories.
    pub fn merge_base(&self, a: &str, b: &str) -> Result<Option<String>, GitError> {
        let out = self.git_cmd().args(["merge-base", a, b]).output()?;
        if out.status.success() {
            let oid = String::from_utf8_lossy(&out.stdout).trim().to_string();
            Ok((!oid.is_empty()).then_some(oid))
        } else if out.status.code() == Some(1) {
            Ok(None)
        } else {
            Err(GitError::Command {
                cmd: "merge-base".into(),
                code: out.status.code(),
                stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
            })
        }
    }

    /// Read the local `refs/tuhdoo/data` ref if it exists.
    pub fn read_local_state(&self) -> Result<Option<(String, RepoState)>, GitError> {
        match self.resolve_ref(DATA_REF)? {
            Some(oid) => {
                let state = self.read_state(&oid)?;
                Ok(Some((oid, state)))
            }
            None => Ok(None),
        }
    }

    /// Read all blob `(path, bytes)` entries under a Git commit/tree revision `rev`
    /// in a single batched `git cat-file --batch` pass (zero worktree access).
    pub fn read_tree_blobs(&self, rev: &str) -> Result<Vec<(String, Vec<u8>)>, GitError> {
        let ls_out = self.git_cmd().args(["ls-tree", "-r", "-z", rev]).output()?;
        if !ls_out.status.success() {
            return Err(GitError::Command {
                cmd: format!("ls-tree -r -z {rev}"),
                code: ls_out.status.code(),
                stderr: String::from_utf8_lossy(&ls_out.stderr).into_owned(),
            });
        }

        let mut entries: Vec<(String, String)> = Vec::new();
        for chunk in ls_out.stdout.split(|&b| b == 0) {
            if chunk.is_empty() {
                continue;
            }
            let Some(tab_pos) = chunk.iter().position(|&b| b == b'\t') else {
                continue;
            };
            let header = std::str::from_utf8(&chunk[..tab_pos])
                .map_err(|e| GitError::Parse(e.to_string()))?;
            let path = std::str::from_utf8(&chunk[tab_pos + 1..])
                .map_err(|e| GitError::Parse(e.to_string()))?;
            let mut parts = header.split_whitespace();
            let _mode = parts.next();
            let obj_type = parts.next().unwrap_or("");
            let oid = parts
                .next()
                .ok_or_else(|| GitError::Parse(format!("missing oid in ls-tree: {header}")))?;
            if obj_type == "blob" {
                entries.push((path.to_string(), oid.to_string()));
            }
        }

        self.read_blobs_batch(&entries)
    }

    /// Read a complete `RepoState` from any commit/tree revision `rev` in a single
    /// batched `git cat-file --batch` pass (zero worktree access).
    pub fn read_state(&self, rev: &str) -> Result<RepoState, GitError> {
        let blobs = self.read_tree_blobs(rev)?;

        let mut meta = Meta::new("TSK");
        let mut epics = BTreeMap::new();
        let mut tasks = BTreeMap::new();
        let mut notes = BTreeMap::new();

        for (path, bytes) in blobs {
            if path == META_PATH {
                meta = decode_meta(&bytes)?;
            } else if let Some(rest) = path.strip_prefix(&format!("{EPICS_DIR}/")) {
                if rest.ends_with(".json") {
                    let epic = decode_epic(&bytes)?;
                    epics.insert(epic.id, epic);
                }
            } else if let Some(rest) = path.strip_prefix(&format!("{TASKS_DIR}/")) {
                if rest.ends_with(".json") {
                    let task = decode_task(&bytes)?;
                    tasks.insert(task.id, task);
                }
            } else if let Some(rest) = path.strip_prefix(&format!("{NOTES_DIR}/"))
                && let Some(stem) = rest.strip_suffix(".jsonl")
                && let Ok(entity_id) = EntityId::from_str(stem)
            {
                let decoded = decode_notes_jsonl(&bytes)?;
                if !decoded.is_empty() {
                    notes.insert(entity_id, decoded);
                }
            }
        }

        Ok(RepoState {
            meta,
            epics,
            tasks,
            notes,
        })
    }

    /// Commit `state` to the object database with `parents` and atomically update `refs/tuhdoo/data`.
    pub fn write_state(
        &self,
        state: &RepoState,
        parents: &[&str],
        message: &str,
    ) -> Result<String, GitError> {
        let mut root_entries: Vec<TreeEntry> = Vec::new();

        // meta.json
        let meta_oid = self.hash_blob(&encode_meta(&state.meta)?)?;
        root_entries.push(TreeEntry::blob(META_PATH, meta_oid));

        // epics/
        if !state.epics.is_empty() {
            let mut epic_entries = Vec::with_capacity(state.epics.len());
            for (&id, epic) in &state.epics {
                let oid = self.hash_blob(&encode_epic(epic)?)?;
                epic_entries.push(TreeEntry::blob(format!("{id}.json"), oid));
            }
            let tree_oid = self.mktree(&epic_entries)?;
            root_entries.push(TreeEntry::tree(EPICS_DIR, tree_oid));
        }

        // tasks/
        if !state.tasks.is_empty() {
            let mut task_entries = Vec::with_capacity(state.tasks.len());
            for (&id, task) in &state.tasks {
                let oid = self.hash_blob(&encode_task(task)?)?;
                task_entries.push(TreeEntry::blob(format!("{id}.json"), oid));
            }
            let tree_oid = self.mktree(&task_entries)?;
            root_entries.push(TreeEntry::tree(TASKS_DIR, tree_oid));
        }

        // notes/
        if !state.notes.is_empty() {
            let mut note_entries = Vec::new();
            for (&entity_id, list) in &state.notes {
                if list.is_empty() {
                    continue;
                }
                let oid = self.hash_blob(&encode_notes_jsonl(list)?)?;
                note_entries.push(TreeEntry::blob(format!("{entity_id}.jsonl"), oid));
            }
            if !note_entries.is_empty() {
                let tree_oid = self.mktree(&note_entries)?;
                root_entries.push(TreeEntry::tree(NOTES_DIR, tree_oid));
            }
        }

        let root_tree_oid = self.mktree(&root_entries)?;
        let commit_oid = self.commit_tree(&root_tree_oid, parents, message)?;
        let expected_old = parents.first().copied();
        self.update_ref(DATA_REF, &commit_oid, expected_old)?;
        Ok(commit_oid)
    }

    /// Fetch `refs/tuhdoo/data` from `remote` into `refs/tuhdoo/remote`.
    /// Returns `Ok(None)` if the remote does not yet carry `refs/tuhdoo/data`.
    pub fn fetch_data_ref(&self, remote: &str) -> Result<Option<String>, GitError> {
        let refspec = format!("+{DATA_REF}:{REMOTE_TRACKING_REF}");
        let out = self
            .git_cmd()
            .args(["fetch", "--quiet", "--no-tags", remote, &refspec])
            .output()?;
        if out.status.success() {
            return self.resolve_ref(REMOTE_TRACKING_REF);
        }
        let stderr = String::from_utf8_lossy(&out.stderr);
        if stderr.contains("couldn't find remote ref")
            || stderr.contains("Couldn't find remote ref")
        {
            return Ok(None);
        }
        Err(GitError::Command {
            cmd: format!("fetch {remote} {refspec}"),
            code: out.status.code(),
            stderr: stderr.into_owned(),
        })
    }

    /// Push local `refs/tuhdoo/data` to `remote` (non-force).
    pub fn push_data_ref(&self, remote: &str) -> Result<PushOutcome, GitError> {
        let refspec = format!("{DATA_REF}:{DATA_REF}");
        let out = self
            .git_cmd()
            .args(["push", "--quiet", remote, &refspec])
            .output()?;
        if out.status.success() {
            return Ok(PushOutcome::Pushed);
        }
        let stderr = String::from_utf8_lossy(&out.stderr);
        if stderr.contains("non-fast-forward")
            || stderr.contains("fetch first")
            || stderr.contains("[rejected]")
        {
            return Ok(PushOutcome::RejectedNonFastForward);
        }
        Err(GitError::Command {
            cmd: format!("push {remote} {refspec}"),
            code: out.status.code(),
            stderr: stderr.into_owned(),
        })
    }

    fn read_blobs_batch(
        &self,
        entries: &[(String, String)],
    ) -> Result<Vec<(String, Vec<u8>)>, GitError> {
        if entries.is_empty() {
            return Ok(Vec::new());
        }
        let mut child = self
            .git_cmd()
            .args(["cat-file", "--batch"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;

        {
            let mut stdin = child
                .stdin
                .take()
                .ok_or_else(|| GitError::Parse("failed to open cat-file stdin".into()))?;
            for (_, oid) in entries {
                writeln!(stdin, "{oid}")?;
            }
        }

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| GitError::Parse("failed to open cat-file stdout".into()))?;
        let mut reader = BufReader::new(stdout);
        let mut results = Vec::with_capacity(entries.len());

        for (path, _) in entries {
            let mut header = String::new();
            let n = reader.read_line(&mut header)?;
            if n == 0 {
                return Err(GitError::Parse(
                    "unexpected EOF from cat-file --batch".into(),
                ));
            }
            let header = header.trim_end_matches(['\r', '\n']);
            if header.ends_with(" missing") {
                return Err(GitError::Parse(format!("missing git object: {header}")));
            }
            let mut parts = header.split_whitespace();
            let _oid = parts.next();
            let _ty = parts.next();
            let size: usize = parts
                .next()
                .ok_or_else(|| GitError::Parse(format!("missing size in cat-file: {header}")))?
                .parse()
                .map_err(|_| GitError::Parse(format!("invalid size in cat-file: {header}")))?;

            let mut buf = vec![0u8; size];
            reader.read_exact(&mut buf)?;
            // Consume trailing LF
            let mut lf = [0u8; 1];
            reader.read_exact(&mut lf)?;
            results.push((path.clone(), buf));
        }

        let status = child.wait()?;
        if !status.success() {
            return Err(GitError::Command {
                cmd: "cat-file --batch".into(),
                code: status.code(),
                stderr: String::new(),
            });
        }
        Ok(results)
    }

    fn hash_blob(&self, data: &[u8]) -> Result<String, GitError> {
        let mut child = self
            .git_cmd()
            .args(["hash-object", "-w", "--stdin"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;

        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(data)?;
        }
        let out = child.wait_with_output()?;
        if !out.status.success() {
            return Err(GitError::Command {
                cmd: "hash-object -w".into(),
                code: out.status.code(),
                stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
            });
        }
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    }

    fn mktree(&self, entries: &[TreeEntry]) -> Result<String, GitError> {
        let mut child = self
            .git_cmd()
            .arg("mktree")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;

        if let Some(mut stdin) = child.stdin.take() {
            for e in entries {
                writeln!(stdin, "{} {} {}\t{}", e.mode, e.kind, e.oid, e.name)?;
            }
        }
        let out = child.wait_with_output()?;
        if !out.status.success() {
            return Err(GitError::Command {
                cmd: "mktree".into(),
                code: out.status.code(),
                stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
            });
        }
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    }

    fn commit_tree(
        &self,
        tree_oid: &str,
        parents: &[&str],
        message: &str,
    ) -> Result<String, GitError> {
        let mut cmd = self.git_cmd();
        cmd.arg("commit-tree").arg(tree_oid);
        for parent in parents {
            cmd.arg("-p").arg(parent);
        }
        // Always supply deterministic fallback identity so commits succeed even on
        // machines or CI containers without global git user.name/user.email.
        cmd.env("GIT_AUTHOR_NAME", "tuhdoo")
            .env("GIT_AUTHOR_EMAIL", "tuhdoo@local")
            .env("GIT_COMMITTER_NAME", "tuhdoo")
            .env("GIT_COMMITTER_EMAIL", "tuhdoo@local")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd.spawn()?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(message.as_bytes())?;
            if !message.ends_with('\n') {
                stdin.write_all(b"\n")?;
            }
        }
        let out = child.wait_with_output()?;
        if !out.status.success() {
            return Err(GitError::Command {
                cmd: "commit-tree".into(),
                code: out.status.code(),
                stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
            });
        }
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    }
}

struct TreeEntry {
    mode: &'static str,
    kind: &'static str,
    oid: String,
    name: String,
}

impl TreeEntry {
    fn blob(name: impl Into<String>, oid: String) -> Self {
        Self {
            mode: "100644",
            kind: "blob",
            oid,
            name: name.into(),
        }
    }

    fn tree(name: impl Into<String>, oid: String) -> Self {
        Self {
            mode: "040000",
            kind: "tree",
            oid,
            name: name.into(),
        }
    }
}

fn run_checked(mut cmd: Command, name: &str) -> Result<String, GitError> {
    let out = cmd.output()?;
    if !out.status.success() {
        return Err(GitError::Command {
            cmd: name.into(),
            code: out.status.code(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}
