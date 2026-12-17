//! Optional bearer-token / Tailscale-ready auth middleware.
//!
//! When `config.auth_token` is unset (the default for loopback or Tailscale Serve),
//! all requests pass through with zero configuration. When configured (e.g. hosted
//! mode), `/api/*` and `/mcp` require `Authorization: Bearer <token>` or `?token=...`.

use axum::Json;
use axum::body::Body;
use axum::extract::State;
use axum::http::{Request, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde_json::json;
use tuhdoo_store::Store;

pub async fn require_auth_if_configured(
    State(store): State<Store>,
    req: Request<Body>,
    next: Next,
) -> Response {
    let expected = store.config_snapshot().auth_token;
    let Some(secret) = expected.as_deref().filter(|s| !s.is_empty()) else {
        return next.run(req).await;
    };

    // Allow health check unauthenticated
    if req.uri().path() == "/api/v1/health" {
        return next.run(req).await;
    }

    let header_ok = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|tok| tok == secret)
        .unwrap_or(false);

    let query_ok = req
        .uri()
        .query()
        .and_then(|q| q.split('&').find_map(|pair| pair.strip_prefix("token=")))
        .map(|tok| tok == secret)
        .unwrap_or(false);

    if header_ok || query_ok {
        next.run(req).await
    } else {
        (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "unauthorized: bearer token required" })),
        )
            .into_response()
    }
}
