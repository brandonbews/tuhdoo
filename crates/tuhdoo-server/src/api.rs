//! REST API (`/api/v1/*`) and Server-Sent Events (`/api/v1/events`).

use crate::error::ApiError;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::response::sse::{Event, KeepAlive, Sse};
use serde::{Deserialize, Deserializer};
use serde_json::{Value, json};
use std::convert::Infallible;
use std::time::Duration;
use tokio_stream::StreamExt;
use tokio_stream::wrappers::BroadcastStream;
use tuhdoo_core::{ActiveAgent, DATA_REF, EpicStatus, Note, Priority, SCHEMA_VERSION, TaskStatus};
use tuhdoo_store::{
    CreateTaskInput, EpicDetail, EpicView, LabelView, RepoView, Store, StoreError, TaskDetail,
    TaskFilter, TaskView, UpdateTaskInput, UpsertEpicInput,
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
    Ok(Json(store.list_repos()?))
}

#[derive(Deserialize)]
pub struct AttachRepoBody {
    pub path: String,
}

pub async fn attach_repo(
    State(store): State<Store>,
    Json(body): Json<AttachRepoBody>,
) -> Result<Json<RepoView>, ApiError> {
    let view = store.ensure_repo_by_path_or_remote(&body.path)?;
    Ok(Json(view))
}

#[derive(Deserialize)]
pub struct PatchRepoBody {
    #[serde(default, deserialize_with = "deserialize_some")]
    pub ledger_remote: Option<Option<String>>,
}

pub async fn patch_repo(
    State(store): State<Store>,
    Path(id): Path<String>,
    Json(body): Json<PatchRepoBody>,
) -> Result<Json<RepoView>, ApiError> {
    if let Some(ledger) = body.ledger_remote {
        return Ok(Json(store.set_ledger_mapping(&id, ledger)?));
    }
    Ok(Json(store.get_repo_view(&id)?))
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
pub struct RepoQuery {
    pub repo: Option<String>,
}

pub async fn list_labels(
    State(store): State<Store>,
    Query(q): Query<RepoQuery>,
) -> Result<Json<Vec<LabelView>>, ApiError> {
    let repo_id = match q
        .repo
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        Some(r) => Some(store.resolve_repo_id(r)?),
        None => None,
    };
    Ok(Json(store.list_labels(repo_id.as_deref())?))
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
    let view = store.upsert_label(&body.repo, &body.name, body.color.as_deref())?;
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
        .ok_or_else(|| StoreError::InvalidInput("`repo` query parameter is required".into()))?;
    store.delete_label(repo, &name)?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn list_epics(
    State(store): State<Store>,
    Query(q): Query<RepoQuery>,
) -> Result<Json<Vec<EpicView>>, ApiError> {
    let repo_id = match q
        .repo
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        Some(r) => Some(store.resolve_repo_id(r)?),
        None => None,
    };
    Ok(Json(store.list_epics(repo_id.as_deref())?))
}

pub async fn get_epic(
    State(store): State<Store>,
    Path(id): Path<String>,
    Query(q): Query<RepoQuery>,
) -> Result<Json<EpicDetail>, ApiError> {
    let repo_id = match q.repo.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(r) => Some(store.resolve_repo_id(r)?),
        None => None,
    };
    let detail = store
        .get_epic(repo_id.as_deref(), &id)?
        .ok_or_else(|| StoreError::EpicNotFound(id))?;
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
    let view = store.upsert_epic(
        &body.repo,
        UpsertEpicInput {
            id: None,
            title: Some(body.title),
            description: body.description,
            status: body.status,
            priority: body.priority.map(Some),
            color: body.color.map(Some),
        },
    )?;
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
    let view = store.upsert_epic(
        &body.repo,
        UpsertEpicInput {
            id: Some(id),
            title: body.title,
            description: body.description,
            status: body.status,
            priority: body.priority,
            color: body.color,
        },
    )?;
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
    let repo_id = match q
        .repo
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        Some(r) => Some(store.resolve_repo_id(r)?),
        None => None,
    };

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

    let filter = TaskFilter {
        repo_id,
        statuses,
        epic_id: q.epic_id.filter(|s| !s.trim().is_empty()),
        priority,
        labels,
        exclude_labels,
        query: q.q,
        active_only: q.active_only,
        include_deleted: false,
    };
    Ok(Json(store.list_tasks(&filter)?))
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
    let detail = store.create_task(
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
    )?;
    Ok(Json(detail))
}

pub async fn get_task(
    State(store): State<Store>,
    Path(id): Path<String>,
    Query(q): Query<RepoQuery>,
) -> Result<Json<TaskDetail>, ApiError> {
    let repo_id = match q.repo.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(r) => Some(store.resolve_repo_id(r)?),
        None => None,
    };
    let detail = store
        .get_task(repo_id.as_deref(), &id)?
        .ok_or_else(|| StoreError::TaskNotFound(id))?;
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
    let detail = store.update_task(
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
    )?;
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
    let note = store.add_note(body.repo.as_deref(), &id, actor, body.is_agent, body.body)?;
    Ok(Json(note))
}

pub async fn events_sse(
    State(store): State<Store>,
) -> Sse<impl tokio_stream::Stream<Item = Result<Event, Infallible>>> {
    let rx = store.subscribe();
    let stream = BroadcastStream::new(rx).filter_map(|item| match item {
        Ok(ev) => {
            let data = serde_json::to_string(&ev).unwrap_or_else(|_| "{}".to_string());
            Some(Ok(Event::default().event("update").data(data)))
        }
        Err(_) => None,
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
