//! Canonical JSON and JSONL codecs and Git tree path helpers for `refs/tuhdoo/data`.

use crate::model::{EntityId, Epic, Meta, Note, Task};
use std::collections::BTreeMap;
use thiserror::Error;

pub const META_PATH: &str = "meta.json";
pub const EPICS_DIR: &str = "epics";
pub const TASKS_DIR: &str = "tasks";
pub const NOTES_DIR: &str = "notes";

#[derive(Debug, Error)]
pub enum CodecError {
    #[error("json codec error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("invalid utf-8 in jsonl notes: {0}")]
    Utf8(#[from] std::str::Utf8Error),
}

pub fn epic_path(id: EntityId) -> String {
    format!("{EPICS_DIR}/{id}.json")
}

pub fn task_path(id: EntityId) -> String {
    format!("{TASKS_DIR}/{id}.json")
}

pub fn notes_path(entity_id: EntityId) -> String {
    format!("{NOTES_DIR}/{entity_id}.jsonl")
}

pub fn encode_meta(meta: &Meta) -> Result<Vec<u8>, CodecError> {
    let mut bytes = serde_json::to_vec_pretty(meta)?;
    bytes.push(b'\n');
    Ok(bytes)
}

pub fn decode_meta(bytes: &[u8]) -> Result<Meta, CodecError> {
    Ok(serde_json::from_slice(bytes)?)
}

pub fn encode_epic(epic: &Epic) -> Result<Vec<u8>, CodecError> {
    let mut bytes = serde_json::to_vec_pretty(epic)?;
    bytes.push(b'\n');
    Ok(bytes)
}

pub fn decode_epic(bytes: &[u8]) -> Result<Epic, CodecError> {
    Ok(serde_json::from_slice(bytes)?)
}

pub fn encode_task(task: &Task) -> Result<Vec<u8>, CodecError> {
    let mut bytes = serde_json::to_vec_pretty(task)?;
    bytes.push(b'\n');
    Ok(bytes)
}

pub fn decode_task(bytes: &[u8]) -> Result<Task, CodecError> {
    Ok(serde_json::from_slice(bytes)?)
}

/// Encode notes for a single entity as sorted, deduplicated JSONL.
pub fn encode_notes_jsonl(notes: &[Note]) -> Result<Vec<u8>, CodecError> {
    let mut by_id: BTreeMap<EntityId, &Note> = BTreeMap::new();
    for note in notes {
        by_id
            .entry(note.id)
            .and_modify(|existing| {
                if note > *existing {
                    *existing = note;
                }
            })
            .or_insert(note);
    }
    let mut sorted: Vec<&Note> = by_id.into_values().collect();
    sorted.sort_by_key(|a| (a.created_at, a.id));

    let mut out = Vec::new();
    for note in sorted {
        serde_json::to_writer(&mut out, note)?;
        out.push(b'\n');
    }
    Ok(out)
}

/// Decode notes from a JSONL blob, skipping blank lines, sorted and deduplicated by `id`.
pub fn decode_notes_jsonl(bytes: &[u8]) -> Result<Vec<Note>, CodecError> {
    let text = std::str::from_utf8(bytes)?;
    let mut by_id: BTreeMap<EntityId, Note> = BTreeMap::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let note = serde_json::from_str::<Note>(trimmed)?;
        by_id
            .entry(note.id)
            .and_modify(|existing| {
                if note > *existing {
                    *existing = note.clone();
                }
            })
            .or_insert(note);
    }
    let mut notes: Vec<Note> = by_id.into_values().collect();
    notes.sort_by_key(|a| (a.created_at, a.id));
    Ok(notes)
}
