---
title: tuhdoo documentation
description: Overview of tuhdoo v2 — a local-first task tracker and MCP daemon for coding agents and humans, backed by a hidden Git ref with an optional embedded Web App.
---

# tuhdoo documentation

tuhdoo is a local-first task tracker designed for coding agents first, with a calm optional Web App for humans.

Instead of floating `TODO.md` files, per-repo config files, or hosted third-party trackers, tuhdoo runs as **one lightweight Rust daemon** on your machine and stores every repository's epics, tasks, and notes inside a **hidden Git ref (`refs/tuhdoo/data`)** that syncs over the Git remote you already have.

## Core ideas

- **Zero per-repo ceremony:** Install the binary once, start one user-level daemon, and point your agent harnesses at one global MCP URL (`http://127.0.0.1:7420/mcp`). Any local Git repo (or linked worktree) auto-attaches on first touch.
- **Hidden Git storage:** Data lives on `refs/tuhdoo/data`, written directly to the Git object database without worktrees. It stays invisible in GitHub's branch dropdown, never triggers CI or preview deployments, and merges offline edits automatically per field using Hybrid Logical Clocks (HLC).
- **100% agent-usable via MCP:** Nine focused tools let agents onboard repos, write living Epic specs, manage dependency-ordered tasks with atomic check-and-set claiming, and record notes — making the UI completely optional.
- **Calm Web App when you want it:** The single binary embeds a fast, responsive Web App with live Server-Sent Events (SSE), keyboard-driven triage, and clean mobile access over Tailscale.

## Reading order

1. [Getting started](getting-started.md) — install the single binary, start the daemon service, and connect your agents once globally.
2. [Agent workflow & MCP](agent-workflow.md) — the nine MCP tools, atomic claiming, Epic specs, and worktree-safe repo auto-onboarding.
3. [Web App & Tailscale](web-and-tailscale.md) — views, keyboard shortcuts, live SSE sync, and private HTTPS access over Tailscale.
4. [Hidden ref & sync](storage-and-sync.md) — how `refs/tuhdoo/data`, per-field HLC merging, SQLite FTS5 caching, and private-ledger redirects work under the hood.
5. [CLI & uninstalling](cli-and-uninstall.md) — every CLI subcommand and how to uninstall with zero trace.
