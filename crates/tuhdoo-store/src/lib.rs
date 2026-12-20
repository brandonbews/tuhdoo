//! Disposable SQLite query cache (WAL + FTS5), daemon config, and high-level `Store`.

pub mod cache;
pub mod config;
pub mod error;
pub mod service;

pub use cache::{
    CacheDb, EpicDetail, EpicView, LabelView, SyncStatusView, TaskDetail, TaskFilter, TaskView,
};
pub use config::{DEFAULT_BIND, DEFAULT_SYNC_DEBOUNCE_MS, DaemonConfig, RepoEntry, StorePaths};
pub use error::StoreError;
pub use service::{
    CreateTaskInput, RepoView, Store, StoreEvent, UpdateTaskInput, UpsertEpicInput,
    normalize_optional_hex_color,
};
