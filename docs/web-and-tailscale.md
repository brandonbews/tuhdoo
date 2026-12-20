---
title: Web App & Tailscale
description: Using the embedded tuhdoo Web App for live agent supervision, fast triage, board and list views, keyboard navigation, appearance packs, and private HTTPS access over Tailscale from laptops, tablets, and phones.
---

# Web App & Tailscale

When you want to check what agents are running, triage your inbox, or answer blocked tasks, tuhdoo serves a fast, local-first Web App straight out of the same binary — no Node runtime or separate frontend server required.

Open it anytime with:

```sh
tuhdoo open
```

Or visit `http://127.0.0.1:7420` directly.

## Views

Every view is URL-routed, shareable, and synced across tabs in real time over Server-Sent Events (`/api/v1/events`).

- **Now (`/now`):** Your landing control room. Surfaces tasks blocked on you (with **Mark ready** and **Answer (`R`)** actions that open the task's reply composer), live agent cards with elapsed timers and latest notes, inbox triage preview, ready queue, and recently completed work.
- **Inbox (`/inbox`):** Focused single-card triage stack with keyboard actions (**Ready**, **On hold**, **Priority**, **Epic**, **Labels**, **Skip**) plus a toggleable list view for bulk triage.
- **Active (`/active`):** Daily workspace supporting both a drag-and-drop **Board** (`Ready`, `In progress`, `Blocked`, plus optional `On hold` column) and a grouped **List** with filter pills, display preferences, multi-select bulk actions, and full-text search.
- **Epics (`/epics`, `/epics/:repo/:displayId`):** Overview cards with epic display IDs (`TUH-E1`), completion progress rings, and status filters; open any epic to copy its ID and edit its Markdown spec, status, priority, color, decision notes, and scoped task list (legacy `/epics/:id` ULID links redirect cleanly to `/epics/:repo/:displayId`).
- **On hold (`/hold`) & Done (`/done`):** Out of your daily view, one click away to resume paused work or review completed and cancelled history.
- **Task Detail (`/t/:repo/:displayId`):** Opens in a resizable right-hand split pane beside any list or board without losing your scroll position, or expands to a full page (`⌘↵` / `/t/:repo/:displayId/full`). Edit titles, Markdown descriptions with interactive checkboxes, status, priority, epic, labels, `blocked_by` dependencies, active agent claims, and chronological notes.
- **Settings (`/settings`):** Configure **Appearance**, attached **Repositories** (remote sync status, ledger remote, repo identity color), **Labels** catalog, and **Access** (auth token management).

## Appearance & repo identity

Open the **Appearance** popover from the sidebar footer (on desktop/tablet) or **More → Appearance** (on phone), or visit **Settings → Appearance**:

- **Theme mode:** `System`, `Light`, or `Dark`.
- **Color packs:** `Signal` (emerald accent on neutral surfaces), `Slate` (indigo accent on cool surfaces), and `Paper` (warm ink surfaces).
- **Font profiles:** `System`, `Geometric`, `Editorial`, and `Technical`.
- **Density:** `Compact`, `Default`, or `Comfortable`.
- **Repository identity colors:** Assign each repo an accent color in **Settings → Repositories**, displayed as a thin top identity bar and repo badge. Choose **Identity bar** (keeps your chosen color pack accent) or **Adaptive tint** (gently tints interactive accents to the active repo's color).

## Keyboard shortcuts

Press `?` anywhere in the Web App to open the shortcut reference.

| Key | Action |
|---|---|
| `⌘K` / `Ctrl+K` | Open command palette (jump to tasks, epics by `TUH-E1` or title, views, and actions) |
| `C` | Open Quick Capture modal |
| `/` | Search tasks and epics |
| `[` | Collapse / expand sidebar (or toggle drawer on tablet) |
| `?` | Show keyboard shortcuts |
| `G` then `N` / `I` / `A` / `E` / `H` / `D` / `S` | Go to Now / Inbox / Active / Epics / On hold / Done / Settings |
| `J` / `K` (or `↓` / `↑`) | Move focus down / up through visible tasks |
| `Enter` / `O` | Open the focused task in the split pane |
| `⌘↵` / `Ctrl+↵` | Expand split pane to full page (or return to split pane) |
| `S` / `P` / `E` / `L` | Change Status / Priority / Epic / Labels on focused or selected tasks |
| `X` | Toggle task selection (opens bulk action bar) |
| `R` | Answer the primary blocked task on **Now** (opens it and focuses the note composer) |
| `1`–`6` | Trigger Inbox triage actions when in Inbox stack view |
| `Esc` | Close active picker, modal, drawer, split pane, or clear selection |

Every change — whether from another browser tab, the CLI (`tuhdoo add`), or an agent calling MCP — streams live over Server-Sent Events (`/api/v1/events`). If the connection to the daemon drops, a calm reconnecting banner appears and clears automatically when the stream recovers.

## Accessing over Tailscale (laptop, tablet & phone)

Because the daemon binds to `127.0.0.1:7420` by default, the cleanest way to reach it from your laptop, tablet, or phone is `tailscale serve`:

```sh
tailscale serve --bg --https=7420 http://127.0.0.1:7420
```

This gives you private HTTPS across your tailnet (with automatic TLS certificates and zero open LAN ports):

- **Web App:** `https://<your-host>.<tailnet>.ts.net:7420`
- **Remote MCP:** `https://<your-host>.<tailnet>.ts.net:7420/mcp`

The embedded Web App adapts automatically across viewports:

- **Tablet (`641–1024px`):** The sidebar and task detail pane open as drawers over a scrim, and the three primary Active board columns (`Ready`, `In progress`, `Blocked`) fit side by side without horizontal scrolling.
- **Phone (`≤640px`):** A compact top bar (repo switcher, search, sync status, and `+` quick capture) and bottom tab bar (`Now`, `Inbox`, `Active`, `Epics`, `More`) respect device safe areas. Pickers open as bottom sheets without auto-raising the mobile keyboard, Active Board switches one column at a time with full-size status controls on every card, task detail opens full screen with a **Back** header, and long-press or **Select** enables bulk actions above the tab bar.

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
