//! Embedded Web App static assets via `rust-embed` with SPA `index.html` fallback.

use axum::Json;
use axum::body::Body;
use axum::http::{Method, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use rust_embed::RustEmbed;
use serde_json::json;

#[derive(RustEmbed)]
#[folder = "../../web/dist"]
struct WebAssets;

pub async fn serve_spa(method: Method, uri: Uri) -> Response {
    let raw_path = uri.path();

    if crate::is_api_or_mcp_path(raw_path) {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "not found" }))).into_response();
    }

    if method != Method::GET && method != Method::HEAD {
        return (
            StatusCode::METHOD_NOT_ALLOWED,
            [(header::ALLOW, "GET, HEAD")],
            "method not allowed",
        )
            .into_response();
    }

    if has_unsafe_path(raw_path) {
        return (StatusCode::BAD_REQUEST, "invalid path").into_response();
    }

    let path = raw_path.trim_start_matches('/');
    let candidate = if path.is_empty() { "index.html" } else { path };
    let head_only = method == Method::HEAD;

    if let Some(file) = WebAssets::get(candidate) {
        return asset_response(candidate, file.data.into_owned(), head_only);
    }

    // SPA fallback: serve index.html for client-side routes without file extensions.
    if !candidate.contains('.')
        && let Some(index) = WebAssets::get("index.html")
    {
        return asset_response("index.html", index.data.into_owned(), head_only);
    }

    (StatusCode::NOT_FOUND, "not found").into_response()
}

fn has_unsafe_path(raw_path: &str) -> bool {
    if contains_disallowed_chars(raw_path) {
        return true;
    }
    let decoded_bytes = crate::percent_decode_bytes(raw_path);
    let decoded = String::from_utf8_lossy(&decoded_bytes);
    contains_disallowed_chars(&decoded)
}

fn contains_disallowed_chars(path: &str) -> bool {
    path.contains("..") || path.contains('\\') || path.contains('\0')
}

fn asset_response(path: &str, bytes: Vec<u8>, head_only: bool) -> Response {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let cache_control = if path == "index.html" {
        "no-cache"
    } else {
        "public, max-age=31536000, immutable"
    };
    let len = bytes.len();
    let body = if head_only {
        Body::empty()
    } else {
        Body::from(bytes)
    };

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime.as_ref())
        .header(header::CONTENT_LENGTH, len)
        .header(header::CACHE_CONTROL, cache_control)
        .body(body)
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}
