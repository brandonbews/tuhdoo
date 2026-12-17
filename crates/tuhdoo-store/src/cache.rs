//! Disposable SQLite query cache (WAL + FTS5) rebuilt cleanly from `refs/tuhdoo/data`.

use crate::error::StoreError;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::path::Path;
use tuhdoo_core::{ActiveAgent, EntityId, EpicStatus, Note, Priority, RepoState, TaskStatus};

const CACHE_SCHEMA_VERSION: &str = "1";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TaskFilter {
    pub repo_id: Option<String>,
    pub statuses: Option<Vec<TaskStatus>>,
    pub epic_id: Option<String>,
    pub priority: Option<Priority>,
    pub query: Option<String>,
    pub active_only: bool,
    pub include_deleted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskView {
    pub repo_id: String,
    pub id: String,
    pub seq: u64,
    pub display_id: String,
    pub title: String,
    pub description: String,
    pub status: TaskStatus,
    pub priority: Option<Priority>,
    pub epic_id: Option<String>,
    pub epic_title: Option<String>,
    pub epic_color: Option<String>,
    pub blocked_reason: Option<String>,
    pub blocked_by: Vec<String>,
    pub active_agent: Option<ActiveAgent>,
    pub created_at: u64,
    pub updated_at: u64,
    pub closed_at: Option<u64>,
    pub note_count: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskDetail {
    #[serde(flatten)]
    pub task: TaskView,
    pub notes: Vec<Note>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EpicView {
    pub repo_id: String,
    pub id: String,
    pub title: String,
    pub description: String,
    pub status: EpicStatus,
    pub priority: Option<Priority>,
    pub color: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
    pub done_count: u64,
    pub total_count: u64,
    pub active_count: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EpicDetail {
    #[serde(flatten)]
    pub epic: EpicView,
    pub notes: Vec<Note>,
    pub tasks: Vec<TaskView>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncStatusView {
    pub head_oid: Option<String>,
    pub last_synced_at: Option<u64>,
    pub last_error: Option<String>,
}

pub struct CacheDb {
    conn: Connection,
}

impl CacheDb {
    pub fn open(path: &Path) -> Result<Self, StoreError> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;",
        )?;

        let db = Self { conn };
        db.ensure_schema()?;
        Ok(db)
    }

    fn ensure_schema(&self) -> Result<(), StoreError> {
        self.conn.execute(
            "CREATE TABLE IF NOT EXISTS cache_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )",
            [],
        )?;

        let current: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM cache_meta WHERE key = 'schema_version'",
                [],
                |row| row.get(0),
            )
            .optional()?;

        if current.as_deref() != Some(CACHE_SCHEMA_VERSION) {
            self.conn.execute_batch(
                "DROP TABLE IF EXISTS tasks_fts;
                 DROP TABLE IF EXISTS notes;
                 DROP TABLE IF EXISTS tasks;
                 DROP TABLE IF EXISTS epics;
                 DROP TABLE IF EXISTS repo_sync;

                 CREATE TABLE repo_sync (
                     repo_id TEXT PRIMARY KEY,
                     head_oid TEXT,
                     last_synced_at INTEGER,
                     last_error TEXT
                 );

                 CREATE TABLE epics (
                     repo_id TEXT NOT NULL,
                     id TEXT NOT NULL,
                     title TEXT NOT NULL,
                     description TEXT NOT NULL,
                     status TEXT NOT NULL,
                     priority INTEGER,
                     color TEXT,
                     created_at INTEGER NOT NULL,
                     updated_at INTEGER NOT NULL,
                     deleted_at INTEGER,
                     PRIMARY KEY (repo_id, id)
                 );

                 CREATE TABLE tasks (
                     repo_id TEXT NOT NULL,
                     id TEXT NOT NULL,
                     seq INTEGER NOT NULL,
                     display_id TEXT NOT NULL,
                     title TEXT NOT NULL,
                     description TEXT NOT NULL,
                     status TEXT NOT NULL,
                     priority INTEGER,
                     epic_id TEXT,
                     blocked_reason TEXT,
                     blocked_by_json TEXT NOT NULL,
                     active_agent_json TEXT,
                     created_at INTEGER NOT NULL,
                     updated_at INTEGER NOT NULL,
                     closed_at INTEGER,
                     deleted_at INTEGER,
                     PRIMARY KEY (repo_id, id)
                 );
                 CREATE INDEX idx_tasks_repo_status ON tasks (repo_id, status);
                 CREATE INDEX idx_tasks_repo_epic ON tasks (repo_id, epic_id);
                 CREATE INDEX idx_tasks_display_id ON tasks (repo_id, display_id COLLATE NOCASE);

                 CREATE TABLE notes (
                     repo_id TEXT NOT NULL,
                     id TEXT NOT NULL,
                     entity_id TEXT NOT NULL,
                     actor TEXT NOT NULL,
                     is_agent INTEGER NOT NULL,
                     body TEXT NOT NULL,
                     created_at INTEGER NOT NULL,
                     PRIMARY KEY (repo_id, id)
                 );
                 CREATE INDEX idx_notes_entity ON notes (repo_id, entity_id, created_at);

                 CREATE VIRTUAL TABLE tasks_fts USING fts5(
                     repo_id UNINDEXED,
                     task_id UNINDEXED,
                     display_id,
                     title,
                     description,
                     notes_text
                 );",
            )?;
            self.conn.execute(
                "INSERT OR REPLACE INTO cache_meta (key, value) VALUES ('schema_version', ?1)",
                params![CACHE_SCHEMA_VERSION],
            )?;
        }
        Ok(())
    }

    /// Replace all cached rows for `repo_id` from a canonical `RepoState`.
    pub fn rebuild_repo(
        &mut self,
        repo_id: &str,
        head_oid: Option<&str>,
        state: &RepoState,
    ) -> Result<(), StoreError> {
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM tasks_fts WHERE repo_id = ?1", params![repo_id])?;
        tx.execute("DELETE FROM notes WHERE repo_id = ?1", params![repo_id])?;
        tx.execute("DELETE FROM tasks WHERE repo_id = ?1", params![repo_id])?;
        tx.execute("DELETE FROM epics WHERE repo_id = ?1", params![repo_id])?;

        {
            let mut stmt = tx.prepare(
                "INSERT INTO epics (repo_id, id, title, description, status, priority, color, created_at, updated_at, deleted_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            )?;
            for epic in state.epics.values() {
                stmt.execute(params![
                    repo_id,
                    epic.id.to_string(),
                    epic.title.value,
                    epic.description.value,
                    epic_status_str(epic.status.value),
                    epic.priority.value.map(|p| i64::from(p.as_u8())),
                    epic.color.value,
                    epic.created_at as i64,
                    epic.updated_at() as i64,
                    epic.deleted_at.value.map(|v| v as i64),
                ])?;
            }
        }

        {
            let mut note_stmt = tx.prepare(
                "INSERT INTO notes (repo_id, id, entity_id, actor, is_agent, body, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )?;
            for list in state.notes.values() {
                for note in list {
                    note_stmt.execute(params![
                        repo_id,
                        note.id.to_string(),
                        note.entity_id.to_string(),
                        note.actor,
                        if note.is_agent { 1i64 } else { 0i64 },
                        note.body,
                        note.created_at as i64,
                    ])?;
                }
            }
        }

        {
            let mut task_stmt = tx.prepare(
                "INSERT INTO tasks (
                    repo_id, id, seq, display_id, title, description, status, priority,
                    epic_id, blocked_reason, blocked_by_json, active_agent_json,
                    created_at, updated_at, closed_at, deleted_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            )?;
            let mut fts_stmt = tx.prepare(
                "INSERT INTO tasks_fts (repo_id, task_id, display_id, title, description, notes_text)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )?;

            for task in state.tasks.values() {
                let blocked_by_strings: Vec<String> = task
                    .blocked_by
                    .value
                    .iter()
                    .map(ToString::to_string)
                    .collect();
                let blocked_by_json = serde_json::to_string(&blocked_by_strings)?;
                let active_agent_json = task
                    .active_agent
                    .value
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?;

                let id_str = task.id.to_string();
                task_stmt.execute(params![
                    repo_id,
                    id_str,
                    task.seq.value as i64,
                    task.display_id.value,
                    task.title.value,
                    task.description.value,
                    task_status_str(task.status.value),
                    task.priority.value.map(|p| i64::from(p.as_u8())),
                    task.epic_id.value.map(|e| e.to_string()),
                    task.blocked_reason.value,
                    blocked_by_json,
                    active_agent_json,
                    task.created_at as i64,
                    task.updated_at() as i64,
                    task.closed_at.value.map(|v| v as i64),
                    task.deleted_at.value.map(|v| v as i64),
                ])?;

                let notes_text = state
                    .notes
                    .get(&task.id)
                    .map(|list| {
                        list.iter()
                            .map(|n| n.body.as_str())
                            .collect::<Vec<_>>()
                            .join("\n")
                    })
                    .unwrap_or_default();
                fts_stmt.execute(params![
                    repo_id,
                    id_str,
                    task.display_id.value,
                    task.title.value,
                    task.description.value,
                    notes_text,
                ])?;
            }
        }

        tx.execute(
            "INSERT INTO repo_sync (repo_id, head_oid, last_synced_at, last_error)
             VALUES (?1, ?2, (SELECT last_synced_at FROM repo_sync WHERE repo_id = ?1),
                     (SELECT last_error FROM repo_sync WHERE repo_id = ?1))
             ON CONFLICT(repo_id) DO UPDATE SET head_oid = excluded.head_oid",
            params![repo_id, head_oid],
        )?;

        tx.commit()?;
        Ok(())
    }

    pub fn update_sync_status(
        &self,
        repo_id: &str,
        head_oid: Option<&str>,
        last_synced_at: Option<u64>,
        last_error: Option<&str>,
    ) -> Result<(), StoreError> {
        self.conn.execute(
            "INSERT INTO repo_sync (repo_id, head_oid, last_synced_at, last_error)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(repo_id) DO UPDATE SET
                 head_oid = COALESCE(excluded.head_oid, repo_sync.head_oid),
                 last_synced_at = COALESCE(excluded.last_synced_at, repo_sync.last_synced_at),
                 last_error = excluded.last_error",
            params![
                repo_id,
                head_oid,
                last_synced_at.map(|v| v as i64),
                last_error
            ],
        )?;
        Ok(())
    }

    pub fn get_sync_status(&self, repo_id: &str) -> Result<SyncStatusView, StoreError> {
        let row = self
            .conn
            .query_row(
                "SELECT head_oid, last_synced_at, last_error FROM repo_sync WHERE repo_id = ?1",
                params![repo_id],
                |r| {
                    Ok(SyncStatusView {
                        head_oid: r.get(0)?,
                        last_synced_at: r.get::<_, Option<i64>>(1)?.map(|v| v as u64),
                        last_error: r.get(2)?,
                    })
                },
            )
            .optional()?;
        Ok(row.unwrap_or(SyncStatusView {
            head_oid: None,
            last_synced_at: None,
            last_error: None,
        }))
    }

    pub fn query_epics(&self, repo_id: Option<&str>) -> Result<Vec<EpicView>, StoreError> {
        let mut sql = String::from(
            "SELECT e.repo_id, e.id, e.title, e.description, e.status, e.priority, e.color,
                    e.created_at, e.updated_at,
                    COALESCE(SUM(CASE WHEN t.deleted_at IS NULL AND t.status = 'done' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN t.deleted_at IS NULL AND t.status != 'cancelled' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN t.deleted_at IS NULL AND t.status IN ('in_progress', 'blocked', 'ready') THEN 1 ELSE 0 END), 0)
             FROM epics e
             LEFT JOIN tasks t ON t.repo_id = e.repo_id AND t.epic_id = e.id
             WHERE e.deleted_at IS NULL",
        );
        let mut values: Vec<rusqlite::types::Value> = Vec::new();
        if let Some(rid) = repo_id {
            sql.push_str(" AND e.repo_id = ?1");
            values.push(rid.to_string().into());
        }
        sql.push_str(
            " GROUP BY e.repo_id, e.id
              ORDER BY COALESCE(e.priority, 99) ASC, e.created_at ASC",
        );

        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(values), |r| {
            let status_s: String = r.get(4)?;
            let prio_opt: Option<i64> = r.get(5)?;
            Ok(EpicView {
                repo_id: r.get(0)?,
                id: r.get(1)?,
                title: r.get(2)?,
                description: r.get(3)?,
                status: parse_epic_status(&status_s),
                priority: prio_opt.and_then(|v| Priority::from_u8(v as u8)),
                color: r.get(6)?,
                created_at: r.get::<_, i64>(7)? as u64,
                updated_at: r.get::<_, i64>(8)? as u64,
                done_count: r.get::<_, i64>(9)? as u64,
                total_count: r.get::<_, i64>(10)? as u64,
                active_count: r.get::<_, i64>(11)? as u64,
            })
        })?;

        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn get_epic(
        &self,
        repo_id: Option<&str>,
        id_or_title: &str,
    ) -> Result<Option<EpicDetail>, StoreError> {
        let needle = id_or_title.trim();
        let epics = self.query_epics(repo_id)?;
        let Some(epic) = epics
            .into_iter()
            .find(|e| e.id == needle || e.title.eq_ignore_ascii_case(needle))
        else {
            return Ok(None);
        };

        let mut nstmt = self.conn.prepare(
            "SELECT id, entity_id, actor, is_agent, body, created_at
             FROM notes
             WHERE repo_id = ?1 AND entity_id = ?2
             ORDER BY created_at ASC, id ASC",
        )?;
        let note_rows = nstmt.query_map(params![&epic.repo_id, &epic.id], |r| {
            let id_s: String = r.get(0)?;
            let ent_s: String = r.get(1)?;
            let id: EntityId = id_s.parse().map_err(|_| rusqlite::Error::InvalidQuery)?;
            let entity_id: EntityId = ent_s.parse().map_err(|_| rusqlite::Error::InvalidQuery)?;
            Ok(Note {
                id,
                entity_id,
                actor: r.get(2)?,
                is_agent: r.get::<_, i64>(3)? != 0,
                body: r.get(4)?,
                created_at: r.get::<_, i64>(5)? as u64,
            })
        })?;
        let mut notes = Vec::new();
        for n in note_rows {
            notes.push(n?);
        }

        let tasks = self.query_tasks(&TaskFilter {
            repo_id: Some(epic.repo_id.clone()),
            epic_id: Some(epic.id.clone()),
            ..Default::default()
        })?;

        Ok(Some(EpicDetail { epic, notes, tasks }))
    }

    pub fn query_tasks(&self, filter: &TaskFilter) -> Result<Vec<TaskView>, StoreError> {
        let mut sql = String::from(
            "SELECT t.repo_id, t.id, t.seq, t.display_id, t.title, t.description,
                    t.status, t.priority, t.epic_id, e.title, e.color,
                    t.blocked_reason, t.blocked_by_json, t.active_agent_json,
                    t.created_at, t.updated_at, t.closed_at,
                    (SELECT COUNT(*) FROM notes n WHERE n.repo_id = t.repo_id AND n.entity_id = t.id)
             FROM tasks t
             LEFT JOIN epics e ON e.repo_id = t.repo_id AND e.id = t.epic_id",
        );

        let mut clauses: Vec<String> = Vec::new();
        let mut values: Vec<rusqlite::types::Value> = Vec::new();

        if let Some(q) = filter
            .query
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let fts_expr = build_fts_query(q);
            if !fts_expr.is_empty() {
                sql.push_str(
                    " INNER JOIN tasks_fts f ON f.repo_id = t.repo_id AND f.task_id = t.id",
                );
                values.push(fts_expr.into());
                clauses.push(format!("tasks_fts MATCH ?{}", values.len()));
            }
        }

        if !filter.include_deleted {
            clauses.push("t.deleted_at IS NULL".to_string());
        }
        if let Some(rid) = &filter.repo_id {
            values.push(rid.clone().into());
            clauses.push(format!("t.repo_id = ?{}", values.len()));
        }
        if let Some(statuses) = &filter.statuses
            && !statuses.is_empty()
        {
            let mut ph = Vec::with_capacity(statuses.len());
            for s in statuses {
                values.push(task_status_str(*s).to_string().into());
                ph.push(format!("?{}", values.len()));
            }
            clauses.push(format!("t.status IN ({})", ph.join(", ")));
        }
        if let Some(eid) = &filter.epic_id {
            values.push(eid.clone().into());
            clauses.push(format!("t.epic_id = ?{}", values.len()));
        }
        if let Some(p) = filter.priority {
            values.push(i64::from(p.as_u8()).into());
            clauses.push(format!("t.priority = ?{}", values.len()));
        }
        if filter.active_only {
            clauses.push("t.active_agent_json IS NOT NULL".to_string());
        }

        if !clauses.is_empty() {
            sql.push_str(" WHERE ");
            sql.push_str(&clauses.join(" AND "));
        }
        sql.push_str(" ORDER BY COALESCE(t.priority, 99) ASC, t.created_at DESC");

        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(values), map_task_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn get_task(
        &self,
        repo_id: Option<&str>,
        id_or_key: &str,
    ) -> Result<Option<TaskDetail>, StoreError> {
        let needle = id_or_key.trim();
        let mut sql = String::from(
            "SELECT t.repo_id, t.id, t.seq, t.display_id, t.title, t.description,
                    t.status, t.priority, t.epic_id, e.title, e.color,
                    t.blocked_reason, t.blocked_by_json, t.active_agent_json,
                    t.created_at, t.updated_at, t.closed_at,
                    (SELECT COUNT(*) FROM notes n WHERE n.repo_id = t.repo_id AND n.entity_id = t.id)
             FROM tasks t
             LEFT JOIN epics e ON e.repo_id = t.repo_id AND e.id = t.epic_id
             WHERE t.deleted_at IS NULL AND (t.id = ?1 OR t.display_id = ?1 COLLATE NOCASE)",
        );
        let mut values: Vec<rusqlite::types::Value> = vec![needle.to_string().into()];
        if let Some(rid) = repo_id {
            values.push(rid.to_string().into());
            sql.push_str(&format!(" AND t.repo_id = ?{}", values.len()));
        }
        sql.push_str(" LIMIT 1");

        let task = self
            .conn
            .query_row(&sql, rusqlite::params_from_iter(values), map_task_row)
            .optional()?;

        let Some(task) = task else {
            return Ok(None);
        };

        let mut nstmt = self.conn.prepare(
            "SELECT id, entity_id, actor, is_agent, body, created_at
             FROM notes
             WHERE repo_id = ?1 AND entity_id = ?2
             ORDER BY created_at ASC, id ASC",
        )?;
        let note_rows = nstmt.query_map(params![&task.repo_id, &task.id], |r| {
            let id_s: String = r.get(0)?;
            let ent_s: String = r.get(1)?;
            let id: EntityId = id_s.parse().map_err(|_| rusqlite::Error::InvalidQuery)?;
            let entity_id: EntityId = ent_s.parse().map_err(|_| rusqlite::Error::InvalidQuery)?;
            Ok(Note {
                id,
                entity_id,
                actor: r.get(2)?,
                is_agent: r.get::<_, i64>(3)? != 0,
                body: r.get(4)?,
                created_at: r.get::<_, i64>(5)? as u64,
            })
        })?;

        let mut notes = Vec::new();
        for n in note_rows {
            notes.push(n?);
        }

        Ok(Some(TaskDetail { task, notes }))
    }
}

fn map_task_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<TaskView> {
    let status_s: String = r.get(6)?;
    let prio_opt: Option<i64> = r.get(7)?;
    let blocked_by_json: String = r.get(12)?;
    let active_agent_json: Option<String> = r.get(13)?;

    let blocked_by: Vec<String> = serde_json::from_str(&blocked_by_json).unwrap_or_default();
    let active_agent: Option<ActiveAgent> = active_agent_json
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok());

    Ok(TaskView {
        repo_id: r.get(0)?,
        id: r.get(1)?,
        seq: r.get::<_, i64>(2)? as u64,
        display_id: r.get(3)?,
        title: r.get(4)?,
        description: r.get(5)?,
        status: parse_task_status(&status_s),
        priority: prio_opt.and_then(|v| Priority::from_u8(v as u8)),
        epic_id: r.get(8)?,
        epic_title: r.get(9)?,
        epic_color: r.get(10)?,
        blocked_reason: r.get(11)?,
        blocked_by,
        active_agent,
        created_at: r.get::<_, i64>(14)? as u64,
        updated_at: r.get::<_, i64>(15)? as u64,
        closed_at: r.get::<_, Option<i64>>(16)?.map(|v| v as u64),
        note_count: r.get::<_, i64>(17)? as u64,
    })
}

fn build_fts_query(raw: &str) -> String {
    raw.split_whitespace()
        .map(|tok| {
            let clean: String = tok
                .chars()
                .filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_')
                .collect();
            clean
        })
        .filter(|s| !s.is_empty())
        .map(|tok| format!("\"{tok}\"*"))
        .collect::<Vec<_>>()
        .join(" ")
}

fn epic_status_str(s: EpicStatus) -> &'static str {
    match s {
        EpicStatus::Planned => "planned",
        EpicStatus::Active => "active",
        EpicStatus::Paused => "paused",
        EpicStatus::Completed => "completed",
    }
}

fn parse_epic_status(s: &str) -> EpicStatus {
    match s {
        "planned" => EpicStatus::Planned,
        "paused" => EpicStatus::Paused,
        "completed" => EpicStatus::Completed,
        _ => EpicStatus::Active,
    }
}

fn task_status_str(s: TaskStatus) -> &'static str {
    match s {
        TaskStatus::Inbox => "inbox",
        TaskStatus::OnHold => "on_hold",
        TaskStatus::Ready => "ready",
        TaskStatus::InProgress => "in_progress",
        TaskStatus::Blocked => "blocked",
        TaskStatus::Done => "done",
        TaskStatus::Cancelled => "cancelled",
    }
}

fn parse_task_status(s: &str) -> TaskStatus {
    match s {
        "inbox" => TaskStatus::Inbox,
        "on_hold" => TaskStatus::OnHold,
        "ready" => TaskStatus::Ready,
        "in_progress" => TaskStatus::InProgress,
        "blocked" => TaskStatus::Blocked,
        "done" => TaskStatus::Done,
        "cancelled" => TaskStatus::Cancelled,
        _ => TaskStatus::Inbox,
    }
}
