//! Synchronous `sync_once` reconciliation and background debounced sync worker.

use crate::error::GitError;
use crate::plumbing::{GitRepo, PushOutcome, validate_remote_url};
use std::collections::{HashMap, VecDeque};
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
    validate_remote_url(&remote)?;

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
    Cancel {
        repo_id: String,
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

    /// Cancel any pending debounced sync, backoff retry, or queued forced sync
    /// for `repo_id`, and suppress retries/events from an older in-flight run.
    pub fn cancel(&self, repo_id: &str) {
        let _ = self.tx.send(SyncCommand::Cancel {
            repo_id: repo_id.to_string(),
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

struct PendingDirty {
    git_repo: GitRepo,
    due_at: Instant,
    backoff_secs: u64,
}

struct QueuedForce {
    git_repo: GitRepo,
    reply: oneshot::Sender<Result<SyncOutcome, GitError>>,
}

#[derive(Default)]
struct RepoSyncState {
    generation: u64,
    in_flight: bool,
    pending_dirty: Option<PendingDirty>,
    queued_forces: VecDeque<QueuedForce>,
}

enum RunKind {
    Background {
        backoff_secs: u64,
    },
    Forced {
        reply: oneshot::Sender<Result<SyncOutcome, GitError>>,
    },
}

struct SyncCompletion {
    repo_id: String,
    generation: u64,
    git_repo: GitRepo,
    kind: RunKind,
    result: Result<SyncOutcome, GitError>,
}

fn spawn_repo_sync(
    repo_id: String,
    generation: u64,
    git_repo: GitRepo,
    kind: RunKind,
    done_tx: mpsc::UnboundedSender<SyncCompletion>,
) {
    tokio::spawn(async move {
        let repo_for_task = git_repo.clone();
        let result = tokio::task::spawn_blocking(move || sync_once(&repo_for_task, None))
            .await
            .unwrap_or_else(|e| Err(GitError::Parse(e.to_string())));
        let _ = done_tx.send(SyncCompletion {
            repo_id,
            generation,
            git_repo,
            kind,
            result,
        });
    });
}

fn next_due_instant(repos: &HashMap<String, RepoSyncState>) -> Option<Instant> {
    repos
        .values()
        .filter(|state| !state.in_flight)
        .filter_map(|state| state.pending_dirty.as_ref().map(|p| p.due_at))
        .min()
}

async fn run_sync_loop(
    mut rx: mpsc::UnboundedReceiver<SyncCommand>,
    events: broadcast::Sender<SyncEvent>,
    debounce: Duration,
) {
    let mut repos: HashMap<String, RepoSyncState> = HashMap::new();
    let (done_tx, mut done_rx) = mpsc::unbounded_channel::<SyncCompletion>();

    loop {
        let next_due = next_due_instant(&repos);
        tokio::select! {
            biased;
            cmd = rx.recv() => {
                let Some(cmd) = cmd else { break; };
                match cmd {
                    SyncCommand::MarkDirty { repo_id, git_repo } => {
                        let state = repos.entry(repo_id).or_default();
                        state.pending_dirty = Some(PendingDirty {
                            git_repo,
                            due_at: Instant::now() + debounce,
                            backoff_secs: 2,
                        });
                    }
                    SyncCommand::ForceSync { repo_id, git_repo, reply } => {
                        let state = repos.entry(repo_id.clone()).or_default();
                        state.pending_dirty = None;
                        if !state.in_flight {
                            state.in_flight = true;
                            spawn_repo_sync(
                                repo_id,
                                state.generation,
                                git_repo,
                                RunKind::Forced { reply },
                                done_tx.clone(),
                            );
                        } else {
                            state.queued_forces.push_back(QueuedForce { git_repo, reply });
                        }
                    }
                    SyncCommand::Cancel { repo_id } => {
                        if let Some(state) = repos.get_mut(&repo_id) {
                            state.generation = state.generation.wrapping_add(1);
                            state.pending_dirty = None;
                            while let Some(queued) = state.queued_forces.pop_front() {
                                let _ = queued
                                    .reply
                                    .send(Err(GitError::Parse("sync cancelled".into())));
                            }
                            if !state.in_flight {
                                repos.remove(&repo_id);
                            }
                        }
                    }
                }
            }
            Some(done) = done_rx.recv() => {
                let Some(state) = repos.get_mut(&done.repo_id) else {
                    continue;
                };
                state.in_flight = false;
                let stale = state.generation != done.generation;

                match done.kind {
                    RunKind::Forced { reply } => {
                        if !stale {
                            let kind = done
                                .result
                                .as_ref()
                                .map(SyncOutcome::kind)
                                .map_err(|e| e.to_string());
                            let _ = events.send(SyncEvent {
                                repo_id: done.repo_id.clone(),
                                outcome: kind,
                            });
                        }
                        let _ = reply.send(done.result);
                    }
                    RunKind::Background { backoff_secs } => {
                        if !stale {
                            match done.result {
                                Ok(outcome) => {
                                    debug!(
                                        repo_id = %done.repo_id,
                                        kind = ?outcome.kind(),
                                        "background sync completed"
                                    );
                                    let _ = events.send(SyncEvent {
                                        repo_id: done.repo_id.clone(),
                                        outcome: Ok(outcome.kind()),
                                    });
                                }
                                Err(err) => {
                                    let next_backoff = (backoff_secs * 2).min(60);
                                    warn!(
                                        repo_id = %done.repo_id,
                                        %err,
                                        next_backoff,
                                        "background sync failed; scheduling retry"
                                    );
                                    let _ = events.send(SyncEvent {
                                        repo_id: done.repo_id.clone(),
                                        outcome: Err(err.to_string()),
                                    });
                                    if state.pending_dirty.is_none()
                                        && state.queued_forces.is_empty()
                                    {
                                        state.pending_dirty = Some(PendingDirty {
                                            git_repo: done.git_repo,
                                            due_at: Instant::now()
                                                + Duration::from_secs(backoff_secs),
                                            backoff_secs: next_backoff,
                                        });
                                    }
                                }
                            }
                        }
                    }
                }

                if let Some(next_force) = state.queued_forces.pop_front() {
                    state.in_flight = true;
                    spawn_repo_sync(
                        done.repo_id,
                        state.generation,
                        next_force.git_repo,
                        RunKind::Forced {
                            reply: next_force.reply,
                        },
                        done_tx.clone(),
                    );
                } else if state.pending_dirty.is_none() {
                    repos.remove(&done.repo_id);
                }
            }
            _ = async {
                match next_due {
                    Some(deadline) => tokio::time::sleep_until(deadline).await,
                    None => std::future::pending::<()>().await,
                }
            } => {
                let now = Instant::now();
                for (repo_id, state) in &mut repos {
                    if state.in_flight {
                        continue;
                    }
                    if state
                        .pending_dirty
                        .as_ref()
                        .is_some_and(|p| p.due_at <= now)
                        && let Some(entry) = state.pending_dirty.take()
                    {
                        state.in_flight = true;
                        spawn_repo_sync(
                            repo_id.clone(),
                            state.generation,
                            entry.git_repo,
                            RunKind::Background {
                                backoff_secs: entry.backoff_secs,
                            },
                            done_tx.clone(),
                        );
                    }
                }
            }
        }
    }
}
