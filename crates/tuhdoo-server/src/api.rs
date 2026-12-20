//! REST API (`/api/v1/*`) and Server-Sent Events (`/api/v1/events`).

use crate::error::ApiError;
use crate::run_blocking;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::response::sse::{Event, KeepAlive, Sse};
use serde::{Deserialize, Deserializer};
use serde_json::{Value, json};
use std::convert::Infallible;
use std::path::PathBuf;
use std::time::Duration;
use tokio_stream::StreamExt;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::wrappers::errors::BroadcastStreamRecvError;
use tuhdoo_core::{ActiveAgent, DATA_REF, EpicStatus, Note, Priority, SCHEMA_VERSION, TaskStatus};
use tuhdoo_store::{
    CreateTaskInput, EpicDetail, EpicView, LabelView, RepoView, Store, StoreError, StoreEvent,
    TaskDetail, TaskFilter, TaskView, UpdateTaskInput, UpsertEpicInput,
    normalize_optional_hex_color,
};

/// Deserialize an explicitly present JSON field (including `null`) as `Some(...)`,
/// while keeping an omitted field as `None`.
fn deserialize_some<'de, T, D>(deserializer: D) -> Result<Option<T>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

pub async fn health() -> Json<Value> {
    Json(json!({
        "ok": true,
        "version": env!("CARGO_PKG_VERSION"),
        "schema_version": SCHEMA_VERSION,
        "data_ref": DATA_REF,
    }))
}

pub async fn list_repos(State(store): State<Store>) -> Result<Json<Vec<RepoView>>, ApiError> {
    let repos = run_blocking(move || store.list_repos()).await?;
    Ok(Json(repos))
}

#[derive(Deserialize)]
pub struct AttachRepoBody {
    pub path: String,
}

pub async fn attach_repo(
    State(store): State<Store>,
    Json(body): Json<AttachRepoBody>,
) -> Result<Json<RepoView>, ApiError> {
    let view = run_blocking(move || store.ensure_repo_by_path_or_remote(&body.path)).await?;
    Ok(Json(view))
}

#[derive(Deserialize)]
pub struct PatchRepoBody {
    #[serde(default, deserialize_with = "deserialize_some")]
    pub ledger_remote: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub color: Option<Option<String>>,
}

pub async fn patch_repo(
    State(store): State<Store>,
    Path(id): Path<String>,
    Json(body): Json<PatchRepoBody>,
) -> Result<Json<RepoView>, ApiError> {
    if let Some(ref color) = body.color {
        normalize_optional_hex_color(color.as_deref())?;
    }
    let view = run_blocking(move || {
        let mut view = None;
        if let Some(ledger) = body.ledger_remote {
            view = Some(store.set_ledger_mapping(&id, ledger)?);
        }
        if let Some(color) = body.color {
            view = Some(store.set_repo_color(&id, color.as_deref())?);
        }
        match view {
            Some(v) => Ok(v),
            None => store.get_repo_view(&id),
        }
    })
    .await?;
    Ok(Json(view))
}

pub async fn sync_repo(
    State(store): State<Store>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let outcome = store.sync_repo(&id).await?;
    Ok(Json(json!({
        "ok": true,
        "repo_id": id,
        "outcome": format!("{outcome:?}").to_lowercase(),
    })))
}

#[derive(Deserialize)]
pub struct ImportV0Body {
    #[serde(default)]
    pub source: Option<String>,
    pub source_ref: String,
    #[serde(default)]
    pub dry_run: bool,
}

pub async fn import_v0(
    State(store): State<Store>,
    Path(id): Path<String>,
    Json(body): Json<ImportV0Body>,
) -> Result<Json<Value>, ApiError> {
    let source_ref = body.source_ref.trim().to_string();
    if source_ref.is_empty() {
        return Err(StoreError::InvalidInput("`source_ref` cannot be empty".into()).into());
    }
    let source_path = body
        .source
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let dry_run = body.dry_run;

    let report =
        run_blocking(move || store.import_v0(&id, source_path.as_deref(), &source_ref, dry_run))
            .await?;

    Ok(Json(json!({
        "events_read": report.events_read,
        "tasks_imported": report.tasks_imported,
        "notes_imported": report.notes_imported,
        "escalations_imported": report.escalations_imported,
        "labels_imported": report.labels_imported,
    })))
}

#[derive(Deserialize)]
pub struct RepoQuery {
    pub repo: Option<String>,
}

fn resolve_optional_query_repo(
    store: &Store,
    raw: Option<&str>,
    allow_all: bool,
) -> Result<Option<String>, StoreError> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if allow_all && trimmed.eq_ignore_ascii_case("all") {
        return Ok(None);
    }
    store.resolve_repo_id(trimmed).map(Some)
}

pub async fn list_labels(
    State(store): State<Store>,
    Query(q): Query<RepoQuery>,
) -> Result<Json<Vec<LabelView>>, ApiError> {
    let labels = run_blocking(move || {
        let repo_id = resolve_optional_query_repo(&store, q.repo.as_deref(), true)?;
        store.list_labels(repo_id.as_deref())
    })
    .await?;
    Ok(Json(labels))
}

#[derive(Deserialize)]
pub struct UpsertLabelBody {
    pub repo: String,
    pub name: String,
    #[serde(default)]
    pub color: Option<String>,
}

pub async fn upsert_label(
    State(store): State<Store>,
    Json(body): Json<UpsertLabelBody>,
) -> Result<Json<LabelView>, ApiError> {
    let view =
        run_blocking(move || store.upsert_label(&body.repo, &body.name, body.color.as_deref()))
            .await?;
    Ok(Json(view))
}

pub async fn delete_label(
    State(store): State<Store>,
    Path(name): Path<String>,
    Query(q): Query<RepoQuery>,
) -> Result<Json<Value>, ApiError> {
    let repo = q
        .repo
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .ok_or_else(|| StoreError::InvalidInput("`repo` query parameter is required".into()))?;
    run_blocking(move || store.delete_label(&repo, &name)).await?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn list_epics(
    State(store): State<Store>,
    Query(q): Query<RepoQuery>,
) -> Result<Json<Vec<EpicView>>, ApiError> {
    let epics = run_blocking(move || {
        let repo_id = resolve_optional_query_repo(&store, q.repo.as_deref(), true)?;
        store.list_epics(repo_id.as_deref())
    })
    .await?;
    Ok(Json(epics))
}

pub async fn get_epic(
    State(store): State<Store>,
    Path(id): Path<String>,
    Query(q): Query<RepoQuery>,
) -> Result<Json<EpicDetail>, ApiError> {
    let detail = run_blocking(move || {
        let repo_id = resolve_optional_query_repo(&store, q.repo.as_deref(), false)?;
        store
            .get_epic(repo_id.as_deref(), &id)?
            .ok_or_else(|| StoreError::EpicNotFound(id))
    })
    .await?;
    Ok(Json(detail))
}

#[derive(Deserialize)]
pub struct CreateEpicBody {
    pub repo: String,
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub status: Option<EpicStatus>,
    #[serde(default)]
    pub priority: Option<Priority>,
    #[serde(default)]
    pub color: Option<String>,
}

pub async fn create_epic(
    State(store): State<Store>,
    Json(body): Json<CreateEpicBody>,
) -> Result<Json<EpicView>, ApiError> {
    let view = run_blocking(move || {
        store.upsert_epic(
            &body.repo,
            UpsertEpicInput {
                id: None,
                title: Some(body.title),
                description: body.description,
                status: body.status,
                priority: body.priority.map(Some),
                color: body.color.map(Some),
            },
        )
    })
    .await?;
    Ok(Json(view))
}

#[derive(Deserialize)]
pub struct PatchEpicBody {
    pub repo: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub status: Option<EpicStatus>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub priority: Option<Option<Priority>>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub color: Option<Option<String>>,
}

pub async fn patch_epic(
    State(store): State<Store>,
    Path(id): Path<String>,
    Json(body): Json<PatchEpicBody>,
) -> Result<Json<EpicView>, ApiError> {
    let view = run_blocking(move || {
        store.upsert_epic(
            &body.repo,
            UpsertEpicInput {
                id: Some(id),
                title: body.title,
                description: body.description,
                status: body.status,
                priority: body.priority,
                color: body.color,
            },
        )
    })
    .await?;
    Ok(Json(view))
}

#[derive(Deserialize)]
pub struct TasksQuery {
    pub repo: Option<String>,
    /// Comma-separated statuses (e.g. `in_progress,blocked,ready`)
    pub status: Option<String>,
    pub epic_id: Option<String>,
    pub priority: Option<u8>,
    /// Comma-separated labels that matching tasks must carry
    pub label: Option<String>,
    /// Comma-separated labels that matching tasks must NOT carry
    pub exclude_label: Option<String>,
    pub q: Option<String>,
    #[serde(default)]
    pub active_only: bool,
}

pub async fn list_tasks(
    State(store): State<Store>,
    Query(q): Query<TasksQuery>,
) -> Result<Json<Vec<TaskView>>, ApiError> {
    let statuses = match q.status.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let mut parsed = Vec::new();
            for part in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
                parsed.push(parse_task_status_strict(part)?);
            }
            Some(parsed)
        }
        None => None,
    };

    let priority = match q.priority {
        Some(p) => Some(
            Priority::from_u8(p)
                .ok_or_else(|| StoreError::InvalidInput(format!("invalid priority: {p}")))?,
        ),
        None => None,
    };

    let labels = parse_csv_list(q.label.as_deref());
    let exclude_labels = parse_csv_list(q.exclude_label.as_deref());
    let repo_raw = q.repo;
    let epic_id = q.epic_id.filter(|s| !s.trim().is_empty());
    let query = q.q;
    let active_only = q.active_only;

    let tasks = run_blocking(move || {
        let repo_id = resolve_optional_query_repo(&store, repo_raw.as_deref(), true)?;
        let filter = TaskFilter {
            repo_id,
            statuses,
            epic_id,
            priority,
            labels,
            exclude_labels,
            query,
            active_only,
            include_deleted: false,
        };
        store.list_tasks(&filter)
    })
    .await?;
    Ok(Json(tasks))
}

#[derive(Deserialize)]
pub struct CreateTaskBody {
    pub repo: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub status: Option<TaskStatus>,
    #[serde(default)]
    pub priority: Option<Priority>,
    #[serde(default)]
    pub epic_id: Option<String>,
    #[serde(default)]
    pub blocked_reason: Option<String>,
    #[serde(default)]
    pub blocked_by: Vec<String>,
    #[serde(default)]
    pub labels: Vec<String>,
}

pub async fn create_task(
    State(store): State<Store>,
    Json(body): Json<CreateTaskBody>,
) -> Result<Json<TaskDetail>, ApiError> {
    let detail = run_blocking(move || {
        store.create_task(
            &body.repo,
            CreateTaskInput {
                title: body.title,
                description: body.description,
                status: body.status,
                priority: body.priority,
                epic_id: body.epic_id,
                blocked_reason: body.blocked_reason,
                blocked_by: body.blocked_by,
                labels: body.labels,
            },
        )
    })
    .await?;
    Ok(Json(detail))
}

pub async fn get_task(
    State(store): State<Store>,
    Path(id): Path<String>,
    Query(q): Query<RepoQuery>,
) -> Result<Json<TaskDetail>, ApiError> {
    let detail = run_blocking(move || {
        let repo_id = resolve_optional_query_repo(&store, q.repo.as_deref(), false)?;
        store
            .get_task(repo_id.as_deref(), &id)?
            .ok_or_else(|| StoreError::TaskNotFound(id))
    })
    .await?;
    Ok(Json(detail))
}

#[derive(Deserialize)]
pub struct PatchTaskBody {
    #[serde(default)]
    pub repo: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub status: Option<TaskStatus>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub priority: Option<Option<Priority>>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub epic_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub blocked_reason: Option<Option<String>>,
    #[serde(default)]
    pub blocked_by: Option<Vec<String>>,
    #[serde(default)]
    pub labels: Option<Vec<String>>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub active_agent: Option<Option<ActiveAgent>>,
    #[serde(default)]
    pub expected_status: Option<TaskStatus>,
    #[serde(default, deserialize_with = "deserialize_some")]
    pub expected_active_agent: Option<Option<String>>,
}

pub async fn patch_task(
    State(store): State<Store>,
    Path(id): Path<String>,
    Json(body): Json<PatchTaskBody>,
) -> Result<Json<TaskDetail>, ApiError> {
    let detail = run_blocking(move || {
        store.update_task(
            body.repo.as_deref(),
            &id,
            UpdateTaskInput {
                title: body.title,
                description: body.description,
                status: body.status,
                priority: body.priority,
                epic_id: body.epic_id,
                blocked_reason: body.blocked_reason,
                blocked_by: body.blocked_by,
                labels: body.labels,
                active_agent: body.active_agent,
                expected_status: body.expected_status,
                expected_active_agent: body.expected_active_agent,
            },
        )
    })
    .await?;
    Ok(Json(detail))
}

#[derive(Deserialize)]
pub struct AddNoteBody {
    #[serde(default)]
    pub repo: Option<String>,
    #[serde(default)]
    pub actor: Option<String>,
    #[serde(default)]
    pub is_agent: bool,
    pub body: String,
}

pub async fn add_note(
    State(store): State<Store>,
    Path(id): Path<String>,
    Json(body): Json<AddNoteBody>,
) -> Result<Json<Note>, ApiError> {
    let actor = body.actor.unwrap_or_else(|| "you".to_string());
    let note = run_blocking(move || {
        store.add_note(body.repo.as_deref(), &id, actor, body.is_agent, body.body)
    })
    .await?;
    Ok(Json(note))
}

pub async fn events_sse(
    State(store): State<Store>,
) -> Sse<impl tokio_stream::Stream<Item = Result<Event, Infallible>>> {
    sse_from_receiver(store.subscribe())
}

fn sse_from_receiver(
    rx: tokio::sync::broadcast::Receiver<StoreEvent>,
) -> Sse<impl tokio_stream::Stream<Item = Result<Event, Infallible>>> {
    let stream = BroadcastStream::new(rx).map(|item| {
        let data = match item {
            Ok(ev) => serde_json::to_string(&ev).unwrap_or_else(|_| "{}".to_string()),
            Err(BroadcastStreamRecvError::Lagged(skipped)) => {
                json!({ "type": "resync", "skipped": skipped }).to_string()
            }
        };
        Ok(Event::default().event("update").data(data))
    });

    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("ping"),
    )
}

pub(crate) fn parse_csv_list(raw: Option<&str>) -> Option<Vec<String>> {
    let raw = raw?.trim();
    if raw.is_empty() {
        return None;
    }
    let items: Vec<String> = raw
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .collect();
    if items.is_empty() { None } else { Some(items) }
}

pub(crate) fn parse_task_status_strict(raw: &str) -> Result<TaskStatus, StoreError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "inbox" => Ok(TaskStatus::Inbox),
        "on_hold" => Ok(TaskStatus::OnHold),
        "ready" => Ok(TaskStatus::Ready),
        "in_progress" => Ok(TaskStatus::InProgress),
        "blocked" => Ok(TaskStatus::Blocked),
        "done" => Ok(TaskStatus::Done),
        "cancelled" => Ok(TaskStatus::Cancelled),
        other => Err(StoreError::InvalidInput(format!("unknown status: {other}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::response::IntoResponse;
    use http_body_util::BodyExt;

    #[tokio::test]
    async fn sse_emits_resync_event_on_broadcast_lag() {
        let (tx, rx) = tokio::sync::broadcast::channel::<StoreEvent>(1);
        for i in 0..5 {
            let _ = tx.send(StoreEvent::RepoUpdated {
                repo_id: format!("repo-{i}"),
            });
        }
        drop(tx);

        let resp = sse_from_receiver(rx).into_response();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8(bytes.to_vec()).unwrap();

        let data_line = text
            .lines()
            .find_map(|line| line.strip_prefix("data: "))
            .expect("expected SSE data line for lagged resync");
        let payload: Value = serde_json::from_str(data_line).unwrap();
        assert!(text.contains("event: update"));
        assert_eq!(payload["type"], "resync");
        assert_eq!(payload["skipped"], 4);
    }
}
