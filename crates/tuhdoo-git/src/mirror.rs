//! Private-ledger bare mirror management (`repo -> ledger_remote` mappings).

use crate::error::GitError;
use crate::plumbing::GitRepo;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Ensure a lightweight bare Git mirror exists inside `mirrors_dir` for
/// `ledger_remote`, with `origin` configured to `ledger_remote`.
///
/// Zero source code is checked out; only `refs/tuhdoo/data` is ever fetched or
/// pushed through this bare mirror.
pub fn ensure_ledger_mirror(mirrors_dir: &Path, ledger_remote: &str) -> Result<GitRepo, GitError> {
    std::fs::create_dir_all(mirrors_dir)?;
    let mirror_path = mirror_dir_for_remote(mirrors_dir, ledger_remote);

    if !mirror_path.join("HEAD").exists() {
        let out = Command::new("git")
            .args(["init", "--bare", "--quiet"])
            .arg(&mirror_path)
            .output()?;
        if !out.status.success() {
            return Err(GitError::Command {
                cmd: "git init --bare".into(),
                code: out.status.code(),
                stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
            });
        }

        let add = Command::new("git")
            .arg("-C")
            .arg(&mirror_path)
            .args(["remote", "add", "origin", ledger_remote])
            .output()?;
        if !add.status.success() {
            return Err(GitError::Command {
                cmd: "git remote add origin".into(),
                code: add.status.code(),
                stderr: String::from_utf8_lossy(&add.stderr).into_owned(),
            });
        }
    } else {
        // Keep remote URL updated in case formatting changed slightly
        let _ = Command::new("git")
            .arg("-C")
            .arg(&mirror_path)
            .args(["remote", "set-url", "origin", ledger_remote])
            .output();
    }

    Ok(GitRepo::from_bare_path(mirror_path))
}

/// Deterministic, filesystem-safe directory path for a remote URL.
pub fn mirror_dir_for_remote(mirrors_dir: &Path, ledger_remote: &str) -> PathBuf {
    let tail = ledger_remote
        .trim_end_matches('/')
        .trim_end_matches(".git")
        .rsplit(['/', ':'])
        .next()
        .unwrap_or("ledger");
    let slug: String = tail
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(24)
        .collect();
    let hash = fnv1a_64(ledger_remote.as_bytes());
    mirrors_dir.join(format!("{slug}-{hash:016x}.git"))
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}
