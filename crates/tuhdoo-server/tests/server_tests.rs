use axum::body::Body;
use axum::http::{Method, Request, StatusCode, header};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use std::path::Path;
use std::process::Command;
use tempfile::TempDir;
use tower::ServiceExt;
use tuhdoo_server::build_router;
use tuhdoo_store::{DaemonConfig, Store, StorePaths};

fn init_git_repo(dir: &Path) {
    std::fs::create_dir_all(dir).unwrap();
    let run = |args: &[&str]| {
        let out = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_AUTHOR_NAME", "tester")
            .env("GIT_AUTHOR_EMAIL", "tester@local")
            .env("GIT_COMMITTER_NAME", "tester")
            .env("GIT_COMMITTER_EMAIL", "tester@local")
            .output()
            .unwrap();
        assert!(out.status.success());
    };
    run(&["init", "-b", "main", "--quiet"]);
    std::fs::write(dir.join("README.md"), "# demo\n").unwrap();
    run(&["add", "README.md"]);
    run(&["commit", "-m", "init", "--quiet"]);
}

async fn send_json(
    app: &axum::Router,
    method: Method,
    uri: &str,
    body: Option<Value>,
    bearer: Option<&str>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(tok) = bearer {
        builder = builder.header(header::AUTHORIZATION, format!("Bearer {tok}"));
    }
    let req = if let Some(b) = body {
        builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(b.to_string()))
            .unwrap()
    } else {
        builder.body(Body::empty()).unwrap()
    };
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let val = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes)
            .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned()))
    };
    (status, val)
}

#[tokio::test]
async fn rest_api_and_embedded_spa_roundtrip() {
    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("demo-repo");
    init_git_repo(&repo_dir);

    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let app = build_router(store);

    // Health + embedded SPA index.html
    let (status, health) = send_json(&app, Method::GET, "/api/v1/health", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(health["ok"], true);
    assert_eq!(health["data_ref"], "refs/tuhdoo/data");

    let spa_resp = app
        .clone()
        .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(spa_resp.status(), StatusCode::OK);
    let spa_html = String::from_utf8(
        spa_resp
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .to_vec(),
    )
    .unwrap();
    assert!(spa_html.contains("<div id=\"root\"></div>"));

    // Attach repo via REST
    let (status, repo) = send_json(
        &app,
        Method::POST,
        "/api/v1/repos",
        Some(json!({ "path": repo_dir.to_str().unwrap() })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let repo_id = repo["id"].as_str().unwrap().to_string();

    // Create epic
    let (status, epic) = send_json(
        &app,
        Method::POST,
        "/api/v1/epics",
        Some(json!({ "repo": repo_id, "title": "Web App", "color": "#3b82f6" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let epic_id = epic["id"].as_str().unwrap().to_string();

    // Create task
    let (status, task) = send_json(
        &app,
        Method::POST,
        "/api/v1/tasks",
        Some(json!({
            "repo": repo_id,
            "title": "Build slide-over sheet",
            "status": "ready",
            "priority": 1,
            "epic_id": epic_id
        })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let display_id = task["display_id"].as_str().unwrap().to_string();
    assert_eq!(display_id, "DEM-1");

    // Patch task: clear priority explicitly via `null` while leaving epic_id omitted (unchanged)
    let (status, updated) = send_json(
        &app,
        Method::PATCH,
        &format!("/api/v1/tasks/{display_id}"),
        Some(json!({
            "repo": repo_id,
            "priority": null,
            "status": "in_progress",
            "expected_status": "ready"
        })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(updated["priority"].is_null());
    assert_eq!(updated["epic_id"].as_str(), Some(epic_id.as_str()));
    assert_eq!(updated["status"], "in_progress");

    // Stale CAS returns 409 Conflict
    let (status, _) = send_json(
        &app,
        Method::PATCH,
        &format!("/api/v1/tasks/{display_id}"),
        Some(json!({
            "repo": repo_id,
            "status": "done",
            "expected_status": "ready"
        })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);

    // Add note & verify via GET task
    let (status, _) = send_json(
        &app,
        Method::POST,
        &format!("/api/v1/tasks/{display_id}/notes"),
        Some(json!({ "repo": repo_id, "actor": "you", "body": "Ship it" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, detail) = send_json(
        &app,
        Method::GET,
        &format!("/api/v1/tasks/{display_id}?repo={repo_id}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(detail["notes"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn mcp_streamable_http_all_seven_tools_and_cas() {
    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("agent-project");
    init_git_repo(&repo_dir);

    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let app = build_router(store);

    // 1. initialize
    let (status, init) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": "2025-03-26" }
        })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(init["result"]["serverInfo"]["name"], "tuhdoo");

    // 2. notification -> 202 Accepted
    let (status, _) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);

    // 3. tools/list -> 9 tools (7 core + get_epic + manage_repo)
    let (status, listed) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(listed["result"]["tools"].as_array().unwrap().len(), 9);

    // 4. create_task auto-attaching local repo path
    let (status, created) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "create_task",
                "arguments": {
                    "repo": repo_dir.to_str().unwrap(),
                    "title": "Wire MCP client",
                    "status": "ready",
                    "priority": 0
                }
            }
        })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(created["result"]["isError"], false);
    let created_payload: Value =
        serde_json::from_str(created["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(created_payload["display_id"], "AGE-1");

    // 5. Claim via update_task with CAS
    let (_, claimed) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "update_task",
                "arguments": {
                    "repo": repo_dir.to_str().unwrap(),
                    "id": "AGE-1",
                    "status": "in_progress",
                    "active_agent": "claude",
                    "expected_status": "ready",
                    "expected_active_agent": null
                }
            }
        })),
        None,
    )
    .await;
    assert_eq!(claimed["result"]["isError"], false);

    // 6. Competing agent fails CAS cleanly with isError: true
    let (_, conflict) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "update_task",
                "arguments": {
                    "repo": repo_dir.to_str().unwrap(),
                    "id": "AGE-1",
                    "status": "in_progress",
                    "active_agent": "codex",
                    "expected_status": "ready"
                }
            }
        })),
        None,
    )
    .await;
    assert_eq!(conflict["result"]["isError"], true);

    // 7. manage_repo list & sync + upsert_epic + epic notes + get_epic + create_task with blocked_by
    let (_, repos_resp) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": { "name": "manage_repo", "arguments": { "action": "list" } }
        })),
        None,
    )
    .await;
    assert_eq!(repos_resp["result"]["isError"], false);
    let repos_json: Value =
        serde_json::from_str(repos_resp["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(repos_json["repos"].as_array().unwrap().len(), 1);

    let (_, epic_resp) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {
                "name": "upsert_epic",
                "arguments": {
                    "repo": repo_dir.to_str().unwrap(),
                    "title": "Auth Redesign",
                    "description": "# Spec\nReplace legacy sessions with JWT."
                }
            }
        })),
        None,
    )
    .await;
    assert_eq!(epic_resp["result"]["isError"], false);
    let epic_json: Value =
        serde_json::from_str(epic_resp["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    let epic_id = epic_json["id"].as_str().unwrap();

    // Attach a decision note directly to the epic and create a dependent task
    let (_, note_resp) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({
            "jsonrpc": "2.0",
            "id": 8,
            "method": "tools/call",
            "params": {
                "name": "add_note",
                "arguments": {
                    "id": epic_id,
                    "actor": "claude",
                    "body": "Decision: use short-lived access tokens with refresh rotation."
                }
            }
        })),
        None,
    )
    .await;
    assert_eq!(note_resp["result"]["isError"], false);

    let (_, dep_task_resp) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({
            "jsonrpc": "2.0",
            "id": 9,
            "method": "tools/call",
            "params": {
                "name": "create_task",
                "arguments": {
                    "repo": repo_dir.to_str().unwrap(),
                    "title": "Roll out token refresh",
                    "epic_id": epic_id,
                    "blocked_by": ["AGE-1"]
                }
            }
        })),
        None,
    )
    .await;
    assert_eq!(dep_task_resp["result"]["isError"], false);
    let dep_task_json: Value = serde_json::from_str(
        dep_task_resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(dep_task_json["blocked_by"].as_array().unwrap().len(), 1);

    // Fetch full epic spec + notes + child tasks via get_epic (by title!)
    let (_, get_epic_resp) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/call",
            "params": {
                "name": "get_epic",
                "arguments": { "repo": repo_dir.to_str().unwrap(), "id": "Auth Redesign" }
            }
        })),
        None,
    )
    .await;
    assert_eq!(get_epic_resp["result"]["isError"], false);
    let detail: Value = serde_json::from_str(
        get_epic_resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert!(detail["description"].as_str().unwrap().contains("# Spec"));
    assert_eq!(detail["notes"].as_array().unwrap().len(), 1);
    assert_eq!(detail["tasks"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn bearer_auth_enforced_only_when_configured() {
    let tmp = TempDir::new().unwrap();
    let paths = StorePaths::in_dir(&tmp.path().join("state"));
    let cfg = DaemonConfig {
        auth_token: Some("top-secret-token".into()),
        ..Default::default()
    };
    cfg.save(&paths.config_path).unwrap();

    let store = Store::open_offline(paths).unwrap();
    let app = build_router(store);

    // Health stays open
    let (status, _) = send_json(&app, Method::GET, "/api/v1/health", None, None).await;
    assert_eq!(status, StatusCode::OK);

    // Unauthenticated API rejected
    let (status, _) = send_json(&app, Method::GET, "/api/v1/repos", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Valid bearer token accepted
    let (status, _) = send_json(
        &app,
        Method::GET,
        "/api/v1/repos",
        None,
        Some("top-secret-token"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn runtime_auth_token_override_and_remote_attach_in_hosted_mode() {
    let tmp = TempDir::new().unwrap();
    let origin = tmp.path().join("hosted-api-origin.git");
    std::fs::create_dir_all(&origin).unwrap();
    assert!(
        Command::new("git")
            .arg("-C")
            .arg(&origin)
            .args(["init", "--bare", "--quiet"])
            .status()
            .unwrap()
            .success()
    );

    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    store.set_runtime_auth_token(Some("hosted-secret".into()));
    let app = build_router(store);

    // Unauthenticated API & MCP are rejected
    let (status, _) = send_json(&app, Method::GET, "/api/v1/repos", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Authenticated remote-URL attach works over REST
    let remote_url = format!("file://{}", origin.display());
    let (status, repo) = send_json(
        &app,
        Method::POST,
        "/api/v1/repos",
        Some(json!({ "path": remote_url })),
        Some("hosted-secret"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(repo["ledger_remote"], remote_url);
}

#[tokio::test]
async fn rest_and_mcp_labels_crud_and_filtering() {
    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("label-api-repo");
    init_git_repo(&repo_dir);

    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let app = build_router(store);

    // Attach repo via REST
    let (status, repo) = send_json(
        &app,
        Method::POST,
        "/api/v1/repos",
        Some(json!({ "path": repo_dir.to_str().unwrap() })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let repo_id = repo["id"].as_str().unwrap().to_string();

    // Upsert a label with custom color via REST
    let (status, lbl) = send_json(
        &app,
        Method::POST,
        "/api/v1/labels",
        Some(json!({ "repo": repo_id, "name": "human", "color": "#f59e0b" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(lbl["name"], "human");
    assert_eq!(lbl["color"], "#f59e0b");

    // Create two tasks over MCP: one tagged `human`, one tagged `ops`
    let (_, r1) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "create_task",
                "arguments": {
                    "repo": repo_id,
                    "title": "Human decision",
                    "status": "ready",
                    "labels": ["human", "pricing"]
                }
            }
        })),
        None,
    )
    .await;
    assert_eq!(r1["result"]["isError"], false);

    let (_, r2) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {
                "name": "create_task",
                "arguments": {
                    "repo": repo_id,
                    "title": "Agent task",
                    "status": "ready",
                    "labels": ["ops"]
                }
            }
        })),
        None,
    )
    .await;
    assert_eq!(r2["result"]["isError"], false);

    // MCP list_tasks with exclude_label: "human" returns only Agent task
    let (_, filtered) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "list_tasks",
                "arguments": {
                    "repo": repo_id,
                    "status": "ready",
                    "exclude_label": "human"
                }
            }
        })),
        None,
    )
    .await;
    assert_eq!(filtered["result"]["isError"], false);
    let payload: Value =
        serde_json::from_str(filtered["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    let tasks = payload["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0]["title"], "Agent task");

    // REST GET /api/v1/tasks?label=human returns only Human decision
    let (status, rest_tasks) = send_json(
        &app,
        Method::GET,
        &format!("/api/v1/tasks?repo={repo_id}&label=human"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(rest_tasks.as_array().unwrap().len(), 1);
    assert_eq!(rest_tasks[0]["title"], "Human decision");

    // REST GET /api/v1/labels lists all 3 labels with counts
    let (status, labels) = send_json(
        &app,
        Method::GET,
        &format!("/api/v1/labels?repo={repo_id}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(labels.as_array().unwrap().len(), 3);

    // REST DELETE /api/v1/labels/pricing removes label
    let (status, _) = send_json(
        &app,
        Method::DELETE,
        &format!("/api/v1/labels/pricing?repo={repo_id}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, labels_after) = send_json(
        &app,
        Method::GET,
        &format!("/api/v1/labels?repo={repo_id}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(labels_after.as_array().unwrap().len(), 2);

    // MCP manage_repo list includes repo's label catalog
    let (_, repos_list) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": { "name": "manage_repo", "arguments": { "action": "list" } }
        })),
        None,
    )
    .await;
    assert_eq!(repos_list["result"]["isError"], false);
    let repos_payload: Value =
        serde_json::from_str(repos_list["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(
        repos_payload["repos"][0]["labels"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    // MCP update_task with labels: null preserves existing labels
    let (_, null_upd) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "update_task",
                "arguments": {
                    "repo": repo_id,
                    "id": tasks[0]["display_id"].as_str().unwrap(),
                    "labels": null
                }
            }
        })),
        None,
    )
    .await;
    assert_eq!(null_upd["result"]["isError"], false);
    let null_payload: Value =
        serde_json::from_str(null_upd["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(null_payload["labels"], json!(["ops"]));

    // MCP update_task with invalid labels type returns isError: true
    let (_, bad_upd) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {
                "name": "update_task",
                "arguments": {
                    "repo": repo_id,
                    "id": tasks[0]["display_id"].as_str().unwrap(),
                    "labels": 123
                }
            }
        })),
        None,
    )
    .await;
    assert_eq!(bad_upd["result"]["isError"], true);

    // MCP update_task with labels: [] clears labels
    let (_, clear_upd) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {
                "name": "update_task",
                "arguments": {
                    "repo": repo_id,
                    "id": tasks[0]["display_id"].as_str().unwrap(),
                    "labels": []
                }
            }
        })),
        None,
    )
    .await;
    assert_eq!(clear_upd["result"]["isError"], false);
    let clear_payload: Value =
        serde_json::from_str(clear_upd["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(clear_payload["labels"], json!([]));
}
