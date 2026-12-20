---
name: verify-tuhdoo
description: Start an isolated tuhdoo daemon from this checkout, health-check it, drive real user workflows across the CLI, REST/SSE API, MCP endpoint, and embedded Web App, save proof outside git, and clean up safely. Use to prove a change works in the running tuhdoo app the way a user or agent experiences it.
---

# Verify tuhdoo

Drive a real, isolated `tuhdoo` daemon built from this checkout to prove user-visible changes work end to end, keep the proof outside git, and stop only what this run started.

Tests, Clippy, formatting, and typechecks remain in `make check`. This skill proves what a user or coding agent actually observes against the running app.

## Surfaces and side-by-side isolation

- **Primary surface:** the single `tuhdoo` binary serving the daemon — embedded Web App (`/`), REST + SSE API (`/api/v1/*`), and Streamable HTTP MCP (`/mcp`) — plus the `tuhdoo` CLI (`add`, `repo`, `mcp`, `info`).
- **Secondary surface:** `site/` (zero-JS Astro marketing and docs site). Not driven by `verify.sh`; verify separately with `npm --prefix site run lint && npm --prefix site run typecheck && npm --prefix site run build` and `npm --prefix site run preview` (stop with `npm --prefix site run preview -- stop`). See `site/AGENTS.md`.
- **Browser UI limitation:** No headless browser driver is installed in this repository. This skill verifies the served Web App HTML, hashed JS/CSS assets, SPA fallback (`/`, `/now`, `/inbox`, `/active`, `/epics`, `/hold`, `/done`, `/settings`, `/t/:repo/:displayId`), REST/SSE API, and Host/Origin/Bearer auth guards. For visual layout or interactive React/keyboard checks (`⌘K`, `C`, `/`, `[`, `?`, `G N/I/A/E/H/D/S`, `J`/`K`, `Enter`/`O`, `⌘↵`, `S`/`P`/`E`/`L`, `X`, `R`, `1`–`6`, `Esc`), open `$TUHDOO_URL` in a real browser or use a browser tool.
- **Side-by-side safety:** Multiple isolated `tuhdoo` daemons can run concurrently when each uses its own `TUHDOO_CONFIG_DIR`, `TUHDOO_DATA_DIR`, seed Git repository, and ephemeral `--bind 127.0.0.1:<port>`.
- **Never touch shared user state:**
  - Never connect to `127.0.0.1:7420` or the user's `~/.config/tuhdoo`, `~/.local/share/tuhdoo`, or `~/Library/Application Support/tuhdoo`.
  - Never run `tuhdoo service install` or `tuhdoo service uninstall` during verification.
  - Never start the isolated daemon with `cwd` inside this `tuhdoo` git checkout (`tuhdoo serve` auto-attaches its working directory).
  - Never kill processes by name (`pkill`/`killall`).

## Before driving

Read [features.md](features.md) beside this file before driving. If any command, endpoint, response shape, or gotcha in `features.md` turns out to be stale during a run, fix `features.md` in the same change.

## 1. Start (isolated from empty)

In a fresh checkout, install frontend dependencies once if `web/node_modules` is missing:

```sh
pnpm --dir web install
```

Build this checkout (`web/dist/` + `tuhdoo` binary), create a temporary run directory under `/tmp/verify-tuhdoo-*` (with isolated `config/`, `data/`, `seed-repo/`, and `proof/`), pre-write `config.toml` with the chosen ephemeral port, start the daemon from `seed-repo`, and wait until `/api/v1/health`, `/`, and `/api/v1/repos` are ready:

```sh
RUN_INFO="$(.agents/skills/verify-tuhdoo/verify.sh start)"
printf '%s\n' "$RUN_INFO"
RUN_DIR="$(printf '%s\n' "$RUN_INFO" | awk -F= '$1=="RUN_DIR"{print $2}')"
source "$RUN_DIR/env.sh"
```

Options for `verify.sh start`:
- `--release`: build and run `target/release/tuhdoo` (with `rust-embed` assets compiled into the binary; debug builds read `web/dist/` from this checkout on disk).
- `--no-build`: skip rebuilding if `web/dist/` and the binary are already up to date.
- `TUHDOO_VERIFY_TOKEN=<secret> .agents/skills/verify-tuhdoo/verify.sh start`: start with Bearer token auth enabled (passed via `TUHDOO_AUTH_TOKEN` env var so the secret does not appear in `ps`).
- `--run-dir <dir>`: use a specific directory outside this git checkout.

Sourcing `"$RUN_DIR/env.sh"` exports `TUHDOO_VERIFY_RUN_DIR`, `TUHDOO_BIN`, `TUHDOO_URL`, `TUHDOO_PORT`, `TUHDOO_PID`, `TUHDOO_CONFIG_DIR`, `TUHDOO_DATA_DIR`, `SEED_REPO`, and `PROOF_DIR`.

## 2. Health check (read-only)

Run this immediately after starting, and again whenever anything looks off. Never drive a daemon this run did not start.

```sh
.agents/skills/verify-tuhdoo/verify.sh health "$RUN_DIR" | tee "$PROOF_DIR/health.txt"
```

This read-only check proves all three conditions:
1. **Up:** `GET /api/v1/health` returns `200` with `ok: true`, `data_ref: "refs/tuhdoo/data"`, and the binary's version.
2. **Started by this run:** `$TUHDOO_PID` is alive (`kill -0`), `daemon.log` confirms it bound `127.0.0.1:$TUHDOO_PORT`, and `GET /api/v1/repos` contains only repositories inside `$RUN_DIR` (including this run's unique `$SEED_REPO`). When the OS/sandbox permits `ps` or `/proc/$PID/exe`, it also confirms the PID's executable/args match this run.
3. **Running this checkout's code:** `$TUHDOO_BIN` is inside this checkout, its SHA-256 matches the binary hash recorded at start (catching rebuild-without-restart), and `GET /` plus its primary `<script>` asset match this checkout's `web/dist/` byte-for-byte.

## 3. Drive and collect proof

Pick the feature(s) in [features.md](features.md) that exercise your change and follow their exact commands through the real user/agent paths (never test-only shortcuts).

Save all proof under `"$PROOF_DIR"` (outside git, under `/tmp/verify-tuhdoo-*`). For every workflow you prove, keep:
- **Health check:** `"$PROOF_DIR/health.txt"`.
- **Actions and responses:** exact CLI stdout, HTTP status + JSON responses, MCP JSON-RPC request/response pairs, and SSE `event: update` frames.
- **Storage side effects:** `git -C "$SEED_REPO" rev-parse refs/tuhdoo/data`, `git -C "$SEED_REPO" ls-tree -r refs/tuhdoo/data`, the stored entity JSON (`git -C "$SEED_REPO" show refs/tuhdoo/data:...`), `git -C "$SEED_REPO" status --short` (must be empty), and `git -C "$SEED_REPO" branch -a` (must show only `main`, never `tuhdoo`).
- **Daemon log:** copy `"$RUN_DIR/daemon.log"` to `"$PROOF_DIR/daemon.log"` (or reference it in `"$RUN_DIR"`).

Always pass `--url "$TUHDOO_URL"` and `--repo "$SEED_REPO"` on CLI commands (`tuhdoo add`, `tuhdoo repo ...`, `tuhdoo mcp`) so offline fallback is disabled and every call hits the live isolated daemon.

## 4. Clean up (keep the proof)

Stop **only** the daemon PID recorded in `"$RUN_DIR/daemon.pid"` (also stop any background SSE `curl` process you started during driving):

```sh
.agents/skills/verify-tuhdoo/verify.sh stop "$RUN_DIR"
```

Verify the proof is still intact and this checkout is clean:

```sh
ls -la "$PROOF_DIR"
git status --short
```
