//! Axum HTTP daemon hosting the REST/SSE API, Streamable HTTP MCP endpoint,
//! and embedded Web App assets.

pub mod api;
pub mod assets;
pub mod auth;
pub mod error;
pub mod mcp;

use axum::Router;
use axum::middleware;
use axum::routing::{delete, get, patch, post};
use tokio::net::TcpListener;
use tracing::info;
use tuhdoo_store::{Store, StoreError};

pub use error::ServerError;
pub use tuhdoo_store::DEFAULT_BIND;

/// Assemble the complete Axum router (REST API, SSE, Streamable HTTP MCP, embedded SPA).
pub fn build_router(store: Store) -> Router {
    Router::new()
        .route("/api/v1/health", get(api::health))
        .route("/api/v1/repos", get(api::list_repos).post(api::attach_repo))
        .route("/api/v1/repos/{id}", patch(api::patch_repo))
        .route("/api/v1/repos/{id}/sync", post(api::sync_repo))
        .route("/api/v1/repos/{id}/import-v0", post(api::import_v0))
        .route(
            "/api/v1/labels",
            get(api::list_labels).post(api::upsert_label),
        )
        .route("/api/v1/labels/{name}", delete(api::delete_label))
        .route("/api/v1/epics", get(api::list_epics).post(api::create_epic))
        .route(
            "/api/v1/epics/{id}",
            get(api::get_epic).patch(api::patch_epic),
        )
        .route("/api/v1/epics/{id}/notes", post(api::add_note))
        .route("/api/v1/tasks", get(api::list_tasks).post(api::create_task))
        .route(
            "/api/v1/tasks/{id}",
            get(api::get_task).patch(api::patch_task),
        )
        .route("/api/v1/tasks/{id}/notes", post(api::add_note))
        .route("/api/v1/events", get(api::events_sse))
        .route(
            "/mcp",
            post(mcp::handle_mcp_post).delete(mcp::handle_mcp_delete),
        )
        .fallback(assets::serve_spa)
        .layer(middleware::from_fn_with_state(
            store.clone(),
            auth::require_auth_if_configured,
        ))
        .with_state(store)
}

/// Bind and serve the tuhdoo HTTP daemon until Ctrl-C / SIGTERM.
pub async fn serve(store: Store, bind: &str) -> Result<(), ServerError> {
    let app = build_router(store);
    let listener = TcpListener::bind(bind).await?;
    let addr = listener.local_addr()?;
    info!(%addr, "tuhdoo daemon listening");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

pub(crate) fn is_api_or_mcp_path(path: &str) -> bool {
    path == "/api" || path.starts_with("/api/") || path == "/mcp" || path.starts_with("/mcp/")
}

pub(crate) fn percent_decode_bytes(input: &str) -> Vec<u8> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2]))
        {
            out.push((hi << 4) | lo);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    out
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

pub(crate) async fn run_blocking<F, T>(f: F) -> Result<T, StoreError>
where
    F: FnOnce() -> Result<T, StoreError> + Send + 'static,
    T: Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| StoreError::Io(std::io::Error::other(format!("blocking task failed: {e}"))))?
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}
