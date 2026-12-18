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
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::broadcast;
use tuhdoo_core::{
    ActiveAgent, EntityId, Epic, EpicStatus, HlcClock, Note, Priority, RepoState, Task, TaskStatus,
    is_valid_hex_color, merge_states, normalize_label, normalize_labels, system_now_ms,
};
use tuhdoo_git::{
    BackgroundSyncer, GitRepo, SyncOutcome, SyncOutcomeKind, V0ImportReport, ensure_ledger_mirror,
    import_v0_branch, sync_once,
};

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
        let store_clone = store.clone();
        let mut rx = syncer.subscribe();
        tokio::spawn(async move {
            while let Ok(ev) = rx.recv().await {
                let now = system_now_ms();
                match ev.outcome {
                    Ok(kind) => {
                        if matches!(
                            kind,
                            SyncOutcomeKind::FastForwarded | SyncOutcomeKind::Merged
                        ) {
                            let _ = store_clone.reload_repo_from_git(&ev.repo_id);
                        }
                        if let Ok(guard) = store_clone.inner.lock() {
                            let head = guard
                                .loaded
                                .get(&ev.repo_id)
                                .and_then(|r| r.head_oid.as_deref());
                            let _ =
                                guard
                                    .cache
                                    .update_sync_status(&ev.repo_id, head, Some(now), None);
                        }
                        let _ = events.send(StoreEvent::SyncUpdated {
                            repo_id: ev.repo_id,
                            ok: true,
                            detail: format!("{kind:?}").to_lowercase(),
                        });
                    }
                    Err(msg) => {
                        if let Ok(guard) = store_clone.inner.lock() {
                            let _ =
                                guard
                                    .cache
                                    .update_sync_status(&ev.repo_id, None, None, Some(&msg));
                        }
                        let _ = events.send(StoreEvent::SyncUpdated {
                            repo_id: ev.repo_id,
                            ok: false,
                            detail: msg,
                        });
                    }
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
        let git_repo = GitRepo::discover(path)?;
        let entry = {
            let mut g = self.inner.lock().unwrap();
            let entry = g.config.register_discovered(&git_repo);
            g.config.save(&g.paths.config_path)?;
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
        let mirror_path = {
            let g = self.inner.lock().unwrap();
            let mirror = ensure_ledger_mirror(&g.paths.mirrors_dir, url)?;
            mirror.path().to_path_buf()
        };
        let entry = {
            let mut g = self.inner.lock().unwrap();
            let entry = g.config.register_remote(url, mirror_path);
            g.config.save(&g.paths.config_path)?;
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

        let git_repo = {
            let mut g = self.inner.lock().unwrap();
            let loaded = g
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
            loaded.head_oid = Some(new_oid.clone());
            loaded.state = merged.clone();
            let git_repo = loaded.git_repo.clone();
            g.cache.rebuild_repo(&repo_id, Some(&new_oid), &merged)?;
            git_repo
        };

        if let Some(syncer) = &self.syncer {
            syncer.mark_dirty(repo_id.clone(), git_repo);
        }
        let _ = self.events.send(StoreEvent::RepoUpdated { repo_id });
        Ok(report)
    }

    /// Resolve a repo identifier (id, name, remote URL, or filesystem path),
    /// auto-attaching valid local git paths or remote URLs on first touch.
    pub fn resolve_repo_id(&self, repo_arg: &str) -> Result<String, StoreError> {
        let trimmed = repo_arg.trim();
        if trimmed.is_empty() {
            return Err(StoreError::InvalidInput(
                "repo identifier cannot be empty".into(),
            ));
        }
        {
            let g = self.inner.lock().unwrap();
            if let Some(found) = g.config.find_repo(trimmed) {
                return Ok(found.id.clone());
            }
        }
        if is_remote_url(trimmed) {
            let view = self.ensure_repo_by_remote(trimmed)?;
            return Ok(view.id);
        }
        let path = Path::new(trimmed);
        if path.exists() {
            let view = self.ensure_repo_by_path(path)?;
            return Ok(view.id);
        }
        Err(StoreError::RepoNotFound(trimmed.to_string()))
    }

    pub fn list_repos(&self) -> Result<Vec<RepoView>, StoreError> {
        let g = self.inner.lock().unwrap();
        let mut out = Vec::with_capacity(g.config.repos.len());
        for r in &g.config.repos {
            let sync = g.cache.get_sync_status(&r.id)?;
            let labels = g.cache.query_labels(Some(&r.id))?;
            out.push(RepoView {
                id: r.id.clone(),
                name: r.name.clone(),
                local_path: r.local_path.display().to_string(),
                prefix: r.prefix.clone(),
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
        let sync = g.cache.get_sync_status(&r.id)?;
        let labels = g.cache.query_labels(Some(&r.id))?;
        Ok(RepoView {
            id: r.id.clone(),
            name: r.name.clone(),
            local_path: r.local_path.display().to_string(),
            prefix: r.prefix.clone(),
            ledger_remote: r.ledger_remote.clone(),
            labels,
            sync,
        })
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

        let (norm, git_repo) = {
            let mut g = self.inner.lock().unwrap();
            let now = system_now_ms();
            let ts = g.clock.tick(now);

            let loaded = g
                .loaded
                .get_mut(&repo_id)
                .ok_or_else(|| StoreError::RepoNotFound(repo_id.clone()))?;

            let norm = loaded
                .state
                .meta
                .ensure_label(name, color, &ts)
                .ok_or_else(|| StoreError::InvalidInput("label name cannot be empty".into()))?;

            let parents: Vec<&str> = loaded.head_oid.as_deref().into_iter().collect();
            let new_oid = loaded.git_repo.write_state(
                &loaded.state,
                &parents,
                &format!("tuhdoo: upsert label {norm}"),
            )?;
            loaded.head_oid = Some(new_oid.clone());

            let git_repo = loaded.git_repo.clone();
            let state_clone = loaded.state.clone();
            g.cache
                .rebuild_repo(&repo_id, Some(&new_oid), &state_clone)?;
            (norm, git_repo)
        };

        if let Some(syncer) = &self.syncer {
            syncer.mark_dirty(repo_id.clone(), git_repo);
        }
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

        let git_repo = {
            let mut g = self.inner.lock().unwrap();
            let now = system_now_ms();
            let ts = g.clock.tick(now);

            let loaded = g
                .loaded
                .get_mut(&repo_id)
                .ok_or_else(|| StoreError::RepoNotFound(repo_id.clone()))?;

            let removed_meta = match loaded.state.meta.labels.get_mut(&norm) {
                Some(def) if !def.is_deleted() => {
                    def.deleted_at.set(Some(now), ts.clone());
                    true
                }
                _ => false,
            };
            let mut removed_any_task = false;
            for task in loaded.state.tasks.values_mut() {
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
                &loaded.state,
                &parents,
                &format!("tuhdoo: delete label {norm}"),
            )?;
            loaded.head_oid = Some(new_oid.clone());

            let git_repo = loaded.git_repo.clone();
            let state_clone = loaded.state.clone();
            g.cache
                .rebuild_repo(&repo_id, Some(&new_oid), &state_clone)?;
            git_repo
        };

        if let Some(syncer) = &self.syncer {
            syncer.mark_dirty(repo_id.clone(), git_repo);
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
        {
            let mut g = self.inner.lock().unwrap();
            let entry = g
                .config
                .find_repo_mut(&repo_id)
                .ok_or_else(|| StoreError::RepoNotFound(repo_id.clone()))?;
            entry.ledger_remote = ledger_remote
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            g.config.save(&g.paths.config_path)?;
        }
        self.reload_repo_from_git(&repo_id)?;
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

        if let Ok(outcome) = sync_once(&git_repo, None)
            && matches!(
                outcome,
                SyncOutcome::FastForwarded(_) | SyncOutcome::Merged(_)
            )
            && self.reload_repo_from_git(repo_id).is_ok()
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
        let mut g = self.inner.lock().unwrap();
        let entry = g
            .config
            .repos
            .iter()
            .find(|r| r.id == repo_id)
            .cloned()
            .ok_or_else(|| StoreError::RepoNotFound(repo_id.to_string()))?;

        let git_repo = Self::open_storage_git_repo(&g.paths, &entry)?;
        let (head_oid, state) = match git_repo.read_local_state()? {
            Some((oid, state)) => (Some(oid), state),
            None => (None, RepoState::new(&entry.prefix)),
        };

        // Observe highest HLC from loaded state so local clock stays ahead.
        let now = system_now_ms();
        for def in state.meta.labels.values() {
            g.clock.observe(&def.color.ts, now);
            g.clock.observe(&def.deleted_at.ts, now);
        }
        for task in state.tasks.values() {
            g.clock.observe(&task.title.ts, now);
            g.clock.observe(&task.status.ts, now);
            g.clock.observe(&task.description.ts, now);
            g.clock.observe(&task.labels.ts, now);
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
        let repo_id = self.resolve_repo_id(repo_arg)?;
        self.ensure_loaded(&repo_id)?;

        let (epic_id, git_repo) = {
            let mut g = self.inner.lock().unwrap();
            let now = system_now_ms();
            let ts = g.clock.tick(now);

            let loaded = g
                .loaded
                .get_mut(&repo_id)
                .ok_or_else(|| StoreError::RepoNotFound(repo_id.clone()))?;

            let epic_id = match &input.id {
                Some(raw) => EntityId::from_str(raw.trim())
                    .map_err(|_| StoreError::InvalidInput(format!("invalid epic id: {raw}")))?,
                None => EntityId::new_at(now),
            };

            let is_new = !loaded.state.epics.contains_key(&epic_id);
            let epic = match loaded.state.epics.get_mut(&epic_id) {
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
                    loaded
                        .state
                        .epics
                        .insert(epic_id, Epic::new(epic_id, title, ts.clone()));
                    loaded.state.epics.get_mut(&epic_id).unwrap()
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
                if let Some(color) = input.color {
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
                if let Some(color) = input.color {
                    epic.color.set(color, ts.clone());
                }
            }

            let parents: Vec<&str> = loaded.head_oid.as_deref().into_iter().collect();
            let new_oid =
                loaded
                    .git_repo
                    .write_state(&loaded.state, &parents, "tuhdoo: upsert epic")?;
            loaded.head_oid = Some(new_oid.clone());

            let git_repo = loaded.git_repo.clone();
            let state_clone = loaded.state.clone();
            g.cache
                .rebuild_repo(&repo_id, Some(&new_oid), &state_clone)?;
            (epic_id, git_repo)
        };

        if let Some(syncer) = &self.syncer {
            syncer.mark_dirty(repo_id.clone(), git_repo);
        }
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

        let (task_id, git_repo) = {
            let mut g = self.inner.lock().unwrap();
            let now = system_now_ms();
            let ts = g.clock.tick(now);

            let loaded = g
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
                    let eid = EntityId::from_str(raw)
                        .map_err(|_| StoreError::InvalidInput(format!("invalid epic_id: {raw}")))?;
                    if !loaded.state.epics.contains_key(&eid) {
                        return Err(StoreError::EpicNotFound(raw.to_string()));
                    }
                    Some(eid)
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

            let normalized_labels = normalize_labels(&input.labels);
            if !normalized_labels.is_empty() {
                loaded.state.meta.ensure_labels(&normalized_labels, &ts);
            }

            let (seq, display_id) = loaded.state.meta.allocate_seq();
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

            loaded.state.tasks.insert(task_id, task);

            let parents: Vec<&str> = loaded.head_oid.as_deref().into_iter().collect();
            let new_oid = loaded.git_repo.write_state(
                &loaded.state,
                &parents,
                &format!("tuhdoo: create task {seq}"),
            )?;
            loaded.head_oid = Some(new_oid.clone());

            let git_repo = loaded.git_repo.clone();
            let state_clone = loaded.state.clone();
            g.cache
                .rebuild_repo(&repo_id, Some(&new_oid), &state_clone)?;
            (task_id, git_repo)
        };

        if let Some(syncer) = &self.syncer {
            syncer.mark_dirty(repo_id.clone(), git_repo);
        }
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

        let (task_id, git_repo) = {
            let mut g = self.inner.lock().unwrap();
            let now = system_now_ms();
            let ts = g.clock.tick(now);

            let loaded = g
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
                        let eid = EntityId::from_str(trimmed).map_err(|_| {
                            StoreError::InvalidInput(format!("invalid epic_id: {trimmed}"))
                        })?;
                        if !loaded.state.epics.contains_key(&eid) {
                            return Err(StoreError::EpicNotFound(trimmed.to_string()));
                        }
                        Some(Some(eid))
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

            let task = loaded
                .state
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
                loaded.state.meta.ensure_labels(labels, &ts);
            }
            let parents: Vec<&str> = loaded.head_oid.as_deref().into_iter().collect();
            let new_oid = loaded.git_repo.write_state(
                &loaded.state,
                &parents,
                &format!("tuhdoo: update {display_id}"),
            )?;
            loaded.head_oid = Some(new_oid.clone());

            let git_repo = loaded.git_repo.clone();
            let state_clone = loaded.state.clone();
            g.cache
                .rebuild_repo(&resolved_repo, Some(&new_oid), &state_clone)?;
            (task_id, git_repo)
        };

        if let Some(syncer) = &self.syncer {
            syncer.mark_dirty(resolved_repo.clone(), git_repo);
        }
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

        let (note, git_repo) = {
            let mut g = self.inner.lock().unwrap();
            let now = system_now_ms();
            let _ = g.clock.tick(now);

            let loaded = g
                .loaded
                .get_mut(&resolved_repo)
                .ok_or_else(|| StoreError::RepoNotFound(resolved_repo.clone()))?;

            let entity_id = loaded
                .state
                .find_task(id_or_key)
                .map(|t| t.id)
                .or_else(|| {
                    EntityId::from_str(id_or_key)
                        .ok()
                        .filter(|id| loaded.state.epics.contains_key(id))
                })
                .ok_or_else(|| StoreError::TaskNotFound(id_or_key.to_string()))?;

            let note = Note::new(
                EntityId::new_at(now),
                entity_id,
                actor.into(),
                is_agent,
                body,
                now,
            );
            loaded.state.add_note(note.clone());

            let parents: Vec<&str> = loaded.head_oid.as_deref().into_iter().collect();
            let new_oid =
                loaded
                    .git_repo
                    .write_state(&loaded.state, &parents, "tuhdoo: add note")?;
            loaded.head_oid = Some(new_oid.clone());

            let git_repo = loaded.git_repo.clone();
            let state_clone = loaded.state.clone();
            g.cache
                .rebuild_repo(&resolved_repo, Some(&new_oid), &state_clone)?;
            (note, git_repo)
        };

        if let Some(syncer) = &self.syncer {
            syncer.mark_dirty(resolved_repo.clone(), git_repo);
        }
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

        let outcome = if let Some(syncer) = &self.syncer {
            syncer.force_sync(repo_id.clone(), git_repo).await?
        } else {
            tokio::task::spawn_blocking(move || sync_once(&git_repo, None))
                .await
                .map_err(|e| StoreError::InvalidInput(e.to_string()))??
        };

        if matches!(
            outcome,
            SyncOutcome::FastForwarded(_) | SyncOutcome::Merged(_)
        ) {
            self.reload_repo_from_git(&repo_id)?;
        }

        let now = system_now_ms();
        {
            let g = self.inner.lock().unwrap();
            let head = g.loaded.get(&repo_id).and_then(|r| r.head_oid.as_deref());
            g.cache
                .update_sync_status(&repo_id, head, Some(now), None)?;
        }
        Ok(outcome.kind())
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
