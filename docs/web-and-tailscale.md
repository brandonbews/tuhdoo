---
title: Web App & Tailscale
description: Using the embedded tuhdoo Web App for agent supervision, keyboard triage, board and list views, epics, and private Tailscale access on laptop, tablet, and phone.
---

# Web App & Tailscale

tuhdoo embeds a responsive Web App directly inside the single binary. Open it anytime from a terminal:

```sh
tuhdoo open
```

Or go straight to `http://127.0.0.1:7420`. Every view is URL-routed and stays in sync across tabs, CLI commands, and MCP writes over Server-Sent Events (`/api/v1/events`).

## Views

- **Now (`/now`):** Your landing control room. Shows tasks blocked on you (with **Mark ready** and **Answer (`R`)** actions), live agent cards with elapsed timers and latest notes, an inbox preview, the ready queue, and recently completed work.
- **Inbox (`/inbox`):** Single-card keyboard triage stack (`1` Ready, `2` On hold, `3`–`6` priority, `E` epic, `L` labels) with a toggleable list view for bulk triage.
- **Active (`/active`):** Daily workspace with a drag-and-drop **Board** (`Ready`, `In progress`, `Blocked`, plus optional `On hold` column) and a grouped **List**, complete with filters, display preferences, multi-select bulk actions, and search.
- **Task Detail (`/t/:repo/:displayId`):** Opens in a resizable right-hand split pane beside any list or board without losing your place, or expands to a full page (`⌘↵` / `/t/:repo/:displayId/full`). Edit titles, Markdown descriptions (including interactive checkboxes), status, priority, epic, labels, `blocked_by` dependencies, active agent claims, and notes.
- **Epics (`/epics`, `/epics/:repo/:displayId`):** Overview cards with epic display IDs, completion rings, and status filters. Open an epic to edit its Markdown spec, status, priority, color, decision notes, and child tasks.
- **On hold (`/hold`) & Done (`/done`):** Parked tasks and completed/cancelled history, kept out of your daily view until you need them.
- **Settings (`/settings`):** Manage **Appearance**, attached **Repositories** (sync status, private ledger, repo color), **Labels**, and **Access** (auth token).

## Appearance & repo colors

Open **Appearance** from the sidebar footer (or **More → Appearance** on phone), or go to **Settings → Appearance**:

- **Theme:** `Light`, `Dark`, or `System`.
- **Color packs:** `Signal` (emerald accent on neutral surfaces), `Slate` (indigo on cool surfaces), and `Paper` (warm parchment/espresso with green accent).
- **Font profiles:** `System Sans`, `Geometric`, `Editorial`, and `Technical`.
- **Density:** `Compact`, `Default`, or `Comfortable`.
- **Repo colors:** Assign each repository an accent color in **Settings → Repositories**, then pick **Identity** (top identity bar and repo badge only) or **Match repo** (tints surfaces and accents to match the active repo's color).

## Keyboard shortcuts

Press `?` anywhere in the app to open the shortcut reference.

| Key | Action |
|---|---|
| `⌘K` / `Ctrl+K` | Command palette (jump to tasks, epics, views, and actions) |
| `C` | Quick capture (new task in Inbox) |
| `/` | Filter current view or search |
| `[` | Toggle sidebar (or drawer on tablet) |
| `?` | Show keyboard shortcuts |
| `G` then `N` / `I` / `A` / `E` / `H` / `D` / `S` | Go to Now / Inbox / Active / Epics / On hold / Done / Settings |
| `J` / `K` (or `↓` / `↑`) | Move focus down / up |
| `Enter` / `O` | Open focused task in split pane |
| `⌘↵` / `Ctrl+↵` | Expand split pane to full page (or submit note in composer) |
| `S` / `P` / `E` / `L` | Set Status / Priority / Epic / Labels on focused or selected tasks |
| `X` (`Shift+click` for range) | Select tasks for bulk actions |
| `←` / `→` | Move focused board card one column |
| `R` | Answer the first blocked task on **Now** |
| `1`–`6` | Inbox stack triage (`1` Ready, `2` On hold, `3`–`6` Urgent to Low) |
| `Esc` | Close active picker, modal, drawer, or split pane; clear selection |

## Accessing over Tailscale

Because the daemon binds to `127.0.0.1:7420`, use `tailscale serve` to reach it privately from your laptop, tablet, or phone with automatic HTTPS and no open LAN ports:

```sh
tailscale serve --bg --https=7420 http://127.0.0.1:7420
```

That exposes both endpoints across your tailnet:

- **Web App:** `https://<your-host>.<tailnet>.ts.net:7420`
- **Remote MCP:** `https://<your-host>.<tailnet>.ts.net:7420/mcp`

The UI adapts automatically to smaller screens:

- **Tablet (`641–1024px`):** Sidebar and task detail open as drawers, and the three primary Active board columns (`Ready`, `In progress`, `Blocked`) fit side by side without horizontal scrolling.
- **Phone (`≤640px`):** Compact top bar with repo switcher, search, sync status, and `+` quick capture; bottom tab bar (`Now`, `Inbox`, `Active`, `Epics`, `More`); bottom-sheet pickers; single-column Active board with full-size status controls; full-screen task detail with a **Back** header; and long-press or **Select** for bulk actions.

Edits from your phone or laptop write straight to the daemon on your host machine, broadcast live over SSE to every open tab, and push `refs/tuhdoo/data` to your Git remote in the background.
