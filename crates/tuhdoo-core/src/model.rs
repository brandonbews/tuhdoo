//! Core domain entities for tuhdoo v2.

use crate::SCHEMA_VERSION;
use crate::hlc::{Hlc, Lww};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fmt;
use std::str::FromStr;
use ulid::Ulid;

/// Strongly-typed ULID identifier shared by epics, tasks, and notes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct EntityId(pub Ulid);

impl EntityId {
    /// Generate a fresh ULID stamped with `now_ms`.
    pub fn new_at(now_ms: u64) -> Self {
        let dt = std::time::UNIX_EPOCH + std::time::Duration::from_millis(now_ms);
        Self(Ulid::from_datetime(dt))
    }

    /// Generate a fresh ULID at the current system time.
    pub fn new() -> Self {
        Self(Ulid::new())
    }

    /// Construct a deterministic EntityId from a timestamp and 80 random bits.
    /// Used for idempotent system-generated conflict notes.
    pub fn from_parts(timestamp_ms: u64, random_u128: u128) -> Self {
        Self(Ulid::from_parts(timestamp_ms, random_u128))
    }

    pub fn timestamp_ms(&self) -> u64 {
        self.0.timestamp_ms()
    }
}

impl Default for EntityId {
    fn default() -> Self {
        Self::new()
    }
}

impl fmt::Display for EntityId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

impl FromStr for EntityId {
    type Err = ulid::DecodeError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Ulid::from_str(s).map(Self)
    }
}

/// Palette used for deterministic default colors on newly registered labels.
pub const LABEL_COLORS: &[&str] = &[
    "#a855f7", "#10b981", "#3b82f6", "#f59e0b", "#ec4899", "#06b6d4", "#ef4444", "#8b5cf6",
];

/// Normalize a single label into a lowercase URL-safe slug (max 48 chars).
/// Returns `None` if no valid characters remain.
pub fn normalize_label(raw: &str) -> Option<String> {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.trim().chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() || matches!(lower, '_' | ':' | '/' | '.') {
            out.push(lower);
            prev_dash = false;
        } else if (lower.is_whitespace() || lower == '-') && !out.is_empty() && !prev_dash {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 48 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

/// Normalize, deduplicate, and sort a collection of raw label strings.
pub fn normalize_labels<I, S>(raw: I) -> Vec<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut labels: Vec<String> = raw
        .into_iter()
        .filter_map(|s| normalize_label(s.as_ref()))
        .collect();
    labels.sort();
    labels.dedup();
    labels
}

/// Pick a deterministic default hex color for a label name.
pub fn default_label_color(name: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in name.as_bytes() {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    LABEL_COLORS[(hash as usize) % LABEL_COLORS.len()].to_string()
}

/// Validate a CSS hex color (`#RGB` or `#RRGGBB`).
pub fn is_valid_hex_color(raw: &str) -> bool {
    let Some(hex) = raw.strip_prefix('#') else {
        return false;
    };
    (hex.len() == 3 || hex.len() == 6) && hex.chars().all(|c| c.is_ascii_hexdigit())
}

/// Repository-level label definition stored in `meta.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LabelDef {
    pub color: Lww<String>,
    #[serde(default)]
    pub deleted_at: Lww<Option<u64>>,
}

impl LabelDef {
    pub fn is_deleted(&self) -> bool {
        self.deleted_at.value.is_some()
    }

    pub fn max_hlc(&self) -> &Hlc {
        let Self { color, deleted_at } = self;
        if color.ts >= deleted_at.ts {
            &color.ts
        } else {
            &deleted_at.ts
        }
    }
}

/// Repository metadata stored in `meta.json` on `refs/tuhdoo/data`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Meta {
    pub schema_version: u32,
    pub prefix: String,
    pub next_seq: u64,
    #[serde(default)]
    pub next_epic_seq: u64,
    #[serde(default)]
    pub color: Lww<Option<String>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub labels: BTreeMap<String, LabelDef>,
}

impl Meta {
    pub fn new(prefix: impl Into<String>) -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            prefix: normalize_prefix(&prefix.into()),
            next_seq: 1,
            next_epic_seq: 1,
            color: Lww::default(),
            labels: BTreeMap::new(),
        }
    }

    pub fn max_hlc(&self) -> Option<&Hlc> {
        let Self {
            schema_version: _,
            prefix: _,
            next_seq: _,
            next_epic_seq: _,
            color,
            labels,
        } = self;
        (!color.ts.is_zero())
            .then_some(&color.ts)
            .into_iter()
            .chain(labels.values().map(LabelDef::max_hlc))
            .max()
    }

    /// Allocate the next task display ID and increment `next_seq`.
    pub fn allocate_seq(&mut self) -> (u64, String) {
        let seq = self.next_seq.max(1);
        self.next_seq = seq + 1;
        let display_id = format_display_id(&self.prefix, seq);
        (seq, display_id)
    }

    /// Allocate the next epic display ID and increment `next_epic_seq`.
    pub fn allocate_epic_seq(&mut self) -> (u64, String) {
        let seq = self.next_epic_seq.max(1);
        self.next_epic_seq = seq + 1;
        let display_id = format_epic_display_id(&self.prefix, seq);
        (seq, display_id)
    }

    /// Ensure `name` is registered in `self.labels`, updating its color if explicitly provided
    /// and clearing any deletion tombstone.
    pub fn ensure_label(&mut self, name: &str, color: Option<&str>, ts: &Hlc) -> Option<String> {
        let norm = normalize_label(name)?;
        let valid_color = color.map(str::trim).filter(|s| is_valid_hex_color(s));
        match self.labels.get_mut(&norm) {
            Some(def) => {
                if let Some(c) = valid_color {
                    def.color.set(c.to_string(), ts.clone());
                }
                if def.is_deleted() {
                    def.deleted_at.set(None, ts.clone());
                }
            }
            None => {
                let chosen = valid_color
                    .map(ToOwned::to_owned)
                    .unwrap_or_else(|| default_label_color(&norm));
                self.labels.insert(
                    norm.clone(),
                    LabelDef {
                        color: Lww::new(chosen, ts.clone()),
                        deleted_at: Lww::new(None, ts.clone()),
                    },
                );
            }
        }
        Some(norm)
    }

    /// Ensure every label in `names` is registered in `self.labels`.
    pub fn ensure_labels(&mut self, names: &[String], ts: &Hlc) {
        for name in names {
            self.ensure_label(name, None, ts);
        }
    }
}

/// Normalize a repository prefix (e.g. `"tuhdoo"` -> `"TUH"` if needed, or uppercase ASCII).
pub fn normalize_prefix(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .take(6)
        .collect();
    if cleaned.is_empty() {
        "TSK".to_string()
    } else {
        cleaned
    }
}

/// Format a human-readable task display ID like `TUH-14`.
pub fn format_display_id(prefix: &str, seq: u64) -> String {
    format!("{prefix}-{seq}")
}

/// Format a human-readable epic display ID like `TUH-E1`.
pub fn format_epic_display_id(prefix: &str, seq: u64) -> String {
    format!("{prefix}-E{seq}")
}

/// Derive a default 3-letter prefix from a repository name (e.g. `"tuhdoo"` -> `"TUH"`).
pub fn derive_prefix_from_repo_name(repo_name: &str) -> String {
    let alpha: String = repo_name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .take(3)
        .collect();
    if alpha.is_empty() {
        "TSK".to_string()
    } else {
        alpha
    }
}

/// Task/Epic priority: `0` (Urgent) through `3` (Low).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(u8)]
pub enum Priority {
    Urgent = 0,
    High = 1,
    Medium = 2,
    Low = 3,
}

impl Priority {
    pub fn as_u8(self) -> u8 {
        self as u8
    }

    pub fn from_u8(v: u8) -> Option<Self> {
        match v {
            0 => Some(Self::Urgent),
            1 => Some(Self::High),
            2 => Some(Self::Medium),
            3 => Some(Self::Low),
            _ => None,
        }
    }
}

impl Serialize for Priority {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_u8(self.as_u8())
    }
}

impl<'de> Deserialize<'de> for Priority {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let v = u8::deserialize(deserializer)?;
        Self::from_u8(v).ok_or_else(|| {
            serde::de::Error::custom(format!("invalid priority {v}, expected 0..=3"))
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EpicStatus {
    Planned,
    Active,
    Paused,
    Completed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    Inbox,
    OnHold,
    Ready,
    InProgress,
    Blocked,
    Done,
    Cancelled,
}

impl TaskStatus {
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Done | Self::Cancelled)
    }
}

/// Lightweight attribution of an agent currently working on a task.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct ActiveAgent {
    pub name: String,
    pub machine: String,
    pub started_at: u64,
}

/// First-class Epic (Linear "Project" equivalent).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Epic {
    pub id: EntityId,
    pub created_at: u64,
    #[serde(default)]
    pub seq: Lww<u64>,
    #[serde(default)]
    pub display_id: Lww<String>,
    pub title: Lww<String>,
    pub description: Lww<String>,
    pub status: Lww<EpicStatus>,
    pub priority: Lww<Option<Priority>>,
    pub color: Lww<Option<String>>,
    pub deleted_at: Lww<Option<u64>>,
}

impl Epic {
    pub fn new(
        id: EntityId,
        seq: u64,
        display_id: impl Into<String>,
        title: impl Into<String>,
        ts: Hlc,
    ) -> Self {
        let created_at = ts.wall_ms;
        Self {
            id,
            created_at,
            seq: Lww::new(seq, ts.clone()),
            display_id: Lww::new(display_id.into(), ts.clone()),
            title: Lww::new(title.into(), ts.clone()),
            description: Lww::new(String::new(), ts.clone()),
            status: Lww::new(EpicStatus::Active, ts.clone()),
            priority: Lww::new(None, ts.clone()),
            color: Lww::new(None, ts.clone()),
            deleted_at: Lww::new(None, ts),
        }
    }

    pub fn has_display_id(&self) -> bool {
        self.seq.value > 0 && !self.display_id.value.is_empty()
    }

    pub fn updated_at(&self) -> u64 {
        [
            self.created_at,
            self.seq.ts.wall_ms,
            self.display_id.ts.wall_ms,
            self.title.ts.wall_ms,
            self.description.ts.wall_ms,
            self.status.ts.wall_ms,
            self.priority.ts.wall_ms,
            self.color.ts.wall_ms,
            self.deleted_at.ts.wall_ms,
        ]
        .into_iter()
        .max()
        .unwrap_or(self.created_at)
    }

    pub fn is_deleted(&self) -> bool {
        self.deleted_at.value.is_some()
    }

    pub fn max_hlc(&self) -> &Hlc {
        let Self {
            id: _,
            created_at: _,
            seq,
            display_id,
            title,
            description,
            status,
            priority,
            color,
            deleted_at,
        } = self;
        [
            &seq.ts,
            &display_id.ts,
            &title.ts,
            &description.ts,
            &status.ts,
            &priority.ts,
            &color.ts,
            &deleted_at.ts,
        ]
        .into_iter()
        .max()
        .expect("epic has at least one LWW field")
    }
}

/// Core task entity stored at `tasks/<ulid>.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Task {
    pub id: EntityId,
    pub created_at: u64,
    pub seq: Lww<u64>,
    pub display_id: Lww<String>,
    pub title: Lww<String>,
    pub description: Lww<String>,
    pub status: Lww<TaskStatus>,
    pub priority: Lww<Option<Priority>>,
    pub epic_id: Lww<Option<EntityId>>,
    pub blocked_reason: Lww<Option<String>>,
    pub blocked_by: Lww<Vec<EntityId>>,
    #[serde(default)]
    pub labels: Lww<Vec<String>>,
    pub active_agent: Lww<Option<ActiveAgent>>,
    pub closed_at: Lww<Option<u64>>,
    pub deleted_at: Lww<Option<u64>>,
}

impl Task {
    pub fn new(
        id: EntityId,
        seq: u64,
        display_id: impl Into<String>,
        title: impl Into<String>,
        status: TaskStatus,
        ts: Hlc,
    ) -> Self {
        let created_at = ts.wall_ms;
        let closed = if status.is_terminal() {
            Some(created_at)
        } else {
            None
        };
        Self {
            id,
            created_at,
            seq: Lww::new(seq, ts.clone()),
            display_id: Lww::new(display_id.into(), ts.clone()),
            title: Lww::new(title.into(), ts.clone()),
            description: Lww::new(String::new(), ts.clone()),
            status: Lww::new(status, ts.clone()),
            priority: Lww::new(None, ts.clone()),
            epic_id: Lww::new(None, ts.clone()),
            blocked_reason: Lww::new(None, ts.clone()),
            blocked_by: Lww::new(Vec::new(), ts.clone()),
            labels: Lww::new(Vec::new(), ts.clone()),
            active_agent: Lww::new(None, ts.clone()),
            closed_at: Lww::new(closed, ts.clone()),
            deleted_at: Lww::new(None, ts),
        }
    }

    pub fn updated_at(&self) -> u64 {
        [
            self.created_at,
            self.seq.ts.wall_ms,
            self.display_id.ts.wall_ms,
            self.title.ts.wall_ms,
            self.description.ts.wall_ms,
            self.status.ts.wall_ms,
            self.priority.ts.wall_ms,
            self.epic_id.ts.wall_ms,
            self.blocked_reason.ts.wall_ms,
            self.blocked_by.ts.wall_ms,
            self.labels.ts.wall_ms,
            self.active_agent.ts.wall_ms,
            self.closed_at.ts.wall_ms,
            self.deleted_at.ts.wall_ms,
        ]
        .into_iter()
        .max()
        .unwrap_or(self.created_at)
    }

    pub fn is_deleted(&self) -> bool {
        self.deleted_at.value.is_some()
    }

    pub fn max_hlc(&self) -> &Hlc {
        let Self {
            id: _,
            created_at: _,
            seq,
            display_id,
            title,
            description,
            status,
            priority,
            epic_id,
            blocked_reason,
            blocked_by,
            labels,
            active_agent,
            closed_at,
            deleted_at,
        } = self;
        [
            &seq.ts,
            &display_id.ts,
            &title.ts,
            &description.ts,
            &status.ts,
            &priority.ts,
            &epic_id.ts,
            &blocked_reason.ts,
            &blocked_by.ts,
            &labels.ts,
            &active_agent.ts,
            &closed_at.ts,
            &deleted_at.ts,
        ]
        .into_iter()
        .max()
        .expect("task has at least one LWW field")
    }
}

/// Immutable append-only note on a task or epic (`notes/<entity_ulid>.jsonl`).
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct Note {
    pub id: EntityId,
    pub entity_id: EntityId,
    pub actor: String,
    pub is_agent: bool,
    pub body: String,
    pub created_at: u64,
}

impl Note {
    pub fn new(
        id: EntityId,
        entity_id: EntityId,
        actor: impl Into<String>,
        is_agent: bool,
        body: impl Into<String>,
        created_at: u64,
    ) -> Self {
        Self {
            id,
            entity_id,
            actor: actor.into(),
            is_agent,
            body: body.into(),
            created_at,
        }
    }
}

/// Full in-memory projection of a repository's `refs/tuhdoo/data` tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepoState {
    pub meta: Meta,
    pub epics: BTreeMap<EntityId, Epic>,
    pub tasks: BTreeMap<EntityId, Task>,
    pub notes: BTreeMap<EntityId, Vec<Note>>,
}

impl RepoState {
    pub fn new(prefix: impl Into<String>) -> Self {
        Self {
            meta: Meta::new(prefix),
            epics: BTreeMap::new(),
            tasks: BTreeMap::new(),
            notes: BTreeMap::new(),
        }
    }

    /// Add a note to an entity, keeping notes deduplicated and deterministically sorted.
    pub fn add_note(&mut self, note: Note) {
        let list = self.notes.entry(note.entity_id).or_default();
        if !list.iter().any(|n| n.id == note.id) {
            list.push(note);
            list.sort_by_key(|a| (a.created_at, a.id));
        }
    }

    /// Highest HLC timestamp across every LWW field in meta, epics, and tasks.
    pub fn max_hlc(&self) -> Option<&Hlc> {
        self.meta
            .max_hlc()
            .into_iter()
            .chain(self.epics.values().map(Epic::max_hlc))
            .chain(self.tasks.values().map(Task::max_hlc))
            .max()
    }

    /// Find a task by either its ULID (with or without legacy `tuh-`/`t-` prefix)
    /// or its display ID (case-insensitive).
    pub fn find_task(&self, id_or_key: &str) -> Option<&Task> {
        let needle = id_or_key.trim();
        let ulid_candidate = needle
            .strip_prefix("tuh-")
            .or_else(|| needle.strip_prefix("t-"))
            .unwrap_or(needle);
        if let Ok(ulid) = EntityId::from_str(ulid_candidate)
            && let Some(t) = self.tasks.get(&ulid)
        {
            return Some(t);
        }
        self.tasks
            .values()
            .find(|t| t.display_id.value.eq_ignore_ascii_case(needle))
    }

    /// Find an epic by either its ULID or its display ID (case-insensitive).
    pub fn find_epic(&self, id_or_key: &str) -> Option<&Epic> {
        let needle = id_or_key.trim();
        if needle.is_empty() {
            return None;
        }
        if let Ok(ulid) = EntityId::from_str(needle)
            && let Some(e) = self.epics.get(&ulid)
        {
            return Some(e);
        }
        self.epics.values().find(|e| {
            !e.display_id.value.is_empty() && e.display_id.value.eq_ignore_ascii_case(needle)
        })
    }

    /// Deterministically backfill `seq` and `display_id` on any untouched legacy epics
    /// and advance `meta.next_epic_seq` past the highest assigned sequence number.
    pub fn backfill_missing_epic_ids(&mut self) -> bool {
        crate::merge::backfill_missing_epic_ids(&mut self.meta, &mut self.epics)
    }

    /// Compute the effective `(seq, display_id)` for every epic in this state without
    /// mutating it, applying deterministic backfill to untouched legacy epics.
    pub fn resolved_epic_display_ids(&self) -> BTreeMap<EntityId, (u64, String)> {
        if self.epics.values().all(Epic::has_display_id) {
            return self
                .epics
                .iter()
                .map(|(&id, e)| (id, (e.seq.value, e.display_id.value.clone())))
                .collect();
        }
        let mut meta = self.meta.clone();
        let mut epics = self.epics.clone();
        crate::merge::backfill_missing_epic_ids(&mut meta, &mut epics);
        epics
            .into_iter()
            .map(|(id, e)| (id, (e.seq.value, e.display_id.value)))
            .collect()
    }
}
