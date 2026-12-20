//! High-level daemon `Store` combining config, hidden-ref Git storage,
//! disposable SQLite cache, atomic CAS updates, and SSE event broadcasting.

use crate::cache::{
    CacheDb, EpicDetail, EpicView, LabelView, SyncStatusView, TaskDetail, TaskFilter, TaskView,
};
use crate::config::{DaemonConfig, RepoEntry, StorePaths, is_remote_url};
use crate::error::StoreError;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::str::FromStr;
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;
use tokio::sync::broadcast;
use tuhdoo_core::{
    ActiveAgent, DATA_REF, EntityId, Epic, EpicStatus, HlcClock, Note, Priority, RepoState, Task,
    TaskStatus, is_valid_hex_color, merge_states, normalize_label, normalize_labels, system_now_ms,
};
use tuhdoo_git::{
    BackgroundSyncer, GitRepo, SyncOutcome, SyncOutcomeKind, V0ImportReport, ensure_ledger_mirror,
    import_v0_branch, sync_once, validate_remote_url,
};

/// Trim and validate an optional CSS hex color (`#RGB` or `#RRGGBB`), treating `None` or blank as `None`.
pub fn normalize_optional_hex_color(color: Option<&str>) -> Result<Option<String>, StoreError> {
    match color.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(raw) if is_valid_hex_color(raw) => Ok(Some(raw.to_string())),
        Some(raw) => Err(StoreError::InvalidInput(format!(
            "invalid hex color: {raw} (expected #RGB or #RRGGBB)"
        ))),
    }
}

/// Live change event broadcast to SSE subscribers (Web UI tabs / Tailscale clients).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StoreEvent {
    RepoUpdated {
        repo_id: String,
    },
    TaskChanged {
        repo_id: String,
        task_id: String,
    },
    EpicChanged {
        repo_id: String,
        epic_id: String,
    },
    NoteAdded {
        repo_id: String,
        entity_id: String,
    },
    SyncUpdated {
        repo_id: String,
        ok: bool,
        detail: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RepoView {
    pub id: String,
    pub name: String,
    pub local_path: String,
    pub prefix: String,
    #[serde(default)]
    pub color: Option<String>,
    pub ledger_remote: Option<String>,
    pub labels: Vec<LabelView>,
    pub sync: SyncStatusView,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CreateTaskInput {
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub status: Option<TaskStatus>,
    pub priority: Option<Priority>,
    pub epic_id: Option<String>,
    pub blocked_reason: Option<String>,
    #[serde(default)]
    pub blocked_by: Vec<String>,
    #[serde(default)]
    pub labels: Vec<String>,
}

/// Optional field patch (`None` = unchanged, `Some(None)` = clear, `Some(Some(v))` = set).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpdateTaskInput {
    pub title: Option<String>,
    pub description: Option<String>,
    pub status: Option<TaskStatus>,
    pub priority: Option<Option<Priority>>,
    pub epic_id: Option<Option<String>>,
    pub blocked_reason: Option<Option<String>>,
    pub blocked_by: Option<Vec<String>>,
    pub labels: Option<Vec<String>>,
    pub active_agent: Option<Option<ActiveAgent>>,
    /// Atomic CAS precondition: fail with `StoreError::Conflict` if current status differs.
    pub expected_status: Option<TaskStatus>,
    /// Atomic CAS precondition: fail with `StoreError::Conflict` if current active agent name differs.
    pub expected_active_agent: Option<Option<String>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpsertEpicInput {
    pub id: Option<String>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub status: Option<EpicStatus>,
    pub priority: Option<Option<Priority>>,
    pub color: Option<Option<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RepoResolveMode {
    RegisteredOnly,
    LocalAutoAttach,
    AutoAttachAny,
}

struct LoadedRepo {
    git_repo: GitRepo,
    head_oid: Option<String>,
    state: RepoState,
}

struct StoreInner {
    paths: StorePaths,
    config: DaemonConfig,
    runtime_auth_token: Option<String>,
    cache: CacheDb,
    clock: HlcClock,
    loaded: HashMap<String, LoadedRepo>,
}

#[derive(Clone)]
pub struct Store {
    inner: Arc<Mutex<StoreInner>>,
    syncer: Option<BackgroundSyncer>,
    events: broadcast::Sender<StoreEvent>,
}

impl Store {
    /// Open the store without spawning a Tokio background sync task (handy for one-shot CLI / sync tests).
    pub fn open_offline(paths: StorePaths) -> Result<Self, StoreError> {
        let config = DaemonConfig::load_or_create(&paths.config_path)?;
        let cache = CacheDb::open(&paths.cache_db_path)?;
        let clock = HlcClock::new(config.node_id.clone());
        let (events, _) = broadcast::channel(256);

        let store = Self {
            inner: Arc::new(Mutex::new(StoreInner {
                paths,
                config,
                runtime_auth_token: None,
                cache,
                clock,
                loaded: HashMap::new(),
            })),
            syncer: None,
            events,
        };
        store.preload_registered_repos();
        Ok(store)
    }

    /// Open the store and start the debounced background Git push/fetch syncer.
    pub fn open_with_syncer(paths: StorePaths) -> Result<Self, StoreError> {
        let config = DaemonConfig::load_or_create(&paths.config_path)?;
        let debounce = Duration::from_millis(config.sync_debounce_ms);
        let cache = CacheDb::open(&paths.cache_db_path)?;
        let clock = HlcClock::new(config.node_id.clone());
        let (events, _) = broadcast::channel(256);
        let syncer = BackgroundSyncer::spawn(debounce);

        let store = Self {
            inner: Arc::new(Mutex::new(StoreInner {
                paths,
                config,
                runtime_auth_token: None,
                cache,
                clock,
                loaded: HashMap::new(),
            })),
            syncer: Some(syncer.clone()),
            events: events.clone(),
        };
        store.preload_registered_repos();

        // Bridge background sync notifications into cache refresh + SSE events.
        // Hold only a Weak reference to `StoreInner` so dropping all `Store` handles
        // tears down `BackgroundSyncer` and exits this task cleanly.
        let inner_weak: Weak<Mutex<StoreInner>> = Arc::downgrade(&store.inner);
        let bridge_events = events.clone();
        let mut rx = syncer.subscribe();
        tokio::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(ev) => {
                        let Some(inner) = inner_weak.upgrade() else {
                            break;
                        };
                        let repo_id = ev.repo_id;
                        let outcome = ev.outcome;
                        let now = system_now_ms();
                        let repo_id_for_blocking = repo_id.clone();
                        let outcome_for_blocking = outcome.clone();
                        let _ = tokio::task::spawn_blocking(move || {
                            let _ = reload_repo_inner(&inner, &repo_id_for_blocking, false);
                            if let Ok(guard) = inner.lock() {
                                let head = guard
                                    .loaded
                                    .get(&repo_id_for_blocking)
                                    .and_then(|r| r.head_oid.as_deref());
                                match &outcome_for_blocking {
                                    Ok(_) => {
                                        let _ = guard.cache.update_sync_status(
                                            &repo_id_for_blocking,
                                            head,
                                            Some(now),
                                            None,
                                        );
                                    }
                                    Err(msg) => {
                                        let _ = guard.cache.update_sync_status(
                                            &repo_id_for_blocking,
                                            head,
                                            None,
                                            Some(msg),
                                        );
                                    }
                                }
                            }
                        })
                        .await;
                        let (ok, detail) = match outcome {
                            Ok(kind) => (true, format!("{kind:?}").to_lowercase()),
                            Err(msg) => (false, msg),
                        };
                        let _ = bridge_events.send(StoreEvent::SyncUpdated {
                            repo_id,
                            ok,
                            detail,
                        });
                    }
                    Err(broadcast::error::RecvError::Lagged(skipped)) => {
                        tracing::warn!(
                            skipped,
                            "sync event bridge lagged; refreshing repositories from git"
                        );
                        let Some(inner) = inner_weak.upgrade() else {
                            break;
                        };
                        let events_clone = bridge_events.clone();
                        let _ = tokio::task::spawn_blocking(move || {
                            let repo_ids: Vec<String> = match inner.lock() {
                                Ok(g) => g.config.repos.iter().map(|r| r.id.clone()).collect(),
                                Err(_) => return,
                            };
                            for repo_id in repo_ids {
                                if matches!(reload_repo_inner(&inner, &repo_id, false), Ok(true)) {
                                    let _ = events_clone.send(StoreEvent::RepoUpdated { repo_id });
                                }
                            }
                        })
                        .await;
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        });

        Ok(store)
    }

    pub fn subscribe(&self) -> broadcast::Receiver<StoreEvent> {
        self.events.subscribe()
    }

    pub fn config_snapshot(&self) -> DaemonConfig {
        self.inner.lock().unwrap().config.clone()
    }

    /// Override the bearer auth token in memory (used by `--hosted` / `TUHDOO_AUTH_TOKEN`).
    pub fn set_runtime_auth_token(&self, token: Option<String>) {
        let mut g = self.inner.lock().unwrap();
        g.runtime_auth_token = token
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
    }

    /// Effective bearer token (runtime override takes precedence over `config.toml`).
    pub fn effective_auth_token(&self) -> Option<String> {
        let g = self.inner.lock().unwrap();
        g.runtime_auth_token
            .clone()
            .or_else(|| g.config.auth_token.clone())
            .filter(|s| !s.trim().is_empty())
    }

    fn preload_registered_repos(&self) {
        let ids: Vec<String> = {
            let g = self.inner.lock().unwrap();
            g.config.repos.iter().map(|r| r.id.clone()).collect()
        };
        for id in ids {
            let _ = self.reload_repo_from_git(&id);
        }
    }

    /// Auto-discover and register a local git repository from any path inside it.
    ///
    /// If the repo has no local `refs/tuhdoo/data` yet, performs a best-effort
    /// initial fetch from its remote so fresh clones immediately see existing tasks.
    pub fn ensure_repo_by_path(&self, path: &Path) -> Result<RepoView, StoreError> {
        let dir = if path.is_file() {
            path.parent().unwrap_or(path)
        } else {
            path
        };
        let git_repo = GitRepo::discover(dir)?;
        self.ensure_discovered_repo(git_repo)
    }

    fn ensure_discovered_repo(&self, git_repo: GitRepo) -> Result<RepoView, StoreError> {
        let entry = {
            let mut g = self.inner.lock().unwrap();
            if let Some(existing) = g.config.find_repo_by_local_path(git_repo.path()).cloned() {
                let is_loaded = g.loaded.contains_key(&existing.id);
                drop(g);
                if !is_loaded {
                    self.reload_repo_from_git(&existing.id)?;
                }
                return self.get_repo_view(&existing.id);
            }
            let mut next_config = g.config.clone();
            let entry = next_config.register_discovered(&git_repo);
            next_config.save(&g.paths.config_path)?;
            g.config = next_config;
            entry
        };
        self.reload_repo_from_git(&entry.id)?;
        self.try_initial_remote_fetch(&entry.id);
        let _ = self.events.send(StoreEvent::RepoUpdated {
            repo_id: entry.id.clone(),
        });
        self.get_repo_view(&entry.id)
    }

    /// Register a remote Git URL directly via a lightweight bare mirror (ideal for hosted mode).
    pub fn ensure_repo_by_remote(&self, remote_url: &str) -> Result<RepoView, StoreError> {
        let url = remote_url.trim();
        validate_remote_url(url)?;

        let mirrors_dir = {
            let g = self.inner.lock().unwrap();
            if let Some(existing) = g
                .config
                .repos
                .iter()
                .find(|r| r.ledger_remote.as_deref() == Some(url))
                .cloned()
                && g.loaded.contains_key(&existing.id)
            {
                drop(g);
                return self.get_repo_view(&existing.id);
            }
            g.paths.mirrors_dir.clone()
        };

        let mirror = ensure_ledger_mirror(&mirrors_dir, url)?;
        let mirror_path = mirror
            .path()
            .canonicalize()
            .unwrap_or_else(|_| mirror.path().to_path_buf());

        let entry = {
            let mut g = self.inner.lock().unwrap();
            if let Some(existing) = g
                .config
                .find_repo_by_local_path(&mirror_path)
                .or_else(|| {
                    g.config
                        .repos
                        .iter()
                        .find(|r| r.ledger_remote.as_deref() == Some(url))
                })
                .cloned()
            {
                let is_loaded = g.loaded.contains_key(&existing.id);
                drop(g);
                if !is_loaded {
                    self.reload_repo_from_git(&existing.id)?;
                }
                return self.get_repo_view(&existing.id);
            }
            let mut next_config = g.config.clone();
            let entry = next_config.register_remote(url, mirror_path);
            next_config.save(&g.paths.config_path)?;
            g.config = next_config;
            entry
        };
        self.reload_repo_from_git(&entry.id)?;
        self.try_initial_remote_fetch(&entry.id);
        let _ = self.events.send(StoreEvent::RepoUpdated {
            repo_id: entry.id.clone(),
        });
        self.get_repo_view(&entry.id)
    }

    /// Attach either a local Git repository path or a remote Git URL.
    pub fn ensure_repo_by_path_or_remote(&self, raw: &str) -> Result<RepoView, StoreError> {
        if is_remote_url(raw) {
            self.ensure_repo_by_remote(raw)
        } else {
            self.ensure_repo_by_path(Path::new(raw))
        }
    }

    /// Non-destructively import tasks and notes from a legacy tuhdoo v0 branch
    /// (`refs/heads/tuhdoo` or `origin/tuhdoo`) into a repo's `refs/tuhdoo/data`.
    pub fn import_v0(
        &self,
        repo_arg: &str,
        source_path: Option<&Path>,
        source_rev: &str,
        dry_run: bool,
    ) -> Result<V0ImportReport, StoreError> {
        let repo_id = self.resolve_repo_id(repo_arg)?;
        self.ensure_loaded(&repo_id)?;

        let (source_repo, prefix) = {
            let g = self.inner.lock().unwrap();
            let entry = g
                .config
                .repos
                .iter()
                .find(|r| r.id == repo_id)
                .ok_or_else(|| StoreError::RepoNotFound(repo_id.clone()))?;
            let src = match source_path {
                Some(p) => GitRepo::discover(p)?,
                None => GitRepo::discover(&entry.local_path)?,
            };
            (src, entry.prefix.clone())
        };

        let (imported_state, report) = import_v0_branch(&source_repo, source_rev, &prefix)?;
        if dry_run || report.tasks_imported == 0 {
            return Ok(report);
        }

        {
            let mut g = self.inner.lock().unwrap();
            let inner = &mut *g;
            let loaded = inner
                .loaded
                .get_mut(&repo_id)
                .ok_or_else(|| StoreError::RepoNotFound(repo_id.clone()))?;
            let merged = merge_states(None, &loaded.state, &imported_state);
            let parents: Vec<&str> = loaded.head_oid.as_deref().into_iter().collect();
            let new_oid = loaded.git_repo.write_state(
                &merged,
                &parents,
                &format!(
                    "tuhdoo: import {} tasks from v0 ({source_rev})",
                    report.tasks_imported
                ),
            )?;
            let now = system_now_ms();
            if let Some(max_ts) = merged.max_hlc() {
                inner.clock.observe(max_ts, now);
            }
            loaded.head_oid = Some(new_oid.clone());
            loaded.state = merged;
            let git_repo = loaded.git_repo.clone();
            inner
                .cache
                .rebuild_repo(&repo_id, Some(&new_oid), &loaded.state)?;
            if let Some(syncer) = &self.syncer {
                syncer.mark_dirty(repo_id.clone(), git_repo);
            }
        }
        let _ = self.events.send(StoreEvent::RepoUpdated { repo_id });
        Ok(report)
    }

    /// Look up an already-registered repo by id, name, remote URL, or local/worktree path
    /// without mutating `config.toml`, creating bare mirrors, or fetching from remotes.
    pub fn find_repo_id(&self, repo_arg: &str) -> Result<String, StoreError> {
        self.resolve_repo_id_with_mode(repo_arg, RepoResolveMode::RegisteredOnly)
    }

    /// Resolve a repo identifier (id, name, already-registered remote URL, or local path),
    /// auto-attaching valid local git paths on first touch while rejecting unregistered remote URLs.
    pub fn resolve_local_repo_id(&self, repo_arg: &str) -> Result<String, StoreError> {
        self.resolve_repo_id_with_mode(repo_arg, RepoResolveMode::LocalAutoAttach)
    }

    /// Resolve a repo identifier (id, name, remote URL, or filesystem path),
    /// auto-attaching valid local git paths or remote URLs on first touch.
    pub fn resolve_repo_id(&self, repo_arg: &str) -> Result<String, StoreError> {
        self.resolve_repo_id_with_mode(repo_arg, RepoResolveMode::AutoAttachAny)
    }

    fn resolve_repo_id_with_mode(
        &self,
        repo_arg: &str,
        mode: RepoResolveMode,
    ) -> Result<String, StoreError> {
        let trimmed = repo_arg.trim();
        if trimmed.is_empty() {
            return Err(StoreError::InvalidInput(
                "repo identifier cannot be empty".into(),
            ));
        }
        {
            let g = self.inner.lock().unwrap();
            if let Some(found) = g.config.find_repo_by_key(trimmed) {
                return Ok(found.id.clone());
            }
        }
        if is_remote_url(trimmed) {
            return match mode {
                RepoResolveMode::AutoAttachAny => {
                    let view = self.ensure_repo_by_remote(trimmed)?;
                    Ok(view.id)
                }
                RepoResolveMode::LocalAutoAttach => Err(StoreError::RepoNotFound(format!(
                    "{trimmed} (remote repositories must be attached explicitly)"
                ))),
                RepoResolveMode::RegisteredOnly => {
                    Err(StoreError::RepoNotFound(trimmed.to_string()))
                }
            };
        }
        let path = Path::new(trimmed);
        if path.exists() {
            let dir = if path.is_file() {
                path.parent().unwrap_or(path)
            } else {
                path
            };
            match mode {
                RepoResolveMode::RegisteredOnly => {
                    if let Ok(git_repo) = GitRepo::discover(dir) {
                        let g = self.inner.lock().unwrap();
                        return g
                            .config
                            .find_repo_by_local_path(git_repo.path())
                            .map(|found| found.id.clone())
                            .ok_or_else(|| StoreError::RepoNotFound(trimmed.to_string()));
                    }
                }
                RepoResolveMode::LocalAutoAttach | RepoResolveMode::AutoAttachAny => {
                    let git_repo = GitRepo::discover(dir)?;
                    {
                        let g = self.inner.lock().unwrap();
                        if let Some(found) = g.config.find_repo_by_local_path(git_repo.path())
                            && g.loaded.contains_key(&found.id)
                        {
                            return Ok(found.id.clone());
                        }
                    }
                    let view = self.ensure_discovered_repo(git_repo)?;
                    return Ok(view.id);
                }
            }
        }
        {
            let g = self.inner.lock().unwrap();
            if let Some(found) = g.config.find_repo_by_path_prefix(path) {
                return Ok(found.id.clone());
            }
        }
        Err(StoreError::RepoNotFound(trimmed.to_string()))
    }

    pub fn list_repos(&self) -> Result<Vec<RepoView>, StoreError> {
        let g = self.inner.lock().unwrap();
        let mut out = Vec::with_capacity(g.config.repos.len());
        for r in &g.config.repos {
            let color = g.cache.get_repo_color(&r.id)?;
            let sync = g.cache.get_sync_status(&r.id)?;
            let labels = g.cache.query_labels(Some(&r.id))?;
            out.push(RepoView {
                id: r.id.clone(),
                name: r.name.clone(),
                local_path: r.local_path.display().to_string(),
                prefix: r.prefix.clone(),
                color,
                ledger_remote: r.ledger_remote.clone(),
                labels,
                sync,
            });
        }
        Ok(out)
    }

    pub fn get_repo_view(&self, repo_id: &str) -> Result<RepoView, StoreError> {
        let g = self.inner.lock().unwrap();
        let r = g
            .config
            .repos
            .iter()
            .find(|r| r.id == repo_id)
            .ok_or_else(|| StoreError::RepoNotFound(repo_id.to_string()))?;
        let color = g.cache.get_repo_color(&r.id)?;
        let sync = g.cache.get_sync_status(&r.id)?;
        let labels = g.cache.query_labels(Some(&r.id))?;
        Ok(RepoView {
            id: r.id.clone(),
            name: r.name.clone(),
            local_path: r.local_path.display().to_string(),
            prefix: r.prefix.clone(),
            color,
            ledger_remote: r.ledger_remote.clone(),
            labels,
            sync,
        })
    }

    pub fn set_repo_color(&self, repo: &str, color: Option<&str>) -> Result<RepoView, StoreError> {
        let normalized_color = normalize_optional_hex_color(color)?;

        let repo_id = self.resolve_repo_id(repo)?;
        self.ensure_loaded(&repo_id)?;

        {
            let mut g = self.inner.lock().unwrap();
            let inner = &mut *g;
            let now = system_now_ms();
            let ts = inner.clock.tick(now);

            let loaded = inner
                .loaded
                .get_mut(&repo_id)
                .ok_or_else(|| StoreError::RepoNotFound(repo_id.clone()))?;

            let mut next_state = loaded.state.clone();
            next_state.meta.color.set(normalized_color, ts);

            let parents: Vec<&str> = loaded.head_oid.as_deref().into_iter().collect();
            let new_oid =
                loaded
                    .git_repo
                    .write_state(&next_state, &parents, "tuhdoo: update repo color")?;
            loaded.head_oid = Some(new_oid.clone());
            loaded.state = next_state;

            let git_repo = loaded.git_repo.clone();
            inner
                .cache
                .rebuild_repo(&repo_id, Some(&new_oid), &loaded.state)?;
            if let Some(syncer) = &self.syncer {
                syncer.mark_dirty(repo_id.clone(), git_repo);
            }
        }

        let _ = self.events.send(StoreEvent::RepoUpdated {
            repo_id: repo_id.clone(),
        });

        self.get_repo_view(&repo_id)
    }

    pub fn list_labels(&self, repo_id: Option<&str>) -> Result<Vec<LabelView>, StoreError> {
        let g = self.inner.lock().unwrap();
        g.cache.query_labels(repo_id)
    }

    pub fn upsert_label(
        &self,
        repo_arg: &str,
        name: &str,
        color: Option<&str>,
    ) -> Result<LabelView, StoreError> {
        if let Some(raw_color) = color.map(str::trim).filter(|s| !s.is_empty())
            && !is_valid_hex_color(raw_color)
        {
            return Err(StoreError::InvalidInput(format!(
                "invalid hex color: {raw_color} (expected #RGB or #RRGGBB)"
            )));
        }
        let repo_id = self.resolve_repo_id(repo_arg)?;
        self.ensure_loaded(&repo_id)?;

        let norm = {
            let mut g = self.inner.lock().unwrap();
            let inner = &mut *g;
            let now = system_now_ms();
            let ts = inner.clock.tick(now);

            let loaded = inner
                .loaded
                .get_mut(&repo_id)
                .ok_or_else(|| StoreError::RepoNotFound(repo_id.clone()))?;

            let mut next_state = loaded.state.clone();
            let norm = next_state
                .meta
                .ensure_label(name, color, &ts)
                .ok_or_else(|| StoreError::InvalidInput("label name cannot be empty".into()))?;

            let parents: Vec<&str> = loaded.head_oid.as_deref().into_iter().collect();
            let new_oid = loaded.git_repo.write_state(
                &next_state,
                &parents,
                &format!("tuhdoo: upsert label {norm}"),
            )?;
            loaded.head_oid = Some(new_oid.clone());
            loaded.state = next_state;

            let git_repo = loaded.git_repo.clone();
            inner
                .cache
                .rebuild_repo(&repo_id, Some(&new_oid), &loaded.state)?;
            if let Some(syncer) = &self.syncer {
                syncer.mark_dirty(repo_id.clone(), git_repo);
            }
            norm
        };

        let _ = self.events.send(StoreEvent::RepoUpdated {
            repo_id: repo_id.clone(),
        });

        self.list_labels(Some(&repo_id))?
            .into_iter()
            .find(|l| l.name == norm)
            .ok_or_else(|| StoreError::InvalidInput(format!("label not found: {norm}")))
    }

    pub fn delete_label(&self, repo_arg: &str, name: &str) -> Result<(), StoreError> {
        let repo_id = self.resolve_repo_id(repo_arg)?;
        self.ensure_loaded(&repo_id)?;
        let norm = normalize_label(name)
            .ok_or_else(|| StoreError::InvalidInput("label name cannot be empty".into()))?;

        {
            let mut g = self.inner.lock().unwrap();
            let inner = &mut *g;
            let now = system_now_ms();
            let ts = inner.clock.tick(now);

            let loaded = inner
                .loaded
                .get_mut(&repo_id)
                .ok_or_else(|| StoreError::RepoNotFound(repo_id.clone()))?;

            let mut next_state = loaded.state.clone();
            let removed_meta = match next_state.meta.labels.get_mut(&norm) {
                Some(def) if !def.is_deleted() => {
                    def.deleted_at.set(Some(now), ts.clone());
                    true
                }
                _ => false,
            };
            let mut removed_any_task = false;
            for task in next_state.tasks.values_mut() {
                if task.labels.value.iter().any(|l| l == &norm) {
                    let next: Vec<String> = task
                        .labels
                        .value
                        .iter()
                        .filter(|l| *l != &norm)
                        .cloned()
                        .collect();
                    task.labels.set(next, ts.clone());
                    removed_any_task = true;
                }
            }

            if !removed_meta && !removed_any_task {
                return Ok(());
            }

            let parents: Vec<&str> = loaded.head_oid.as_deref().into_iter().collect();
            let new_oid = loaded.git_repo.write_state(
                &next_state,
                &parents,
                &format!("tuhdoo: delete label {norm}"),
            )?;
            loaded.head_oid = Some(new_oid.clone());
            loaded.state = next_state;

            let git_repo = loaded.git_repo.clone();
            inner
                .cache
                .rebuild_repo(&repo_id, Some(&new_oid), &loaded.state)?;
            if let Some(syncer) = &self.syncer {
                syncer.mark_dirty(repo_id.clone(), git_repo);
            }
        }

        let _ = self.events.send(StoreEvent::RepoUpdated { repo_id });
        Ok(())
    }

    /// Map (or unmap when `ledger_remote` is `None`) a repo to a separate private ledger remote.
    pub fn set_ledger_mapping(
        &self,
        repo_arg: &str,
        ledger_remote: Option<String>,
    ) -> Result<RepoView, StoreError> {
        let repo_id = self.resolve_repo_id(repo_arg)?;
        let normalized_remote = ledger_remote
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        if let Some(ref remote) = normalized_remote {
            validate_remote_url(remote)?;
            let mirrors_dir = {
                let g = self.inner.lock().unwrap();
                g.paths.mirrors_dir.clone()
            };
            ensure_ledger_mirror(&mirrors_dir, remote)?;
        }

        {
            let mut g = self.inner.lock().unwrap();
            let mut next_config = g.config.clone();
            let entry = next_config
                .repos
                .iter_mut()
                .find(|r| r.id == repo_id)
                .ok_or_else(|| StoreError::RepoNotFound(repo_id.clone()))?;
            entry.ledger_remote = normalized_remote;
            next_config.save(&g.paths.config_path)?;
            g.config = next_config;
            // Cancel any pending sync for the old storage target while still holding
            // the lock so no concurrent mark_dirty for the old target can follow cancel.
            if let Some(syncer) = &self.syncer {
                syncer.cancel(&repo_id);
            }
            reload_repo_locked(&mut g, &repo_id, true)?;
        }
        self.try_initial_remote_fetch(&repo_id);
        let _ = self.events.send(StoreEvent::RepoUpdated {
            repo_id: repo_id.clone(),
        });
        self.get_repo_view(&repo_id)
    }

    /// Best-effort fetch of remote `refs/tuhdoo/data` when a repo has no local ref yet.
    fn try_initial_remote_fetch(&self, repo_id: &str) {
        let git_repo = {
            let g = self.inner.lock().unwrap();
            let Some(loaded) = g.loaded.get(repo_id) else {
                return;
            };
            if loaded.head_oid.is_some() {
                return;
            }
            loaded.git_repo.clone()
        };

        let result = sync_once(&git_repo, None);
        let reloaded = reload_repo_inner(&self.inner, repo_id, false);
        if let Ok(outcome) = result
            && matches!(
                outcome,
                SyncOutcome::FastForwarded(_) | SyncOutcome::Merged(_)
            )
            && reloaded.is_ok()
        {
            let now = system_now_ms();
            if let Ok(g) = self.inner.lock() {
                let head = g.loaded.get(repo_id).and_then(|r| r.head_oid.as_deref());
                let _ = g.cache.update_sync_status(repo_id, head, Some(now), None);
            }
        }
    }

    fn open_storage_git_repo(paths: &StorePaths, entry: &RepoEntry) -> Result<GitRepo, StoreError> {
        match &entry.ledger_remote {
            Some(remote) => Ok(ensure_ledger_mirror(&paths.mirrors_dir, remote)?),
            None => Ok(GitRepo::discover(&entry.local_path)?),
        }
    }

    pub fn reload_repo_from_git(&self, repo_id: &str) -> Result<(), StoreError> {
        reload_repo_inner(&self.inner, repo_id, true)?;
        Ok(())
    }

    pub fn list_epics(&self, repo_id: Option<&str>) -> Result<Vec<EpicView>, StoreError> {
        let g = self.inner.lock().unwrap();
        g.cache.query_epics(repo_id)
    }

    pub fn get_epic(
        &self,
        repo_id: Option<&str>,
        id_or_title: &str,
    ) -> Result<Option<EpicDetail>, StoreError> {
        let g = self.inner.lock().unwrap();
        g.cache.get_epic(repo_id, id_or_title)
    }

    pub fn upsert_epic(
        &self,
        repo_arg: &str,
        input: UpsertEpicInput,
    ) -> Result<EpicView, StoreError> {
        let normalized_color: Option<Option<String>> = input
            .color
            .as_ref()
            .map(|opt| normalize_optional_hex_color(opt.as_deref()))
            .transpose()?;

        let repo_id = self.resolve_repo_id(repo_arg)?;
        self.ensure_loaded(&repo_id)?;

        let epic_id = {
            let mut g = self.inner.lock().unwrap();
            let inner = &mut *g;
            let now = system_now_ms();
            let ts = inner.clock.tick(now);

            let loaded = inner
                .loaded
                .get_mut(&repo_id)
                .ok_or_else(|| StoreError::RepoNotFound(repo_id.clone()))?;

            let epic_id = match input.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(trimmed) => {
                    if let Some(existing) = loaded.state.find_epic(trimmed) {
                        existing.id
                    } else if let Ok(ulid) = EntityId::from_str(trimmed) {
                        ulid
                    } else {
                        return Err(StoreError::EpicNotFound(trimmed.to_string()));
                    }
                }
                None => match &input.id {
                    Some(raw) => {
                        return Err(StoreError::InvalidInput(format!("invalid epic id: {raw}")));
                    }
                    None => EntityId::new_at(now),
                },
            };

            let mut next_state = loaded.state.clone();
            next_state.backfill_missing_epic_ids();
            let is_new = !next_state.epics.contains_key(&epic_id);
            let epic = match next_state.epics.get_mut(&epic_id) {
                Some(existing) => existing,
                None => {
                    let title = input
                        .title
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| {
                            StoreError::InvalidInput("epic title is required when creating".into())
                        })?;
                    let (seq, display_id) = next_state.meta.allocate_epic_seq();
                    next_state.epics.insert(
                        epic_id,
                        Epic::new(epic_id, seq, display_id, title, ts.clone()),
                    );
                    next_state.epics.get_mut(&epic_id).unwrap()
                }
            };

            if is_new {
                if let Some(desc) = input.description {
                    epic.description.value = desc;
                }
                if let Some(status) = input.status {
                    epic.status.value = status;
                }
                if let Some(prio) = input.priority {
                    epic.priority.value = prio;
                }
                if let Some(color) = normalized_color {
                    epic.color.value = color;
                }
            } else {
                if let Some(title) = input
                    .title
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    epic.title.set(title.to_string(), ts.clone());
                }
                if let Some(desc) = input.description {
                    epic.description.set(desc, ts.clone());
                }
                if let Some(status) = input.status {
                    epic.status.set(status, ts.clone());
                }
                if let Some(prio) = input.priority {
                    epic.priority.set(prio, ts.clone());
                }
                if let Some(color) = normalized_color {
                    epic.color.set(color, ts.clone());
                }
            }

            let parents: Vec<&str> = loaded.head_oid.as_deref().into_iter().collect();
            let new_oid =
                loaded
                    .git_repo
                    .write_state(&next_state, &parents, "tuhdoo: upsert epic")?;
            loaded.head_oid = Some(new_oid.clone());
            loaded.state = next_state;

            let git_repo = loaded.git_repo.clone();
            inner
                .cache
                .rebuild_repo(&repo_id, Some(&new_oid), &loaded.state)?;
            if let Some(syncer) = &self.syncer {
                syncer.mark_dirty(repo_id.clone(), git_repo);
            }
            epic_id
        };

        let _ = self.events.send(StoreEvent::EpicChanged {
            repo_id: repo_id.clone(),
            epic_id: epic_id.to_string(),
        });

        let epics = self.list_epics(Some(&repo_id))?;
        epics
            .into_iter()
            .find(|e| e.id == epic_id.to_string())
            .ok_or_else(|| StoreError::EpicNotFound(epic_id.to_string()))
    }

    pub fn list_tasks(&self, filter: &TaskFilter) -> Result<Vec<TaskView>, StoreError> {
        let g = self.inner.lock().unwrap();
        g.cache.query_tasks(filter)
    }

    pub fn get_task(
        &self,
        repo_id: Option<&str>,
        id_or_key: &str,
    ) -> Result<Option<TaskDetail>, StoreError> {
        let g = self.inner.lock().unwrap();
        g.cache.get_task(repo_id, id_or_key)
    }

    pub fn create_task(
        &self,
        repo_arg: &str,
        input: CreateTaskInput,
    ) -> Result<TaskDetail, StoreError> {
        let title = input.title.trim().to_string();
        if title.is_empty() {
            return Err(StoreError::InvalidInput(
                "task title cannot be empty".into(),
            ));
        }
        let repo_id = self.resolve_repo_id(repo_arg)?;
        self.ensure_loaded(&repo_id)?;

        let task_id = {
            let mut g = self.inner.lock().unwrap();
            let inner = &mut *g;
            let now = system_now_ms();
            let ts = inner.clock.tick(now);

            let loaded = inner
                .loaded
                .get_mut(&repo_id)
                .ok_or_else(|| StoreError::RepoNotFound(repo_id.clone()))?;

            let epic_ulid = match input
                .epic_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(raw) => {
                    let epic = loaded
                        .state
                        .find_epic(raw)
                        .ok_or_else(|| StoreError::EpicNotFound(raw.to_string()))?;
                    Some(epic.id)
                }
                None => None,
            };

            let mut blocked_by_ids = Vec::with_capacity(input.blocked_by.len());
            for item in &input.blocked_by {
                let target = loaded
                    .state
                    .find_task(item)
                    .map(|t| t.id)
                    .ok_or_else(|| StoreError::TaskNotFound(item.clone()))?;
                blocked_by_ids.push(target);
            }
            blocked_by_ids.sort();
            blocked_by_ids.dedup();

            let mut next_state = loaded.state.clone();
            let normalized_labels = normalize_labels(&input.labels);
            if !normalized_labels.is_empty() {
                next_state.meta.ensure_labels(&normalized_labels, &ts);
            }

            let (seq, display_id) = next_state.meta.allocate_seq();
            let task_id = EntityId::new_at(now);
            let status = input.status.unwrap_or(TaskStatus::Inbox);
            let mut task = Task::new(task_id, seq, display_id, title, status, ts);
            if !input.description.is_empty() {
                task.description.value = input.description;
            }
            if input.priority.is_some() {
                task.priority.value = input.priority;
            }
            if epic_ulid.is_some() {
                task.epic_id.value = epic_ulid;
            }
            if input.blocked_reason.is_some() {
                task.blocked_reason.value = input.blocked_reason;
            }
            if !blocked_by_ids.is_empty() {
                task.blocked_by.value = blocked_by_ids;
            }
            if !normalized_labels.is_empty() {
                task.labels.value = normalized_labels;
            }

            next_state.tasks.insert(task_id, task);

            let parents: Vec<&str> = loaded.head_oid.as_deref().into_iter().collect();
            let new_oid = loaded.git_repo.write_state(
                &next_state,
                &parents,
                &format!("tuhdoo: create task {seq}"),
            )?;
            loaded.head_oid = Some(new_oid.clone());
            loaded.state = next_state;

            let git_repo = loaded.git_repo.clone();
            inner
                .cache
                .rebuild_repo(&repo_id, Some(&new_oid), &loaded.state)?;
            if let Some(syncer) = &self.syncer {
                syncer.mark_dirty(repo_id.clone(), git_repo);
            }
            task_id
        };

        let _ = self.events.send(StoreEvent::TaskChanged {
            repo_id: repo_id.clone(),
            task_id: task_id.to_string(),
        });

        self.get_task(Some(&repo_id), &task_id.to_string())?
            .ok_or_else(|| StoreError::TaskNotFound(task_id.to_string()))
    }

    pub fn update_task(
        &self,
        repo_arg: Option<&str>,
        id_or_key: &str,
        patch: UpdateTaskInput,
    ) -> Result<TaskDetail, StoreError> {
        let resolved_repo = match repo_arg {
            Some(r) => self.resolve_repo_id(r)?,
            None => match self.get_task(None, id_or_key)? {
                Some(d) => d.task.repo_id,
                None => self
                    .get_epic(None, id_or_key)?
                    .map(|e| e.epic.repo_id)
                    .ok_or_else(|| StoreError::TaskNotFound(id_or_key.to_string()))?,
            },
        };
        self.ensure_loaded(&resolved_repo)?;

        let task_id = {
            let mut g = self.inner.lock().unwrap();
            let inner = &mut *g;
            let now = system_now_ms();
            let ts = inner.clock.tick(now);

            let loaded = inner
                .loaded
                .get_mut(&resolved_repo)
                .ok_or_else(|| StoreError::RepoNotFound(resolved_repo.clone()))?;

            let task_id = loaded
                .state
                .find_task(id_or_key)
                .map(|t| t.id)
                .ok_or_else(|| StoreError::TaskNotFound(id_or_key.to_string()))?;

            // Validate epic_id before mutating task
            let parsed_epic: Option<Option<EntityId>> = match &patch.epic_id {
                None => None,
                Some(None) => Some(None),
                Some(Some(raw)) => {
                    let trimmed = raw.trim();
                    if trimmed.is_empty() {
                        Some(None)
                    } else {
                        let epic = loaded
                            .state
                            .find_epic(trimmed)
                            .ok_or_else(|| StoreError::EpicNotFound(trimmed.to_string()))?;
                        Some(Some(epic.id))
                    }
                }
            };

            let parsed_blocked_by: Option<Vec<EntityId>> = match &patch.blocked_by {
                None => None,
                Some(list) => {
                    let mut ids = Vec::with_capacity(list.len());
                    for item in list {
                        let target = loaded
                            .state
                            .find_task(item)
                            .map(|t| t.id)
                            .ok_or_else(|| StoreError::TaskNotFound(item.clone()))?;
                        ids.push(target);
                    }
                    ids.sort();
                    ids.dedup();
                    Some(ids)
                }
            };

            let parsed_labels: Option<Vec<String>> = patch.labels.as_ref().map(normalize_labels);

            let mut next_state = loaded.state.clone();
            let task = next_state
                .tasks
                .get_mut(&task_id)
                .ok_or_else(|| StoreError::TaskNotFound(id_or_key.to_string()))?;

            // Atomic CAS checks
            if let Some(expected) = patch.expected_status
                && task.status.value != expected
            {
                return Err(StoreError::Conflict(format!(
                    "expected status {:?}, found {:?}",
                    expected, task.status.value
                )));
            }
            if let Some(expected_agent) = &patch.expected_active_agent {
                let current_name = task.active_agent.value.as_ref().map(|a| a.name.as_str());
                if current_name != expected_agent.as_deref() {
                    return Err(StoreError::Conflict(format!(
                        "expected active_agent {:?}, found {:?}",
                        expected_agent, current_name
                    )));
                }
            }

            if let Some(title) = patch.title.as_deref().map(str::trim) {
                if title.is_empty() {
                    return Err(StoreError::InvalidInput(
                        "task title cannot be empty".into(),
                    ));
                }
                task.title.set(title.to_string(), ts.clone());
            }
            if let Some(desc) = patch.description {
                task.description.set(desc, ts.clone());
            }
            if let Some(new_status) = patch.status {
                let was_terminal = task.status.value.is_terminal();
                let is_terminal = new_status.is_terminal();
                task.status.set(new_status, ts.clone());
                if !was_terminal && is_terminal {
                    task.closed_at.set(Some(now), ts.clone());
                    if patch.active_agent.is_none() {
                        task.active_agent.set(None, ts.clone());
                    }
                } else if was_terminal && !is_terminal {
                    task.closed_at.set(None, ts.clone());
                }
                if new_status != TaskStatus::Blocked && patch.blocked_reason.is_none() {
                    task.blocked_reason.set(None, ts.clone());
                }
            }
            if let Some(prio) = patch.priority {
                task.priority.set(prio, ts.clone());
            }
            if let Some(epic_opt) = parsed_epic {
                task.epic_id.set(epic_opt, ts.clone());
            }
            if let Some(reason) = patch.blocked_reason {
                task.blocked_reason.set(reason, ts.clone());
            }
            if let Some(blocked_by) = parsed_blocked_by {
                task.blocked_by.set(blocked_by, ts.clone());
            }
            if let Some(ref labels) = parsed_labels {
                task.labels.set(labels.clone(), ts.clone());
            }
            if let Some(agent) = patch.active_agent {
                task.active_agent.set(agent, ts.clone());
            }

            let display_id = task.display_id.value.clone();
            if let Some(ref labels) = parsed_labels {
                next_state.meta.ensure_labels(labels, &ts);
            }
            let parents: Vec<&str> = loaded.head_oid.as_deref().into_iter().collect();
            let new_oid = loaded.git_repo.write_state(
                &next_state,
                &parents,
                &format!("tuhdoo: update {display_id}"),
            )?;
            loaded.head_oid = Some(new_oid.clone());
            loaded.state = next_state;

            let git_repo = loaded.git_repo.clone();
            inner
                .cache
                .rebuild_repo(&resolved_repo, Some(&new_oid), &loaded.state)?;
            if let Some(syncer) = &self.syncer {
                syncer.mark_dirty(resolved_repo.clone(), git_repo);
            }
            task_id
        };

        let _ = self.events.send(StoreEvent::TaskChanged {
            repo_id: resolved_repo.clone(),
            task_id: task_id.to_string(),
        });

        self.get_task(Some(&resolved_repo), &task_id.to_string())?
            .ok_or_else(|| StoreError::TaskNotFound(task_id.to_string()))
    }

    pub fn add_note(
        &self,
        repo_arg: Option<&str>,
        id_or_key: &str,
        actor: impl Into<String>,
        is_agent: bool,
        body: impl Into<String>,
    ) -> Result<Note, StoreError> {
        let body = body.into();
        if body.trim().is_empty() {
            return Err(StoreError::InvalidInput("note body cannot be empty".into()));
        }
        let resolved_repo = match repo_arg {
            Some(r) => self.resolve_repo_id(r)?,
            None => match self.get_task(None, id_or_key)? {
                Some(d) => d.task.repo_id,
                None => self
                    .get_epic(None, id_or_key)?
                    .map(|e| e.epic.repo_id)
                    .ok_or_else(|| StoreError::TaskNotFound(id_or_key.to_string()))?,
            },
        };
        self.ensure_loaded(&resolved_repo)?;

        let note = {
            let mut g = self.inner.lock().unwrap();
            let inner = &mut *g;
            let now = system_now_ms();
            let _ = inner.clock.tick(now);

            let loaded = inner
                .loaded
                .get_mut(&resolved_repo)
                .ok_or_else(|| StoreError::RepoNotFound(resolved_repo.clone()))?;

            let entity_id = loaded
                .state
                .find_task(id_or_key)
                .map(|t| t.id)
                .or_else(|| loaded.state.find_epic(id_or_key).map(|e| e.id))
                .ok_or_else(|| StoreError::TaskNotFound(id_or_key.to_string()))?;

            let note = Note::new(
                EntityId::new_at(now),
                entity_id,
                actor.into(),
                is_agent,
                body,
                now,
            );
            let mut next_state = loaded.state.clone();
            next_state.add_note(note.clone());

            let parents: Vec<&str> = loaded.head_oid.as_deref().into_iter().collect();
            let new_oid = loaded
                .git_repo
                .write_state(&next_state, &parents, "tuhdoo: add note")?;
            loaded.head_oid = Some(new_oid.clone());
            loaded.state = next_state;

            let git_repo = loaded.git_repo.clone();
            inner
                .cache
                .rebuild_repo(&resolved_repo, Some(&new_oid), &loaded.state)?;
            if let Some(syncer) = &self.syncer {
                syncer.mark_dirty(resolved_repo.clone(), git_repo);
            }
            note
        };

        let _ = self.events.send(StoreEvent::NoteAdded {
            repo_id: resolved_repo,
            entity_id: note.entity_id.to_string(),
        });
        Ok(note)
    }

    /// Force an immediate synchronization of a repository with its remote.
    pub async fn sync_repo(&self, repo_arg: &str) -> Result<SyncOutcomeKind, StoreError> {
        let repo_id = self.resolve_repo_id(repo_arg)?;
        self.ensure_loaded(&repo_id)?;
        let git_repo = {
            let g = self.inner.lock().unwrap();
            g.loaded
                .get(&repo_id)
                .ok_or_else(|| StoreError::RepoNotFound(repo_id.clone()))?
                .git_repo
                .clone()
        };

        let sync_result = if let Some(syncer) = &self.syncer {
            syncer.force_sync(repo_id.clone(), git_repo).await
        } else {
            tokio::task::spawn_blocking(move || sync_once(&git_repo, None))
                .await
                .map_err(|e| tuhdoo_git::GitError::Parse(e.to_string()))?
        };

        let inner_for_reload = self.inner.clone();
        let repo_id_for_reload = repo_id.clone();
        let reload_res = tokio::task::spawn_blocking(move || {
            reload_repo_inner(&inner_for_reload, &repo_id_for_reload, false)
        })
        .await
        .map_err(|e| StoreError::InvalidInput(e.to_string()))?;

        match sync_result {
            Ok(outcome) => {
                reload_res?;
                let now = system_now_ms();
                let g = self.inner.lock().unwrap();
                let head = g.loaded.get(&repo_id).and_then(|r| r.head_oid.as_deref());
                g.cache
                    .update_sync_status(&repo_id, head, Some(now), None)?;
                Ok(outcome.kind())
            }
            Err(err) => {
                let _ = reload_res;
                let msg = err.to_string();
                if let Ok(g) = self.inner.lock() {
                    let head = g.loaded.get(&repo_id).and_then(|r| r.head_oid.as_deref());
                    let _ = g.cache.update_sync_status(&repo_id, head, None, Some(&msg));
                }
                Err(StoreError::Git(err))
            }
        }
    }

    fn ensure_loaded(&self, repo_id: &str) -> Result<(), StoreError> {
        let already = {
            let g = self.inner.lock().unwrap();
            g.loaded.contains_key(repo_id)
        };
        if !already {
            self.reload_repo_from_git(repo_id)?;
        }
        Ok(())
    }
}

fn reload_repo_inner(
    inner: &Arc<Mutex<StoreInner>>,
    repo_id: &str,
    force: bool,
) -> Result<bool, StoreError> {
    let mut g = inner.lock().unwrap();
    reload_repo_locked(&mut g, repo_id, force)
}

/// Reload `repo_id` from Git and rebuild its SQLite rows.
///
/// When `force` is `false`, returns `Ok(false)` without reading blobs or rebuilding SQLite
/// if the repo is already loaded and its on-disk `refs/tuhdoo/data` OID is unchanged.
fn reload_repo_locked(g: &mut StoreInner, repo_id: &str, force: bool) -> Result<bool, StoreError> {
    let entry = g
        .config
        .repos
        .iter()
        .find(|r| r.id == repo_id)
        .cloned()
        .ok_or_else(|| StoreError::RepoNotFound(repo_id.to_string()))?;

    let git_repo = if force {
        Store::open_storage_git_repo(&g.paths, &entry)?
    } else {
        match g.loaded.get(repo_id) {
            Some(loaded) => loaded.git_repo.clone(),
            None => Store::open_storage_git_repo(&g.paths, &entry)?,
        }
    };

    let disk_oid = git_repo.resolve_ref(DATA_REF)?;
    if !force
        && let Some(loaded) = g.loaded.get(repo_id)
        && loaded.head_oid == disk_oid
    {
        return Ok(false);
    }

    let (head_oid, state) = match disk_oid {
        Some(oid) => {
            let mut state = git_repo.read_state(&oid)?;
            state.backfill_missing_epic_ids();
            (Some(oid), state)
        }
        None => (None, RepoState::new(&entry.prefix)),
    };

    let now = system_now_ms();
    if let Some(max_ts) = state.max_hlc() {
        g.clock.observe(max_ts, now);
    }

    g.cache.rebuild_repo(repo_id, head_oid.as_deref(), &state)?;
    g.loaded.insert(
        repo_id.to_string(),
        LoadedRepo {
            git_repo,
            head_oid,
            state,
        },
    );
    Ok(true)
}
