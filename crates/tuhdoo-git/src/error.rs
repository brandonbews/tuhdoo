//! Error types for `tuhdoo-git`.

use thiserror::Error;
use tuhdoo_core::CodecError;

#[derive(Debug, Error)]
pub enum GitError {
    #[error("i/o error: {0}")]
    Io(#[from] std::io::Error),
    #[error("codec error: {0}")]
    Codec(#[from] CodecError),
    #[error("not a git repository: {0}")]
    NotAGitRepo(String),
    #[error("git command `{cmd}` failed (status {code:?}): {stderr}")]
    Command {
        cmd: String,
        code: Option<i32>,
        stderr: String,
    },
    #[error("malformed git output: {0}")]
    Parse(String),
    #[error("invalid git argument: {0}")]
    InvalidArgument(String),
    #[error("sync failed after {attempts} non-fast-forward retries")]
    SyncConflictRetriesExhausted { attempts: usize },
}
