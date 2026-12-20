---
title: Agent workflow & MCP
description: How coding agents onboard repositories, plan complex projects with Epics and notes, claim tasks atomically, and sync over tuhdoo's nine-tool MCP surface.
---

# Agent workflow & MCP

tuhdoo is designed so the Web App is 100% optional. Coding agents have everything they need over Streamable HTTP MCP (`/mcp`) to onboard repositories, keep living project specs, break work into tasks, record decisions, and sync — without leaving floating planning markdown files inside a repo.

## The nine MCP tools

| Tool | Purpose |
|---|---|
| `manage_repo` | `list` registered repos (including each repo's label catalog), `attach` a local path, `map_ledger` / `unmap_ledger` a private ledger remote, or force `sync`. |
| `list_epics` | List epics with their display IDs (`PREFIX-E1`, `PREFIX-E2`) and live task completion counts (`done_count` / `total_count` / `active_count`). |
| `get_epic` | Read an epic by ULID, display ID (e.g. `TUH-E1`), or title, including its full Markdown spec, chronological decision notes, and child tasks. |
| `upsert_epic` | Create a new epic or update an existing epic (pass ULID or display ID like `TUH-E1`) to edit its Markdown spec, status (`planned`, `active`, `paused`, `completed`), priority, or color. |
| `list_tasks` | Filter tasks by `repo`, `status`, `epic_id` (ULID or display ID like `TUH-E1`), `priority`, `label`, `exclude_label`, `active_only`, or full-text `query` (SQLite FTS5). |
| `get_task` | Read a task by ULID or display ID (e.g. `TUH-14`) along with all chronological notes. |
| `create_task` | Create a task (`inbox` by default, or `ready` / `on_hold`), optionally linked to an epic (`epic_id` accepts ULID or display ID like `TUH-E1`), `labels`, and `blocked_by` prerequisite IDs. |
| `update_task` | Atomically update status, priority, epic (ULID or display ID like `TUH-E1`), `labels`, title, description, `blocked_reason`, `blocked_by`, or `active_agent` — with optional compare-and-set guards (`expected_status`, `expected_active_agent`). |
| `add_note` | Append an immutable progress update, decision, or PR/commit link to any task or epic (by task display ID, epic display ID like `TUH-E1`, or ULID). |

## Planning without floating Markdown files

Use **Epics** as the single durable home for complex project plans:

1. Call `upsert_epic` with the full Markdown architecture, scope, and acceptance criteria in `description` — tuhdoo assigns a sequential epic display ID such as `TUH-E1` alongside its ULID.
2. Call `create_task` for each concrete unit of work, linking `epic_id` (by epic display ID like `TUH-E1` or ULID) and setting `blocked_by` where order matters.
3. Record key architectural decisions or scope changes as notes on the epic (`add_note` with `TUH-E1` or the epic ULID) so future sessions get the complete picture in one `get_epic` call.

## Atomic claiming and execution loop

1. **Discover work:** Call `list_tasks` with `repo` (your workspace root path or repo slug) and `status: "ready"`.
2. **Claim atomically:** Call `update_task` with:
   - `status: "in_progress"`
   - `active_agent: "<agent-name>"`
   - `expected_status: "ready"`
   - `expected_active_agent: null`

   Because writes serialize through the daemon, a competing agent attempting to claim the same task receives a conflict error instead of silently duplicating work.
3. **Checkpoint context:** Use `add_note` for meaningful findings, PR links, or questions.
4. **Block or finish:**
   - If human input is needed, call `update_task` with `status: "blocked"`, a concise `blocked_reason`, and a note explaining the options.
   - When finished, set `status: "done"` (which automatically records `closed_at` and clears `active_agent`).

## Worktrees and multi-machine agents

- **Git worktrees:** Passing any linked worktree path (such as `.claude/worktrees/...`) automatically resolves via `--git-common-dir` back to the primary repository, so parallel worktree agents share one backlog and never create duplicate repo entries.
- **Multi-machine fleets:** Point remote agents at your daemon over Tailscale (`https://<host>.<tailnet>.ts.net:7420/mcp`) for instant atomic claiming across machines with zero git push race window.
