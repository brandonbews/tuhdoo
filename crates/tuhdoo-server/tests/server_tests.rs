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

fn git_cmd() -> Command {
    let null_dev = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let mut cmd = Command::new("git");
    cmd.args(["-c", "init.defaultBranch=main"])
        .env("GIT_CONFIG_GLOBAL", null_dev)
        .env("GIT_CONFIG_SYSTEM", null_dev)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env_remove("GIT_CONFIG")
        .env_remove("GIT_CONFIG_PARAMETERS")
        .env_remove("GIT_CONFIG_COUNT")
        .env("GIT_AUTHOR_NAME", "tester")
        .env("GIT_AUTHOR_EMAIL", "tester@local")
        .env("GIT_COMMITTER_NAME", "tester")
        .env("GIT_COMMITTER_EMAIL", "tester@local");
    cmd
}

fn run_git(dir: &Path, args: &[&str]) {
    let out = git_cmd().arg("-C").arg(dir).args(args).output().unwrap();
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
}

fn init_git_repo(dir: &Path) {
    std::fs::create_dir_all(dir).unwrap();
    run_git(dir, &["init", "-b", "main", "--quiet"]);
    std::fs::write(dir.join("README.md"), "# demo\n").unwrap();
    run_git(dir, &["add", "README.md"]);
    run_git(dir, &["commit", "-m", "init", "--quiet"]);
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
    run_git(&origin, &["init", "--bare", "--quiet"]);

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

async fn send_mcp_with_header(
    app: &axum::Router,
    body: Value,
    header_repo: Option<&str>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method(Method::POST)
        .uri("/mcp")
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(repo) = header_repo {
        builder = builder.header("x-tuhdoo-repo", repo);
    }
    let req = builder.body(Body::from(body.to_string())).unwrap();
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

fn percent_encode_path(path: &str) -> String {
    let mut out = String::new();
    for b in path.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

#[tokio::test]
async fn cors_removed_and_host_origin_allowlist_enforced_when_unauthenticated() {
    let tmp = TempDir::new().unwrap();
    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let app = build_router(store.clone());

    // No wildcard CORS headers on normal requests
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v1/health")
                .header(header::HOST, "127.0.0.1:7420")
                .header(header::ORIGIN, "http://127.0.0.1:7420")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert!(
        resp.headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .is_none()
    );

    // Allowed hosts: localhost, 127.0.0.1, [::1], and *.ts.net (case-insensitive, optional port)
    for host in [
        "localhost",
        "LOCALHOST:7420",
        "127.0.0.1",
        "127.0.0.1:7420",
        "[::1]",
        "[::1]:7420",
        "my-mac.tail1234.ts.net",
        "MY-MAC.Tail1234.TS.NET:7420",
    ] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/v1/health")
                    .header(header::HOST, host)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::OK,
            "expected host {host} allowed"
        );
    }

    // Disallowed hosts rejected with 403 Forbidden
    for bad_host in [
        "evil.com",
        "evil.com:7420",
        "localhost.evil.com",
        "ts.net",
        ".ts.net",
        "evil.ts.net.attacker.com",
        "foo..ts.net",
        "127.0.0.1:0",
        "127.0.0.1:99999",
        "127.0.0.1:",
        "",
    ] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/v1/health")
                    .header(header::HOST, bad_host)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::FORBIDDEN,
            "expected host {bad_host:?} rejected"
        );
    }

    // Multiple Host headers rejected with 403
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v1/health")
                .header(header::HOST, "127.0.0.1:7420")
                .header(header::HOST, "evil.com")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);

    // Cross-origin browser requests rejected with 403 when unauthenticated,
    // including mismatched local hosts/ports and foreign *.ts.net origins
    for (host, origin) in [
        ("127.0.0.1:7420", "https://evil.com"),
        ("127.0.0.1:7420", "https://attacker.tail9999.ts.net"),
        ("victim.tail1234.ts.net", "https://attacker.tail9999.ts.net"),
        ("127.0.0.1:7420", "http://localhost:9999"),
        ("127.0.0.1:7420", "http://127.0.0.1:9999"),
    ] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/mcp")
                    .header(header::HOST, host)
                    .header(header::ORIGIN, origin)
                    .body(Body::from(r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::FORBIDDEN,
            "expected Host={host} Origin={origin} rejected"
        );
    }

    // Matching Tailscale/local Origins allowed (including default port normalization)
    for (host, origin) in [
        (
            "my-mac.tail1234.ts.net:7420",
            "https://my-mac.tail1234.ts.net:7420",
        ),
        ("my-mac.tail1234.ts.net", "https://my-mac.tail1234.ts.net"),
        (
            "my-mac.tail1234.ts.net:443",
            "https://my-mac.tail1234.ts.net",
        ),
        ("LOCALHOST:80", "http://localhost"),
    ] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/v1/health")
                    .header(header::HOST, host)
                    .header(header::ORIGIN, origin)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::OK,
            "expected Host={host} Origin={origin} allowed"
        );
    }

    // When auth token is configured, hosted domains are permitted (guarded by bearer auth)
    store.set_runtime_auth_token(Some("hosted-token".into()));
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v1/health")
                .header(header::HOST, "tuhdoo.example.com")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert!(
        resp.headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .is_none()
    );
}

#[tokio::test]
async fn spa_fallback_rejects_api_mcp_non_get_and_traversal_paths() {
    let tmp = TempDir::new().unwrap();
    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let app = build_router(store.clone());

    // Unknown /api, /api/*, /mcp/* return JSON 404 (not 200 HTML)
    for (method, path) in [
        (Method::GET, "/api"),
        (Method::GET, "/api/v1/does-not-exist"),
        (Method::POST, "/api/v1/does-not-exist"),
        (Method::GET, "/mcp/unknown"),
        (Method::POST, "/mcp/unknown"),
    ] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method.clone())
                    .uri(path)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND, "{method} {path}");
        let ct = resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(ct.starts_with("application/json"), "{method} {path}: {ct}");
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(body.get("error").is_some());
    }

    // Non-GET/HEAD on SPA paths returns 405 Method Not Allowed
    for (method, path) in [
        (Method::POST, "/"),
        (Method::DELETE, "/inbox"),
        (Method::PUT, "/epics"),
    ] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method.clone())
                    .uri(path)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::METHOD_NOT_ALLOWED,
            "{method} {path}"
        );
    }

    // HEAD / returns 200 with empty body and Content-Length
    let head_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::HEAD)
                .uri("/")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(head_resp.status(), StatusCode::OK);
    assert!(head_resp.headers().get(header::CONTENT_LENGTH).is_some());
    let head_bytes = head_resp.into_body().collect().await.unwrap().to_bytes();
    assert!(head_bytes.is_empty());

    // Paths containing `..` or `\` (raw or percent-encoded) are rejected
    for bad_path in ["/../secret", "/foo/../bar", "/%2e%2e/secret", "/foo%5cbar"] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(bad_path)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "{bad_path}");
    }

    // Unknown /api/* and /mcp/* still require auth when configured (do not bypass auth)
    store.set_runtime_auth_token(Some("secret".into()));
    for unknown_path in ["/api/v1/does-not-exist", "/mcp/unknown"] {
        let (status, _) = send_json(&app, Method::GET, unknown_path, None, None).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{unknown_path}");
        let (status, _) = send_json(&app, Method::GET, unknown_path, None, Some("secret")).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{unknown_path}");
    }
}

#[tokio::test]
async fn query_token_restricted_to_get_events_with_percent_decoding() {
    let tmp = TempDir::new().unwrap();
    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let token = "sec+ret/1=2&x";
    store.set_runtime_auth_token(Some(token.into()));
    let app = build_router(store);

    let encoded = "sec%2Bret%2F1%3D2%26x";

    // ?token= rejected on REST endpoints and /mcp
    let (status, _) = send_json(
        &app,
        Method::GET,
        &format!("/api/v1/repos?token={encoded}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, _) = send_json(
        &app,
        Method::POST,
        &format!("/mcp?token={encoded}"),
        Some(json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // ?token= rejected on non-GET /api/v1/events
    let (status, _) = send_json(
        &app,
        Method::POST,
        &format!("/api/v1/events?token={encoded}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Wrong ?token= rejected on GET /api/v1/events
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v1/events?token=wrong-token-0")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    // Valid percent-decoded ?token= accepted on GET /api/v1/events
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v1/events?token={encoded}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let ct = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(ct.starts_with("text/event-stream"), "got {ct}");

    // Authorization: Bearer still works on /api/v1/repos and /mcp
    let (status, _) = send_json(&app, Method::GET, "/api/v1/repos", None, Some(token)).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn mcp_repo_all_overrides_header_and_header_is_soft_percent_decoded_default() {
    let tmp = TempDir::new().unwrap();
    let repo_a = tmp.path().join("café repo");
    let repo_b = tmp.path().join("beta-repo");
    let not_a_repo = tmp.path().join("plain-folder");
    init_git_repo(&repo_a);
    init_git_repo(&repo_b);
    std::fs::create_dir_all(&not_a_repo).unwrap();

    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let app = build_router(store);

    // Percent-encoded non-ASCII X-Tuhdoo-Repo auto-attaches repo_a
    let encoded_a = percent_encode_path(repo_a.to_str().unwrap());
    let (status, t_a) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "create_task",
                "arguments": { "title": "Task in café" }
            }
        }),
        Some(&encoded_a),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(t_a["result"]["isError"], false);
    let t_a_payload: Value =
        serde_json::from_str(t_a["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    let task_a_id = t_a_payload["display_id"].as_str().unwrap().to_string();

    let (_, e_a) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {
                "name": "upsert_epic",
                "arguments": { "title": "Epic A" }
            }
        }),
        Some(&encoded_a),
    )
    .await;
    assert_eq!(e_a["result"]["isError"], false);

    // With only 1 repo registered, a non-git X-Tuhdoo-Repo is ignored as soft default
    let not_git_str = not_a_repo.to_str().unwrap();
    let (_, soft_create) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "create_task",
                "arguments": { "title": "Soft fallback task" }
            }
        }),
        Some(not_git_str),
    )
    .await;
    assert_eq!(soft_create["result"]["isError"], false);

    let (_, soft_get) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "get_task",
                "arguments": { "id": task_a_id }
            }
        }),
        Some(not_git_str),
    )
    .await;
    assert_eq!(soft_get["result"]["isError"], false);

    let (_, soft_update) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "update_task",
                "arguments": { "id": task_a_id, "status": "ready" }
            }
        }),
        Some(not_git_str),
    )
    .await;
    assert_eq!(soft_update["result"]["isError"], false);

    let (_, soft_note) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {
                "name": "add_note",
                "arguments": { "id": task_a_id, "body": "works with non-git cwd" }
            }
        }),
        Some(not_git_str),
    )
    .await;
    assert_eq!(soft_note["result"]["isError"], false);

    // Explicit invalid `repo` argument STILL fails
    let (_, explicit_bad) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {
                "name": "list_tasks",
                "arguments": { "repo": not_git_str }
            }
        }),
        None,
    )
    .await;
    assert_eq!(explicit_bad["result"]["isError"], true);

    // Create task and epic in repo_b
    let (_, t_b) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 8,
            "method": "tools/call",
            "params": {
                "name": "create_task",
                "arguments": { "repo": repo_b.to_str().unwrap(), "title": "Task in beta" }
            }
        }),
        None,
    )
    .await;
    assert_eq!(t_b["result"]["isError"], false);

    let (_, e_b) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 9,
            "method": "tools/call",
            "params": {
                "name": "upsert_epic",
                "arguments": { "repo": repo_b.to_str().unwrap(), "title": "Epic B" }
            }
        }),
        None,
    )
    .await;
    assert_eq!(e_b["result"]["isError"], false);

    // Without explicit repo, X-Tuhdoo-Repo scopes to repo_a (2 tasks, 1 epic)
    let (_, scoped_tasks) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/call",
            "params": { "name": "list_tasks", "arguments": {} }
        }),
        Some(&encoded_a),
    )
    .await;
    let scoped_tasks_json: Value = serde_json::from_str(
        scoped_tasks["result"]["content"][0]["text"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(scoped_tasks_json["tasks"].as_array().unwrap().len(), 2);

    // With explicit "repo": "ALL" (case-insensitive), ignores X-Tuhdoo-Repo and returns all 3 tasks
    let (_, all_tasks) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 11,
            "method": "tools/call",
            "params": { "name": "list_tasks", "arguments": { "repo": "ALL" } }
        }),
        Some(&encoded_a),
    )
    .await;
    let all_tasks_json: Value =
        serde_json::from_str(all_tasks["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(all_tasks_json["tasks"].as_array().unwrap().len(), 3);

    // Same for list_epics: "repo": "all" returns both epics despite X-Tuhdoo-Repo
    let (_, all_epics) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 12,
            "method": "tools/call",
            "params": { "name": "list_epics", "arguments": { "repo": "all" } }
        }),
        Some(&encoded_a),
    )
    .await;
    let all_epics_json: Value =
        serde_json::from_str(all_epics["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(all_epics_json["epics"].as_array().unwrap().len(), 2);

    // Soft non-git header on list_tasks/list_epics returns cross-repo results
    let (_, soft_list) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 13,
            "method": "tools/call",
            "params": { "name": "list_tasks", "arguments": {} }
        }),
        Some(not_git_str),
    )
    .await;
    assert_eq!(soft_list["result"]["isError"], false);
    let soft_list_json: Value =
        serde_json::from_str(soft_list["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(soft_list_json["tasks"].as_array().unwrap().len(), 3);
}

#[tokio::test]
async fn mcp_priority_rejects_overflow_negative_and_non_integer_across_all_tools() {
    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("prio-repo");
    init_git_repo(&repo_dir);

    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let app = build_router(store);
    let repo = repo_dir.to_str().unwrap();

    // Seed a valid task and epic
    let (_, created) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "create_task",
                "arguments": { "repo": repo, "title": "Seed task", "priority": 2 }
            }
        }),
        None,
    )
    .await;
    assert_eq!(created["result"]["isError"], false);
    let created_payload: Value =
        serde_json::from_str(created["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    let task_id = created_payload["display_id"].as_str().unwrap().to_string();

    for bad_priority in [
        json!(256),
        json!(-1),
        json!(4),
        json!("1"),
        json!(1.5),
        json!(true),
    ] {
        for (tool, args) in [
            (
                "list_tasks",
                json!({ "repo": repo, "priority": bad_priority }),
            ),
            (
                "create_task",
                json!({ "repo": repo, "title": "Bad", "priority": bad_priority }),
            ),
            (
                "update_task",
                json!({ "repo": repo, "id": task_id, "priority": bad_priority }),
            ),
            (
                "upsert_epic",
                json!({ "repo": repo, "title": "Bad epic", "priority": bad_priority }),
            ),
        ] {
            let (status, resp) = send_mcp_with_header(
                &app,
                json!({
                    "jsonrpc": "2.0",
                    "id": 99,
                    "method": "tools/call",
                    "params": { "name": tool, "arguments": args }
                }),
                None,
            )
            .await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(
                resp["result"]["isError"], true,
                "expected {tool} to reject priority={bad_priority}, got {resp}"
            );
        }
    }
}

#[tokio::test]
async fn mcp_jsonrpc_compliance_errors_and_batches() {
    let tmp = TempDir::new().unwrap();
    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let app = build_router(store);

    // 1. Invalid JSON -> -32700 Parse error with id: null
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/mcp")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from("{not valid json"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body: Value =
        serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(body["error"]["code"], -32700);
    assert!(body["id"].is_null());

    // 2. id: null -> -32600 Invalid Request
    let (status, body) = send_mcp_with_header(
        &app,
        json!({ "jsonrpc": "2.0", "id": null, "method": "ping" }),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["error"]["code"], -32600);

    // 3. Bad jsonrpc version -> -32600
    let (status, body) = send_mcp_with_header(
        &app,
        json!({ "jsonrpc": "1.0", "id": 7, "method": "ping" }),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["id"], 7);
    assert_eq!(body["error"]["code"], -32600);

    // 4. Empty batch -> -32600
    let (status, body) = send_mcp_with_header(&app, json!([]), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["error"]["code"], -32600);

    // 5. Invalid notification object (missing jsonrpc/method) -> -32600, NOT 202
    let (status, body) = send_mcp_with_header(&app, json!({ "foo": "bar" }), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["error"]["code"], -32600);

    // 6. Unknown or missing tool name in tools/call -> -32602
    let (status, body) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/call",
            "params": { "name": "nonexistent_tool", "arguments": {} }
        }),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["id"], 10);
    assert_eq!(body["error"]["code"], -32602);

    let (status, body) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 11,
            "method": "tools/call",
            "params": { "arguments": {} }
        }),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["id"], 11);
    assert_eq!(body["error"]["code"], -32602);

    // 7. Mixed batch returns only non-notification responses in an array
    let (status, batch) = send_mcp_with_header(
        &app,
        json!([
            { "jsonrpc": "2.0", "id": 1, "method": "ping" },
            { "jsonrpc": "2.0", "method": "notifications/initialized" },
            { "jsonrpc": "2.0", "id": 2, "method": "tools/list" }
        ]),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let arr = batch.as_array().expect("batch should return JSON array");
    assert_eq!(arr.len(), 2);
    assert_eq!(arr[0]["id"], 1);
    assert_eq!(arr[1]["id"], 2);

    // 8. Notification-only batch returns 202 Accepted with empty body
    let (status, empty) = send_mcp_with_header(
        &app,
        json!([
            { "jsonrpc": "2.0", "method": "notifications/initialized" }
        ]),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert!(empty.is_null());
}

#[tokio::test]
async fn import_v0_rest_endpoint_and_not_a_git_repo_maps_to_400() {
    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("legacy-repo");
    init_git_repo(&repo_dir);

    // Populate a legacy v0 `tuhdoo` orphan branch
    let git = |args: &[&str]| run_git(&repo_dir, args);
    git(&["checkout", "--orphan", "tuhdoo", "--quiet"]);
    git(&["rm", "-rf", "--quiet", "."]);
    let ev_dir = repo_dir.join("events/2026/01/01");
    std::fs::create_dir_all(&ev_dir).unwrap();
    std::fs::write(
        ev_dir.join("01ARZ3NDEKTSV4RRFFQ69G5FAV.json"),
        r#"{
  "id": "01ARZ3NDEKTSV4RRFFQ69G5FAV",
  "type": "task.created",
  "actor": "you",
  "machine": "laptop",
  "task": "t-01ARZ3NDEKTSV4RRFFQ69G5FAV",
  "data": {
    "title": "Legacy task",
    "status": "open",
    "priority": 1,
    "labels": ["migration"]
  }
}"#,
    )
    .unwrap();
    std::fs::write(
        ev_dir.join("01ARZ3NDEKTSV4RRFFQ69G5FAY.json"),
        r#"{
  "id": "01ARZ3NDEKTSV4RRFFQ69G5FAY",
  "type": "note.added",
  "actor": "you",
  "machine": "laptop",
  "task": "t-01ARZ3NDEKTSV4RRFFQ69G5FAV",
  "data": { "text": "Imported note" }
}"#,
    )
    .unwrap();
    git(&["add", "events"]);
    git(&["commit", "-m", "v0 events", "--quiet"]);
    git(&["checkout", "main", "--quiet"]);

    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let app = build_router(store);

    // Non-git directory maps to 400 Bad Request (not 500)
    let non_git = tmp.path().join("not-git");
    std::fs::create_dir_all(&non_git).unwrap();
    let (status, err_body) = send_json(
        &app,
        Method::POST,
        "/api/v1/repos",
        Some(json!({ "path": non_git.to_str().unwrap() })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(err_body["error"].as_str().unwrap().contains("not a git"));

    // Attach repo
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

    // Empty source_ref rejected with 400 Bad Request
    let (status, _) = send_json(
        &app,
        Method::POST,
        &format!("/api/v1/repos/{repo_id}/import-v0"),
        Some(json!({ "source_ref": "   " })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Dry run reports counts without importing
    let (status, dry) = send_json(
        &app,
        Method::POST,
        &format!("/api/v1/repos/{repo_id}/import-v0"),
        Some(json!({ "source_ref": "refs/heads/tuhdoo", "dry_run": true })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(dry["events_read"], 2);
    assert_eq!(dry["tasks_imported"], 1);
    assert_eq!(dry["notes_imported"], 1);
    assert_eq!(dry["escalations_imported"], 0);
    assert_eq!(dry["labels_imported"], 1);

    let (status, before_tasks) = send_json(
        &app,
        Method::GET,
        &format!("/api/v1/tasks?repo={repo_id}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(before_tasks.as_array().unwrap().is_empty());

    // Real import (dry_run defaults to false) writes to daemon store
    let (status, imported) = send_json(
        &app,
        Method::POST,
        &format!("/api/v1/repos/{repo_id}/import-v0"),
        Some(json!({ "source_ref": "refs/heads/tuhdoo" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(imported["tasks_imported"], 1);

    let (status, after_tasks) = send_json(
        &app,
        Method::GET,
        &format!("/api/v1/tasks?repo={repo_id}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let tasks = after_tasks.as_array().unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0]["title"], "Legacy task");

    // Explicit `source` path imports from a separate git repo
    let dest_repo_dir = tmp.path().join("dest-repo");
    init_git_repo(&dest_repo_dir);
    let (status, dest_repo) = send_json(
        &app,
        Method::POST,
        "/api/v1/repos",
        Some(json!({ "path": dest_repo_dir.to_str().unwrap() })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let dest_id = dest_repo["id"].as_str().unwrap().to_string();

    let (status, cross_import) = send_json(
        &app,
        Method::POST,
        &format!("/api/v1/repos/{dest_id}/import-v0"),
        Some(json!({
            "source": repo_dir.to_str().unwrap(),
            "source_ref": "refs/heads/tuhdoo"
        })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cross_import["tasks_imported"], 1);
}

#[tokio::test]
async fn mcp_tools_list_includes_annotations() {
    let tmp = TempDir::new().unwrap();
    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let app = build_router(store);

    let (status, listed) = send_json(
        &app,
        Method::POST,
        "/mcp",
        Some(json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let tools = listed["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 9);

    let expected: &[(&str, bool, bool, bool, bool)] = &[
        ("list_tasks", true, false, true, false),
        ("get_task", true, false, true, false),
        ("create_task", false, false, false, false),
        ("update_task", false, false, false, false),
        ("add_note", false, false, false, false),
        ("list_epics", true, false, true, false),
        ("get_epic", true, false, true, false),
        ("upsert_epic", false, false, false, false),
        ("manage_repo", false, true, false, true),
    ];

    for (name, read_only, destructive, idempotent, open_world) in expected {
        let tool = tools
            .iter()
            .find(|t| t["name"].as_str() == Some(*name))
            .unwrap_or_else(|| panic!("missing tool {name}"));
        let ann = &tool["annotations"];
        assert_eq!(ann["readOnlyHint"], *read_only, "{name} readOnlyHint");
        assert_eq!(
            ann["destructiveHint"], *destructive,
            "{name} destructiveHint"
        );
        assert_eq!(ann["idempotentHint"], *idempotent, "{name} idempotentHint");
        assert_eq!(ann["openWorldHint"], *open_world, "{name} openWorldHint");
    }
}

#[tokio::test]
async fn mcp_read_tools_do_not_attach_or_mutate_unregistered_repos() {
    let tmp = TempDir::new().unwrap();

    // Seed a bare remote with refs/tuhdoo/data so any unintended fetch is observable.
    let origin = tmp.path().join("remote-origin.git");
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
    let seed_clone = tmp.path().join("seed-clone");
    init_git_repo(&seed_clone);
    assert!(
        Command::new("git")
            .arg("-C")
            .arg(&seed_clone)
            .args(["remote", "add", "origin", origin.to_str().unwrap()])
            .status()
            .unwrap()
            .success()
    );
    assert!(
        Command::new("git")
            .arg("-C")
            .arg(&seed_clone)
            .args(["push", "--quiet", "-u", "origin", "main"])
            .status()
            .unwrap()
            .success()
    );
    let seed_store =
        Store::open_offline(StorePaths::in_dir(&tmp.path().join("seed-state"))).unwrap();
    let seed_repo_id = seed_store
        .resolve_repo_id(seed_clone.to_str().unwrap())
        .unwrap();
    seed_store
        .create_task(
            &seed_repo_id,
            tuhdoo_store::CreateTaskInput {
                title: "Remote-only task".into(),
                ..Default::default()
            },
        )
        .unwrap();
    seed_store.sync_repo(&seed_repo_id).await.unwrap();

    // Fresh local clone of origin — NOT registered in the server store and has no local refs/tuhdoo/data.
    let unregistered_clone = tmp.path().join("unregistered-clone");
    assert!(
        Command::new("git")
            .args([
                "clone",
                "--quiet",
                origin.to_str().unwrap(),
                unregistered_clone.to_str().unwrap(),
            ])
            .status()
            .unwrap()
            .success()
    );

    // One registered local repo + linked worktree to verify read-only lookup works on registered paths.
    let registered_repo = tmp.path().join("registered-repo");
    init_git_repo(&registered_repo);
    let registered_wt = tmp.path().join("registered-wt");
    assert!(
        Command::new("git")
            .arg("-C")
            .arg(&registered_repo)
            .args([
                "worktree",
                "add",
                "--quiet",
                registered_wt.to_str().unwrap(),
                "-b",
                "wt-branch",
            ])
            .status()
            .unwrap()
            .success()
    );

    let paths = StorePaths::in_dir(&tmp.path().join("state"));
    let store = Store::open_offline(paths.clone()).unwrap();
    let reg_id = store
        .resolve_repo_id(registered_repo.to_str().unwrap())
        .unwrap();
    let reg_task = store
        .create_task(
            &reg_id,
            tuhdoo_store::CreateTaskInput {
                title: "Registered task".into(),
                ..Default::default()
            },
        )
        .unwrap();
    let reg_epic = store
        .upsert_epic(
            &reg_id,
            tuhdoo_store::UpsertEpicInput {
                title: Some("Registered epic".into()),
                ..Default::default()
            },
        )
        .unwrap();
    let app = build_router(store.clone());

    let config_before = std::fs::read_to_string(&paths.config_path).unwrap();
    #[cfg(unix)]
    let config_ino_before = {
        use std::os::unix::fs::MetadataExt;
        std::fs::metadata(&paths.config_path).unwrap().ino()
    };

    let unreg_path = unregistered_clone.to_str().unwrap();
    let remote_url = format!("file://{}", origin.display());

    // 1. Explicit unregistered local git repo and remote URL must be rejected by all 4 read tools.
    for target in [unreg_path, remote_url.as_str()] {
        for (tool, args) in [
            ("list_tasks", json!({ "repo": target })),
            (
                "get_task",
                json!({ "repo": target, "id": reg_task.task.display_id }),
            ),
            ("list_epics", json!({ "repo": target })),
            ("get_epic", json!({ "repo": target, "id": reg_epic.id })),
        ] {
            let (status, resp) = send_mcp_with_header(
                &app,
                json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "tools/call",
                    "params": { "name": tool, "arguments": args }
                }),
                None,
            )
            .await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(
                resp["result"]["isError"], true,
                "{tool} should reject unregistered repo {target}: {resp}"
            );
        }
    }

    // 2. Soft X-Tuhdoo-Repo header pointing to unregistered local repo or remote URL must NOT register,
    //    and must fall back cleanly to registered repos.
    let encoded_unreg = percent_encode_path(unreg_path);
    let encoded_remote = percent_encode_path(&remote_url);
    for header_val in [encoded_unreg.as_str(), encoded_remote.as_str()] {
        let (_, list_tasks_resp) = send_mcp_with_header(
            &app,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "list_tasks", "arguments": {} }
            }),
            Some(header_val),
        )
        .await;
        assert_eq!(list_tasks_resp["result"]["isError"], false);
        let payload: Value = serde_json::from_str(
            list_tasks_resp["result"]["content"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(payload["tasks"].as_array().unwrap().len(), 1);

        let (_, get_task_resp) = send_mcp_with_header(
            &app,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "get_task", "arguments": { "id": reg_task.task.display_id } }
            }),
            Some(header_val),
        )
        .await;
        assert_eq!(get_task_resp["result"]["isError"], false);

        let (_, list_epics_resp) = send_mcp_with_header(
            &app,
            json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": { "name": "list_epics", "arguments": {} }
            }),
            Some(header_val),
        )
        .await;
        assert_eq!(list_epics_resp["result"]["isError"], false);

        let (_, get_epic_resp) = send_mcp_with_header(
            &app,
            json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": { "name": "get_epic", "arguments": { "id": reg_epic.id } }
            }),
            Some(header_val),
        )
        .await;
        assert_eq!(get_epic_resp["result"]["isError"], false);
    }

    // 3. Linked worktree path of an already-registered repo resolves cleanly in all 4 read tools.
    let wt_path = registered_wt.to_str().unwrap();
    for (tool, args) in [
        ("list_tasks", json!({ "repo": wt_path })),
        (
            "get_task",
            json!({ "repo": wt_path, "id": reg_task.task.display_id }),
        ),
        ("list_epics", json!({ "repo": wt_path })),
        ("get_epic", json!({ "repo": wt_path, "id": reg_epic.id })),
    ] {
        let (_, resp) = send_mcp_with_header(
            &app,
            json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": { "name": tool, "arguments": args }
            }),
            None,
        )
        .await;
        assert_eq!(
            resp["result"]["isError"], false,
            "{tool} should resolve registered worktree: {resp}"
        );
    }

    // Verify zero side effects: config untouched, only registered_repo tracked, no mirrors, no fetch.
    assert_eq!(store.list_repos().unwrap().len(), 1);
    assert_eq!(
        std::fs::read_to_string(&paths.config_path).unwrap(),
        config_before
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        assert_eq!(
            std::fs::metadata(&paths.config_path).unwrap().ino(),
            config_ino_before,
            "read tools must not rewrite config.toml"
        );
    }
    assert!(
        !paths.mirrors_dir.exists(),
        "read tools must not create bare mirrors"
    );
    let ref_check = Command::new("git")
        .arg("-C")
        .arg(&unregistered_clone)
        .args(["show-ref", "--verify", "--quiet", "refs/tuhdoo/data"])
        .status()
        .unwrap();
    assert!(
        !ref_check.success(),
        "read tools must not fetch refs/tuhdoo/data into unregistered local clones"
    );
}

#[tokio::test]
async fn mcp_local_write_tools_reject_unregistered_remote_urls() {
    let tmp = TempDir::new().unwrap();
    let origin = tmp.path().join("write-remote-origin.git");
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
    let remote_url = format!("file://{}", origin.display());

    let paths = StorePaths::in_dir(&tmp.path().join("state"));
    let store = Store::open_offline(paths.clone()).unwrap();
    let app = build_router(store.clone());

    let config_before = std::fs::read_to_string(&paths.config_path).unwrap();
    #[cfg(unix)]
    let config_ino_before = {
        use std::os::unix::fs::MetadataExt;
        std::fs::metadata(&paths.config_path).unwrap().ino()
    };

    // Explicit unregistered remote URL rejected by all 4 non-manage_repo write tools.
    for (tool, args) in [
        (
            "create_task",
            json!({ "repo": remote_url, "title": "Should fail" }),
        ),
        (
            "update_task",
            json!({ "repo": remote_url, "id": "WRI-1", "status": "ready" }),
        ),
        (
            "add_note",
            json!({ "repo": remote_url, "id": "WRI-1", "body": "Should fail" }),
        ),
        (
            "upsert_epic",
            json!({ "repo": remote_url, "title": "Should fail" }),
        ),
    ] {
        let (status, resp) = send_mcp_with_header(
            &app,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": { "name": tool, "arguments": args }
            }),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            resp["result"]["isError"], true,
            "{tool} must reject unregistered remote URL: {resp}"
        );
    }

    // Soft X-Tuhdoo-Repo header with unregistered remote URL also must not attach or create mirrors.
    let encoded_remote = percent_encode_path(&remote_url);
    for (tool, args) in [
        ("create_task", json!({ "title": "Header remote fail" })),
        ("upsert_epic", json!({ "title": "Header remote epic" })),
    ] {
        let (_, resp) = send_mcp_with_header(
            &app,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": tool, "arguments": args }
            }),
            Some(&encoded_remote),
        )
        .await;
        assert_eq!(resp["result"]["isError"], true);
    }

    assert!(store.list_repos().unwrap().is_empty());
    assert!(
        !paths.mirrors_dir.exists(),
        "local write tools must not create bare mirrors for unregistered remote URLs"
    );
    assert_eq!(
        std::fs::read_to_string(&paths.config_path).unwrap(),
        config_before
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        assert_eq!(
            std::fs::metadata(&paths.config_path).unwrap().ino(),
            config_ino_before
        );
    }

    // After explicit manage_repo(action="attach"), the same remote URL works across write and read tools.
    let (_, attached) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "manage_repo",
                "arguments": { "action": "attach", "repo": remote_url }
            }
        }),
        None,
    )
    .await;
    assert_eq!(attached["result"]["isError"], false);

    let (_, created) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "create_task",
                "arguments": { "repo": remote_url, "title": "Task on attached remote" }
            }
        }),
        None,
    )
    .await;
    assert_eq!(created["result"]["isError"], false);
    let task_payload: Value =
        serde_json::from_str(created["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    let display_id = task_payload["display_id"].as_str().unwrap();

    let (_, updated) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "update_task",
                "arguments": { "repo": remote_url, "id": display_id, "status": "ready" }
            }
        }),
        None,
    )
    .await;
    assert_eq!(updated["result"]["isError"], false);

    let (_, noted) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {
                "name": "add_note",
                "arguments": { "repo": remote_url, "id": display_id, "body": "Attached note" }
            }
        }),
        None,
    )
    .await;
    assert_eq!(noted["result"]["isError"], false);

    let (_, epic) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {
                "name": "upsert_epic",
                "arguments": { "repo": remote_url, "title": "Remote epic" }
            }
        }),
        None,
    )
    .await;
    assert_eq!(epic["result"]["isError"], false);

    let (_, listed) = send_mcp_with_header(
        &app,
        json!({
            "jsonrpc": "2.0",
            "id": 8,
            "method": "tools/call",
            "params": { "name": "list_tasks", "arguments": { "repo": remote_url } }
        }),
        None,
    )
    .await;
    assert_eq!(listed["result"]["isError"], false);
    let listed_payload: Value =
        serde_json::from_str(listed["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(listed_payload["tasks"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn rest_patch_repo_color_and_task_latest_note() {
    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("color-api-repo");
    init_git_repo(&repo_dir);

    let ledger_remote = tmp.path().join("ledger.git");
    std::fs::create_dir_all(&ledger_remote).unwrap();
    run_git(&ledger_remote, &["init", "--bare", "--quiet"]);
    let ledger_url = format!("file://{}", ledger_remote.display());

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
    assert!(repo["color"].is_null());

    // Set repo color
    let (status, patched) = send_json(
        &app,
        Method::PATCH,
        &format!("/api/v1/repos/{repo_id}"),
        Some(json!({ "color": "#a855f7" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(patched["color"], "#a855f7");

    // Invalid hex color -> 400 Bad Request, leaves stored color unchanged
    let (status, _) = send_json(
        &app,
        Method::PATCH,
        &format!("/api/v1/repos/{repo_id}"),
        Some(json!({ "color": "nope" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Invalid color paired with valid ledger_remote -> 400 and does NOT mutate ledger_remote
    let (status, _) = send_json(
        &app,
        Method::PATCH,
        &format!("/api/v1/repos/{repo_id}"),
        Some(json!({ "color": "nope", "ledger_remote": ledger_url })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, repos) = send_json(&app, Method::GET, "/api/v1/repos", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(repos[0]["color"], "#a855f7");
    assert!(repos[0]["ledger_remote"].is_null());

    // Clear color via explicit null
    let (status, cleared) = send_json(
        &app,
        Method::PATCH,
        &format!("/api/v1/repos/{repo_id}"),
        Some(json!({ "color": null })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(cleared["color"].is_null());

    // Patch both color and ledger_remote in a single request
    let (status, both) = send_json(
        &app,
        Method::PATCH,
        &format!("/api/v1/repos/{repo_id}"),
        Some(json!({ "color": "#10b981", "ledger_remote": ledger_url })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(both["color"], "#10b981");
    assert_eq!(both["ledger_remote"], ledger_url);

    // Create task and verify latest_note starts null, then tracks newest note
    let (status, created) = send_json(
        &app,
        Method::POST,
        "/api/v1/tasks",
        Some(json!({ "repo": repo_id, "title": "Latest note check", "status": "ready" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let task_id = created["id"].as_str().unwrap().to_string();
    assert!(created["latest_note"].is_null());

    let (status, list_empty) = send_json(
        &app,
        Method::GET,
        &format!("/api/v1/tasks?repo={repo_id}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(list_empty[0]["latest_note"].is_null());

    let (status, note1) = send_json(
        &app,
        Method::POST,
        &format!("/api/v1/tasks/{task_id}/notes"),
        Some(json!({ "repo": repo_id, "actor": "you", "body": "First update" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    tokio::time::sleep(std::time::Duration::from_millis(5)).await;

    let (status, note2) = send_json(
        &app,
        Method::POST,
        &format!("/api/v1/tasks/{task_id}/notes"),
        Some(json!({ "repo": repo_id, "actor": "claude", "is_agent": true, "body": "Second update" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, list_after) = send_json(
        &app,
        Method::GET,
        &format!("/api/v1/tasks?repo={repo_id}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list_after[0]["note_count"], 2);
    assert_eq!(list_after[0]["latest_note"], note2);
    assert_ne!(list_after[0]["latest_note"], note1);

    let (status, detail) = send_json(
        &app,
        Method::GET,
        &format!("/api/v1/tasks/{task_id}?repo={repo_id}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(detail["latest_note"], note2);
    assert_eq!(detail["notes"].as_array().unwrap().last().unwrap(), &note2);
}

#[tokio::test]
async fn epic_display_ids_work_across_rest_and_mcp() {
    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("pretty-epics");
    init_git_repo(&repo_dir);

    let store = Store::open_offline(StorePaths::in_dir(&tmp.path().join("state"))).unwrap();
    let app = build_router(store);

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

    // REST: create epic -> PRE-E1
    let (status, epic1) = send_json(
        &app,
        Method::POST,
        "/api/v1/epics",
        Some(json!({ "repo": repo_id, "title": "First Epic" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(epic1["seq"], 1);
    assert_eq!(epic1["display_id"], "PRE-E1");
    let epic1_ulid = epic1["id"].as_str().unwrap().to_string();

    // REST: GET, PATCH, and POST note via case-insensitive display ID
    let (status, fetched) = send_json(
        &app,
        Method::GET,
        &format!("/api/v1/epics/pre-e1?repo={repo_id}"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(fetched["id"], epic1_ulid);
    assert_eq!(fetched["display_id"], "PRE-E1");

    let (status, patched) = send_json(
        &app,
        Method::PATCH,
        "/api/v1/epics/pre-e1",
        Some(json!({ "repo": repo_id, "title": "First Epic Updated" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(patched["id"], epic1_ulid);
    assert_eq!(patched["display_id"], "PRE-E1");
    assert_eq!(patched["title"], "First Epic Updated");

    let (status, note) = send_json(
        &app,
        Method::POST,
        "/api/v1/epics/PRE-E1/notes",
        Some(json!({ "repo": repo_id, "actor": "you", "body": "REST note via display ID" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(note["entity_id"], epic1_ulid);

    // REST: create task linked via pretty epic ID and filter tasks via pretty epic ID
    let (status, t1) = send_json(
        &app,
        Method::POST,
        "/api/v1/tasks",
        Some(json!({
            "repo": repo_id,
            "title": "Task on PRE-E1",
            "status": "ready",
            "epic_id": "pre-e1"
        })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(t1["epic_id"], epic1_ulid);
    assert_eq!(t1["epic_display_id"], "PRE-E1");
    assert_eq!(t1["display_id"], "PRE-1");

    let (status, filtered) = send_json(
        &app,
        Method::GET,
        &format!("/api/v1/tasks?repo={repo_id}&epic_id=pre-e1"),
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(filtered.as_array().unwrap().len(), 1);
    assert_eq!(filtered[0]["display_id"], "PRE-1");
    assert_eq!(filtered[0]["epic_display_id"], "PRE-E1");

    // Nonexistent epic display ID returns 404
    let (status, _) = send_json(
        &app,
        Method::PATCH,
        "/api/v1/epics/PRE-E99",
        Some(json!({ "repo": repo_id, "title": "Nope" })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // MCP: create second epic -> PRE-E2, update via pre-e2, add_note via PRE-E2,
    // create_task & update_task & list_tasks & get_epic using PRE-E2
    let mcp_call = |id: u64, name: &str, arguments: Value| {
        let app = app.clone();
        let name = name.to_string();
        async move {
            let (st, resp) = send_json(
                &app,
                Method::POST,
                "/mcp",
                Some(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "method": "tools/call",
                    "params": { "name": name, "arguments": arguments }
                })),
                None,
            )
            .await;
            assert_eq!(st, StatusCode::OK);
            assert_eq!(
                resp["result"]["isError"], false,
                "tool {name} failed: {resp}"
            );
            serde_json::from_str::<Value>(resp["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap()
        }
    };

    let epic2 = mcp_call(
        10,
        "upsert_epic",
        json!({ "repo": repo_id, "title": "Second Epic" }),
    )
    .await;
    assert_eq!(epic2["seq"], 2);
    assert_eq!(epic2["display_id"], "PRE-E2");
    let epic2_ulid = epic2["id"].as_str().unwrap().to_string();

    let epic2_upd = mcp_call(
        11,
        "upsert_epic",
        json!({ "repo": repo_id, "id": "pre-e2", "description": "Updated spec via display ID" }),
    )
    .await;
    assert_eq!(epic2_upd["id"], epic2_ulid);
    assert_eq!(epic2_upd["display_id"], "PRE-E2");

    let mcp_note = mcp_call(
        12,
        "add_note",
        json!({ "repo": repo_id, "id": "PRE-E2", "actor": "claude", "body": "MCP epic note" }),
    )
    .await;
    assert_eq!(mcp_note["entity_id"], epic2_ulid);

    let mcp_task = mcp_call(
        13,
        "create_task",
        json!({ "repo": repo_id, "title": "MCP task", "epic_id": "pre-e1" }),
    )
    .await;
    assert_eq!(mcp_task["epic_display_id"], "PRE-E1");

    let mcp_moved = mcp_call(
        14,
        "update_task",
        json!({ "repo": repo_id, "id": mcp_task["display_id"], "epic_id": "PRE-E2" }),
    )
    .await;
    assert_eq!(mcp_moved["epic_id"], epic2_ulid);
    assert_eq!(mcp_moved["epic_display_id"], "PRE-E2");

    let mcp_list = mcp_call(
        15,
        "list_tasks",
        json!({ "repo": repo_id, "epic_id": "pre-e2" }),
    )
    .await;
    assert_eq!(mcp_list["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(mcp_list["tasks"][0]["epic_display_id"], "PRE-E2");

    let mcp_epic = mcp_call(16, "get_epic", json!({ "repo": repo_id, "id": "pre-e2" })).await;
    assert_eq!(mcp_epic["id"], epic2_ulid);
    assert_eq!(mcp_epic["display_id"], "PRE-E2");
    assert_eq!(mcp_epic["notes"].as_array().unwrap().len(), 1);
    assert_eq!(mcp_epic["tasks"].as_array().unwrap().len(), 1);
}
