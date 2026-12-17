# tuhdoo (v2)

Local-first task tracker and MCP daemon backed by a hidden Git ref (`refs/tuhdoo/data`). One Rust binary (`crates/tuhdoo-cli`) embeds the Web App (`web/`), serves the REST/SSE API and Streamable HTTP MCP (`/mcp`), and syncs per-entity JSON + HLC records directly into Git without worktrees.

## Building and testing

- `make check` runs Rust formatting, Clippy (`-D warnings`), TypeScript typechecking, `cargo test --workspace`, and both web + Rust builds.
- `make test` runs `cargo test --workspace`.
- `make lint` runs `cargo fmt --check`, `cargo clippy`, and `pnpm --dir web typecheck`.
- In a fresh checkout, run `pnpm --dir web install` before building `web/`.

## Workspace layout

- `crates/tuhdoo-core`: Pure domain types, ULID, HLC, per-field CRDT merge, display-ID collision resolution.
- `crates/tuhdoo-git`: Zero-worktree Git object plumbing for `refs/tuhdoo/data` and background sync.
- `crates/tuhdoo-store`: Disposable SQLite query cache (WAL + FTS5) and daemon config/repo registry.
- `crates/tuhdoo-server`: Axum HTTP server (REST + SSE + Streamable HTTP MCP + `rust-embed` UI).
- `crates/tuhdoo-cli`: Single `tuhdoo` CLI entrypoint.
- `web/`: Vite + React + TypeScript SPA.

## Maintainer notes

`internal-docs/` is a gitignored clone of the private `brandonbews/tuhdoo-internal` repo; v2 architecture and task tracking live in `internal-docs/plan/v2-plan.md` and `internal-docs/plan/v2-tasks.md` until dogfooding cutover.
