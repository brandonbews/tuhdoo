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
use tower_http::cors::{Any, CorsLayer};
use tracing::info;
use tuhdoo_store::Store;

pub use error::ServerError;
pub use tuhdoo_store::DEFAULT_BIND;

/// Assemble the complete Axum router (REST API, SSE, Streamable HTTP MCP, embedded SPA).
pub fn build_router(store: Store) -> Router {
    let protected = Router::new()
        .route("/api/v1/health", get(api::health))
        .route("/api/v1/repos", get(api::list_repos).post(api::attach_repo))
        .route("/api/v1/repos/{id}", patch(api::patch_repo))
        .route("/api/v1/repos/{id}/sync", post(api::sync_repo))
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
        .route_layer(middleware::from_fn_with_state(
            store.clone(),
            auth::require_auth_if_configured,
        ))
        .with_state(store);

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    protected.fallback(assets::serve_spa).layer(cors)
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
