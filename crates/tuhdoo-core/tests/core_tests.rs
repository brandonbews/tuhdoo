use proptest::prelude::*;
use std::collections::{BTreeMap, HashSet};
use tuhdoo_core::codec::{
    decode_epic, decode_meta, decode_notes_jsonl, decode_task, encode_epic, encode_meta,
    encode_notes_jsonl, encode_task,
};
use tuhdoo_core::{
    ActiveAgent, EntityId, Epic, EpicStatus, Hlc, HlcClock, LabelDef, Lww, Meta, Note, Priority,
    RepoState, Task, TaskStatus, derive_prefix_from_repo_name, format_display_id,
    format_epic_display_id, merge_epic, merge_notes, merge_states, merge_task,
};

#[test]
fn hlc_clock_is_monotonic_under_skew_and_observe() {
    let mut clock = HlcClock::new("node-a");
    let t1 = clock.tick(1_000);
    let t2 = clock.tick(1_000);
    let t3 = clock.tick(900); // wall clock went backwards
    assert!(t1 < t2);
    assert!(t2 < t3);
    assert_eq!(t3.wall_ms, 1_000);
    assert_eq!(t3.logical, 2);

    let remote_future = Hlc::new(5_000, 7, "node-b");
    let t4 = clock.observe(&remote_future, 1_050);
    assert!(t4 > remote_future);
    assert_eq!(t4.wall_ms, 5_000);
    assert_eq!(t4.logical, 8);
    assert_eq!(t4.node, "node-a");
}

#[test]
fn codec_roundtrip_entities_and_jsonl() {
    let mut meta = Meta::new("tuhdoo");
    assert_eq!(meta.prefix, "TUHDOO");
    assert_eq!(derive_prefix_from_repo_name("tuhdoo"), "TUH");

    let (seq, display_id) = meta.allocate_seq();
    assert_eq!(seq, 1);
    assert_eq!(display_id, "TUHDOO-1");
    let (epic_seq, epic_display_id) = meta.allocate_epic_seq();
    assert_eq!(epic_seq, 1);
    assert_eq!(epic_display_id, "TUHDOO-E1");
    assert_eq!(decode_meta(&encode_meta(&meta).unwrap()).unwrap(), meta);

    let ts = Hlc::new(1_700_000_000_000, 0, "mac");
    let epic = Epic::new(
        EntityId::new_at(ts.wall_ms),
        epic_seq,
        &epic_display_id,
        "Rust Daemon",
        ts.clone(),
    );
    assert_eq!(decode_epic(&encode_epic(&epic).unwrap()).unwrap(), epic);

    let mut task = Task::new(
        EntityId::new_at(ts.wall_ms),
        seq,
        &display_id,
        "Ship hidden ref sync",
        TaskStatus::Ready,
        ts.clone(),
    );
    task.priority
        .set(Some(Priority::Urgent), Hlc::new(ts.wall_ms + 1, 0, "mac"));
    task.epic_id
        .set(Some(epic.id), Hlc::new(ts.wall_ms + 2, 0, "mac"));
    task.active_agent.set(
        Some(ActiveAgent {
            name: "claude".into(),
            machine: "mac".into(),
            started_at: ts.wall_ms + 3,
        }),
        Hlc::new(ts.wall_ms + 3, 0, "mac"),
    );
    assert_eq!(decode_task(&encode_task(&task).unwrap()).unwrap(), task);

    // Invalid priority rejected cleanly
    assert!(serde_json::from_str::<Priority>("4").is_err());

    // Notes JSONL sorts & deduplicates
    let n1 = Note::new(
        EntityId::from_parts(200, 1),
        task.id,
        "you",
        false,
        "second",
        200,
    );
    let n2 = Note::new(
        EntityId::from_parts(100, 2),
        task.id,
        "claude",
        true,
        "first",
        100,
    );
    let encoded = encode_notes_jsonl(&[n1.clone(), n2.clone(), n1.clone()]).unwrap();
    let decoded = decode_notes_jsonl(&encoded).unwrap();
    assert_eq!(decoded, vec![n2, n1]);
}

#[test]
fn find_task_supports_ulid_and_case_insensitive_display_id() {
    let mut state = RepoState::new("TUH");
    let ts = Hlc::new(1000, 0, "a");
    let (seq, key) = state.meta.allocate_seq();
    let id = EntityId::from_parts(1000, 42);
    let task = Task::new(id, seq, &key, "Test lookup", TaskStatus::Inbox, ts);
    state.tasks.insert(id, task);

    assert!(state.find_task(&id.to_string()).is_some());
    assert!(state.find_task(&format!("tuh-{id}")).is_some());
    assert!(state.find_task(&format!("t-{id}")).is_some());
    assert!(state.find_task("TUH-1").is_some());
    assert!(state.find_task("tuh-1").is_some());
    assert!(state.find_task("TUH-99").is_none());
}

#[test]
fn find_epic_supports_ulid_and_case_insensitive_display_id() {
    let mut state = RepoState::new("TUH");
    let ts = Hlc::new(1000, 0, "a");
    let (seq, key) = state.meta.allocate_epic_seq();
    assert_eq!(seq, 1);
    assert_eq!(key, "TUH-E1");
    let id = EntityId::from_parts(1000, 77);
    let epic = Epic::new(id, seq, &key, "Roadmap", ts);
    state.epics.insert(id, epic);

    assert_eq!(state.find_epic(&id.to_string()).map(|e| e.id), Some(id));
    assert_eq!(state.find_epic("TUH-E1").map(|e| e.id), Some(id));
    assert_eq!(state.find_epic("tuh-e1").map(|e| e.id), Some(id));
    assert_eq!(state.find_epic("  TuH-e1  ").map(|e| e.id), Some(id));
    assert!(state.find_epic("TUH-E99").is_none());
    assert!(state.find_epic("").is_none());
}

#[test]
fn backward_compatible_deserialization_without_labels_or_meta_color() {
    let legacy_meta = r#"{"schema_version":1,"prefix":"TUH","next_seq":4}"#;
    let meta: Meta = serde_json::from_str(legacy_meta).unwrap();
    assert!(meta.labels.is_empty());
    assert_eq!(meta.color.value, None);
    assert_eq!(meta.color.ts, Hlc::zero());

    let legacy_meta_with_labels = r##"{
        "schema_version": 1,
        "prefix": "TUH",
        "next_seq": 4,
        "labels": {
            "ops": {
                "color": { "value": "#10b981", "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } }
            }
        }
    }"##;
    let meta_with_labels: Meta = serde_json::from_str(legacy_meta_with_labels).unwrap();
    assert_eq!(meta_with_labels.color.value, None);
    assert_eq!(meta_with_labels.color.ts, Hlc::zero());
    assert_eq!(meta_with_labels.labels["ops"].color.value, "#10b981");

    let legacy_task = r#"{
        "id": "01ARZ3NDEKTSV4RRFFQ69G5FAV",
        "created_at": 1000,
        "seq": { "value": 1, "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
        "display_id": { "value": "TUH-1", "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
        "title": { "value": "Legacy", "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
        "description": { "value": "", "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
        "status": { "value": "ready", "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
        "priority": { "value": null, "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
        "epic_id": { "value": null, "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
        "blocked_reason": { "value": null, "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
        "blocked_by": { "value": [], "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
        "active_agent": { "value": null, "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
        "closed_at": { "value": null, "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
        "deleted_at": { "value": null, "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } }
    }"#;
    let task: Task = serde_json::from_str(legacy_task).unwrap();
    assert!(task.labels.value.is_empty());
    assert_eq!(task.labels.ts, Hlc::zero());

    let legacy_epic = r#"{
        "id": "01ARZ3NDEKTSV4RRFFQ69G5FAW",
        "created_at": 1000,
        "title": { "value": "Legacy Epic", "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
        "description": { "value": "Spec", "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
        "status": { "value": "active", "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
        "priority": { "value": null, "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
        "color": { "value": null, "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
        "deleted_at": { "value": null, "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } }
    }"#;
    let epic: Epic = serde_json::from_str(legacy_epic).unwrap();
    assert_eq!(epic.seq.value, 0);
    assert_eq!(epic.seq.ts, Hlc::zero());
    assert!(epic.display_id.value.is_empty());
    assert_eq!(epic.display_id.ts, Hlc::zero());
    assert!(!epic.has_display_id());
    assert_eq!(meta.next_epic_seq, 0);
}

#[test]
fn legacy_epics_backfill_deterministically_by_created_at_and_id() {
    let legacy_meta: Meta =
        serde_json::from_str(r#"{"schema_version":1,"prefix":"TUH","next_seq":4}"#).unwrap();
    let e_late: Epic = serde_json::from_str(
        r#"{
            "id": "01ARZ3NDEKTSV4RRFFQ69G5FAZ",
            "created_at": 2000,
            "title": { "value": "Later", "ts": { "wall_ms": 2000, "logical": 0, "node": "a" } },
            "description": { "value": "", "ts": { "wall_ms": 2000, "logical": 0, "node": "a" } },
            "status": { "value": "active", "ts": { "wall_ms": 2000, "logical": 0, "node": "a" } },
            "priority": { "value": null, "ts": { "wall_ms": 2000, "logical": 0, "node": "a" } },
            "color": { "value": null, "ts": { "wall_ms": 2000, "logical": 0, "node": "a" } },
            "deleted_at": { "value": null, "ts": { "wall_ms": 2000, "logical": 0, "node": "a" } }
        }"#,
    )
    .unwrap();
    let e_early: Epic = serde_json::from_str(
        r#"{
            "id": "01ARZ3NDEKTSV4RRFFQ69G5FAA",
            "created_at": 1000,
            "title": { "value": "Earlier", "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
            "description": { "value": "", "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
            "status": { "value": "active", "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
            "priority": { "value": null, "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
            "color": { "value": null, "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } },
            "deleted_at": { "value": null, "ts": { "wall_ms": 1000, "logical": 0, "node": "a" } }
        }"#,
    )
    .unwrap();

    let mut state = RepoState {
        meta: legacy_meta,
        epics: BTreeMap::from([(e_late.id, e_late.clone()), (e_early.id, e_early.clone())]),
        tasks: BTreeMap::new(),
        notes: BTreeMap::new(),
    };

    // Read-only resolution is deterministic without mutating
    let resolved = state.resolved_epic_display_ids();
    assert_eq!(resolved[&e_early.id], (1, "TUH-E1".to_string()));
    assert_eq!(resolved[&e_late.id], (2, "TUH-E2".to_string()));
    assert_eq!(state.epics[&e_early.id].seq.value, 0);

    // Mutating backfill produces identical IDs, advances next_epic_seq, and is idempotent
    assert!(state.backfill_missing_epic_ids());
    assert_eq!(state.epics[&e_early.id].seq.value, 1);
    assert_eq!(state.epics[&e_early.id].display_id.value, "TUH-E1");
    assert_eq!(state.epics[&e_late.id].seq.value, 2);
    assert_eq!(state.epics[&e_late.id].display_id.value, "TUH-E2");
    assert_eq!(state.meta.next_epic_seq, 3);
    assert_eq!(state.epics[&e_early.id].updated_at(), 1000);
    assert!(!state.backfill_missing_epic_ids());

    // Merging a backfilled replica with an unbackfilled replica converges identically
    let mut unbackfilled = RepoState {
        meta: serde_json::from_str(r#"{"schema_version":1,"prefix":"TUH","next_seq":4}"#).unwrap(),
        epics: BTreeMap::from([(e_late.id, e_late.clone()), (e_early.id, e_early.clone())]),
        tasks: BTreeMap::new(),
        notes: BTreeMap::new(),
    };
    unbackfilled
        .epics
        .get_mut(&e_early.id)
        .unwrap()
        .title
        .set("Renamed offline".into(), Hlc::new(3000, 0, "b"));

    let ab = merge_states(None, &state, &unbackfilled);
    let ba = merge_states(None, &unbackfilled, &state);
    assert_eq!(ab, ba);
    assert_eq!(ab.epics[&e_early.id].display_id.value, "TUH-E1");
    assert_eq!(ab.epics[&e_early.id].title.value, "Renamed offline");
    assert_eq!(ab.epics[&e_late.id].display_id.value, "TUH-E2");
    assert_eq!(ab.meta.next_epic_seq, 3);
}

#[test]
fn offline_epic_display_id_collision_resolves_deterministically() {
    let base = RepoState::new("TUH");

    // Replica A offline creates TUH-E1 at t=1000
    let mut a = base.clone();
    let (seq_a, key_a) = a.meta.allocate_epic_seq();
    let id_a = EntityId::from_parts(1000, 1);
    a.epics.insert(
        id_a,
        Epic::new(
            id_a,
            seq_a,
            key_a,
            "Earlier offline epic",
            Hlc::new(1000, 0, "a"),
        ),
    );

    // Replica B offline also creates TUH-E1 at t=2000
    let mut b = base.clone();
    let (seq_b, key_b) = b.meta.allocate_epic_seq();
    let id_b = EntityId::from_parts(2000, 2);
    b.epics.insert(
        id_b,
        Epic::new(
            id_b,
            seq_b,
            key_b,
            "Later offline epic",
            Hlc::new(2000, 0, "b"),
        ),
    );

    let m_ab = merge_states(Some(&base), &a, &b);
    let m_ba = merge_states(Some(&base), &b, &a);
    assert_eq!(m_ab, m_ba);

    // Earlier ULID keeps TUH-E1; later ULID renumbered to TUH-E2; next_epic_seq advances to 3
    assert_eq!(m_ab.epics[&id_a].seq.value, 1);
    assert_eq!(m_ab.epics[&id_a].display_id.value, "TUH-E1");
    assert_eq!(m_ab.epics[&id_b].seq.value, 2);
    assert_eq!(m_ab.epics[&id_b].display_id.value, "TUH-E2");
    assert_eq!(m_ab.meta.next_epic_seq, 3);
    // Task sequence counter remains completely independent
    assert_eq!(m_ab.meta.next_seq, 1);

    // Re-merging is strictly idempotent
    assert_eq!(merge_states(None, &m_ab, &m_ab), m_ab);
}

#[test]
fn equal_hlc_backfill_across_digit_boundary_keeps_seq_and_display_id_coupled() {
    let legacy_epic = |created_at: u64, rand: u128, title: &str| {
        let id = EntityId::from_parts(created_at, rand);
        let ts = Hlc::new(created_at, 0, "old");
        Epic {
            id,
            created_at,
            seq: Lww::default(),
            display_id: Lww::default(),
            title: Lww::new(title.to_string(), ts.clone()),
            description: Lww::new(String::new(), ts.clone()),
            status: Lww::new(EpicStatus::Active, ts.clone()),
            priority: Lww::new(None, ts.clone()),
            color: Lww::new(None, ts.clone()),
            deleted_at: Lww::new(None, ts),
        }
    };

    // 9 shared legacy epics; replica A also has an earlier 10th legacy epic so shared
    // epic #9 backfills as (10, "TUH-E10") on A vs (9, "TUH-E9") on B at identical Hlc(0, 1, "~backfill").
    let mut shared = RepoState::new("TUH");
    shared.meta.next_epic_seq = 0;
    for i in 1..=9u64 {
        let e = legacy_epic(1_000 + i * 100, u128::from(i), &format!("Shared {i}"));
        shared.epics.insert(e.id, e);
    }

    let mut replica_a = shared.clone();
    let extra = legacy_epic(500, 0, "Earlier only on A");
    replica_a.epics.insert(extra.id, extra);
    replica_a.backfill_missing_epic_ids();

    let mut replica_b = shared;
    replica_b.backfill_missing_epic_ids();

    let ab = merge_states(None, &replica_a, &replica_b);
    let ba = merge_states(None, &replica_b, &replica_a);
    assert_eq!(ab, ba);
    assert_eq!(merge_states(None, &ab, &ab), ab);

    let mut seen_seq = HashSet::new();
    let mut seen_disp = HashSet::new();
    for epic in ab.epics.values() {
        assert!(
            seen_seq.insert(epic.seq.value),
            "duplicate seq {}",
            epic.seq.value
        );
        assert!(
            seen_disp.insert(epic.display_id.value.clone()),
            "duplicate display_id {}",
            epic.display_id.value
        );
        assert_eq!(
            epic.display_id.value,
            format_epic_display_id("TUH", epic.seq.value)
        );
        assert!(ab.meta.next_epic_seq > epic.seq.value);
    }
}

#[test]
fn merge_preserves_independent_field_edits_on_same_task() {
    let mut base = RepoState::new("TUH");
    let t0 = Hlc::new(1000, 0, "a");
    let (seq, key) = base.meta.allocate_seq();
    let id = EntityId::from_parts(1000, 1);
    let task = Task::new(id, seq, key, "Original title", TaskStatus::Ready, t0);
    base.tasks.insert(id, task);

    // Replica A claims the task and moves it to InProgress
    let mut left = base.clone();
    let ta = Hlc::new(2000, 0, "laptop");
    let left_task = left.tasks.get_mut(&id).unwrap();
    left_task.status.set(TaskStatus::InProgress, ta.clone());
    left_task.active_agent.set(
        Some(ActiveAgent {
            name: "claude".into(),
            machine: "laptop".into(),
            started_at: 2000,
        }),
        ta,
    );

    // Replica B concurrently sets priority + edits title
    let mut right = base.clone();
    let tb = Hlc::new(2100, 0, "desktop");
    let right_task = right.tasks.get_mut(&id).unwrap();
    right_task.priority.set(Some(Priority::Urgent), tb.clone());
    right_task.title.set("Refined title".into(), tb);

    let merged_lr = merge_states(Some(&base), &left, &right);
    let merged_rl = merge_states(Some(&base), &right, &left);
    assert_eq!(merged_lr, merged_rl);

    let t = &merged_lr.tasks[&id];
    assert_eq!(t.status.value, TaskStatus::InProgress);
    assert_eq!(t.active_agent.value.as_ref().unwrap().name, "claude");
    assert_eq!(t.priority.value, Some(Priority::Urgent));
    assert_eq!(t.title.value, "Refined title");
    assert!(!merged_lr.notes.contains_key(&id));
}

#[test]
fn description_conflict_preserves_losing_text_only_on_concurrent_divergence() {
    let mut base = RepoState::new("TUH");
    let t0 = Hlc::new(1000, 0, "a");
    let (seq, key) = base.meta.allocate_seq();
    let id = EntityId::from_parts(1000, 1);
    let mut task = Task::new(id, seq, key, "Spec", TaskStatus::Ready, t0.clone());
    task.description.set("Initial body".into(), t0);
    base.tasks.insert(id, task);

    // Case 1: Only right edited description -> NO conflict note
    let mut right_only = base.clone();
    right_only
        .tasks
        .get_mut(&id)
        .unwrap()
        .description
        .set("Updated cleanly".into(), Hlc::new(2000, 0, "b"));
    let clean_merge = merge_states(Some(&base), &base, &right_only);
    assert_eq!(clean_merge.tasks[&id].description.value, "Updated cleanly");
    assert!(!clean_merge.notes.contains_key(&id));

    // Case 2: Both left and right edited description concurrently -> newer wins, loser preserved
    let mut left_div = base.clone();
    left_div.tasks.get_mut(&id).unwrap().description.set(
        "Offline draft from laptop".into(),
        Hlc::new(1900, 0, "laptop"),
    );

    let conflict_merge_lr = merge_states(Some(&base), &left_div, &right_only);
    let conflict_merge_rl = merge_states(Some(&base), &right_only, &left_div);
    assert_eq!(conflict_merge_lr, conflict_merge_rl);

    assert_eq!(
        conflict_merge_lr.tasks[&id].description.value,
        "Updated cleanly"
    );
    let notes = &conflict_merge_lr.notes[&id];
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0].actor, "tuhdoo-merge");
    assert!(notes[0].body.contains("Offline draft from laptop"));
    assert!(notes[0].body.contains("laptop"));

    // Merging again is idempotent (no duplicate conflict note)
    let again = merge_states(None, &conflict_merge_lr, &conflict_merge_lr);
    assert_eq!(again, conflict_merge_lr);
}

#[test]
fn offline_display_id_collision_resolves_deterministically() {
    let base = RepoState::new("TUH");

    // Replica A offline creates TUH-1 at t=1000
    let mut a = base.clone();
    let (seq_a, key_a) = a.meta.allocate_seq();
    let id_a = EntityId::from_parts(1000, 1);
    a.tasks.insert(
        id_a,
        Task::new(
            id_a,
            seq_a,
            key_a,
            "Earlier offline task",
            TaskStatus::Inbox,
            Hlc::new(1000, 0, "a"),
        ),
    );

    // Replica B offline also creates TUH-1 at t=2000
    let mut b = base.clone();
    let (seq_b, key_b) = b.meta.allocate_seq();
    let id_b = EntityId::from_parts(2000, 2);
    b.tasks.insert(
        id_b,
        Task::new(
            id_b,
            seq_b,
            key_b,
            "Later offline task",
            TaskStatus::Inbox,
            Hlc::new(2000, 0, "b"),
        ),
    );

    let m_ab = merge_states(Some(&base), &a, &b);
    let m_ba = merge_states(Some(&base), &b, &a);
    assert_eq!(m_ab, m_ba);

    // Earlier ULID keeps TUH-1; later ULID renumbered to TUH-2; next_seq advances to 3
    assert_eq!(m_ab.tasks[&id_a].seq.value, 1);
    assert_eq!(m_ab.tasks[&id_a].display_id.value, "TUH-1");
    assert_eq!(m_ab.tasks[&id_b].seq.value, 2);
    assert_eq!(m_ab.tasks[&id_b].display_id.value, "TUH-2");
    assert_eq!(m_ab.meta.next_seq, 3);

    // Re-merging is strictly idempotent
    assert_eq!(merge_states(None, &m_ab, &m_ab), m_ab);
}

#[test]
fn merge_meta_color_converges_regardless_of_merge_order() {
    let base = RepoState::new("TUH");

    // Distinct timestamps: newer HLC wins identically in both directions
    let mut left = base.clone();
    left.meta
        .color
        .set(Some("#a855f7".into()), Hlc::new(2_000, 0, "laptop"));

    let mut right = base.clone();
    right
        .meta
        .color
        .set(Some("#10b981".into()), Hlc::new(2_100, 0, "desktop"));

    let ab = merge_states(Some(&base), &left, &right);
    let ba = merge_states(Some(&base), &right, &left);
    assert_eq!(ab, ba);
    assert_eq!(ab.meta.color.value.as_deref(), Some("#10b981"));

    // Tie on wall_ms and logical: node ID breaks the tie identically in both directions
    let mut tie_a = base.clone();
    tie_a
        .meta
        .color
        .set(Some("#3b82f6".into()), Hlc::new(3_000, 0, "alpha"));

    let mut tie_b = base.clone();
    tie_b
        .meta
        .color
        .set(Some("#ef4444".into()), Hlc::new(3_000, 0, "zeta"));

    let tie_ab = merge_states(Some(&base), &tie_a, &tie_b);
    let tie_ba = merge_states(Some(&base), &tie_b, &tie_a);
    assert_eq!(tie_ab, tie_ba);
    assert_eq!(tie_ab.meta.color.value.as_deref(), Some("#ef4444"));

    // Newer clear wins over older set
    let mut cleared = ab.clone();
    cleared.meta.color.set(None, Hlc::new(4_000, 0, "laptop"));
    let clear_lr = merge_states(Some(&ab), &cleared, &right);
    let clear_rl = merge_states(Some(&ab), &right, &cleared);
    assert_eq!(clear_lr, clear_rl);
    assert_eq!(clear_lr.meta.color.value, None);
}

#[test]
fn repo_state_max_hlc_covers_every_lww_field() {
    let empty = RepoState::new("TUH");
    assert_eq!(empty.max_hlc(), None);

    let mut color_only = RepoState::new("TUH");
    let color_ts = Hlc::new(2_500, 1, "mac");
    color_only
        .meta
        .color
        .set(Some("#a855f7".into()), color_ts.clone());
    assert_eq!(color_only.max_hlc(), Some(&color_ts));

    let base_ts = Hlc::new(1_000, 0, "base");
    let mut base_state = RepoState::new("TUH");
    base_state
        .meta
        .ensure_label("ops", Some("#10b981"), &base_ts);
    let epic_id = EntityId::from_parts(1_000, 1);
    base_state.epics.insert(
        epic_id,
        Epic::new(epic_id, 1, "TUH-E1", "Epic", base_ts.clone()),
    );
    let task_id = EntityId::from_parts(1_000, 2);
    base_state.tasks.insert(
        task_id,
        Task::new(
            task_id,
            1,
            "TUH-1",
            "Task",
            TaskStatus::Ready,
            base_ts.clone(),
        ),
    );
    assert_eq!(base_state.max_hlc(), Some(&base_ts));

    let check = |mutator: fn(&mut RepoState, Hlc)| {
        let mut s = base_state.clone();
        let high = Hlc::new(9_999_999, 42, "skewed");
        mutator(&mut s, high.clone());
        assert_eq!(s.max_hlc(), Some(&high));
    };

    // Meta.color (1 LWW field)
    check(|s, ts| {
        s.meta.color.ts = ts;
    });

    // Meta.labels (2 LWW fields)
    check(|s, ts| {
        s.meta.labels.get_mut("ops").unwrap().color.ts = ts;
    });
    check(|s, ts| {
        s.meta.labels.get_mut("ops").unwrap().deleted_at.ts = ts;
    });

    // Epic (8 LWW fields)
    check(|s, ts| s.epics.values_mut().next().unwrap().seq.ts = ts);
    check(|s, ts| s.epics.values_mut().next().unwrap().display_id.ts = ts);
    check(|s, ts| s.epics.values_mut().next().unwrap().title.ts = ts);
    check(|s, ts| s.epics.values_mut().next().unwrap().description.ts = ts);
    check(|s, ts| s.epics.values_mut().next().unwrap().status.ts = ts);
    check(|s, ts| s.epics.values_mut().next().unwrap().priority.ts = ts);
    check(|s, ts| s.epics.values_mut().next().unwrap().color.ts = ts);
    check(|s, ts| s.epics.values_mut().next().unwrap().deleted_at.ts = ts);

    // Task (13 LWW fields)
    check(|s, ts| s.tasks.values_mut().next().unwrap().seq.ts = ts);
    check(|s, ts| s.tasks.values_mut().next().unwrap().display_id.ts = ts);
    check(|s, ts| s.tasks.values_mut().next().unwrap().title.ts = ts);
    check(|s, ts| s.tasks.values_mut().next().unwrap().description.ts = ts);
    check(|s, ts| s.tasks.values_mut().next().unwrap().status.ts = ts);
    check(|s, ts| s.tasks.values_mut().next().unwrap().priority.ts = ts);
    check(|s, ts| s.tasks.values_mut().next().unwrap().epic_id.ts = ts);
    check(|s, ts| s.tasks.values_mut().next().unwrap().blocked_reason.ts = ts);
    check(|s, ts| s.tasks.values_mut().next().unwrap().blocked_by.ts = ts);
    check(|s, ts| s.tasks.values_mut().next().unwrap().labels.ts = ts);
    check(|s, ts| s.tasks.values_mut().next().unwrap().active_agent.ts = ts);
    check(|s, ts| s.tasks.values_mut().next().unwrap().closed_at.ts = ts);
    check(|s, ts| s.tasks.values_mut().next().unwrap().deleted_at.ts = ts);
}

#[test]
fn notes_jsonl_deduplicates_by_id_with_differing_created_at() {
    let entity_id = EntityId::from_parts(1_000, 1);
    let dup_id = EntityId::from_parts(2_000, 7);
    let other_id = EntityId::from_parts(1_500, 3);

    let older_copy = Note::new(dup_id, entity_id, "you", false, "copy a", 1_000);
    let middle = Note::new(other_id, entity_id, "you", false, "middle", 1_500);
    let newer_copy = Note::new(dup_id, entity_id, "you", false, "copy b", 2_000);

    // Encode deduplicates even when another note separates the two copies by created_at
    let encoded_ab =
        encode_notes_jsonl(&[older_copy.clone(), middle.clone(), newer_copy.clone()]).unwrap();
    let encoded_ba =
        encode_notes_jsonl(&[newer_copy.clone(), middle.clone(), older_copy.clone()]).unwrap();
    assert_eq!(encoded_ab, encoded_ba);
    let decoded = decode_notes_jsonl(&encoded_ab).unwrap();
    assert_eq!(decoded.len(), 2);
    assert_eq!(decoded[0], middle);
    assert_eq!(decoded[1], newer_copy);

    // Raw JSONL with non-adjacent duplicate IDs also deduplicates on decode
    let mut raw = Vec::new();
    for note in [&older_copy, &middle, &newer_copy] {
        serde_json::to_writer(&mut raw, note).unwrap();
        raw.push(b'\n');
    }
    let decoded_raw = decode_notes_jsonl(&raw).unwrap();
    assert_eq!(decoded_raw, vec![middle, newer_copy]);
}

// ---------------------------------------------------------------------------
// Property-based tests (CRDT algebraic laws)
// ---------------------------------------------------------------------------

fn arb_hlc() -> impl Strategy<Value = Hlc> {
    (
        1_000u64..10_000u64,
        0u32..5u32,
        prop_oneof![
            Just("a".to_string()),
            Just("b".to_string()),
            Just("c".to_string())
        ],
    )
        .prop_map(|(w, l, n)| Hlc::new(w, l, n))
}

fn arb_lww<T: Strategy + 'static>(inner: T) -> impl Strategy<Value = Lww<T::Value>> {
    (inner, arb_hlc()).prop_map(|(value, ts)| Lww::new(value, ts))
}

fn arb_priority() -> impl Strategy<Value = Option<Priority>> {
    prop_oneof![
        Just(None),
        Just(Some(Priority::Urgent)),
        Just(Some(Priority::High)),
        Just(Some(Priority::Medium)),
        Just(Some(Priority::Low)),
    ]
}

fn arb_epic_status() -> impl Strategy<Value = EpicStatus> {
    prop_oneof![
        Just(EpicStatus::Planned),
        Just(EpicStatus::Active),
        Just(EpicStatus::Paused),
        Just(EpicStatus::Completed),
    ]
}

fn arb_task_status() -> impl Strategy<Value = TaskStatus> {
    prop_oneof![
        Just(TaskStatus::Inbox),
        Just(TaskStatus::OnHold),
        Just(TaskStatus::Ready),
        Just(TaskStatus::InProgress),
        Just(TaskStatus::Blocked),
        Just(TaskStatus::Done),
        Just(TaskStatus::Cancelled),
    ]
}

fn arb_text() -> impl Strategy<Value = String> {
    prop_oneof![
        Just(String::new()),
        Just("alpha".to_string()),
        Just("beta".to_string()),
        Just("gamma".to_string()),
    ]
}

fn arb_entity_id() -> impl Strategy<Value = EntityId> {
    (1_000u64..1_010u64, 0u128..6u128).prop_map(|(ms, r)| EntityId::from_parts(ms, r))
}

fn arb_active_agent() -> impl Strategy<Value = Option<ActiveAgent>> {
    prop_oneof![
        Just(None),
        (
            prop_oneof![Just("claude".to_string()), Just("codex".to_string())],
            prop_oneof![Just("mac".to_string()), Just("vps".to_string())],
            1_000u64..5_000u64,
        )
            .prop_map(|(name, machine, started_at)| Some(ActiveAgent {
                name,
                machine,
                started_at,
            })),
    ]
}

fn arb_epic(id: EntityId, seq_val: u64) -> BoxedStrategy<Epic> {
    (
        1_000u64..2_000u64,
        arb_hlc(),
        arb_lww(arb_text()),
        arb_lww(arb_text()),
        arb_lww(arb_epic_status()),
        arb_lww(arb_priority()),
        arb_lww(prop_oneof![
            Just(None),
            Just(Some("blue".to_string())),
            Just(Some("green".to_string()))
        ]),
        arb_lww(prop_oneof![Just(None), Just(Some(9_000u64))]),
    )
        .prop_map(
            move |(created_at, seq_ts, title, description, status, priority, color, deleted_at)| {
                let (seq, display_id) = if seq_val == 0 {
                    (Lww::default(), Lww::default())
                } else {
                    (
                        Lww::new(seq_val, seq_ts.clone()),
                        Lww::new(format_epic_display_id("TUH", seq_val), seq_ts),
                    )
                };
                Epic {
                    id,
                    created_at,
                    seq,
                    display_id,
                    title,
                    description,
                    status,
                    priority,
                    color,
                    deleted_at,
                }
            },
        )
        .boxed()
}

fn arb_task(id: EntityId, seq_val: u64) -> BoxedStrategy<Task> {
    let basic = (
        1_000u64..2_000u64,
        arb_hlc(),
        arb_lww(arb_text()),
        arb_lww(arb_text()),
        arb_lww(arb_task_status()),
        arb_lww(arb_priority()),
    )
        .boxed();
    let extra = (
        arb_lww(prop_oneof![Just(None), arb_entity_id().prop_map(Some)]),
        arb_lww(prop_oneof![Just(None), arb_text().prop_map(Some)]),
        arb_lww(prop::collection::vec(arb_entity_id(), 0..3)),
        arb_lww(prop::collection::vec(
            prop_oneof![
                Just("human".to_string()),
                Just("ops".to_string()),
                Just("bug".to_string()),
                Just("feature".to_string()),
            ],
            0..3,
        )),
        arb_lww(arb_active_agent()),
        arb_lww(prop_oneof![Just(None), Just(Some(8_000u64))]),
        arb_lww(prop_oneof![Just(None), Just(Some(9_000u64))]),
    )
        .boxed();

    (basic, extra)
        .prop_map(
            move |(
                (created_at, seq_ts, title, description, status, priority),
                (
                    epic_id,
                    blocked_reason,
                    mut blocked_by,
                    mut labels,
                    active_agent,
                    closed_at,
                    deleted_at,
                ),
            )| {
                blocked_by.value.sort();
                blocked_by.value.dedup();
                labels.value.sort();
                labels.value.dedup();
                Task {
                    id,
                    created_at,
                    seq: Lww::new(seq_val, seq_ts.clone()),
                    display_id: Lww::new(format_display_id("TUH", seq_val), seq_ts),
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
                }
            },
        )
        .boxed()
}

fn arb_note(entity_id: EntityId) -> BoxedStrategy<Note> {
    (
        arb_entity_id(),
        prop_oneof![Just("you".to_string()), Just("claude".to_string())],
        any::<bool>(),
        arb_text(),
        1_000u64..5_000u64,
    )
        .prop_map(move |(id, actor, is_agent, body, created_at)| {
            Note::new(id, entity_id, actor, is_agent, body, created_at)
        })
        .boxed()
}

fn arb_repo_state(max_seq: u64) -> BoxedStrategy<RepoState> {
    let task_entries = prop::collection::vec(
        (arb_entity_id(), 1u64..=max_seq).prop_flat_map(|(id, seq)| arb_task(id, seq)),
        0..4,
    );
    let epic_entries = prop::collection::vec(
        (arb_entity_id(), 0u64..=max_seq).prop_flat_map(|(id, seq)| arb_epic(id, seq)),
        0..3,
    );
    let note_entries = prop::collection::vec(arb_entity_id().prop_flat_map(arb_note), 0..4);
    let label_entries = prop::collection::vec(
        (
            prop_oneof![
                Just("human".to_string()),
                Just("ops".to_string()),
                Just("bug".to_string()),
                Just("feature".to_string()),
            ],
            arb_lww(prop_oneof![
                Just("#a855f7".to_string()),
                Just("#10b981".to_string()),
                Just("#f59e0b".to_string()),
            ]),
            arb_lww(prop_oneof![Just(None), Just(Some(5_000u64))]),
        ),
        0..4,
    );

    let meta_color = arb_lww(prop_oneof![
        Just(None),
        Just(Some("#a855f7".to_string())),
        Just(Some("#10b981".to_string())),
    ]);

    (
        1u64..=10u64,
        0u64..=10u64,
        meta_color,
        epic_entries,
        task_entries,
        note_entries,
        label_entries,
    )
        .prop_map(
            |(next_seq, next_epic_seq, color, epic_vec, task_vec, note_vec, label_vec)| {
                let mut state = RepoState::new("TUH");
                state.meta.next_seq = next_seq;
                state.meta.next_epic_seq = next_epic_seq;
                state.meta.color = color;
                for (name, color, deleted_at) in label_vec {
                    state
                        .meta
                        .labels
                        .insert(name, LabelDef { color, deleted_at });
                }
                for e in epic_vec {
                    state.epics.insert(e.id, e);
                }
                for t in task_vec {
                    state.tasks.insert(t.id, t);
                }
                for n in note_vec {
                    state.add_note(n);
                }
                state
            },
        )
        .boxed()
}

proptest! {
    #[test]
    fn prop_merge_epic_is_commutative_associative_idempotent(
        a in arb_epic(EntityId::from_parts(1000, 1), 1),
        b in arb_epic(EntityId::from_parts(1000, 1), 1),
        c in arb_epic(EntityId::from_parts(1000, 1), 1),
    ) {
        // Idempotent
        let mut na = Vec::new();
        prop_assert_eq!(merge_epic(None, &a, &a, &mut na), a.clone());
        prop_assert!(na.is_empty());

        // Commutative
        let (mut n_ab, mut n_ba) = (Vec::new(), Vec::new());
        let ab = merge_epic(None, &a, &b, &mut n_ab);
        let ba = merge_epic(None, &b, &a, &mut n_ba);
        prop_assert_eq!(&ab, &ba);
        prop_assert_eq!(merge_notes(&n_ab, &[]), merge_notes(&n_ba, &[]));

        // Associative (entity + accumulated conflict notes)
        let mut n_ab_c = n_ab.clone();
        let ab_c = merge_epic(None, &ab, &c, &mut n_ab_c);

        let mut n_bc = Vec::new();
        let bc = merge_epic(None, &b, &c, &mut n_bc);
        let mut n_a_bc = n_bc.clone();
        let a_bc = merge_epic(None, &a, &bc, &mut n_a_bc);

        prop_assert_eq!(ab_c, a_bc);
        prop_assert_eq!(merge_notes(&n_ab_c, &[]), merge_notes(&n_a_bc, &[]));
    }

    #[test]
    fn prop_merge_task_is_commutative_associative_idempotent(
        a in arb_task(EntityId::from_parts(1000, 7), 1),
        b in arb_task(EntityId::from_parts(1000, 7), 1),
        c in arb_task(EntityId::from_parts(1000, 7), 1),
    ) {
        // Idempotent
        let mut na = Vec::new();
        prop_assert_eq!(merge_task(None, &a, &a, &mut na), a.clone());
        prop_assert!(na.is_empty());

        // Commutative
        let (mut n_ab, mut n_ba) = (Vec::new(), Vec::new());
        let ab = merge_task(None, &a, &b, &mut n_ab);
        let ba = merge_task(None, &b, &a, &mut n_ba);
        prop_assert_eq!(&ab, &ba);
        prop_assert_eq!(merge_notes(&n_ab, &[]), merge_notes(&n_ba, &[]));

        // Associative (entity + accumulated conflict notes)
        let mut n_ab_c = n_ab.clone();
        let ab_c = merge_task(None, &ab, &c, &mut n_ab_c);

        let mut n_bc = Vec::new();
        let bc = merge_task(None, &b, &c, &mut n_bc);
        let mut n_a_bc = n_bc.clone();
        let a_bc = merge_task(None, &a, &bc, &mut n_a_bc);

        prop_assert_eq!(ab_c, a_bc);
        prop_assert_eq!(merge_notes(&n_ab_c, &[]), merge_notes(&n_a_bc, &[]));
    }

    #[test]
    fn prop_merge_notes_is_commutative_associative_idempotent(
        a in prop::collection::vec(arb_note(EntityId::from_parts(1000, 1)), 0..5),
        b in prop::collection::vec(arb_note(EntityId::from_parts(1000, 1)), 0..5),
        c in prop::collection::vec(arb_note(EntityId::from_parts(1000, 1)), 0..5),
    ) {
        let aa = merge_notes(&a, &a);
        prop_assert_eq!(merge_notes(&aa, &aa), aa);

        let ab = merge_notes(&a, &b);
        let ba = merge_notes(&b, &a);
        prop_assert_eq!(&ab, &ba);

        let ab_c = merge_notes(&ab, &c);
        let a_bc = merge_notes(&a, &merge_notes(&b, &c));
        prop_assert_eq!(ab_c, a_bc);
    }

    #[test]
    fn prop_merge_states_commutative_idempotent_and_unique_display_ids(
        a in arb_repo_state(3),
        b in arb_repo_state(3),
    ) {
        let ab = merge_states(None, &a, &b);
        let ba = merge_states(None, &b, &a);

        // Strict commutativity
        prop_assert_eq!(&ab, &ba);

        // Strict idempotency of merged state
        let ab_ab = merge_states(None, &ab, &ab);
        prop_assert_eq!(&ab_ab, &ab);

        // Uniqueness invariant on seq & display_id, plus next_seq upper bound
        let mut seen_seq = HashSet::new();
        let mut seen_display = HashSet::new();
        for task in ab.tasks.values() {
            prop_assert!(seen_seq.insert(task.seq.value));
            prop_assert!(seen_display.insert(task.display_id.value.clone()));
            prop_assert!(ab.meta.next_seq > task.seq.value);
        }

        // Same uniqueness & upper bound invariants for epics (including backfilled legacy epics)
        let mut seen_epic_seq = HashSet::new();
        let mut seen_epic_display = HashSet::new();
        for epic in ab.epics.values() {
            prop_assert!(epic.has_display_id());
            prop_assert!(seen_epic_seq.insert(epic.seq.value));
            prop_assert!(seen_epic_display.insert(epic.display_id.value.clone()));
            prop_assert!(ab.meta.next_epic_seq > epic.seq.value);
        }
    }

    #[test]
    fn prop_merge_states_associative_when_display_ids_distinct(
        a in arb_task(EntityId::from_parts(1000, 1), 1),
        b in arb_task(EntityId::from_parts(1000, 1), 1),
        c in arb_task(EntityId::from_parts(1000, 1), 1),
        t2 in arb_task(EntityId::from_parts(1001, 2), 2),
        t3 in arb_task(EntityId::from_parts(1002, 3), 3),
    ) {
        let mk = |tasks: Vec<Task>| {
            let mut s = RepoState::new("TUH");
            s.meta.next_seq = 4;
            let mut map = BTreeMap::new();
            for t in tasks {
                map.insert(t.id, t);
            }
            s.tasks = map;
            s
        };
        let sa = mk(vec![a, t2.clone()]);
        let sb = mk(vec![b, t3.clone()]);
        let sc = mk(vec![c, t2, t3]);

        let ab_c = merge_states(None, &merge_states(None, &sa, &sb), &sc);
        let a_bc = merge_states(None, &sa, &merge_states(None, &sb, &sc));
        prop_assert_eq!(ab_c, a_bc);
    }
}
