---
title: Getting started
description: Install the single tuhdoo Rust binary, start the user-level daemon service, and register one global MCP endpoint across all your repositories.
---

# Getting started

Getting tuhdoo running takes three one-time steps. There is no per-repo `init`, no `.mcp.json` to commit into every project, and no visible branch to configure on GitHub.

## 1. Install the binary

Build from source (requires Rust and `pnpm`):

```sh
git clone https://github.com/brandonbews/tuhdoo
cd tuhdoo
pnpm --dir web install
make release
install -m 755 bin/tuhdoo ~/.local/bin/tuhdoo
```

Confirm the install:

```sh
tuhdoo info
```

## 2. Start the user-level daemon

Install tuhdoo as a background service (`launchd` on macOS, `systemd --user` on Linux) so one daemon manages all of your repositories automatically:

```sh
tuhdoo service install
```

Or run it in the foreground while testing:

```sh
tuhdoo serve
```

By default the daemon binds to loopback (`127.0.0.1:7420`), uses under ~10 MB of RAM idle, and serves:

- **Web App:** `http://127.0.0.1:7420`
- **Streamable HTTP MCP:** `http://127.0.0.1:7420/mcp`
- **REST & SSE API:** `http://127.0.0.1:7420/api/v1`

## 3. Connect your agents once globally

Point your agent harness at the single global Streamable HTTP MCP URL:

```json
{
  "mcpServers": {
    "tuhdoo": {
      "url": "http://127.0.0.1:7420/mcp"
    }
  }
}
```

For harnesses that only speak stdio MCP, point them at the built-in proxy subcommand instead (it forwards to the same single daemon):

```json
{
  "mcpServers": {
    "tuhdoo": {
      "command": "tuhdoo",
      "args": ["mcp"]
    }
  }
}
```

## 4. Onboarding any repository

You do not need to run an init command per project:

- **Via agents (automatic):** The first time an agent calls any MCP tool passing a repository path (or linked worktree path), tuhdoo discovers the primary Git repository, registers it in daemon config, fetches any existing `refs/tuhdoo/data` from `origin`, and starts tracking it.
- **Via terminal:** Run `tuhdoo open` or `tuhdoo add "First task"` inside any Git repo to attach it immediately.
- **Private ledger for a public repo:** If you want a public repository's tasks to live in a separate private repo's hidden ref, map it once in the daemon (zero committed files):

```sh
tuhdoo repo map https://github.com/you/private-ledger.git
```

Agents can also do this directly through the `manage_repo` MCP tool. See [Agent workflow & MCP](agent-workflow.md).
