//! Streamable HTTP MCP endpoint (`/mcp`) exposing the 9-tool agent surface.

use crate::api::parse_task_status_strict;
use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Value, json};
use tuhdoo_core::{ActiveAgent, EpicStatus, Priority, TaskStatus, system_now_ms};
use tuhdoo_store::{
    CreateTaskInput, Store, StoreError, TaskFilter, UpdateTaskInput, UpsertEpicInput,
};

const SUPPORTED_PROTOCOL: &str = "2025-03-26";
const SERVER_INSTRUCTIONS: &str = "\
tuhdoo is a local-first task tracker backed by a hidden Git ref (refs/tuhdoo/data) — no UI or floating repo markdown files required. \
Pass `repo` (any local repository path, worktree path, or registered slug); unknown local git repos auto-attach and fetch existing remote tasks on first touch. \
Use `manage_repo` to list repos (including each repo's label catalog), attach explicitly, map a private ledger remote, or sync. \
Use Epics (`upsert_epic`, `get_epic`, `add_note`) to store living Markdown project specs and decision logs, and Tasks (`list_tasks` with optional `label`/`exclude_label`, `create_task` with optional `blocked_by` and `labels`, `update_task` with atomic CAS `expected_status`, `add_note`) to coordinate execution.";

#[derive(Debug, Deserialize)]
pub struct JsonRpcRequest {
    #[allow(dead_code)]
    pub jsonrpc: Option<String>,
    pub id: Option<Value>,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

pub async fn handle_mcp_post(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(req): Json<JsonRpcRequest>,
) -> Response {
    let default_repo = headers
        .get("x-tuhdoo-repo")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    // JSON-RPC notifications have no `id` and expect 202 Accepted with empty body.
    let Some(id) = req.id else {
        return StatusCode::ACCEPTED.into_response();
    };

    let response = match req.method.as_str() {
        "initialize" => {
            let client_ver = req
                .params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or(SUPPORTED_PROTOCOL);
            let negotiated = match client_ver {
                "2024-11-05" | "2025-03-26" | "2025-06-18" => client_ver,
                _ => SUPPORTED_PROTOCOL,
            };
            ok_rpc(
                id,
                json!({
                    "protocolVersion": negotiated,
                    "capabilities": {
                        "tools": { "listChanged": false }
                    },
                    "serverInfo": {
                        "name": "tuhdoo",
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "instructions": SERVER_INSTRUCTIONS
                }),
            )
        }
        "ping" => ok_rpc(id, json!({})),
        "tools/list" => ok_rpc(id, json!({ "tools": tool_definitions() })),
        "tools/call" => {
            let name = req.params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = req
                .params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            match dispatch_tool(&store, name, args, default_repo.as_deref()).await {
                Ok(payload) => {
                    let pretty = serde_json::to_string_pretty(&payload)
                        .unwrap_or_else(|_| payload.to_string());
                    ok_rpc(
                        id,
                        json!({
                            "content": [{ "type": "text", "text": pretty }],
                            "isError": false
                        }),
                    )
                }
                Err(err) => ok_rpc(
                    id,
                    json!({
                        "content": [{ "type": "text", "text": err.to_string() }],
                        "isError": true
                    }),
                ),
            }
        }
        other => err_rpc(id, -32601, format!("method not found: {other}")),
    };

    (StatusCode::OK, Json(response)).into_response()
}

pub async fn handle_mcp_delete() -> StatusCode {
    StatusCode::NO_CONTENT
}

fn ok_rpc(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn err_rpc(id: Value, code: i64, message: String) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn resolve_mcp_repo(
    store: &Store,
    args: &Value,
    header_repo: Option<&str>,
) -> Result<String, StoreError> {
    if let Some(r) = args
        .get("repo")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return store.resolve_repo_id(r);
    }
    if let Some(r) = header_repo {
        return store.resolve_repo_id(r);
    }
    let repos = store.list_repos()?;
    if repos.len() == 1 {
        return Ok(repos[0].id.clone());
    }
    Err(StoreError::InvalidInput(
        "missing `repo` argument (pass repository root path or registered repo id)".into(),
    ))
}

async fn dispatch_tool(
    store: &Store,
    name: &str,
    args: Value,
    header_repo: Option<&str>,
) -> Result<Value, StoreError> {
    match name {
        "list_tasks" => {
            let repo_id = match args
                .get("repo")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != "all")
            {
                Some(r) => Some(store.resolve_repo_id(r)?),
                None => match header_repo {
                    Some(r) => Some(store.resolve_repo_id(r)?),
                    None => None,
                },
            };

            let statuses = match args.get("status") {
                Some(Value::String(s)) => {
                    let mut out = Vec::new();
                    for p in s.split(',').map(str::trim).filter(|x| !x.is_empty()) {
                        out.push(parse_task_status_strict(p)?);
                    }
                    Some(out)
                }
                Some(Value::Array(arr)) => {
                    let mut out = Vec::new();
                    for item in arr {
                        if let Some(s) = item.as_str() {
                            out.push(parse_task_status_strict(s)?);
                        }
                    }
                    Some(out)
                }
                _ => None,
            };

            let priority =
                match args.get("priority").and_then(Value::as_u64) {
                    Some(v) => Some(Priority::from_u8(v as u8).ok_or_else(|| {
                        StoreError::InvalidInput(format!("invalid priority: {v}"))
                    })?),
                    None => None,
                };

            let labels = parse_string_or_array(args.get("label"));
            let exclude_labels = parse_string_or_array(args.get("exclude_label"));

            let filter = TaskFilter {
                repo_id,
                statuses,
                epic_id: args
                    .get("epic_id")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                priority,
                labels,
                exclude_labels,
                query: args
                    .get("query")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                active_only: args
                    .get("active_only")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                include_deleted: false,
            };
            let tasks = store.list_tasks(&filter)?;
            Ok(json!({ "tasks": tasks }))
        }

        "get_task" => {
            let id = args
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| StoreError::InvalidInput("`id` is required".into()))?;
            let repo_id = args
                .get("repo")
                .and_then(Value::as_str)
                .or(header_repo)
                .map(|r| store.resolve_repo_id(r))
                .transpose()?;
            let detail = store
                .get_task(repo_id.as_deref(), id)?
                .ok_or_else(|| StoreError::TaskNotFound(id.to_string()))?;
            Ok(serde_json::to_value(detail)?)
        }

        "create_task" => {
            let repo_id = resolve_mcp_repo(store, &args, header_repo)?;
            let title = args
                .get("title")
                .and_then(Value::as_str)
                .ok_or_else(|| StoreError::InvalidInput("`title` is required".into()))?
                .to_string();
            let description = args
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let status = args
                .get("status")
                .and_then(Value::as_str)
                .map(parse_task_status_strict)
                .transpose()?;
            let priority =
                match args.get("priority").and_then(Value::as_u64) {
                    Some(v) => Some(Priority::from_u8(v as u8).ok_or_else(|| {
                        StoreError::InvalidInput(format!("invalid priority: {v}"))
                    })?),
                    None => None,
                };
            let detail = store.create_task(
                &repo_id,
                CreateTaskInput {
                    title,
                    description,
                    status,
                    priority,
                    epic_id: args
                        .get("epic_id")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned),
                    blocked_reason: args
                        .get("blocked_reason")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned),
                    blocked_by: args
                        .get("blocked_by")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(Value::as_str)
                                .map(ToOwned::to_owned)
                                .collect()
                        })
                        .unwrap_or_default(),
                    labels: parse_string_or_array(args.get("labels")).unwrap_or_default(),
                },
            )?;
            Ok(serde_json::to_value(detail)?)
        }

        "update_task" => {
            let id = args
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| StoreError::InvalidInput("`id` is required".into()))?;
            let repo_opt = args
                .get("repo")
                .and_then(Value::as_str)
                .or(header_repo)
                .map(ToOwned::to_owned);

            let status = args
                .get("status")
                .and_then(Value::as_str)
                .map(parse_task_status_strict)
                .transpose()?;
            let expected_status = args
                .get("expected_status")
                .and_then(Value::as_str)
                .map(parse_task_status_strict)
                .transpose()?;

            let priority = match args.get("priority") {
                None => None,
                Some(Value::Null) => Some(None),
                Some(Value::Number(n)) => {
                    let v = n.as_u64().ok_or_else(|| {
                        StoreError::InvalidInput("priority must be 0..=3 or null".into())
                    })?;
                    let p = Priority::from_u8(v as u8).ok_or_else(|| {
                        StoreError::InvalidInput(format!("invalid priority: {v}"))
                    })?;
                    Some(Some(p))
                }
                Some(_) => {
                    return Err(StoreError::InvalidInput(
                        "priority must be 0..=3 or null".into(),
                    ));
                }
            };

            let epic_id = match args.get("epic_id") {
                None => None,
                Some(Value::Null) => Some(None),
                Some(Value::String(s)) => Some(Some(s.clone())),
                Some(_) => {
                    return Err(StoreError::InvalidInput(
                        "epic_id must be a string or null".into(),
                    ));
                }
            };

            let blocked_reason = match args.get("blocked_reason") {
                None => None,
                Some(Value::Null) => Some(None),
                Some(Value::String(s)) => Some(Some(s.clone())),
                Some(_) => {
                    return Err(StoreError::InvalidInput(
                        "blocked_reason must be a string or null".into(),
                    ));
                }
            };

            let active_agent = match args.get("active_agent") {
                None => None,
                Some(Value::Null) => Some(None),
                Some(Value::String(agent_name)) => {
                    let machine = args
                        .get("machine")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned)
                        .unwrap_or_else(|| store.config_snapshot().node_id);
                    Some(Some(ActiveAgent {
                        name: agent_name.clone(),
                        machine,
                        started_at: system_now_ms(),
                    }))
                }
                Some(Value::Object(_)) => {
                    let parsed: ActiveAgent = serde_json::from_value(args["active_agent"].clone())?;
                    Some(Some(parsed))
                }
                Some(_) => {
                    return Err(StoreError::InvalidInput(
                        "active_agent must be a string, object, or null".into(),
                    ));
                }
            };

            let expected_active_agent = match args.get("expected_active_agent") {
                None => None,
                Some(Value::Null) => Some(None),
                Some(Value::String(s)) => Some(Some(s.clone())),
                Some(_) => {
                    return Err(StoreError::InvalidInput(
                        "expected_active_agent must be a string or null".into(),
                    ));
                }
            };

            let labels = match args.get("labels") {
                None | Some(Value::Null) => None,
                Some(Value::Array(arr)) => Some(
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(ToOwned::to_owned)
                        .collect(),
                ),
                Some(Value::String(s)) => Some(
                    s.split(',')
                        .map(str::trim)
                        .filter(|x| !x.is_empty())
                        .map(ToOwned::to_owned)
                        .collect(),
                ),
                Some(_) => {
                    return Err(StoreError::InvalidInput(
                        "labels must be an array of strings or comma-separated string".into(),
                    ));
                }
            };

            let detail = store.update_task(
                repo_opt.as_deref(),
                id,
                UpdateTaskInput {
                    title: args
                        .get("title")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned),
                    description: args
                        .get("description")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned),
                    status,
                    priority,
                    epic_id,
                    blocked_reason,
                    blocked_by: args.get("blocked_by").and_then(Value::as_array).map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(ToOwned::to_owned)
                            .collect()
                    }),
                    labels,
                    active_agent,
                    expected_status,
                    expected_active_agent,
                },
            )?;
            Ok(serde_json::to_value(detail)?)
        }

        "add_note" => {
            let id = args
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| StoreError::InvalidInput("`id` is required".into()))?;
            let body = args
                .get("body")
                .and_then(Value::as_str)
                .ok_or_else(|| StoreError::InvalidInput("`body` is required".into()))?;
            let actor = args.get("actor").and_then(Value::as_str).unwrap_or("agent");
            let is_agent = args
                .get("is_agent")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let repo_opt = args.get("repo").and_then(Value::as_str).or(header_repo);
            let note = store.add_note(repo_opt, id, actor, is_agent, body)?;
            Ok(serde_json::to_value(note)?)
        }

        "list_epics" => {
            let repo_id = match args
                .get("repo")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != "all")
            {
                Some(r) => Some(store.resolve_repo_id(r)?),
                None => match header_repo {
                    Some(r) => Some(store.resolve_repo_id(r)?),
                    None => None,
                },
            };
            let epics = store.list_epics(repo_id.as_deref())?;
            Ok(json!({ "epics": epics }))
        }

        "get_epic" => {
            let id = args
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| StoreError::InvalidInput("`id` is required".into()))?;
            let repo_id = args
                .get("repo")
                .and_then(Value::as_str)
                .or(header_repo)
                .map(|r| store.resolve_repo_id(r))
                .transpose()?;
            let detail = store
                .get_epic(repo_id.as_deref(), id)?
                .ok_or_else(|| StoreError::EpicNotFound(id.to_string()))?;
            Ok(serde_json::to_value(detail)?)
        }

        "manage_repo" => {
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .ok_or_else(|| StoreError::InvalidInput("`action` is required".into()))?;
            match action {
                "list" => {
                    let repos = store.list_repos()?;
                    Ok(json!({ "repos": repos }))
                }
                "attach" => {
                    let raw = args
                        .get("repo")
                        .and_then(Value::as_str)
                        .or(header_repo)
                        .ok_or_else(|| {
                            StoreError::InvalidInput("`repo` path is required for attach".into())
                        })?;
                    let view = store.ensure_repo_by_path_or_remote(raw)?;
                    Ok(serde_json::to_value(view)?)
                }
                "map_ledger" => {
                    let repo = resolve_mcp_repo(store, &args, header_repo)?;
                    let ledger = args
                        .get("ledger_remote")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| {
                            StoreError::InvalidInput(
                                "`ledger_remote` is required for map_ledger".into(),
                            )
                        })?;
                    let view = store.set_ledger_mapping(&repo, Some(ledger.to_string()))?;
                    Ok(serde_json::to_value(view)?)
                }
                "unmap_ledger" => {
                    let repo = resolve_mcp_repo(store, &args, header_repo)?;
                    let view = store.set_ledger_mapping(&repo, None)?;
                    Ok(serde_json::to_value(view)?)
                }
                "sync" => {
                    let repo = resolve_mcp_repo(store, &args, header_repo)?;
                    let outcome = store.sync_repo(&repo).await?;
                    Ok(json!({
                        "ok": true,
                        "repo_id": repo,
                        "outcome": format!("{outcome:?}").to_lowercase(),
                    }))
                }
                other => Err(StoreError::InvalidInput(format!(
                    "unknown manage_repo action: {other} (expected list, attach, map_ledger, unmap_ledger, or sync)"
                ))),
            }
        }

        "upsert_epic" => {
            let repo_id = resolve_mcp_repo(store, &args, header_repo)?;
            let status = match args.get("status").and_then(Value::as_str) {
                None => None,
                Some("planned") => Some(EpicStatus::Planned),
                Some("active") => Some(EpicStatus::Active),
                Some("paused") => Some(EpicStatus::Paused),
                Some("completed") => Some(EpicStatus::Completed),
                Some(other) => {
                    return Err(StoreError::InvalidInput(format!(
                        "unknown epic status: {other}"
                    )));
                }
            };
            let priority = match args.get("priority") {
                None => None,
                Some(Value::Null) => Some(None),
                Some(Value::Number(n)) => {
                    let v = n.as_u64().ok_or_else(|| {
                        StoreError::InvalidInput("priority must be 0..=3 or null".into())
                    })?;
                    let p = Priority::from_u8(v as u8).ok_or_else(|| {
                        StoreError::InvalidInput(format!("invalid priority: {v}"))
                    })?;
                    Some(Some(p))
                }
                Some(_) => {
                    return Err(StoreError::InvalidInput(
                        "priority must be 0..=3 or null".into(),
                    ));
                }
            };
            let color = match args.get("color") {
                None => None,
                Some(Value::Null) => Some(None),
                Some(Value::String(s)) => Some(Some(s.clone())),
                Some(_) => None,
            };

            let epic = store.upsert_epic(
                &repo_id,
                UpsertEpicInput {
                    id: args
                        .get("id")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned),
                    title: args
                        .get("title")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned),
                    description: args
                        .get("description")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned),
                    status,
                    priority,
                    color,
                },
            )?;
            Ok(serde_json::to_value(epic)?)
        }

        other => Err(StoreError::InvalidInput(format!("unknown tool: {other}"))),
    }
}

fn tool_definitions() -> Value {
    let status_enum = json!([
        "inbox",
        "on_hold",
        "ready",
        "in_progress",
        "blocked",
        "done",
        "cancelled"
    ]);
    json!([
        {
            "name": "list_tasks",
            "description": "List tasks filtered by repo, status, epic, priority, labels, full-text query, or active agents.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "repo": { "type": "string", "description": "Repository path, slug, or 'all'." },
                    "status": {
                        "description": "Status string, comma-separated statuses, or array of statuses.",
                        "oneOf": [
                            { "type": "string" },
                            { "type": "array", "items": { "type": "string", "enum": status_enum } }
                        ]
                    },
                    "epic_id": { "type": "string" },
                    "priority": { "type": "integer", "minimum": 0, "maximum": 3 },
                    "label": {
                        "description": "Only return tasks carrying this label (string, comma-separated, or array).",
                        "oneOf": [
                            { "type": "string" },
                            { "type": "array", "items": { "type": "string" } }
                        ]
                    },
                    "exclude_label": {
                        "description": "Exclude tasks carrying this label (string, comma-separated, or array).",
                        "oneOf": [
                            { "type": "string" },
                            { "type": "array", "items": { "type": "string" } }
                        ]
                    },
                    "query": { "type": "string", "description": "Full-text search across title, description, display ID, labels, and notes." },
                    "active_only": { "type": "boolean" }
                }
            }
        },
        {
            "name": "get_task",
            "description": "Fetch full details and chronological notes for a task by ULID or display ID (e.g. TUH-14).",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "repo": { "type": "string" },
                    "id": { "type": "string", "description": "Task ULID or display ID (e.g. TUH-14)." }
                }
            }
        },
        {
            "name": "create_task",
            "description": "Create a new task in a repository (defaults to inbox status).",
            "inputSchema": {
                "type": "object",
                "required": ["title"],
                "properties": {
                    "repo": { "type": "string", "description": "Repository root path or slug (auto-registers local git repos)." },
                    "title": { "type": "string" },
                    "description": { "type": "string" },
                    "status": { "type": "string", "enum": status_enum },
                    "priority": { "type": "integer", "minimum": 0, "maximum": 3 },
                    "epic_id": { "type": "string" },
                    "blocked_reason": { "type": "string" },
                    "blocked_by": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Prerequisite task display IDs or ULIDs."
                    },
                    "labels": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Repo-scoped labels to tag this task with (auto-registered in repo label catalog)."
                    }
                }
            }
        },
        {
            "name": "update_task",
            "description": "Atomically update task fields with optional compare-and-set preconditions (expected_status, expected_active_agent).",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "repo": { "type": "string" },
                    "id": { "type": "string", "description": "Task ULID or display ID." },
                    "title": { "type": "string" },
                    "description": { "type": "string" },
                    "status": { "type": "string", "enum": status_enum },
                    "priority": { "type": ["integer", "null"], "minimum": 0, "maximum": 3 },
                    "epic_id": { "type": ["string", "null"] },
                    "blocked_reason": { "type": ["string", "null"] },
                    "blocked_by": { "type": "array", "items": { "type": "string" } },
                    "labels": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Replace task labels with this list (empty array clears all labels)."
                    },
                    "active_agent": { "type": ["string", "object", "null"], "description": "Agent name (e.g. 'claude'), full object, or null to release." },
                    "expected_status": { "type": "string", "enum": status_enum, "description": "CAS guard: fail if current status differs." },
                    "expected_active_agent": { "type": ["string", "null"], "description": "CAS guard: fail if current active agent name differs." }
                }
            }
        },
        {
            "name": "add_note",
            "description": "Append an immutable note (progress update, decision request, PR/commit link) to a task or epic.",
            "inputSchema": {
                "type": "object",
                "required": ["id", "body"],
                "properties": {
                    "repo": { "type": "string" },
                    "id": { "type": "string", "description": "Task display ID, task ULID, or epic ULID." },
                    "body": { "type": "string" },
                    "actor": { "type": "string", "description": "Actor name (defaults to 'agent')." },
                    "is_agent": { "type": "boolean" }
                }
            }
        },
        {
            "name": "list_epics",
            "description": "List epics with live task completion counts.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "repo": { "type": "string" }
                }
            }
        },
        {
            "name": "get_epic",
            "description": "Fetch full details for an epic (by ULID or title) including its Markdown spec/description, chronological decision notes, and child tasks.",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "repo": { "type": "string" },
                    "id": { "type": "string", "description": "Epic ULID or title." }
                }
            }
        },
        {
            "name": "upsert_epic",
            "description": "Create a new epic (omit id) or update an existing epic (pass id). Use description to hold the living Markdown spec/plan.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "repo": { "type": "string" },
                    "id": { "type": "string" },
                    "title": { "type": "string" },
                    "description": { "type": "string" },
                    "status": { "type": "string", "enum": ["planned", "active", "paused", "completed"] },
                    "priority": { "type": ["integer", "null"], "minimum": 0, "maximum": 3 },
                    "color": { "type": ["string", "null"] }
                }
            }
        },
        {
            "name": "manage_repo",
            "description": "List registered repos, attach a local git repo path, map/unmap a private ledger remote, or force sync refs/tuhdoo/data.",
            "inputSchema": {
                "type": "object",
                "required": ["action"],
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["list", "attach", "map_ledger", "unmap_ledger", "sync"]
                    },
                    "repo": { "type": "string", "description": "Repository path or registered slug." },
                    "ledger_remote": { "type": "string", "description": "Private Git remote URL for map_ledger." }
                }
            }
        }
    ])
}

fn parse_string_or_array(v: Option<&Value>) -> Option<Vec<String>> {
    match v {
        Some(Value::String(s)) => {
            let items: Vec<String> = s
                .split(',')
                .map(str::trim)
                .filter(|x| !x.is_empty())
                .map(ToOwned::to_owned)
                .collect();
            if items.is_empty() { None } else { Some(items) }
        }
        Some(Value::Array(arr)) => {
            let items: Vec<String> = arr
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|x| !x.is_empty())
                .map(ToOwned::to_owned)
                .collect();
            if items.is_empty() { None } else { Some(items) }
        }
        _ => None,
    }
}

#[allow(dead_code)]
fn _status_check(_: TaskStatus) {}
