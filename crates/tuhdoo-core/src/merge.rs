//! Deterministic per-field CRDT merge for `Epic`, `Task`, `Note`, and `RepoState`.

use crate::SCHEMA_VERSION;
use crate::hlc::{Hlc, Lww};
use crate::model::{
    EntityId, Epic, LabelDef, Meta, Note, RepoState, Task, format_display_id,
    format_epic_display_id, normalize_labels,
};
use std::collections::BTreeMap;

/// Merge two `Meta` headers deterministically (commutative, associative, idempotent).
pub fn merge_meta(a: &Meta, b: &Meta) -> Meta {
    let prefix = if a.prefix <= b.prefix {
        a.prefix.clone()
    } else {
        b.prefix.clone()
    };
    let mut labels: BTreeMap<String, LabelDef> = BTreeMap::new();
    for (k, v) in &a.labels {
        labels.insert(k.clone(), v.clone());
    }
    for (k, v) in &b.labels {
        match labels.get(k) {
            Some(existing) => {
                labels.insert(
                    k.clone(),
                    LabelDef {
                        color: existing.color.merge(&v.color),
                        deleted_at: existing.deleted_at.merge(&v.deleted_at),
                    },
                );
            }
            None => {
                labels.insert(k.clone(), v.clone());
            }
        }
    }
    Meta {
        schema_version: a.schema_version.max(b.schema_version).max(SCHEMA_VERSION),
        prefix,
        next_seq: a.next_seq.max(b.next_seq).max(1),
        next_epic_seq: a.next_epic_seq.max(b.next_epic_seq).max(1),
        color: a.color.merge(&b.color),
        labels,
    }
}

/// Merge two versions of the same `Epic` per field using LWW-HLC.
///
/// If both sides concurrently modified `description` (relative to `base`, if
/// provided), the overwritten non-empty text is preserved as a deterministic
/// system note pushed into `conflict_notes`.
pub fn merge_epic(base: Option<&Epic>, a: &Epic, b: &Epic, conflict_notes: &mut Vec<Note>) -> Epic {
    debug_assert_eq!(a.id, b.id);
    if let Some(note) = maybe_conflict_note(
        a.id,
        base.map(|x| &x.description),
        &a.description,
        &b.description,
    ) {
        conflict_notes.push(note);
    }
    let (seq, display_id) = merge_display_id_pair(&a.seq, &a.display_id, &b.seq, &b.display_id);
    Epic {
        id: a.id,
        created_at: a.created_at.min(b.created_at),
        seq,
        display_id,
        title: a.title.merge(&b.title),
        description: a.description.merge(&b.description),
        status: a.status.merge(&b.status),
        priority: a.priority.merge(&b.priority),
        color: a.color.merge(&b.color),
        deleted_at: a.deleted_at.merge(&b.deleted_at),
    }
}

/// Merge two versions of the same `Task` per field using LWW-HLC.
///
/// If both sides concurrently modified `description` (relative to `base`, if
/// provided), the overwritten non-empty text is preserved as a deterministic
/// system note pushed into `conflict_notes`.
pub fn merge_task(base: Option<&Task>, a: &Task, b: &Task, conflict_notes: &mut Vec<Note>) -> Task {
    debug_assert_eq!(a.id, b.id);
    if let Some(note) = maybe_conflict_note(
        a.id,
        base.map(|x| &x.description),
        &a.description,
        &b.description,
    ) {
        conflict_notes.push(note);
    }

    let mut blocked_by =
        canonicalize_blocked_by(&a.blocked_by).merge(&canonicalize_blocked_by(&b.blocked_by));
    blocked_by.value.sort();
    blocked_by.value.dedup();

    let labels = canonicalize_labels(&a.labels).merge(&canonicalize_labels(&b.labels));

    let (seq, display_id) = merge_display_id_pair(&a.seq, &a.display_id, &b.seq, &b.display_id);
    Task {
        id: a.id,
        created_at: a.created_at.min(b.created_at),
        seq,
        display_id,
        title: a.title.merge(&b.title),
        description: a.description.merge(&b.description),
        status: a.status.merge(&b.status),
        priority: a.priority.merge(&b.priority),
        epic_id: a.epic_id.merge(&b.epic_id),
        blocked_reason: a.blocked_reason.merge(&b.blocked_reason),
        blocked_by,
        labels,
        active_agent: a.active_agent.merge(&b.active_agent),
        closed_at: a.closed_at.merge(&b.closed_at),
        deleted_at: a.deleted_at.merge(&b.deleted_at),
    }
}

/// Set-union merge of two note slices, ordered deterministically by `(created_at, id)`.
///
/// If two synthetic inputs carry the same `Note.id`, picks the higher record
/// deterministically so commutativity and associativity hold unconditionally.
pub fn merge_notes(a: &[Note], b: &[Note]) -> Vec<Note> {
    let mut by_id: BTreeMap<EntityId, Note> = BTreeMap::new();
    for note in a.iter().chain(b.iter()) {
        by_id
            .entry(note.id)
            .and_modify(|existing| {
                if *note > *existing {
                    *existing = note.clone();
                }
            })
            .or_insert_with(|| note.clone());
    }
    let mut out: Vec<Note> = by_id.into_values().collect();
    out.sort_by_key(|x| (x.created_at, x.id));
    out
}

/// Merge two `RepoState` trees, optionally using their common ancestor `base`.
///
/// Guarantees:
/// - Commutative (`merge_states(base, A, B) == merge_states(base, B, A)`)
/// - Idempotent (`merge_states(None, M, M) == M` for any merged state `M`)
/// - Zero duplicate task `seq` / `display_id` values after merge
/// - Concurrent offline description edits never silently drop text
pub fn merge_states(base: Option<&RepoState>, left: &RepoState, right: &RepoState) -> RepoState {
    let mut meta = merge_meta(&left.meta, &right.meta);
    let mut conflict_notes = Vec::new();

    // Merge epics
    let mut epics: BTreeMap<EntityId, Epic> = BTreeMap::new();
    for (&id, epic) in &left.epics {
        epics.insert(id, epic.clone());
    }
    for (&id, right_epic) in &right.epics {
        match epics.get(&id) {
            Some(left_epic) => {
                let base_epic = base.and_then(|b| b.epics.get(&id));
                let merged = merge_epic(base_epic, left_epic, right_epic, &mut conflict_notes);
                epics.insert(id, merged);
            }
            None => {
                epics.insert(id, right_epic.clone());
            }
        }
    }

    // Merge tasks
    let mut tasks: BTreeMap<EntityId, Task> = BTreeMap::new();
    for (&id, task) in &left.tasks {
        let mut normalized = task.clone();
        normalized.blocked_by = canonicalize_blocked_by(&normalized.blocked_by);
        normalized.labels = canonicalize_labels(&normalized.labels);
        tasks.insert(id, normalized);
    }
    for (&id, right_task) in &right.tasks {
        match tasks.get(&id) {
            Some(left_task) => {
                let base_task = base.and_then(|b| b.tasks.get(&id));
                let merged = merge_task(base_task, left_task, right_task, &mut conflict_notes);
                tasks.insert(id, merged);
            }
            None => {
                let mut normalized = right_task.clone();
                normalized.blocked_by = canonicalize_blocked_by(&normalized.blocked_by);
                normalized.labels = canonicalize_labels(&normalized.labels);
                tasks.insert(id, normalized);
            }
        }
    }

    // Merge notes (set-union per entity) + any synthesized conflict notes
    let mut notes: BTreeMap<EntityId, Vec<Note>> = BTreeMap::new();
    for (&entity_id, list) in &left.notes {
        notes.insert(entity_id, merge_notes(list, &[]));
    }
    for (&entity_id, list) in &right.notes {
        let merged = match notes.get(&entity_id) {
            Some(existing) => merge_notes(existing, list),
            None => merge_notes(list, &[]),
        };
        notes.insert(entity_id, merged);
    }
    for note in conflict_notes {
        let entity_id = note.entity_id;
        let merged = match notes.get(&entity_id) {
            Some(existing) => merge_notes(existing, &[note]),
            None => vec![note],
        };
        notes.insert(entity_id, merged);
    }

    // Resolve any sequential display-ID collisions across distinct task and epic ULIDs
    resolve_display_id_collisions(&mut meta, &mut tasks);
    resolve_epic_display_id_collisions(&mut meta, &mut epics);

    RepoState {
        meta,
        epics,
        tasks,
        notes,
    }
}

fn merge_display_id_pair(
    a_seq: &Lww<u64>,
    a_display_id: &Lww<String>,
    b_seq: &Lww<u64>,
    b_display_id: &Lww<String>,
) -> (Lww<u64>, Lww<String>) {
    let a_key = (
        &a_seq.ts,
        a_seq.value,
        &a_display_id.ts,
        a_display_id.value.as_str(),
    );
    let b_key = (
        &b_seq.ts,
        b_seq.value,
        &b_display_id.ts,
        b_display_id.value.as_str(),
    );
    if a_key >= b_key {
        (a_seq.clone(), a_display_id.clone())
    } else {
        (b_seq.clone(), b_display_id.clone())
    }
}

fn canonicalize_blocked_by(field: &Lww<Vec<EntityId>>) -> Lww<Vec<EntityId>> {
    let mut v = field.value.clone();
    v.sort();
    v.dedup();
    Lww::new(v, field.ts.clone())
}

fn canonicalize_labels(field: &Lww<Vec<String>>) -> Lww<Vec<String>> {
    Lww::new(normalize_labels(&field.value), field.ts.clone())
}

/// Resolve any duplicate `seq` numbers produced by concurrent offline task creation.
///
/// The earliest-created task (`(created_at, id)`) keeps the original sequence
/// number; later colliding tasks receive fresh sequential numbers starting from
/// `next_seq` with a symmetric deterministic HLC stamp.
fn resolve_display_id_collisions(meta: &mut Meta, tasks: &mut BTreeMap<EntityId, Task>) {
    let highest_seen = tasks
        .values()
        .map(|t| t.seq.value.saturating_add(1))
        .max()
        .unwrap_or(1);
    meta.next_seq = meta.next_seq.max(highest_seen).max(1);

    let mut by_seq: BTreeMap<u64, Vec<EntityId>> = BTreeMap::new();
    for (&id, task) in tasks.iter() {
        by_seq.entry(task.seq.value).or_default().push(id);
    }

    for (_seq, mut ids) in by_seq {
        if ids.len() <= 1 {
            continue;
        }
        ids.sort_by_key(|id| (tasks[id].created_at, *id));

        // Symmetric HLC strictly greater than every colliding task's seq/display_id stamp.
        let mut max_ts = Hlc::zero();
        for id in &ids {
            let t = &tasks[id];
            if t.seq.ts > max_ts {
                max_ts = t.seq.ts.clone();
            }
            if t.display_id.ts > max_ts {
                max_ts = t.display_id.ts.clone();
            }
        }
        let merge_ts = Hlc::new(max_ts.wall_ms, max_ts.logical.saturating_add(1), "~merge");

        // Keep original seq on ids[0]; reassign ids[1..] deterministically.
        for id in ids.into_iter().skip(1) {
            let new_seq = meta.next_seq;
            meta.next_seq = new_seq.saturating_add(1);
            let new_display_id = format_display_id(&meta.prefix, new_seq);

            if let Some(task) = tasks.get_mut(&id) {
                task.seq = Lww::new(new_seq, merge_ts.clone());
                task.display_id = Lww::new(new_display_id, merge_ts.clone());
            }
        }
    }
}

/// Deterministically backfill missing `seq` / `display_id` values on untouched legacy epics,
/// ordered by `(created_at, id)` starting from `max(next_epic_seq, max_valid_seq + 1)`.
pub fn backfill_missing_epic_ids(meta: &mut Meta, epics: &mut BTreeMap<EntityId, Epic>) -> bool {
    let mut changed = false;
    let highest_valid = epics
        .values()
        .filter(|e| e.has_display_id())
        .map(|e| e.seq.value.saturating_add(1))
        .max()
        .unwrap_or(1);
    let min_next = meta.next_epic_seq.max(highest_valid).max(1);
    if meta.next_epic_seq != min_next {
        meta.next_epic_seq = min_next;
        changed = true;
    }

    let mut missing: Vec<EntityId> = epics
        .iter()
        .filter(|(_, e)| !e.has_display_id())
        .map(|(&id, _)| id)
        .collect();
    if missing.is_empty() {
        return changed;
    }
    missing.sort_by_key(|id| (epics[id].created_at, *id));

    for id in missing {
        let new_seq = meta.next_epic_seq;
        meta.next_epic_seq = new_seq.saturating_add(1);
        let new_display_id = format_epic_display_id(&meta.prefix, new_seq);

        if let Some(epic) = epics.get_mut(&id) {
            let max_ts = if epic.seq.ts >= epic.display_id.ts {
                epic.seq.ts.clone()
            } else {
                epic.display_id.ts.clone()
            };
            let backfill_ts = Hlc::new(
                max_ts.wall_ms,
                max_ts.logical.saturating_add(1),
                "~backfill",
            );
            epic.seq = Lww::new(new_seq, backfill_ts.clone());
            epic.display_id = Lww::new(new_display_id, backfill_ts);
            changed = true;
        }
    }

    changed
}

/// Backfill any missing legacy epic display IDs and resolve duplicate `seq` numbers
/// produced by concurrent offline epic creation.
fn resolve_epic_display_id_collisions(meta: &mut Meta, epics: &mut BTreeMap<EntityId, Epic>) {
    backfill_missing_epic_ids(meta, epics);

    let mut by_seq: BTreeMap<u64, Vec<EntityId>> = BTreeMap::new();
    for (&id, epic) in epics.iter() {
        by_seq.entry(epic.seq.value).or_default().push(id);
    }

    for (_seq, mut ids) in by_seq {
        if ids.len() <= 1 {
            continue;
        }
        ids.sort_by_key(|id| (epics[id].created_at, *id));

        let mut max_ts = Hlc::zero();
        for id in &ids {
            let e = &epics[id];
            if e.seq.ts > max_ts {
                max_ts = e.seq.ts.clone();
            }
            if e.display_id.ts > max_ts {
                max_ts = e.display_id.ts.clone();
            }
        }
        let merge_ts = Hlc::new(max_ts.wall_ms, max_ts.logical.saturating_add(1), "~merge");

        for id in ids.into_iter().skip(1) {
            let new_seq = meta.next_epic_seq;
            meta.next_epic_seq = new_seq.saturating_add(1);
            let new_display_id = format_epic_display_id(&meta.prefix, new_seq);

            if let Some(epic) = epics.get_mut(&id) {
                epic.seq = Lww::new(new_seq, merge_ts.clone());
                epic.display_id = Lww::new(new_display_id, merge_ts.clone());
            }
        }
    }
}

fn maybe_conflict_note(
    entity_id: EntityId,
    base: Option<&Lww<String>>,
    a: &Lww<String>,
    b: &Lww<String>,
) -> Option<Note> {
    // Only synthesize a conflict-preservation note during a 3-way merge when
    // BOTH branches independently diverged from the common ancestor.
    let base_desc = base?;
    if a.value == b.value || a.ts == base_desc.ts || b.ts == base_desc.ts {
        return None;
    }

    let winner = a.merge(b);
    let loser = if winner == *a { b } else { a };

    if loser.value.trim().is_empty() {
        return None;
    }

    let note_id = deterministic_conflict_note_id(entity_id, loser);
    let source = if loser.ts.node.is_empty() {
        "another replica"
    } else {
        loser.ts.node.as_str()
    };
    let body = format!(
        "Preserved overwritten description (from {source}):\n\n{}",
        loser.value
    );

    Some(Note::new(
        note_id,
        entity_id,
        "tuhdoo-merge",
        false,
        body,
        loser.ts.wall_ms,
    ))
}

/// Derive a deterministic, platform-independent ULID for a preserved conflict
/// description so repeated or reordered merges deduplicate cleanly.
fn deterministic_conflict_note_id(entity_id: EntityId, loser: &Lww<String>) -> EntityId {
    let h1 = fnv1a_64(b"tuhdoo-conflict-1", entity_id, loser);
    let h2 = fnv1a_64(b"tuhdoo-conflict-2", entity_id, loser);
    // ULID uses the lower 80 bits of the random argument.
    let rand_80 = ((u128::from(h1) << 16) | u128::from(h2 & 0xFFFF)) & ((1u128 << 80) - 1);
    EntityId::from_parts(loser.ts.wall_ms, rand_80)
}

fn fnv1a_64(domain: &[u8], entity_id: EntityId, loser: &Lww<String>) -> u64 {
    const OFFSET_BASIS: u64 = 0xcbf29ce484222325;
    const PRIME: u64 = 0x100000001b3;

    let mut hash = OFFSET_BASIS;
    let mut feed = |bytes: &[u8]| {
        for &b in bytes {
            hash ^= u64::from(b);
            hash = hash.wrapping_mul(PRIME);
        }
        hash ^= 0xff;
        hash = hash.wrapping_mul(PRIME);
    };

    feed(domain);
    feed(&entity_id.0.to_bytes());
    feed(&loser.ts.wall_ms.to_be_bytes());
    feed(&loser.ts.logical.to_be_bytes());
    feed(loser.ts.node.as_bytes());
    feed(loser.value.as_bytes());
    hash
}
