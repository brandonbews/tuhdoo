//! One-time migration importer from tuhdoo v0 (`refs/heads/tuhdoo` event log)
//! into a v1 `RepoState` (`refs/tuhdoo/data`).

use crate::error::GitError;
use crate::plumbing::{GitRepo, validate_git_arg};
use serde_json::Value;
use std::collections::HashMap;
use std::str::FromStr;
use tuhdoo_core::{EntityId, Hlc, Note, Priority, RepoState, Task, TaskStatus, normalize_labels};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct V0ImportReport {
    pub events_read: usize,
    pub tasks_imported: usize,
    pub notes_imported: usize,
    pub escalations_imported: usize,
    pub labels_imported: usize,
}

struct RawEvent {
    id: EntityId,
    v: u64,
    kind: String,
    actor: String,
    machine: String,
    task_key: String,
    data: Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ClaimStatus {
    Active,
    Voided,
    Released,
    Finished,
    Expired,
}

#[derive(Debug, Clone)]
struct ClaimState {
    task_key: String,
    actor: String,
    status: ClaimStatus,
    confirmed: bool,
}

#[derive(Debug, Clone)]
struct EscalationState {
    task_key: String,
    blocking: bool,
    question: String,
    answered: bool,
    ts: Hlc,
}

/// Replay a legacy tuhdoo v0 event branch (e.g. `refs/heads/tuhdoo` or `origin/tuhdoo`)
/// directly from Git objects and produce an equivalent v1 `RepoState`.
pub fn import_v0_branch(
    source_repo: &GitRepo,
    source_rev: &str,
    prefix: &str,
) -> Result<(RepoState, V0ImportReport), GitError> {
    validate_git_arg(source_rev, "source_rev")?;
    let blobs = source_repo.read_tree_blobs(source_rev)?;
    let mut events = Vec::new();
    let mut leases: HashMap<String, u64> = HashMap::new();

    for (path, bytes) in blobs {
        if path.starts_with("leases/") && path.ends_with(".json") {
            let claim_id = path
                .trim_start_matches("leases/")
                .trim_end_matches(".json")
                .to_string();
            if let Ok(v) = serde_json::from_slice::<Value>(&bytes)
                && let Some(exp_str) = v.get("expires").and_then(Value::as_str)
                && let Some(exp_ms) = parse_rfc3339_ms(exp_str)
            {
                leases.insert(claim_id, exp_ms);
            }
            continue;
        }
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
        let schema_v = v.get("v").and_then(Value::as_u64).unwrap_or(1);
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
            v: schema_v,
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
    let mut claims: HashMap<String, ClaimState> = HashMap::new();
    let mut holder: HashMap<String, String> = HashMap::new(); // task_key -> active claim id
    let mut escalations: HashMap<String, EscalationState> = HashMap::new();
    let mut escalation_order: Vec<String> = Vec::new();
    let mut logical_counter: u32 = 0;
    let mut notes_imported = 0usize;
    let mut escalations_imported = 0usize;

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
                let labels = parse_string_array(ev.data.get("labels"))
                    .map(normalize_labels)
                    .unwrap_or_default();
                if !labels.is_empty() {
                    state.meta.ensure_labels(&labels, &ts);
                }

                let (seq, display_id) = state.meta.allocate_seq();
                let mut task = Task::new(entity_id, seq, display_id, title, status, ts.clone());
                task.description.value = desc;
                task.priority.value = prio;
                if !labels.is_empty() {
                    task.labels.value = labels;
                }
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
                if let Some(raw_labels) = parse_string_array(ev.data.get("labels")) {
                    let labels = normalize_labels(raw_labels);
                    if !labels.is_empty() {
                        state.meta.ensure_labels(&labels, &ts);
                    }
                    if let Some(task) = state.tasks.get_mut(&entity_id) {
                        task.labels.set(labels, ts.clone());
                    }
                }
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
                if let Some(prio_val) = ev.data.get("priority") {
                    if prio_val.is_null() {
                        if ev.v >= 4 {
                            task.priority.set(None, ts.clone());
                        }
                    } else {
                        task.priority
                            .set(map_v1_priority(Some(prio_val)), ts.clone());
                    }
                }
                if let Some(deps) = parse_string_array(ev.data.get("depends_on")) {
                    pending_deps.push((entity_id, deps, ts));
                }
            }

            "claim.made" => {
                if !key_to_id.contains_key(&ev.task_key) {
                    continue;
                }
                let claim_id = ev.id.to_string();
                let take_hold = match holder.get(&ev.task_key).cloned() {
                    None => true,
                    Some(incumbent_id) => {
                        let expired = lease_expired_by(&leases, &incumbent_id, wall_ms);
                        if expired && let Some(inc) = claims.get_mut(&incumbent_id) {
                            inc.status = ClaimStatus::Expired;
                        }
                        expired
                    }
                };
                let status = if take_hold {
                    holder.insert(ev.task_key.clone(), claim_id.clone());
                    ClaimStatus::Active
                } else {
                    ClaimStatus::Voided
                };
                claims.insert(
                    claim_id,
                    ClaimState {
                        task_key: ev.task_key.clone(),
                        actor: ev.actor.clone(),
                        status,
                        confirmed: false,
                    },
                );
            }

            "claim.confirmed" => {
                let Some(claim_id) = ev.data.get("claim").and_then(Value::as_str) else {
                    continue;
                };
                let Some(target) = claims.get(claim_id) else {
                    continue;
                };
                if target.task_key != ev.task_key {
                    continue;
                }
                let target_status = target.status;
                match holder.get(&ev.task_key).cloned() {
                    Some(ref current_id) if current_id == claim_id => {
                        if let Some(c) = claims.get_mut(claim_id) {
                            c.confirmed = true;
                        }
                    }
                    Some(ref current_id) if target_status == ClaimStatus::Voided => {
                        let incumbent_can_be_overridden = claims
                            .get(current_id)
                            .is_some_and(|c| c.status == ClaimStatus::Active && !c.confirmed);
                        if incumbent_can_be_overridden {
                            if let Some(inc) = claims.get_mut(current_id) {
                                inc.status = ClaimStatus::Voided;
                            }
                            if let Some(c) = claims.get_mut(claim_id) {
                                c.status = ClaimStatus::Active;
                                c.confirmed = true;
                            }
                            holder.insert(ev.task_key.clone(), claim_id.to_string());
                        }
                    }
                    _ => {}
                }
            }

            "claim.released" => {
                if let Some(current_id) = holder.get(&ev.task_key).cloned()
                    && let Some(inc) = claims.get_mut(&current_id)
                    && inc.status == ClaimStatus::Active
                    && inc.actor == ev.actor
                {
                    inc.status = ClaimStatus::Released;
                    holder.remove(&ev.task_key);
                }
                if let Some(&entity_id) = key_to_id.get(&ev.task_key)
                    && let Some(reason) = ev
                        .data
                        .get("reason")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                {
                    let is_agent = ev.actor.contains('/');
                    state.add_note(Note::new(
                        ev.id,
                        entity_id,
                        ev.actor.clone(),
                        is_agent,
                        format!("[v0 claim released] {reason}"),
                        wall_ms,
                    ));
                    notes_imported += 1;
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
                let outcome = ev
                    .data
                    .get("outcome")
                    .and_then(Value::as_str)
                    .unwrap_or("finished");

                // Match exact v0 replay semantics: only the active claim holder's run
                // closes the hold and transitions task status -> done on `outcome == "done"`.
                let closes_hold = if let Some(current_id) = holder.get(&ev.task_key).cloned()
                    && let Some(inc) = claims.get_mut(&current_id)
                    && inc.status == ClaimStatus::Active
                    && inc.actor == ev.actor
                {
                    inc.status = ClaimStatus::Finished;
                    holder.remove(&ev.task_key);
                    true
                } else {
                    false
                };

                if closes_hold
                    && outcome == "done"
                    && let Some(task) = state.tasks.get_mut(&entity_id)
                {
                    if task.status.value != TaskStatus::Done {
                        task.closed_at.set(Some(wall_ms), ts.clone());
                    }
                    task.status.set(TaskStatus::Done, ts.clone());
                }

                if let Some(body) = format_run_finished_note(outcome, &ev.data) {
                    state.add_note(Note::new(
                        ev.id,
                        entity_id,
                        ev.actor.clone(),
                        true,
                        body,
                        wall_ms,
                    ));
                    notes_imported += 1;
                }
            }

            "escalation.raised" => {
                let Some(&entity_id) = key_to_id.get(&ev.task_key) else {
                    continue;
                };
                let question = ev
                    .data
                    .get("question")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let context = ev
                    .data
                    .get("context")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let blocking = ev
                    .data
                    .get("blocking")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);

                let esc_id = ev.id.to_string();
                escalations.insert(
                    esc_id.clone(),
                    EscalationState {
                        task_key: ev.task_key.clone(),
                        blocking,
                        question: question.clone(),
                        answered: false,
                        ts: ts.clone(),
                    },
                );
                escalation_order.push(esc_id);
                escalations_imported += 1;

                let prefix = if blocking {
                    "[v0 escalation (blocking)]"
                } else {
                    "[v0 escalation]"
                };
                let mut body = if question.is_empty() {
                    prefix.to_string()
                } else {
                    format!("{prefix} {question}")
                };
                if !context.is_empty() {
                    body.push_str("\n\n");
                    body.push_str(&context);
                }
                let is_agent = ev.actor.contains('/');
                state.add_note(Note::new(
                    ev.id,
                    entity_id,
                    ev.actor.clone(),
                    is_agent,
                    body,
                    wall_ms,
                ));
                notes_imported += 1;
            }

            "escalation.answered" => {
                let Some(&entity_id) = key_to_id.get(&ev.task_key) else {
                    continue;
                };
                if let Some(esc_id) = ev.data.get("escalation").and_then(Value::as_str)
                    && let Some(esc) = escalations.get_mut(esc_id)
                    && esc.task_key == ev.task_key
                {
                    esc.answered = true;
                }
                let answer = ev
                    .data
                    .get("answer")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                let answered_by = ev
                    .data
                    .get("answered_by")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let author = answered_by.unwrap_or(&ev.actor);
                let relay_suffix = match answered_by {
                    Some(who) if who != ev.actor => format!(" (relayed by {})", ev.actor),
                    _ => String::new(),
                };
                let body = if answer.is_empty() {
                    format!("[v0 escalation answered]{relay_suffix}")
                } else {
                    format!("[v0 escalation answered{relay_suffix}] {answer}")
                };
                let is_agent = author.contains('/');
                state.add_note(Note::new(
                    ev.id,
                    entity_id,
                    author.to_string(),
                    is_agent,
                    body,
                    wall_ms,
                ));
                notes_imported += 1;
            }

            _ => {}
        }
    }

    // Derive `blocked` status + `blocked_reason` from open blocking escalations on open (`ready`) tasks.
    let mut open_blocking_by_task: HashMap<String, Vec<(String, Hlc)>> = HashMap::new();
    for esc_id in &escalation_order {
        if let Some(esc) = escalations.get(esc_id)
            && esc.blocking
            && !esc.answered
        {
            open_blocking_by_task
                .entry(esc.task_key.clone())
                .or_default()
                .push((esc.question.clone(), esc.ts.clone()));
        }
    }
    for (task_key, items) in open_blocking_by_task {
        let Some(&entity_id) = key_to_id.get(&task_key) else {
            continue;
        };
        let Some(task) = state.tasks.get_mut(&entity_id) else {
            continue;
        };
        if task.status.value != TaskStatus::Ready {
            continue;
        }
        let max_esc_ts = items
            .iter()
            .map(|(_, ts)| ts)
            .max()
            .cloned()
            .unwrap_or_else(Hlc::zero);
        let base_ts = if max_esc_ts > task.status.ts {
            max_esc_ts
        } else {
            task.status.ts.clone()
        };
        let block_ts = Hlc::new(
            base_ts.wall_ms,
            base_ts.logical.saturating_add(1),
            "v0-import",
        );
        let reason_parts: Vec<&str> = items
            .iter()
            .map(|(q, _)| q.trim())
            .filter(|q| !q.is_empty())
            .collect();
        let reason = if reason_parts.is_empty() {
            "Blocked by open v0 escalation".to_string()
        } else {
            reason_parts.join("; ")
        };
        task.status.set(TaskStatus::Blocked, block_ts.clone());
        task.blocked_reason.set(Some(reason), block_ts);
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
        escalations_imported,
        labels_imported: state.meta.labels.len(),
    };
    Ok((state, report))
}

fn format_run_finished_note(outcome: &str, data: &Value) -> Option<String> {
    let summary = data
        .get("summary")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();

    let mut meta_parts: Vec<String> = Vec::new();
    if let Some(branch) = data
        .get("branch")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        meta_parts.push(format!("branch: {branch}"));
    }
    if let Some(pr) = data
        .get("pr")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        meta_parts.push(format!("PR: {pr}"));
    }
    if let Some(commits) = parse_string_array(data.get("commits"))
        && !commits.is_empty()
    {
        meta_parts.push(format!("commits: {}", commits.join(", ")));
    }
    if let Some(merged_as) = parse_string_array(data.get("merged_as"))
        && !merged_as.is_empty()
    {
        meta_parts.push(format!("merged_as: {}", merged_as.join(", ")));
    }

    if summary.is_empty() && meta_parts.is_empty() {
        return None;
    }

    let mut body = if summary.is_empty() {
        format!("[v0 run: {outcome}]")
    } else {
        format!("[v0 run: {outcome}] {summary}")
    };
    if !meta_parts.is_empty() {
        body.push_str("\n(");
        body.push_str(&meta_parts.join(" · "));
        body.push(')');
    }
    Some(body)
}

fn lease_expired_by(leases: &HashMap<String, u64>, claim_id: &str, wall_ms: u64) -> bool {
    match leases.get(claim_id) {
        Some(&exp_ms) => exp_ms <= wall_ms,
        // Missing lease file means the lease has lapsed / was cleaned up.
        None => true,
    }
}

/// Parse an RFC3339 UTC timestamp (`YYYY-MM-DDTHH:MM:SS(.frac)?(Z|+00:00)`) into epoch milliseconds.
fn parse_rfc3339_ms(raw: &str) -> Option<u64> {
    let trimmed = raw.trim();
    let s = trimmed
        .strip_suffix('Z')
        .or_else(|| trimmed.strip_suffix('z'))
        .or_else(|| trimmed.strip_suffix("+00:00"))
        .or_else(|| trimmed.strip_suffix("-00:00"))?;
    let (date, time) = s.split_once('T')?;
    let mut dparts = date.split('-');
    let year: i64 = dparts.next()?.parse().ok()?;
    let month: i64 = dparts.next()?.parse().ok()?;
    let day: i64 = dparts.next()?.parse().ok()?;
    if dparts.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }

    let (hms, frac_ms) = match time.split_once('.') {
        Some((hms, frac)) => {
            let digits: String = frac.chars().take(3).collect();
            let padded = format!("{digits:0<3}");
            (hms, padded.parse::<u64>().ok()?)
        }
        None => (time, 0),
    };
    let mut tparts = hms.split(':');
    let hour: i64 = tparts.next()?.parse().ok()?;
    let min: i64 = tparts.next()?.parse().ok()?;
    let sec: i64 = tparts.next()?.parse().ok()?;
    if tparts.next().is_some()
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&min)
        || !(0..=60).contains(&sec)
    {
        return None;
    }

    // Howard Hinnant's days-from-civil algorithm (epoch 1970-01-01).
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let secs = days * 86_400 + hour * 3600 + min * 60 + sec;
    if secs < 0 {
        return None;
    }
    Some((secs as u64).saturating_mul(1000).saturating_add(frac_ms))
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
