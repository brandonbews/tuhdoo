# tuhdoo

Local-first task tracker and MCP daemon backed by a hidden Git ref (`refs/tuhdoo/data`). One Rust binary (`crates/tuhdoo-cli`) embeds the Web App (`web/`), serves the REST/SSE API and Streamable HTTP MCP (`/mcp`), and syncs per-entity JSON + HLC records directly into Git without worktrees. `site/` is the zero-JS Astro marketing & docs site rendering `docs/`.

## Building and testing

- `make check` runs Rust formatting, Clippy (`-D warnings`), `cargo test --workspace`, `web/` typecheck, unit tests (`pnpm --dir web test`), & build, and `site/` Biome lint, `astro check`, and zero-JS static build.
- `make release` builds `web/dist/`, embeds it into `target/release/tuhdoo`, and copies the binary to `bin/tuhdoo`.
- In a fresh checkout, run `pnpm --dir web install` and `npm --prefix site ci` before `make check`.
- The site in `site/` has its own commands and rules: `site/AGENTS.md`.

## Docs

`docs/` is published content: `site/` renders it directly as GitHub-flavored Markdown with relative `.md` links, and frontmatter holds only `title` and `description`.

## Workspace layout

- `crates/tuhdoo-core`: Pure domain types, ULID, HLC, per-field CRDT merge, display-ID collision resolution.
- `crates/tuhdoo-git`: Zero-worktree Git object plumbing for `refs/tuhdoo/data`, worktree dedup, bare mirrors, and background sync.
- `crates/tuhdoo-store`: Disposable SQLite query cache (WAL + FTS5) and daemon config/repo registry.
- `crates/tuhdoo-server`: Axum HTTP server (REST + SSE + 9-tool Streamable HTTP MCP + `rust-embed` UI).
- `crates/tuhdoo-cli`: Single `tuhdoo` CLI entrypoint (`serve`, `service`, `open`, `add`, `repo`, `import-v0`, `mcp`, `info`).
- `web/`: Vite + React + TypeScript embedded Web App.
- `docs/` & `site/`: Public GFM docs and zero-JS Astro static site.
