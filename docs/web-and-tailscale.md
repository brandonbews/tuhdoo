---
title: Web App & Tailscale
description: Using the embedded tuhdoo Web App for fast triage, keyboard navigation, live SSE updates, and private HTTPS access over Tailscale from laptops and phones.
---

# Web App & Tailscale

When you want to visually scan work, triage your inbox, or answer blocked tasks, tuhdoo serves a calm, fast Web App straight out of the same binary — no Node runtime or separate frontend server required.

Open it anytime with:

```sh
tuhdoo open
```

Or visit `http://127.0.0.1:7420` directly.

## Views

- **Inbox:** Quick capture landing zone with one-click **Promote to Ready**, **On Hold**, or **Inspect** actions.
- **Active:** Your daily focus view grouped by **In Progress**, **Blocked / Waiting**, and **Ready**, with an **All / Agents** filter and full-text search.
- **Epics:** Overview cards with circular completion progress rings; click any epic (or pick it from the left rail) to view its scoped tasks.
- **On Hold & Done:** Kept out of your daily view, one click away whenever you want to resume or review completed work.
- **Slide-over Detail Sheet:** Click any task to edit its title, status, priority, epic, blocked reason, Markdown description, active agent attribution, or post notes without losing your scroll position.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `C` | Open floating Quick Capture modal |
| `/` | Focus full-text search |
| `J` / `K` | Move focus down / up through visible tasks |
| `Enter` | Open the focused task's slide-over detail sheet |
| `Esc` | Close any open modal or detail sheet |

Every change — whether from another browser tab, the CLI (`tuhdoo add`), or an agent calling MCP — streams live over Server-Sent Events (`/api/v1/events`).

## Accessing over Tailscale

Because the daemon binds to `127.0.0.1:7420` by default, the cleanest way to reach it from your laptop, phone, or other machines is `tailscale serve`:

```sh
tailscale serve --bg --https=7420 http://127.0.0.1:7420
```

This gives you private HTTPS across your tailnet (with automatic TLS certificates and zero open LAN ports):

- **Web App:** `https://<your-host>.<tailnet>.ts.net:7420`
- **Remote MCP:** `https://<your-host>.<tailnet>.ts.net:7420/mcp`

Edits you make from your phone or laptop hit the live daemon on your host machine immediately (<5 ms), broadcast live to all connected tabs, and push `refs/tuhdoo/data` to GitHub in the background after a short debounce window.

## Running a hosted daemon

The same single binary can run on a VPS, Fly.io, or container host without local source checkouts:

```sh
TUHDOO_AUTH_TOKEN=your-secret-token tuhdoo serve --hosted
```

- `--hosted` binds `0.0.0.0:$PORT` (default `7420`) and refuses to start unless an auth token is supplied via `--token`, `TUHDOO_AUTH_TOKEN`, or `auth_token` in `config.toml`.
- Every `/api/v1/*` (except `/api/v1/health`) and `/mcp` request requires `Authorization: Bearer <token>`.
- Attach repositories directly by remote Git URL (via `POST /api/v1/repos` or `manage_repo(action: "attach")`) — the hosted daemon maintains lightweight bare mirrors under `TUHDOO_DATA_DIR/mirrors` that only fetch and push `refs/tuhdoo/data`.
- Ready-to-use `Dockerfile` and `deploy/fly.toml` manifests are included in the repository root.
