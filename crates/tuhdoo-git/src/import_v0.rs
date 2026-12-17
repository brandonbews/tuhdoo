//! One-time migration importer from tuhdoo v0 (`refs/heads/tuhdoo` event log)
//! into a v1 `RepoState` (`refs/tuhdoo/data`).

use crate::error::GitError;
use crate::plumbing::GitRepo;
use serde_json::Value;
use std::collections::HashMap;
use std::str::FromStr;
use tuhdoo_core::{EntityId, Hlc, Note, Priority, RepoState, Task, TaskStatus};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct V0ImportReport {
    pub events_read: usize,
    pub tasks_imported: usize,
    pub notes_imported: usize,
}

struct RawEvent {
    id: EntityId,
    kind: String,
    actor: String,
    machine: String,
    task_key: String,
    data: Value,
}

/// Replay a legacy tuhdoo v0 event branch (e.g. `refs/heads/tuhdoo` or `origin/tuhdoo`)
/// directly from Git objects and produce an equivalent v1 `RepoState`.
pub fn import_v0_branch(
    source_repo: &GitRepo,
    source_rev: &str,
    prefix: &str,
) -> Result<(RepoState, V0ImportReport), GitError> {
    let blobs = source_repo.read_tree_blobs(source_rev)?;
    let mut events = Vec::new();

    for (path, bytes) in blobs {
        if !path.starts_with("events/") || !path.ends_with(".json") {
            continue;
        }
        let Ok(v) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        let Some(id_str) = v.get("id").and_then(Value::as_str) else {
            continue;
        };
        let Ok(id) = EntityId::from_str(id_str) else {
            continue;
        };
        let kind = v
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let actor = v
            .get("actor")
            .and_then(Value::as_str)
            .unwrap_or("v0")
            .to_string();
        let machine = v
            .get("machine")
            .and_then(Value::as_str)
            .unwrap_or("v0-import")
            .to_string();
        let task_key = v
            .get("task")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let data = v.get("data").cloned().unwrap_or(Value::Null);
        events.push(RawEvent {
            id,
            kind,
            actor,
            machine,
            task_key,
            data,
        });
    }

    // Chronological order by ULID timestamp + ULID tie-breaker
    events.sort_by_key(|e| (e.id.timestamp_ms(), e.id));

    let mut state = RepoState::new(prefix);
    let mut key_to_id: HashMap<String, EntityId> = HashMap::new();
    let mut pending_deps: Vec<(EntityId, Vec<String>, Hlc)> = Vec::new();
    let mut logical_counter: u32 = 0;
    let mut notes_imported = 0usize;

    for ev in &events {
        logical_counter = logical_counter.saturating_add(1);
        let wall_ms = ev.id.timestamp_ms();
        let ts = Hlc::new(wall_ms, logical_counter, ev.machine.clone());

        match ev.kind.as_str() {
            "task.created" => {
                if ev.task_key.is_empty() {
                    continue;
                }
                let entity_id = *key_to_id
                    .entry(ev.task_key.clone())
                    .or_insert_with(|| v1_key_to_entity_id(&ev.task_key, wall_ms));
                let title = ev
                    .data
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("(untitled)")
                    .to_string();
                let desc = ev
                    .data
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let status = ev
                    .data
                    .get("status")
                    .and_then(Value::as_str)
                    .map(map_v1_status)
                    .unwrap_or(TaskStatus::Ready);
                let prio = map_v1_priority(ev.data.get("priority"));

                let (seq, display_id) = state.meta.allocate_seq();
                let mut task = Task::new(entity_id, seq, display_id, title, status, ts.clone());
                task.description.value = desc;
                task.priority.value = prio;
                if status.is_terminal() {
                    task.closed_at.value = Some(wall_ms);
                }
                state.tasks.insert(entity_id, task);

                if let Some(deps) = parse_string_array(ev.data.get("depends_on"))
                    && !deps.is_empty()
                {
                    pending_deps.push((entity_id, deps, ts));
                }
            }

            "task.updated" => {
                let Some(&entity_id) = key_to_id.get(&ev.task_key) else {
                    continue;
                };
                let Some(task) = state.tasks.get_mut(&entity_id) else {
                    continue;
                };
                if let Some(title) = ev.data.get("title").and_then(Value::as_str) {
                    task.title.set(title.to_string(), ts.clone());
                }
                if let Some(desc) = ev.data.get("description").and_then(Value::as_str) {
                    task.description.set(desc.to_string(), ts.clone());
                }
                if let Some(status_str) = ev.data.get("status").and_then(Value::as_str) {
                    let next = map_v1_status(status_str);
                    let was_term = task.status.value.is_terminal();
                    let is_term = next.is_terminal();
                    task.status.set(next, ts.clone());
                    if !was_term && is_term {
                        task.closed_at.set(Some(wall_ms), ts.clone());
                    } else if was_term && !is_term {
                        task.closed_at.set(None, ts.clone());
                    }
                }
                if let Some(prio_val) = ev.data.get("priority")
                    && !prio_val.is_null()
                {
                    task.priority
                        .set(map_v1_priority(Some(prio_val)), ts.clone());
                }
                if let Some(deps) = parse_string_array(ev.data.get("depends_on")) {
                    pending_deps.push((entity_id, deps, ts));
                }
            }

            "note.added" => {
                let Some(&entity_id) = key_to_id.get(&ev.task_key) else {
                    continue;
                };
                let Some(text) = ev
                    .data
                    .get("text")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                else {
                    continue;
                };
                let is_agent = ev.actor.contains('/');
                state.add_note(Note::new(
                    ev.id,
                    entity_id,
                    ev.actor.clone(),
                    is_agent,
                    text.to_string(),
                    wall_ms,
                ));
                notes_imported += 1;
            }

            "run.finished" => {
                let Some(&entity_id) = key_to_id.get(&ev.task_key) else {
                    continue;
                };
                let summary = ev
                    .data
                    .get("summary")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if !summary.is_empty() {
                    let outcome = ev
                        .data
                        .get("outcome")
                        .and_then(Value::as_str)
                        .unwrap_or("finished");
                    state.add_note(Note::new(
                        ev.id,
                        entity_id,
                        ev.actor.clone(),
                        true,
                        format!("[v0 run: {outcome}] {summary}"),
                        wall_ms,
                    ));
                    notes_imported += 1;
                }
            }

            _ => {}
        }
    }

    // Resolve v1 `depends_on` edges into v2 `blocked_by` ULIDs
    for (task_id, dep_keys, ts) in pending_deps {
        let mut resolved: Vec<EntityId> = dep_keys
            .iter()
            .filter_map(|k| key_to_id.get(k).copied())
            .collect();
        resolved.sort();
        resolved.dedup();
        if let Some(task) = state.tasks.get_mut(&task_id)
            && ts >= task.blocked_by.ts
        {
            task.blocked_by.value = resolved;
            task.blocked_by.ts = ts;
        }
    }

    let report = V0ImportReport {
        events_read: events.len(),
        tasks_imported: state.tasks.len(),
        notes_imported,
    };
    Ok((state, report))
}

fn map_v1_status(s: &str) -> TaskStatus {
    match s {
        "inbox" => TaskStatus::Inbox,
        "held" => TaskStatus::OnHold,
        "open" => TaskStatus::Ready,
        "done" => TaskStatus::Done,
        "cancelled" => TaskStatus::Cancelled,
        _ => TaskStatus::Ready,
    }
}

fn map_v1_priority(v: Option<&Value>) -> Option<Priority> {
    let n = v?.as_u64()?;
    let clamped = (n.min(3)) as u8;
    Priority::from_u8(clamped)
}

fn parse_string_array(v: Option<&Value>) -> Option<Vec<String>> {
    let arr = v?.as_array()?;
    Some(
        arr.iter()
            .filter_map(Value::as_str)
            .map(ToOwned::to_owned)
            .collect(),
    )
}

fn v1_key_to_entity_id(key: &str, fallback_ms: u64) -> EntityId {
    let trimmed = key
        .strip_prefix("t-")
        .or_else(|| key.strip_prefix("tuh-"))
        .unwrap_or(key);
    if let Ok(id) = EntityId::from_str(trimmed) {
        return id;
    }
    let h1 = fnv1a_64(b"v1-key-1", key.as_bytes());
    let h2 = fnv1a_64(b"v1-key-2", key.as_bytes());
    let rand_80 = ((u128::from(h1) << 16) | u128::from(h2 & 0xFFFF)) & ((1u128 << 80) - 1);
    EntityId::from_parts(fallback_ms, rand_80)
}

fn fnv1a_64(domain: &[u8], bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in domain.iter().chain(bytes.iter()) {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}
