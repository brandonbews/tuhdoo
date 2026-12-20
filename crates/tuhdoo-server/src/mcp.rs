//! Streamable HTTP MCP endpoint (`/mcp`) exposing the 9-tool agent surface.

use crate::api::parse_task_status_strict;
use crate::run_blocking;
use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};
use tuhdoo_core::{ActiveAgent, EpicStatus, Priority, system_now_ms};
use tuhdoo_store::{
    CreateTaskInput, Store, StoreError, TaskFilter, UpdateTaskInput, UpsertEpicInput,
};

const SUPPORTED_PROTOCOL: &str = "2025-03-26";
const SERVER_INSTRUCTIONS: &str = "\
tuhdoo is a local-first task tracker backed by a hidden Git ref (refs/tuhdoo/data) — no UI or floating repo markdown files required. \
Pass `repo` (a registered slug, local repository path, or worktree path): read tools (`list_tasks`, `get_task`, `list_epics`, `get_epic`) only query already-registered repos without mutating config or fetching, local write tools auto-attach unregistered local git repos on first write, and remote Git URLs must be attached explicitly via `manage_repo(action=\"attach\")`. \
Use `manage_repo` to list repos (including each repo's label catalog), attach local paths or remote URLs explicitly, map/unmap a private ledger remote, or sync. \
Use Epics (`upsert_epic`, `get_epic`, `add_note`) to store living Markdown project specs and decision logs, and Tasks (`list_tasks` with optional `label`/`exclude_label`, `create_task` with optional `blocked_by` and `labels`, `update_task` with atomic CAS `expected_status`, `add_note`) to coordinate execution.";

#[derive(Debug, Clone, Copy)]
enum McpTool {
    ListTasks,
    GetTask,
    CreateTask,
    UpdateTask,
    AddNote,
    ListEpics,
    GetEpic,
    UpsertEpic,
    ManageRepo,
}

impl McpTool {
    fn from_name(name: &str) -> Option<Self> {
        match name {
            "list_tasks" => Some(Self::ListTasks),
            "get_task" => Some(Self::GetTask),
            "create_task" => Some(Self::CreateTask),
            "update_task" => Some(Self::UpdateTask),
            "add_note" => Some(Self::AddNote),
            "list_epics" => Some(Self::ListEpics),
            "get_epic" => Some(Self::GetEpic),
            "upsert_epic" => Some(Self::UpsertEpic),
            "manage_repo" => Some(Self::ManageRepo),
            _ => None,
        }
    }
}

pub async fn handle_mcp_post(
    State(store): State<Store>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let default_repo = headers
        .get("x-tuhdoo-repo")
        .and_then(|v| v.to_str().ok())
        .and_then(|raw| String::from_utf8(crate::percent_decode_bytes(raw)).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let parsed: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::OK,
                Json(err_rpc(Value::Null, -32700, "Parse error".into())),
            )
                .into_response();
        }
    };

    match parsed {
        Value::Array(items) => {
            if items.is_empty() {
                return (
                    StatusCode::OK,
                    Json(err_rpc(
                        Value::Null,
                        -32600,
                        "Invalid Request: empty batch".into(),
                    )),
                )
                    .into_response();
            }
            let mut responses = Vec::with_capacity(items.len());
            for item in items {
                if let Some(resp) = handle_single_rpc(&store, item, default_repo.as_deref()).await {
                    responses.push(resp);
                }
            }
            if responses.is_empty() {
                StatusCode::ACCEPTED.into_response()
            } else {
                (StatusCode::OK, Json(Value::Array(responses))).into_response()
            }
        }
        other => match handle_single_rpc(&store, other, default_repo.as_deref()).await {
            Some(resp) => (StatusCode::OK, Json(resp)).into_response(),
            None => StatusCode::ACCEPTED.into_response(),
        },
    }
}

async fn handle_single_rpc(store: &Store, raw: Value, default_repo: Option<&str>) -> Option<Value> {
    let Value::Object(mut obj) = raw else {
        return Some(err_rpc(
            Value::Null,
            -32600,
            "Invalid Request: expected JSON object".into(),
        ));
    };

    let id = match obj.remove("id") {
        None => None,
        Some(v @ (Value::String(_) | Value::Number(_))) => Some(v),
        Some(Value::Null) => {
            return Some(err_rpc(
                Value::Null,
                -32600,
                "Invalid Request: `id` must not be null".into(),
            ));
        }
        Some(_) => {
            return Some(err_rpc(
                Value::Null,
                -32600,
                "Invalid Request: `id` must be a string or number".into(),
            ));
        }
    };

    let err_id = id.clone().unwrap_or(Value::Null);

    let jsonrpc_ok = obj
        .get("jsonrpc")
        .and_then(Value::as_str)
        .is_some_and(|v| v == "2.0");
    if !jsonrpc_ok {
        return Some(err_rpc(
            err_id,
            -32600,
            "Invalid Request: `jsonrpc` must be \"2.0\"".into(),
        ));
    }

    let Some(method) = obj.remove("method").and_then(|v| match v {
        Value::String(s) => Some(s),
        _ => None,
    }) else {
        return Some(err_rpc(
            err_id,
            -32600,
            "Invalid Request: `method` must be a string".into(),
        ));
    };

    let params = match obj.remove("params") {
        None => json!({}),
        Some(v @ (Value::Object(_) | Value::Array(_))) => v,
        Some(_) => {
            return Some(err_rpc(
                err_id,
                -32600,
                "Invalid Request: `params` must be an object or array".into(),
            ));
        }
    };

    // Valid JSON-RPC notifications have no `id` and expect no response payload.
    let id = id?;

    let response = match method.as_str() {
        "initialize" => {
            let client_ver = params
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
            let Some(params_obj) = params.as_object() else {
                return Some(err_rpc(
                    id,
                    -32602,
                    "Invalid params: `params` must be an object".into(),
                ));
            };
            let Some(name) = params_obj
                .get("name")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            else {
                return Some(err_rpc(
                    id,
                    -32602,
                    "Invalid params: missing tool `name`".into(),
                ));
            };
            let Some(tool) = McpTool::from_name(name) else {
                return Some(err_rpc(id, -32602, format!("unknown tool: {name}")));
            };
            let args = match params_obj.get("arguments") {
                None | Some(Value::Null) => json!({}),
                Some(v @ Value::Object(_)) => v.clone(),
                Some(_) => {
                    return Some(err_rpc(
                        id,
                        -32602,
                        "Invalid params: `arguments` must be an object".into(),
                    ));
                }
            };

            match dispatch_tool(store, tool, args, default_repo).await {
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

    Some(response)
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

fn parse_priority_value(value: &Value) -> Result<Priority, StoreError> {
    let v = value
        .as_u64()
        .ok_or_else(|| StoreError::InvalidInput("priority must be an integer 0..=3".into()))?;
    let byte =
        u8::try_from(v).map_err(|_| StoreError::InvalidInput(format!("invalid priority: {v}")))?;
    Priority::from_u8(byte)
        .ok_or_else(|| StoreError::InvalidInput(format!("invalid priority: {v}")))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum McpRepoAccess {
    ReadOnly,
    LocalWrite,
    Admin,
}

impl McpRepoAccess {
    fn resolve(self, store: &Store, raw: &str) -> Result<String, StoreError> {
        match self {
            Self::ReadOnly => store.find_repo_id(raw),
            Self::LocalWrite => store.resolve_local_repo_id(raw),
            Self::Admin => store.resolve_repo_id(raw),
        }
    }
}

fn resolve_optional_mcp_repo(
    store: &Store,
    args: &Value,
    header_repo: Option<&str>,
    allow_all: bool,
    access: McpRepoAccess,
) -> Result<Option<String>, StoreError> {
    if let Some(r) = args
        .get("repo")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if allow_all && r.eq_ignore_ascii_case("all") {
            return Ok(None);
        }
        return access.resolve(store, r).map(Some);
    }
    if let Some(r) = header_repo {
        return Ok(access.resolve(store, r).ok());
    }
    Ok(None)
}

fn resolve_mcp_repo(
    store: &Store,
    args: &Value,
    header_repo: Option<&str>,
    access: McpRepoAccess,
) -> Result<String, StoreError> {
    if let Some(r) = args
        .get("repo")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return access.resolve(store, r);
    }
    if let Some(r) = header_repo
        && let Ok(id) = access.resolve(store, r)
    {
        return Ok(id);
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
    tool: McpTool,
    args: Value,
    header_repo: Option<&str>,
) -> Result<Value, StoreError> {
    if matches!(tool, McpTool::ManageRepo)
        && args.get("action").and_then(Value::as_str) == Some("sync")
    {
        let store_resolve = store.clone();
        let header_owned = header_repo.map(ToOwned::to_owned);
        let repo = run_blocking(move || {
            resolve_mcp_repo(
                &store_resolve,
                &args,
                header_owned.as_deref(),
                McpRepoAccess::Admin,
            )
        })
        .await?;
        let outcome = store.sync_repo(&repo).await?;
        return Ok(json!({
            "ok": true,
            "repo_id": repo,
            "outcome": format!("{outcome:?}").to_lowercase(),
        }));
    }

    let store_owned = store.clone();
    let header_owned = header_repo.map(ToOwned::to_owned);
    run_blocking(move || dispatch_tool_sync(&store_owned, tool, args, header_owned.as_deref()))
        .await
}

fn dispatch_tool_sync(
    store: &Store,
    tool: McpTool,
    args: Value,
    header_repo: Option<&str>,
) -> Result<Value, StoreError> {
    match tool {
        McpTool::ListTasks => {
            let repo_id = resolve_optional_mcp_repo(
                store,
                &args,
                header_repo,
                true,
                McpRepoAccess::ReadOnly,
            )?;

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

            let priority = match args.get("priority") {
                None | Some(Value::Null) => None,
                Some(v) => Some(parse_priority_value(v)?),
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

        McpTool::GetTask => {
            let id = args
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| StoreError::InvalidInput("`id` is required".into()))?;
            let repo_id = resolve_optional_mcp_repo(
                store,
                &args,
                header_repo,
                false,
                McpRepoAccess::ReadOnly,
            )?;
            let detail = store
                .get_task(repo_id.as_deref(), id)?
                .ok_or_else(|| StoreError::TaskNotFound(id.to_string()))?;
            Ok(serde_json::to_value(detail)?)
        }

        McpTool::CreateTask => {
            let repo_id = resolve_mcp_repo(store, &args, header_repo, McpRepoAccess::LocalWrite)?;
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
            let priority = match args.get("priority") {
                None | Some(Value::Null) => None,
                Some(v) => Some(parse_priority_value(v)?),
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

        McpTool::UpdateTask => {
            let id = args
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| StoreError::InvalidInput("`id` is required".into()))?;
            let repo_opt = resolve_optional_mcp_repo(
                store,
                &args,
                header_repo,
                false,
                McpRepoAccess::LocalWrite,
            )?;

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
                Some(v) => Some(Some(parse_priority_value(v)?)),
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

        McpTool::AddNote => {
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
            let repo_opt = resolve_optional_mcp_repo(
                store,
                &args,
                header_repo,
                false,
                McpRepoAccess::LocalWrite,
            )?;
            let note = store.add_note(repo_opt.as_deref(), id, actor, is_agent, body)?;
            Ok(serde_json::to_value(note)?)
        }

        McpTool::ListEpics => {
            let repo_id = resolve_optional_mcp_repo(
                store,
                &args,
                header_repo,
                true,
                McpRepoAccess::ReadOnly,
            )?;
            let epics = store.list_epics(repo_id.as_deref())?;
            Ok(json!({ "epics": epics }))
        }

        McpTool::GetEpic => {
            let id = args
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| StoreError::InvalidInput("`id` is required".into()))?;
            let repo_id = resolve_optional_mcp_repo(
                store,
                &args,
                header_repo,
                false,
                McpRepoAccess::ReadOnly,
            )?;
            let detail = store
                .get_epic(repo_id.as_deref(), id)?
                .ok_or_else(|| StoreError::EpicNotFound(id.to_string()))?;
            Ok(serde_json::to_value(detail)?)
        }

        McpTool::ManageRepo => {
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
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .or(header_repo)
                        .ok_or_else(|| {
                            StoreError::InvalidInput("`repo` path is required for attach".into())
                        })?;
                    let view = store.ensure_repo_by_path_or_remote(raw)?;
                    Ok(serde_json::to_value(view)?)
                }
                "map_ledger" => {
                    let repo = resolve_mcp_repo(store, &args, header_repo, McpRepoAccess::Admin)?;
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
                    let repo = resolve_mcp_repo(store, &args, header_repo, McpRepoAccess::Admin)?;
                    let view = store.set_ledger_mapping(&repo, None)?;
                    Ok(serde_json::to_value(view)?)
                }
                other => Err(StoreError::InvalidInput(format!(
                    "unknown manage_repo action: {other} (expected list, attach, map_ledger, unmap_ledger, or sync)"
                ))),
            }
        }

        McpTool::UpsertEpic => {
            let repo_id = resolve_mcp_repo(store, &args, header_repo, McpRepoAccess::LocalWrite)?;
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
                Some(v) => Some(Some(parse_priority_value(v)?)),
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
    let read_only = json!({
        "readOnlyHint": true,
        "destructiveHint": false,
        "idempotentHint": true,
        "openWorldHint": false
    });
    let local_write = json!({
        "readOnlyHint": false,
        "destructiveHint": false,
        "idempotentHint": false,
        "openWorldHint": false
    });
    let repo_admin = json!({
        "readOnlyHint": false,
        "destructiveHint": true,
        "idempotentHint": false,
        "openWorldHint": true
    });
    json!([
        {
            "name": "list_tasks",
            "description": "List tasks filtered by repo, status, epic, priority, labels, full-text query, or active agents.",
            "annotations": read_only,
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
                    "epic_id": { "type": "string", "description": "Filter by epic ULID or epic display ID (e.g. TUH-E1)." },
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
                    "query": { "type": "string", "description": "Full-text search across title, description, display ID, epic display ID, labels, and notes." },
                    "active_only": { "type": "boolean" }
                }
            }
        },
        {
            "name": "get_task",
            "description": "Fetch full details and chronological notes for a task by ULID or display ID (e.g. TUH-14).",
            "annotations": read_only,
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
            "annotations": local_write,
            "inputSchema": {
                "type": "object",
                "required": ["title"],
                "properties": {
                    "repo": { "type": "string", "description": "Repository root path or slug (auto-registers local git repos)." },
                    "title": { "type": "string" },
                    "description": { "type": "string" },
                    "status": { "type": "string", "enum": status_enum },
                    "priority": { "type": "integer", "minimum": 0, "maximum": 3 },
                    "epic_id": { "type": "string", "description": "Epic ULID or epic display ID (e.g. TUH-E1)." },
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
            "annotations": local_write,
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
                    "epic_id": { "type": ["string", "null"], "description": "Epic ULID, epic display ID (e.g. TUH-E1), or null to clear." },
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
            "annotations": local_write,
            "inputSchema": {
                "type": "object",
                "required": ["id", "body"],
                "properties": {
                    "repo": { "type": "string" },
                    "id": { "type": "string", "description": "Task display ID (e.g. TUH-14), task ULID, epic display ID (e.g. TUH-E1), or epic ULID." },
                    "body": { "type": "string" },
                    "actor": { "type": "string", "description": "Actor name (defaults to 'agent')." },
                    "is_agent": { "type": "boolean" }
                }
            }
        },
        {
            "name": "list_epics",
            "description": "List epics with live task completion counts.",
            "annotations": read_only,
            "inputSchema": {
                "type": "object",
                "properties": {
                    "repo": { "type": "string" }
                }
            }
        },
        {
            "name": "get_epic",
            "description": "Fetch full details for an epic (by ULID, display ID like TUH-E1, or title) including its Markdown spec/description, chronological decision notes, and child tasks.",
            "annotations": read_only,
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "repo": { "type": "string" },
                    "id": { "type": "string", "description": "Epic ULID, epic display ID (e.g. TUH-E1), or title." }
                }
            }
        },
        {
            "name": "upsert_epic",
            "description": "Create a new epic (omit id) or update an existing epic (pass ULID or epic display ID like TUH-E1). Use description to hold the living Markdown spec/plan.",
            "annotations": local_write,
            "inputSchema": {
                "type": "object",
                "properties": {
                    "repo": { "type": "string" },
                    "id": { "type": "string", "description": "Existing epic ULID or epic display ID (e.g. TUH-E1) when updating." },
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
            "description": "List registered repos, attach a local git repo path or remote URL, map/unmap a private ledger remote, or force sync refs/tuhdoo/data.",
            "annotations": repo_admin,
            "inputSchema": {
                "type": "object",
                "required": ["action"],
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["list", "attach", "map_ledger", "unmap_ledger", "sync"]
                    },
                    "repo": { "type": "string", "description": "Repository path, remote URL, or registered slug." },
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
