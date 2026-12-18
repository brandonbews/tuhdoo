//! Optional bearer-token auth and unauthenticated local `Host`/`Origin` guard.
//!
//! When no auth token is configured (loopback or Tailscale Serve mode), requests
//! must carry a local `Host` (`localhost`, `127.0.0.1`, `[::1]`, or `*.ts.net`,
//! with optional `:port`) and, if present, a matching `Origin` to block DNS
//! rebinding and cross-origin CSRF.
//!
//! When an auth token is configured, `/api/*` and `/mcp*` (except
//! `/api/v1/health`) require `Authorization: Bearer <token>`, with percent-decoded
//! `?token=` accepted only on `GET /api/v1/events`.

use axum::Json;
use axum::body::Body;
use axum::extract::State;
use axum::http::{Method, Request, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde_json::json;
use tuhdoo_store::Store;

pub async fn require_auth_if_configured(
    State(store): State<Store>,
    req: Request<Body>,
    next: Next,
) -> Response {
    let expected = match tokio::task::spawn_blocking(move || store.effective_auth_token()).await {
        Ok(tok) => tok,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "internal auth state error" })),
            )
                .into_response();
        }
    };

    let Some(secret) = expected.as_deref().filter(|s| !s.is_empty()) else {
        if let Err(msg) = validate_local_host_and_origin(&req) {
            return (StatusCode::FORBIDDEN, Json(json!({ "error": msg }))).into_response();
        }
        return next.run(req).await;
    };

    let path = req.uri().path();
    if !crate::is_api_or_mcp_path(path) || path == "/api/v1/health" {
        return next.run(req).await;
    }

    let header_ok = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
        .map(|(_, tok)| constant_time_eq(tok.as_bytes(), secret.as_bytes()))
        .unwrap_or(false);

    let query_ok = req.method() == Method::GET
        && path == "/api/v1/events"
        && req
            .uri()
            .query()
            .and_then(|q| q.split('&').find_map(|pair| pair.strip_prefix("token=")))
            .map(|raw| {
                let decoded = crate::percent_decode_bytes(raw);
                constant_time_eq(&decoded, secret.as_bytes())
            })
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

#[derive(Debug, PartialEq, Eq)]
struct ParsedHost {
    host: String,
    port: Option<u16>,
}

fn validate_local_host_and_origin(req: &Request<Body>) -> Result<(), &'static str> {
    let mut host_headers = req.headers().get_all(header::HOST).iter();
    let parsed_host = if let Some(first) = host_headers.next() {
        if host_headers.next().is_some() {
            return Err("forbidden: multiple Host headers");
        }
        let host = first
            .to_str()
            .map_err(|_| "forbidden: invalid Host header")?;
        Some(parse_allowed_local_host(host).ok_or("forbidden: disallowed Host header")?)
    } else {
        None
    };

    let parsed_authority = if let Some(authority) = req.uri().authority() {
        Some(
            parse_allowed_local_host(authority.as_str())
                .ok_or("forbidden: disallowed request authority")?,
        )
    } else {
        None
    };

    let mut origin_headers = req.headers().get_all(header::ORIGIN).iter();
    if let Some(first) = origin_headers.next() {
        if origin_headers.next().is_some() {
            return Err("forbidden: multiple Origin headers");
        }
        let origin = first
            .to_str()
            .map_err(|_| "forbidden: invalid Origin header")?;
        let (default_port, parsed_origin) =
            parse_allowed_local_origin(origin).ok_or("forbidden: disallowed Origin header")?;

        if let Some(ref target) = parsed_host
            && !origin_matches_host(default_port, &parsed_origin, target)
        {
            return Err("forbidden: Origin does not match Host");
        }
        if let Some(ref target) = parsed_authority
            && !origin_matches_host(default_port, &parsed_origin, target)
        {
            return Err("forbidden: Origin does not match request authority");
        }
    }

    Ok(())
}

fn origin_matches_host(default_port: u16, origin: &ParsedHost, target: &ParsedHost) -> bool {
    origin.host == target.host
        && origin.port.unwrap_or(default_port) == target.port.unwrap_or(default_port)
}

fn parse_allowed_local_origin(origin: &str) -> Option<(u16, ParsedHost)> {
    let (scheme, rest) = origin.split_once("://")?;
    let default_port = if scheme.eq_ignore_ascii_case("http") {
        80
    } else if scheme.eq_ignore_ascii_case("https") {
        443
    } else {
        return None;
    };
    let parsed = parse_allowed_local_host(rest)?;
    Some((default_port, parsed))
}

fn parse_allowed_local_host(raw: &str) -> Option<ParsedHost> {
    if raw.is_empty() {
        return None;
    }

    if raw.starts_with('[') {
        let end = raw.find(']')?;
        let host = &raw[..=end];
        let rest = &raw[end + 1..];
        let port = if rest.is_empty() {
            None
        } else {
            let port_str = rest.strip_prefix(':')?;
            Some(parse_valid_port(port_str)?)
        };
        if host == "[::1]" {
            return Some(ParsedHost {
                host: "[::1]".to_string(),
                port,
            });
        }
        return None;
    }

    let (host, port) = match raw.split_once(':') {
        Some((h, port_str)) => (h, Some(parse_valid_port(port_str)?)),
        None => (raw, None),
    };

    let lower = host.to_ascii_lowercase();
    if lower == "localhost" || lower == "127.0.0.1" {
        return Some(ParsedHost { host: lower, port });
    }

    if let Some(prefix) = lower.strip_suffix(".ts.net")
        && !prefix.is_empty()
        && prefix.split('.').all(is_valid_dns_label)
    {
        return Some(ParsedHost { host: lower, port });
    }

    None
}

fn parse_valid_port(port: &str) -> Option<u16> {
    if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    port.parse::<u16>().ok().filter(|&p| p > 0)
}

fn is_valid_dns_label(label: &str) -> bool {
    !label.is_empty()
        && !label.starts_with('-')
        && !label.ends_with('-')
        && label
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

pub(crate) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let mut diff = a.len() ^ b.len();
    let max_len = a.len().max(b.len());
    for i in 0..max_len {
        let ba = a.get(i).copied().unwrap_or(0);
        let bb = b.get(i).copied().unwrap_or(0);
        diff |= usize::from(ba ^ bb);
    }
    diff == 0
}
