//! Daemon configuration (`~/.config/tuhdoo/config.toml`) and repo registry.

use crate::error::StoreError;
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};
use tuhdoo_core::{EntityId, derive_prefix_from_repo_name, normalize_prefix};
use tuhdoo_git::GitRepo;

pub const DEFAULT_BIND: &str = "127.0.0.1:7420";
pub const DEFAULT_SYNC_DEBOUNCE_MS: u64 = 2_500;

/// Filesystem locations used by the tuhdoo daemon.
#[derive(Debug, Clone)]
pub struct StorePaths {
    pub config_path: PathBuf,
    pub cache_db_path: PathBuf,
    pub mirrors_dir: PathBuf,
}

impl StorePaths {
    /// Standard per-user locations (`~/.config/tuhdoo` and `~/.local/share/tuhdoo`),
    /// overridable via `TUHDOO_CONFIG_DIR` and `TUHDOO_DATA_DIR`.
    pub fn default_system() -> Self {
        let config_dir = std::env::var_os("TUHDOO_CONFIG_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                dirs::config_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("tuhdoo")
            });
        let data_dir = std::env::var_os("TUHDOO_DATA_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                dirs::data_local_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("tuhdoo")
            });
        Self {
            config_path: config_dir.join("config.toml"),
            cache_db_path: data_dir.join("cache.db"),
            mirrors_dir: data_dir.join("mirrors"),
        }
    }

    /// Put all config, SQLite cache, and bare mirrors under a single directory (tests/portable).
    pub fn in_dir(root: &Path) -> Self {
        Self {
            config_path: root.join("config.toml"),
            cache_db_path: root.join("cache.db"),
            mirrors_dir: root.join("mirrors"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoEntry {
    pub id: String,
    pub name: String,
    pub local_path: PathBuf,
    pub prefix: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ledger_remote: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DaemonConfig {
    #[serde(default = "default_bind")]
    pub bind: String,
    #[serde(default = "default_node_id")]
    pub node_id: String,
    #[serde(default = "default_debounce_ms")]
    pub sync_debounce_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_token: Option<String>,
    #[serde(default)]
    pub repos: Vec<RepoEntry>,
}

fn default_bind() -> String {
    DEFAULT_BIND.to_string()
}

fn default_debounce_ms() -> u64 {
    DEFAULT_SYNC_DEBOUNCE_MS
}

fn default_node_id() -> String {
    let host = std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .unwrap_or_else(|_| "local".to_string());
    let clean_host: String = host
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(16)
        .collect();
    let suffix = EntityId::new().to_string();
    let tail = &suffix[suffix.len().saturating_sub(6)..];
    if clean_host.is_empty() {
        format!("node-{tail}")
    } else {
        format!("{clean_host}-{tail}")
    }
}

impl Default for DaemonConfig {
    fn default() -> Self {
        Self {
            bind: default_bind(),
            node_id: default_node_id(),
            sync_debounce_ms: default_debounce_ms(),
            auth_token: None,
            repos: Vec::new(),
        }
    }
}

impl DaemonConfig {
    pub fn load_or_create(path: &Path) -> Result<Self, StoreError> {
        if !path.exists() {
            let cfg = Self::default();
            cfg.save(path)?;
            return Ok(cfg);
        }
        let raw = std::fs::read_to_string(path)?;
        let cfg: Self = toml::from_str(&raw)?;
        Ok(cfg)
    }

    pub fn save(&self, path: &Path) -> Result<(), StoreError> {
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                std::fs::DirBuilder::new()
                    .recursive(true)
                    .mode(0o700)
                    .create(parent)?;
            }
            #[cfg(not(unix))]
            {
                std::fs::create_dir_all(parent)?;
            }
        }
        let body = toml::to_string_pretty(self)?;
        let file_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("config.toml");
        let tmp_name = format!(
            ".{file_name}.{}.{}.tmp",
            std::process::id(),
            EntityId::new()
        );
        let tmp = match path.parent() {
            Some(parent) if !parent.as_os_str().is_empty() => parent.join(tmp_name),
            _ => PathBuf::from(tmp_name),
        };

        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts.open(&tmp)?;
        if let Err(err) = file
            .write_all(body.as_bytes())
            .and_then(|()| file.sync_all())
        {
            drop(file);
            let _ = std::fs::remove_file(&tmp);
            return Err(err.into());
        }
        drop(file);
        if let Err(err) = std::fs::rename(&tmp, path) {
            let _ = std::fs::remove_file(&tmp);
            return Err(err.into());
        }
        Ok(())
    }

    /// Find an already-registered repo by id, display name, or exact ledger remote URL.
    pub fn find_repo_by_key(&self, query: &str) -> Option<&RepoEntry> {
        let q = query.trim();
        self.repos.iter().find(|r| {
            r.id.eq_ignore_ascii_case(q)
                || r.name.eq_ignore_ascii_case(q)
                || r.ledger_remote.as_deref() == Some(q)
        })
    }

    /// Find an already-registered repo matching an exact canonical repository root path.
    pub fn find_repo_by_local_path(&self, local_path: &Path) -> Option<&RepoEntry> {
        let target = local_path
            .canonicalize()
            .unwrap_or_else(|_| local_path.to_path_buf());
        self.repos.iter().find(|r| {
            r.local_path == target
                || r.local_path
                    .canonicalize()
                    .is_ok_and(|canon| canon == target)
        })
    }

    /// Find an already-registered repo by id, display name, or any path inside its checkout.
    pub fn find_repo(&self, query: &str) -> Option<&RepoEntry> {
        let q = query.trim();
        if let Some(found) = self.find_repo_by_key(q) {
            return Some(found);
        }
        let p = Path::new(q);
        if p.exists() {
            let dir = if p.is_file() {
                p.parent().unwrap_or(p)
            } else {
                p
            };
            if let Ok(git_repo) = GitRepo::discover(dir) {
                return self.find_repo_by_local_path(git_repo.path());
            }
        }
        self.find_repo_by_path_prefix(p)
    }

    /// Find an already-registered repo whose canonical root is a prefix of `path`.
    pub fn find_repo_by_path_prefix(&self, path: &Path) -> Option<&RepoEntry> {
        let canon = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
        self.repos
            .iter()
            .filter_map(|r| {
                let r_canon = r
                    .local_path
                    .canonicalize()
                    .unwrap_or_else(|_| r.local_path.clone());
                (canon == r_canon || canon.starts_with(&r_canon)).then_some((r, r_canon))
            })
            .max_by_key(|(_, r_canon)| r_canon.as_os_str().len())
            .map(|(r, _)| r)
    }

    pub fn find_repo_mut(&mut self, query: &str) -> Option<&mut RepoEntry> {
        let id = self.find_repo(query)?.id.clone();
        self.repos.iter_mut().find(|r| r.id == id)
    }

    /// Register a discovered `GitRepo` if not already tracked; returns the entry.
    pub fn register_discovered(&mut self, git_repo: &GitRepo) -> RepoEntry {
        let local_path = git_repo
            .path()
            .canonicalize()
            .unwrap_or_else(|_| git_repo.path().to_path_buf());
        if let Some(existing) = self.find_repo_by_local_path(&local_path) {
            return existing.clone();
        }

        let dir_name = local_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("repo")
            .to_string();

        let remote_slug = git_repo
            .default_remote()
            .ok()
            .flatten()
            .and_then(|rem| git_repo.remote_url(&rem).ok().flatten())
            .and_then(|url| parse_remote_slug(&url));

        let name = remote_slug.unwrap_or_else(|| dir_name.clone());
        let base_id = slugify_id(&dir_name);
        let mut id = base_id.clone();
        let mut n = 2usize;
        while self.repos.iter().any(|r| r.id == id) {
            id = format!("{base_id}-{n}");
            n += 1;
        }

        let prefix = normalize_prefix(&derive_prefix_from_repo_name(&dir_name));
        let entry = RepoEntry {
            id,
            name,
            local_path,
            prefix,
            ledger_remote: None,
        };
        self.repos.push(entry.clone());
        entry
    }

    /// Register a hosted remote Git URL backed by a bare mirror (no source checkout).
    pub fn register_remote(&mut self, remote_url: &str, mirror_path: PathBuf) -> RepoEntry {
        let mirror_path = mirror_path.canonicalize().unwrap_or(mirror_path);
        if let Some(existing) = self.repos.iter().find(|r| {
            r.local_path == mirror_path
                || r.local_path
                    .canonicalize()
                    .is_ok_and(|canon| canon == mirror_path)
                || r.ledger_remote.as_deref() == Some(remote_url)
        }) {
            return existing.clone();
        }

        let slug = parse_remote_slug(remote_url).unwrap_or_else(|| {
            remote_url
                .trim_end_matches('/')
                .trim_end_matches(".git")
                .rsplit(['/', ':'])
                .next()
                .unwrap_or("repo")
                .to_string()
        });
        let short_name = slug.rsplit('/').next().unwrap_or(&slug).to_string();
        let base_id = slugify_id(&short_name);
        let mut id = base_id.clone();
        let mut n = 2usize;
        while self.repos.iter().any(|r| r.id == id) {
            id = format!("{base_id}-{n}");
            n += 1;
        }
        let prefix = normalize_prefix(&derive_prefix_from_repo_name(&short_name));
        let entry = RepoEntry {
            id,
            name: slug,
            local_path: mirror_path,
            prefix,
            ledger_remote: Some(remote_url.to_string()),
        };
        self.repos.push(entry.clone());
        entry
    }
}

/// Returns true if `raw` looks like a remote Git URL rather than a local directory path.
pub fn is_remote_url(raw: &str) -> bool {
    let s = raw.trim();
    s.starts_with("https://")
        || s.starts_with("http://")
        || s.starts_with("ssh://")
        || s.starts_with("git@")
        || s.starts_with("file://")
}

fn slugify_id(raw: &str) -> String {
    let s: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = s.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "repo".to_string()
    } else {
        trimmed
    }
}

/// Extract `owner/repo` from common HTTPS/SSH Git remote URLs when available.
fn parse_remote_slug(url: &str) -> Option<String> {
    let trimmed = url.trim().trim_end_matches('/').trim_end_matches(".git");
    if let Some(after_colon) = trimmed.strip_prefix("git@").and_then(|s| s.split_once(':')) {
        return Some(after_colon.1.to_string());
    }
    if let Some(idx) = trimmed.find("://") {
        let rest = &trimmed[idx + 3..];
        let (_host, path) = rest.split_once('/')?;
        if !path.is_empty() {
            return Some(path.to_string());
        }
    }
    None
}
