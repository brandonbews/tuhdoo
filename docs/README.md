---
title: tuhdoo documentation
description: Documentation for tuhdoo — a local-first task tracker and MCP daemon backed by a hidden Git ref with an optional embedded Web App.
---

# tuhdoo documentation

tuhdoo is a local-first task tracker built around a single Rust daemon on your machine. Epics, tasks, and notes live in a hidden Git ref (`refs/tuhdoo/data`) that syncs through your existing Git remote — no `TODO.md` files, no per-repo config files, and no third-party tracker to maintain.

## How the pieces fit

- **Daemon:** One background process on `127.0.0.1:7420` manages all of your local repositories and syncs changes in the background.
- **Hidden Git ref:** Data commits directly to `refs/tuhdoo/data` in `.git/objects` without worktrees, branch clutter, or CI triggers.
- **Global MCP endpoint:** Point your coding agents once at `http://127.0.0.1:7420/mcp` to plan epics, claim tasks atomically, and leave notes.
- **Optional Web App:** Open `http://127.0.0.1:7420` (or reach it privately over Tailscale) when you want to triage tasks, check running agents, or unblock work.

## Pages

1. [Getting started](getting-started.md) — install the binary, start the background service, and connect your MCP clients.
2. [Agent workflow & MCP](agent-workflow.md) — task lifecycle, the 9 MCP tools, atomic claiming, and an `AGENTS.md` / `CLAUDE.md` snippet.
3. [Web App & Tailscale](web-and-tailscale.md) — views, appearance, keyboard shortcuts, and private access over Tailscale.
4. [Hidden ref & sync](storage-and-sync.md) — how `refs/tuhdoo/data`, offline HLC merging, SQLite caching, and private ledgers work.
5. [CLI & uninstalling](cli-and-uninstall.md) — CLI commands, local paths, troubleshooting, and clean removal.
