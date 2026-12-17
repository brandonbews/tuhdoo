//! Synchronous `sync_once` reconciliation and background debounced sync worker.

use crate::error::GitError;
use crate::plumbing::{GitRepo, PushOutcome};
use std::collections::HashMap;
use std::time::Duration;
use tokio::sync::{broadcast, mpsc, oneshot};
use tokio::time::Instant;
use tracing::{debug, warn};
use tuhdoo_core::{DATA_REF, RepoState, merge_states};

const MAX_PUSH_RETRIES: usize = 4;

/// Outcome of a single `sync_once` reconciliation pass.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncOutcome {
    NoRemote,
    UpToDate,
    Pushed,
    FastForwarded(RepoState),
    Merged(RepoState),
}

/// Perform a full fetch -> compare -> merge -> push reconciliation on `refs/tuhdoo/data`.
///
/// Safe to call repeatedly: handles unborn local ref, unborn remote ref,
/// fast-forward pulls, fast-forward pushes, and diverged 3-way HLC merges with
/// non-fast-forward retry.
pub fn sync_once(repo: &GitRepo, remote_override: Option<&str>) -> Result<SyncOutcome, GitError> {
    let remote = match remote_override {
        Some(r) => r.to_string(),
        None => match repo.default_remote()? {
            Some(r) => r,
            None => return Ok(SyncOutcome::NoRemote),
        },
    };

    for _attempt in 0..MAX_PUSH_RETRIES {
        let remote_oid = repo.fetch_data_ref(&remote)?;
        let local_oid = repo.resolve_ref(DATA_REF)?;

        match (local_oid, remote_oid) {
            (None, None) => return Ok(SyncOutcome::UpToDate),

            (None, Some(r_oid)) => {
                repo.update_ref(DATA_REF, &r_oid, None)?;
                let state = repo.read_state(&r_oid)?;
                return Ok(SyncOutcome::FastForwarded(state));
            }

            (Some(_l_oid), None) => match repo.push_data_ref(&remote)? {
                PushOutcome::Pushed => return Ok(SyncOutcome::Pushed),
                PushOutcome::RejectedNonFastForward => continue,
            },

            (Some(l_oid), Some(r_oid)) if l_oid == r_oid => {
                return Ok(SyncOutcome::UpToDate);
            }

            (Some(l_oid), Some(r_oid)) => {
                if repo.is_ancestor(&l_oid, &r_oid)? {
                    repo.update_ref(DATA_REF, &r_oid, Some(&l_oid))?;
                    let state = repo.read_state(&r_oid)?;
                    return Ok(SyncOutcome::FastForwarded(state));
                }

                if repo.is_ancestor(&r_oid, &l_oid)? {
                    match repo.push_data_ref(&remote)? {
                        PushOutcome::Pushed => return Ok(SyncOutcome::Pushed),
                        PushOutcome::RejectedNonFastForward => continue,
                    }
                }

                // Diverged histories -> deterministic 3-way HLC merge
                let base_oid = repo.merge_base(&l_oid, &r_oid)?;
                let base_state = match base_oid.as_deref() {
                    Some(b) => Some(repo.read_state(b)?),
                    None => None,
                };
                let local_state = repo.read_state(&l_oid)?;
                let remote_state = repo.read_state(&r_oid)?;

                let merged = merge_states(base_state.as_ref(), &local_state, &remote_state);
                repo.write_state(
                    &merged,
                    &[&l_oid, &r_oid],
                    "tuhdoo: merge remote refs/tuhdoo/data",
                )?;

                match repo.push_data_ref(&remote)? {
                    PushOutcome::Pushed => return Ok(SyncOutcome::Merged(merged)),
                    PushOutcome::RejectedNonFastForward => continue,
                }
            }
        }
    }

    Err(GitError::SyncConflictRetriesExhausted {
        attempts: MAX_PUSH_RETRIES,
    })
}

/// Notification broadcast when background sync finishes for a repo.
#[derive(Debug, Clone)]
pub struct SyncEvent {
    pub repo_id: String,
    pub outcome: Result<SyncOutcomeKind, String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncOutcomeKind {
    NoRemote,
    UpToDate,
    Pushed,
    FastForwarded,
    Merged,
}

impl SyncOutcome {
    pub fn kind(&self) -> SyncOutcomeKind {
        match self {
            Self::NoRemote => SyncOutcomeKind::NoRemote,
            Self::UpToDate => SyncOutcomeKind::UpToDate,
            Self::Pushed => SyncOutcomeKind::Pushed,
            Self::FastForwarded(_) => SyncOutcomeKind::FastForwarded,
            Self::Merged(_) => SyncOutcomeKind::Merged,
        }
    }
}

enum SyncCommand {
    MarkDirty {
        repo_id: String,
        git_repo: GitRepo,
    },
    ForceSync {
        repo_id: String,
        git_repo: GitRepo,
        reply: oneshot::Sender<Result<SyncOutcome, GitError>>,
    },
}

/// Background debounced push/fetch syncer shared across all repos in the daemon.
#[derive(Clone)]
pub struct BackgroundSyncer {
    tx: mpsc::UnboundedSender<SyncCommand>,
    events: broadcast::Sender<SyncEvent>,
}

impl BackgroundSyncer {
    pub fn spawn(debounce: Duration) -> Self {
        let (tx, rx) = mpsc::unbounded_channel();
        let (events, _) = broadcast::channel(128);
        let events_clone = events.clone();

        tokio::spawn(run_sync_loop(rx, events_clone, debounce));
        Self { tx, events }
    }

    /// Subscribe to background sync completion notifications.
    pub fn subscribe(&self) -> broadcast::Receiver<SyncEvent> {
        self.events.subscribe()
    }

    /// Mark a repository dirty; coalesced writes are pushed after `debounce`.
    pub fn mark_dirty(&self, repo_id: impl Into<String>, git_repo: GitRepo) {
        let _ = self.tx.send(SyncCommand::MarkDirty {
            repo_id: repo_id.into(),
            git_repo,
        });
    }

    /// Force an immediate synchronization and await its outcome.
    pub async fn force_sync(
        &self,
        repo_id: impl Into<String>,
        git_repo: GitRepo,
    ) -> Result<SyncOutcome, GitError> {
        let (reply_tx, reply_rx) = oneshot::channel();
        self.tx
            .send(SyncCommand::ForceSync {
                repo_id: repo_id.into(),
                git_repo,
                reply: reply_tx,
            })
            .map_err(|_| GitError::Parse("background syncer stopped".into()))?;
        reply_rx
            .await
            .map_err(|_| GitError::Parse("syncer dropped reply".into()))?
    }
}

struct PendingRepo {
    git_repo: GitRepo,
    due_at: Instant,
    backoff_secs: u64,
}

async fn run_sync_loop(
    mut rx: mpsc::UnboundedReceiver<SyncCommand>,
    events: broadcast::Sender<SyncEvent>,
    debounce: Duration,
) {
    let mut pending: HashMap<String, PendingRepo> = HashMap::new();
    let mut ticker = tokio::time::interval(Duration::from_millis(250));

    loop {
        tokio::select! {
            cmd = rx.recv() => {
                let Some(cmd) = cmd else { break; };
                match cmd {
                    SyncCommand::MarkDirty { repo_id, git_repo } => {
                        let due_at = Instant::now() + debounce;
                        pending.insert(repo_id, PendingRepo { git_repo, due_at, backoff_secs: 2 });
                    }
                    SyncCommand::ForceSync { repo_id, git_repo, reply } => {
                        pending.remove(&repo_id);
                        let res = tokio::task::spawn_blocking(move || sync_once(&git_repo, None))
                            .await
                            .unwrap_or_else(|e| Err(GitError::Parse(e.to_string())));
                        let kind = res.as_ref().map(SyncOutcome::kind).map_err(|e| e.to_string());
                        let _ = events.send(SyncEvent { repo_id, outcome: kind });
                        let _ = reply.send(res);
                    }
                }
            }
            _ = ticker.tick() => {
                let now = Instant::now();
                let due_keys: Vec<String> = pending
                    .iter()
                    .filter(|(_, p)| p.due_at <= now)
                    .map(|(k, _)| k.clone())
                    .collect();

                for repo_id in due_keys {
                    let Some(entry) = pending.remove(&repo_id) else { continue; };
                    let repo_for_task = entry.git_repo.clone();
                    let res = tokio::task::spawn_blocking(move || sync_once(&repo_for_task, None))
                        .await
                        .unwrap_or_else(|e| Err(GitError::Parse(e.to_string())));
                    match res {
                        Ok(outcome) => {
                            debug!(repo_id, kind = ?outcome.kind(), "background sync completed");
                            let _ = events.send(SyncEvent {
                                repo_id,
                                outcome: Ok(outcome.kind()),
                            });
                        }
                        Err(err) => {
                            let next_backoff = (entry.backoff_secs * 2).min(60);
                            warn!(repo_id, %err, next_backoff, "background sync failed; scheduling retry");
                            let _ = events.send(SyncEvent {
                                repo_id: repo_id.clone(),
                                outcome: Err(err.to_string()),
                            });
                            pending.insert(repo_id, PendingRepo {
                                git_repo: entry.git_repo,
                                due_at: Instant::now() + Duration::from_secs(entry.backoff_secs),
                                backoff_secs: next_backoff,
                            });
                        }
                    }
                }
            }
        }
    }
}
