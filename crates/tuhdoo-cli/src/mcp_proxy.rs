//! Lightweight stdio-to-Streamable-HTTP MCP proxy for agent harnesses that only
//! speak newline-delimited JSON-RPC over stdio.

use reqwest::header::{CONTENT_TYPE, HeaderValue};
use reqwest::{Client, StatusCode};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

const JSONRPC_SERVER_ERROR: i64 = -32000;
const MAX_ERROR_SNIPPET_CHARS: usize = 200;

pub async fn run_stdio_proxy(
    endpoint: &str,
    default_repo: Option<String>,
    bearer_token: Option<String>,
) -> Result<(), String> {
    let client = Client::new();
    let stdin = tokio::io::stdin();
    let mut stdout = tokio::io::stdout();
    let mut lines = BufReader::new(stdin).lines();

    let repo_header = default_repo.as_deref().and_then(|repo| {
        let encoded = encode_header_value(repo);
        HeaderValue::from_str(&encoded).ok()
    });

    while let Some(line) = lines.next_line().await.map_err(|e| e.to_string())? {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let request_id = extract_request_id(trimmed);

        let mut req = client
            .post(endpoint)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .body(trimmed.to_string());

        if let Some(ref header_val) = repo_header {
            req = req.header("X-Tuhdoo-Repo", header_val.clone());
        }
        if let Some(ref tok) = bearer_token {
            req = req.bearer_auth(tok);
        }

        let resp = match req.send().await {
            Ok(resp) => resp,
            Err(e) => {
                let detail = format!("failed to reach tuhdoo daemon at {endpoint}: {e}");
                eprintln!("tuhdoo mcp: {detail}");
                if let Some(id) = request_id {
                    write_stdout_line(
                        &mut stdout,
                        &jsonrpc_error_line(id, JSONRPC_SERVER_ERROR, detail),
                    )
                    .await?;
                }
                continue;
            }
        };

        let status = resp.status();
        let content_type = resp
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(ToOwned::to_owned);

        let body = match resp.text().await {
            Ok(body) => body,
            Err(e) => {
                let detail = format!("failed to read response body from {endpoint}: {e}");
                eprintln!("tuhdoo mcp: {detail}");
                if let Some(id) = request_id {
                    write_stdout_line(
                        &mut stdout,
                        &jsonrpc_error_line(id, JSONRPC_SERVER_ERROR, detail),
                    )
                    .await?;
                }
                continue;
            }
        };

        match process_http_response(status, content_type.as_deref(), &body, request_id) {
            ProxyDecision::Emit(out_lines) => {
                for out in out_lines {
                    write_stdout_line(&mut stdout, &out).await?;
                }
            }
            ProxyDecision::Error {
                detail,
                stdout_error,
            } => {
                eprintln!("tuhdoo mcp: {detail}");
                if let Some(err_line) = stdout_error {
                    write_stdout_line(&mut stdout, &err_line).await?;
                }
            }
        }
    }

    Ok(())
}

async fn write_stdout_line(stdout: &mut tokio::io::Stdout, line: &str) -> Result<(), String> {
    stdout
        .write_all(line.as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    stdout.write_all(b"\n").await.map_err(|e| e.to_string())?;
    stdout.flush().await.map_err(|e| e.to_string())
}

#[derive(Debug, PartialEq, Eq)]
enum ProxyDecision {
    Emit(Vec<String>),
    Error {
        detail: String,
        stdout_error: Option<String>,
    },
}

/// Percent-encode non-ASCII, control, `%`, and leading/trailing space bytes so
/// arbitrary filesystem paths are always valid HTTP header values.
pub(crate) fn encode_header_value(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(bytes.len());
    for (i, &b) in bytes.iter().enumerate() {
        let edge_space = b == b' ' && (i == 0 || i + 1 == bytes.len());
        if !(0x20..0x7F).contains(&b) || b == b'%' || edge_space {
            use std::fmt::Write;
            let _ = write!(out, "%{b:02X}");
        } else {
            out.push(b as char);
        }
    }
    out
}

pub(crate) fn extract_request_id(line: &str) -> Option<Value> {
    serde_json::from_str::<Value>(line)
        .ok()?
        .as_object()?
        .get("id")
        .cloned()
}

pub(crate) fn jsonrpc_error_line(id: Value, code: i64, message: impl Into<String>) -> String {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into(),
        }
    })
    .to_string()
}

fn is_event_stream(content_type: Option<&str>) -> bool {
    content_type
        .and_then(|ct| ct.split(';').next())
        .map(|media| media.trim().eq_ignore_ascii_case("text/event-stream"))
        .unwrap_or(false)
}

pub(crate) fn extract_sse_data_frames(body: &str) -> Vec<String> {
    let mut frames = Vec::new();
    let mut current: Vec<&str> = Vec::new();

    for line in body.lines() {
        if line.is_empty() {
            if !current.is_empty() {
                frames.push(current.join("\n"));
                current.clear();
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("data:") {
            let payload = rest.strip_prefix(' ').unwrap_or(rest);
            current.push(payload);
        }
    }
    if !current.is_empty() {
        frames.push(current.join("\n"));
    }

    frames
}

fn summarize_body(body: &str) -> String {
    let collapsed: String = body.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = collapsed.chars();
    let truncated: String = chars.by_ref().take(MAX_ERROR_SNIPPET_CHARS).collect();
    if chars.next().is_some() {
        format!("{truncated}...")
    } else {
        truncated
    }
}

fn process_http_response(
    status: StatusCode,
    content_type: Option<&str>,
    body: &str,
    request_id: Option<Value>,
) -> ProxyDecision {
    if !status.is_success() {
        let snippet = summarize_body(body);
        let detail = if snippet.is_empty() {
            format!("daemon returned HTTP {status}")
        } else {
            format!("daemon returned HTTP {status}: {snippet}")
        };
        let stdout_error =
            request_id.map(|id| jsonrpc_error_line(id, JSONRPC_SERVER_ERROR, detail.clone()));
        return ProxyDecision::Error {
            detail,
            stdout_error,
        };
    }

    if status == StatusCode::ACCEPTED || status == StatusCode::NO_CONTENT {
        return ProxyDecision::Emit(Vec::new());
    }

    if body.trim().is_empty() {
        return match request_id {
            Some(id) => {
                let detail = format!("daemon returned empty response body (HTTP {status})");
                ProxyDecision::Error {
                    stdout_error: Some(jsonrpc_error_line(
                        id,
                        JSONRPC_SERVER_ERROR,
                        detail.clone(),
                    )),
                    detail,
                }
            }
            None => ProxyDecision::Emit(Vec::new()),
        };
    }

    if is_event_stream(content_type) {
        let frames = extract_sse_data_frames(body);
        let mut valid_lines = Vec::new();
        let mut first_parse_error = None;
        for frame in frames {
            if frame.trim().is_empty() {
                continue;
            }
            match serde_json::from_str::<Value>(&frame) {
                Ok(val) => valid_lines.push(val.to_string()),
                Err(e) => {
                    if first_parse_error.is_none() {
                        first_parse_error = Some(format!(
                            "invalid JSON in SSE frame: {e} ({})",
                            summarize_body(&frame)
                        ));
                    }
                }
            }
        }
        if !valid_lines.is_empty() {
            return ProxyDecision::Emit(valid_lines);
        }
        return match request_id {
            Some(id) => {
                let detail = first_parse_error
                    .unwrap_or_else(|| "daemon returned SSE stream with no JSON payload".into());
                ProxyDecision::Error {
                    stdout_error: Some(jsonrpc_error_line(
                        id,
                        JSONRPC_SERVER_ERROR,
                        detail.clone(),
                    )),
                    detail,
                }
            }
            None => match first_parse_error {
                Some(detail) => ProxyDecision::Error {
                    detail,
                    stdout_error: None,
                },
                None => ProxyDecision::Emit(Vec::new()),
            },
        };
    }

    match serde_json::from_str::<Value>(body) {
        Ok(val) => ProxyDecision::Emit(vec![val.to_string()]),
        Err(e) => {
            let snippet = summarize_body(body);
            let detail = if snippet.is_empty() {
                format!("daemon returned invalid JSON (HTTP {status}): {e}")
            } else {
                format!("daemon returned invalid JSON (HTTP {status}): {e} ({snippet})")
            };
            let stdout_error =
                request_id.map(|id| jsonrpc_error_line(id, JSONRPC_SERVER_ERROR, detail.clone()));
            ProxyDecision::Error {
                detail,
                stdout_error,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_non_ascii_and_control_bytes_for_header_value() {
        assert_eq!(
            encode_header_value("/Users/alice/my repo"),
            "/Users/alice/my repo"
        );
        let non_ascii = encode_header_value("/Users/üser/プロジェクト/100%\r\n");
        assert_eq!(
            non_ascii,
            "/Users/%C3%BCser/%E3%83%97%E3%83%AD%E3%82%B8%E3%82%A7%E3%82%AF%E3%83%88/100%25%0D%0A"
        );
        assert!(HeaderValue::from_str(&non_ascii).is_ok());

        let padded = encode_header_value(" /tmp/repo ");
        assert_eq!(padded, "%20/tmp/repo%20");
        assert!(HeaderValue::from_str(&padded).is_ok());
    }

    #[test]
    fn extracts_request_id_for_requests_only() {
        assert_eq!(
            extract_request_id(r#"{"jsonrpc":"2.0","id":42,"method":"ping"}"#),
            Some(json!(42))
        );
        assert_eq!(
            extract_request_id(r#"{"jsonrpc":"2.0","id":"req-1","method":"tools/list"}"#),
            Some(json!("req-1"))
        );
        assert_eq!(
            extract_request_id(r#"{"jsonrpc":"2.0","id":null,"method":"ping"}"#),
            Some(Value::Null)
        );
        assert_eq!(
            extract_request_id(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#),
            None
        );
        assert_eq!(extract_request_id("not json"), None);
    }

    #[test]
    fn formats_jsonrpc_error_for_non_2xx_and_invalid_json() {
        let decision = process_http_response(
            StatusCode::UNAUTHORIZED,
            Some("application/json"),
            r#"{"error":"unauthorized"}"#,
            Some(json!(7)),
        );
        match decision {
            ProxyDecision::Error {
                detail,
                stdout_error: Some(line),
            } => {
                assert!(detail.contains("401"));
                let parsed: Value = serde_json::from_str(&line).expect("valid JSON-RPC error");
                assert_eq!(parsed["jsonrpc"], "2.0");
                assert_eq!(parsed["id"], 7);
                assert_eq!(parsed["error"]["code"], -32000);
                assert!(parsed["error"]["message"].as_str().unwrap().contains("401"));
            }
            other => panic!("expected Error with stdout JSON-RPC error, got {other:?}"),
        }

        // Notification (no id) emits nothing to stdout on HTTP error.
        let notif = process_http_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            Some("text/html"),
            "<html>500</html>",
            None,
        );
        assert!(matches!(
            notif,
            ProxyDecision::Error {
                stdout_error: None,
                ..
            }
        ));

        // 200 OK HTML fallback must not leak raw HTML to stdout.
        let html = process_http_response(
            StatusCode::OK,
            Some("text/html"),
            "<!doctype html><html><body>SPA</body></html>",
            Some(json!("abc")),
        );
        match html {
            ProxyDecision::Error {
                stdout_error: Some(line),
                ..
            } => {
                let parsed: Value = serde_json::from_str(&line).expect("valid JSON-RPC error");
                assert_eq!(parsed["id"], "abc");
                assert_eq!(parsed["error"]["code"], -32000);
            }
            other => panic!("expected JSON-RPC error on HTML response, got {other:?}"),
        }
    }

    #[test]
    fn handles_202_and_sse_data_frames() {
        assert_eq!(
            process_http_response(StatusCode::ACCEPTED, None, "", None),
            ProxyDecision::Emit(Vec::new())
        );

        let sse = ": keepalive\n\nevent: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":1,\ndata: \"result\":{\"ok\":true}}\n\n";
        let decision = process_http_response(
            StatusCode::OK,
            Some("text/event-stream; charset=utf-8"),
            sse,
            Some(json!(1)),
        );
        match decision {
            ProxyDecision::Emit(lines) => {
                assert_eq!(lines.len(), 1);
                let parsed: Value = serde_json::from_str(&lines[0]).expect("valid JSON");
                assert_eq!(parsed["id"], 1);
                assert_eq!(parsed["result"]["ok"], true);
            }
            other => panic!("expected SSE Emit, got {other:?}"),
        }

        // Empty 200 OK for a request must emit a JSON-RPC error; for a notification it emits nothing.
        let empty_req = process_http_response(
            StatusCode::OK,
            Some("application/json"),
            "   ",
            Some(json!(9)),
        );
        match empty_req {
            ProxyDecision::Error {
                stdout_error: Some(line),
                ..
            } => {
                let parsed: Value = serde_json::from_str(&line).expect("valid JSON-RPC error");
                assert_eq!(parsed["id"], 9);
                assert_eq!(parsed["error"]["code"], -32000);
            }
            other => panic!("expected Error on empty 200 for request, got {other:?}"),
        }
        assert_eq!(
            process_http_response(StatusCode::OK, Some("application/json"), "   ", None),
            ProxyDecision::Emit(Vec::new())
        );

        // SSE stream with no valid JSON frames for a request must emit a JSON-RPC error.
        let bad_sse = process_http_response(
            StatusCode::OK,
            Some("text/event-stream"),
            "data: not-json\n\n",
            Some(json!(10)),
        );
        match bad_sse {
            ProxyDecision::Error {
                stdout_error: Some(line),
                ..
            } => {
                let parsed: Value = serde_json::from_str(&line).expect("valid JSON-RPC error");
                assert_eq!(parsed["id"], 10);
                assert_eq!(parsed["error"]["code"], -32000);
            }
            other => panic!("expected Error on malformed SSE for request, got {other:?}"),
        }

        let empty_sse = process_http_response(
            StatusCode::OK,
            Some("text/event-stream"),
            ": keepalive\n\n",
            Some(json!(11)),
        );
        assert!(matches!(
            empty_sse,
            ProxyDecision::Error {
                stdout_error: Some(_),
                ..
            }
        ));
    }
}
