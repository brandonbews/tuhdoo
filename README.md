# tuhdoo

A local-first task tracker and MCP daemon for coding agents and humans, stored in a hidden Git ref (`refs/tuhdoo/data`).

- **One local Rust daemon** (`127.0.0.1:7420`, ~7 MB RAM idle) shared across all your repositories.
- **Hidden Git ref storage** (`refs/tuhdoo/data`): stored directly in `.git/objects` with no worktrees, invisible in GitHub's branch picker, never triggers CI or preview builds, and auto-merges offline edits per field.
- **One global MCP endpoint** (`/mcp`): 9 tools for epics, tasks, notes, and atomic compare-and-set claiming, with Git worktree deduplication.
- **Optional embedded Web App**: responsive desktop, tablet, and phone UI compiled into the same binary (`Now`, `Inbox`, `Active`, `Epics`, `Settings`), reachable privately over Tailscale.
- **Private-ledger redirects**: store a public repo's tasks in a separate private Git remote with zero files committed to the public repo.

## Quick start

Download the prebuilt binary for your platform from [GitHub Releases](https://github.com/brandonbews/tuhdoo/releases) (macOS and Linux, `arm64` / `amd64`), or [build from source](docs/getting-started.md#build-from-source):

```sh
# Example: macOS Apple Silicon (see docs/getting-started.md for Intel macOS and Linux)
VERSION=v1.0.0-beta.1
curl -fsSL "https://github.com/brandonbews/tuhdoo/releases/download/${VERSION}/tuhdoo_${VERSION}_darwin_arm64.tar.gz" \
  | tar -xz -C /tmp
mkdir -p ~/.local/bin
install -m 755 /tmp/tuhdoo ~/.local/bin/tuhdoo
rm -f /tmp/tuhdoo
```

Start the background daemon (`launchd` on macOS, `systemd --user` on Linux):

```sh
tuhdoo service install
```

Connect your agent harness once globally:

```sh
# Claude Code
claude mcp add --transport http --scope user tuhdoo http://127.0.0.1:7420/mcp

# Codex
codex mcp add tuhdoo --url http://127.0.0.1:7420/mcp
```

For Cursor (`~/.cursor/mcp.json`) or any MCP client that uses JSON config:

```json
{
  "mcpServers": {
    "tuhdoo": {
      "url": "http://127.0.0.1:7420/mcp"
    }
  }
}
```

*(Stdio-only clients can use `{"command": "tuhdoo", "args": ["mcp"]}`.)*

Open the optional Web App inside any Git repository to attach it and view your tasks:

```sh
tuhdoo open
```

## Documentation

Full docs live in [`docs/`](docs/README.md) and are published at [tuhdoo.com](https://tuhdoo.com):

1. [Getting started](docs/getting-started.md) — install, start the daemon, and connect MCP clients.
2. [Agent workflow & MCP](docs/agent-workflow.md) — task lifecycle, the 9 MCP tools, atomic claiming, and an `AGENTS.md` snippet.
3. [Web App & Tailscale](docs/web-and-tailscale.md) — views, keyboard shortcuts, appearance, and private mobile access over Tailscale.
4. [Hidden ref & sync](docs/storage-and-sync.md) — `refs/tuhdoo/data`, offline HLC merging, SQLite cache, and private ledgers.
5. [CLI & uninstalling](docs/cli-and-uninstall.md) — command reference, file/log paths, troubleshooting, and clean removal.

## Development

```sh
pnpm --dir web install && npm --prefix site ci   # first time in a fresh checkout
make check    # Rust fmt, clippy (-D warnings), tests, web checks/build, site lint/typecheck/build
make release  # Builds web/dist, embeds it into target/release/tuhdoo, copies to bin/tuhdoo
```

> tuhdoo v0 (Go daemon, TUI, and visible `refs/heads/tuhdoo` branch) is archived on the `v0` branch and `archive-v0` tag.
