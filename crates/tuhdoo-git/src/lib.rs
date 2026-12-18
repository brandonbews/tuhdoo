//! Zero-worktree Git object plumbing for `refs/tuhdoo/data`, private-ledger
//! bare mirrors, and background push/fetch synchronization.

pub mod error;
pub mod import_v0;
pub mod mirror;
pub mod plumbing;
pub mod sync;

pub use error::GitError;
pub use import_v0::{V0ImportReport, import_v0_branch};
pub use mirror::{ensure_ledger_mirror, mirror_dir_for_remote};
pub use plumbing::{
    GitRepo, PushOutcome, REMOTE_TRACKING_REF, validate_git_arg, validate_remote_url,
};
pub use sync::{BackgroundSyncer, SyncEvent, SyncOutcome, SyncOutcomeKind, sync_once};
pub use tuhdoo_core::DATA_REF;
