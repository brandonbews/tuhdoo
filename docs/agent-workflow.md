---
title: Agent workflow & MCP
description: Task lifecycle, the nine MCP tools, atomic claiming, epics, and a copy-paste AGENTS.md snippet for coding agents.
---

# Agent workflow & MCP

Agents can run the full planning and execution workflow over Streamable HTTP MCP (`/mcp`) without anyone opening the Web App or committing planning markdown files into the repo.

## Task lifecycle & priorities

Tasks move through seven statuses:

| Status | Meaning |
|---|---|
| `inbox` | Default for new tasks; waiting for triage. |
| `ready` | Approved and ready for an agent or human to claim. |
| `in_progress` | Actively being worked on (typically with `active_agent` set). |
| `blocked` | Paused on a decision or prerequisite (`blocked_reason` and/or `blocked_by`). |
| `on_hold` | Parked for later; hidden from active queues. |
| `done` | Finished; sets `closed_at` and clears `active_agent` automatically. |
| `cancelled` | Closed without completing; also clears `active_agent`. |

Priorities are integers from `0` to `3` (or `null` when unset): `0` Urgent, `1` High, `2` Medium, `3` Low.

Epics use four statuses: `planned`, `active` (default), `paused`, and `completed`.

## The nine MCP tools

**IDs & repos:** Wherever a tool asks for a task ID, pass either its ULID or its display ID (e.g. `APP-12`). Wherever it asks for an epic ID, pass either its ULID or its epic display ID (e.g. `APP-E1`); `get_epic` also matches by title. Pass `repo` as a local repository path, linked worktree path, or registered slug — read tools query already-registered repos, while write tools auto-attach unregistered local Git repos on first write.

| Tool | Purpose |
|---|---|
| `manage_repo` | `list` registered repos (with each repo's label catalog), `attach` a local path or remote URL, `map_ledger` / `unmap_ledger` a private ledger, or force `sync`. |
| `list_epics` | List epics with display IDs and live task counts (`done_count`, `total_count`, `active_count`). |
| `get_epic` | Read an epic's Markdown spec, chronological decision notes, and child tasks. |
| `upsert_epic` | Create a new epic (omit `id`) or update an existing one's title, Markdown `description`, `status`, `priority`, or `color`. |
| `list_tasks` | Filter tasks by `repo` (or `"all"`), `status`, `epic_id`, `priority`, `label`, `exclude_label`, `active_only`, or full-text `query`. |
| `get_task` | Read a task's full details and chronological notes. |
| `create_task` | Create a task (`inbox` by default, or pass `status`), optionally setting `priority`, `epic_id`, `labels`, `blocked_by`, and `blocked_reason`. |
| `update_task` | Atomically update task fields (`status`, `priority`, `epic_id`, `labels`, `title`, `description`, `blocked_reason`, `blocked_by`, `active_agent`) with optional compare-and-set guards (`expected_status`, `expected_active_agent`). |
| `add_note` | Append an immutable progress update, decision, or PR/commit link to a task or epic. |

## Atomic claiming loop

1. **Find ready work:** Call `list_tasks` with `repo` and `status: "ready"`.
2. **Claim with compare-and-set:** Call `update_task` with:
   - `status: "in_progress"`
   - `active_agent: "<agent-name>"`
   - `expected_status: "ready"`
   - `expected_active_agent: null`

   Writes serialize through the daemon, so if two agents race for the same task, the second gets a conflict error instead of duplicating work.
3. **Checkpoint progress:** Call `add_note` for key findings, PR links, or questions.
4. **Block or finish:**
   - Need human input? Call `update_task` with `status: "blocked"`, a short `blocked_reason`, and a note laying out the options.
   - Done? Call `update_task` with `status: "done"` (which sets `closed_at` and clears `active_agent`).

## Epics for multi-task plans

Keep multi-step specs in an Epic instead of ad-hoc markdown files:

1. Create the epic with `upsert_epic`, putting scope, design notes, and acceptance criteria in `description`.
2. Break work into tasks with `create_task`, linking `epic_id` and setting `blocked_by` where order matters.
3. Log scope or design changes on the epic via `add_note` so future sessions get the full picture in one `get_epic` call.

## Copy-paste snippet for `AGENTS.md` / `CLAUDE.md`

Drop this into a repository's `AGENTS.md` or `CLAUDE.md` so agents follow the same loop automatically:

```markdown
## Tasks (tuhdoo MCP)

Track work in tuhdoo using the `tuhdoo` MCP server (pass the repo root path as `repo`):

- Before starting work, check `list_tasks(repo: "<path>", status: "ready")` or read your assigned task with `get_task`.
- Claim a task atomically before editing code:
  `update_task(id, status: "in_progress", active_agent: "<your-name>", expected_status: "ready", expected_active_agent: null)`.
- Leave concise `add_note` updates for key decisions, blockers, and PR/commit links.
- If blocked on a human decision, set `status: "blocked"` with a short `blocked_reason` and explain the options in a note.
- When finished, set `status: "done"`.
```

## Worktrees and multi-machine agents

- **Git worktrees:** Passing any linked worktree path resolves back to the primary repository automatically, so parallel worktree agents share one backlog without creating duplicate repo entries.
- **Remote machines:** Point agents on other machines at your daemon over Tailscale (`https://<host>.<tailnet>.ts.net:7420/mcp`) for atomic claiming without waiting on Git sync. See [Web App & Tailscale](web-and-tailscale.md#accessing-over-tailscale).
