//! Lightweight stdio-to-Streamable-HTTP MCP proxy for agent harnesses that only
//! speak newline-delimited JSON-RPC over stdio.

use reqwest::Client;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

pub async fn run_stdio_proxy(
    endpoint: &str,
    default_repo: Option<String>,
    bearer_token: Option<String>,
) -> Result<(), String> {
    let client = Client::new();
    let stdin = tokio::io::stdin();
    let mut stdout = tokio::io::stdout();
    let mut lines = BufReader::new(stdin).lines();

    while let Some(line) = lines.next_line().await.map_err(|e| e.to_string())? {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let mut req = client
            .post(endpoint)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .body(trimmed.to_string());

        if let Some(ref repo) = default_repo {
            req = req.header("X-Tuhdoo-Repo", repo);
        }
        if let Some(ref tok) = bearer_token {
            req = req.bearer_auth(tok);
        }

        let resp = req
            .send()
            .await
            .map_err(|e| format!("failed to reach tuhdoo daemon at {endpoint}: {e}"))?;

        let status = resp.status();
        let body = resp.text().await.map_err(|e| e.to_string())?;

        // 202 Accepted (notifications) produce no stdout message
        if status.as_u16() == 202 || body.trim().is_empty() {
            continue;
        }

        let compact = body.trim().replace('\n', " ");
        stdout
            .write_all(compact.as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        stdout.write_all(b"\n").await.map_err(|e| e.to_string())?;
        stdout.flush().await.map_err(|e| e.to_string())?;
    }

    Ok(())
}
