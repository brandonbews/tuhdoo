//! Pure domain model, Hybrid Logical Clock (HLC), per-field CRDT merge, and
//! display-ID resolution for tuhdoo v2.

pub mod codec;
pub mod hlc;
pub mod merge;
pub mod model;

/// Schema version written to `meta.json` inside `refs/tuhdoo/data`.
pub const SCHEMA_VERSION: u32 = 1;

/// Hidden Git ref storing canonical tuhdoo data per repository.
pub const DATA_REF: &str = "refs/tuhdoo/data";

pub use codec::CodecError;
pub use hlc::{Hlc, HlcClock, Lww, system_now_ms};
pub use merge::{
    backfill_missing_epic_ids, merge_epic, merge_meta, merge_notes, merge_states, merge_task,
};
pub use model::{
    ActiveAgent, EntityId, Epic, EpicStatus, LABEL_COLORS, LabelDef, Meta, Note, Priority,
    RepoState, Task, TaskStatus, default_label_color, derive_prefix_from_repo_name,
    format_display_id, format_epic_display_id, is_valid_hex_color, normalize_label,
    normalize_labels, normalize_prefix,
};
