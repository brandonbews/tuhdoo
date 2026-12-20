# tuhdoo

A local-first task tracker and MCP daemon for coding agents and humans, backed by a hidden Git ref (`refs/tuhdoo/data`).

- **One lightweight Rust daemon** (`~7 MB` RAM idle) managing all your repositories on a single port (`127.0.0.1:7420`, private HTTPS over Tailscale via `tailscale serve`).
- **Hidden Git ref storage** (`refs/tuhdoo/data`): written directly to `.git/objects` with zero worktrees — invisible in GitHub's Branches UI, never triggers CI or preview deployments, and auto-merges offline edits per field via Hybrid Logical Clocks (HLC).
- **One global MCP endpoint** (`/mcp`): 9 focused tools (`list_tasks`, `get_task`, `create_task`, `update_task`, `add_note`, `list_epics`, `get_epic`, `upsert_epic`, `manage_repo`) with auto-onboarding, Git worktree deduplication, and atomic check-and-set claiming.
- **Optional embedded Web App**: responsive desktop, tablet, and phone UI compiled into the single binary — with a `Now` control room for live agents and blocked tasks, keyboard-driven `Inbox` triage stack, `Active` drag-and-drop board and grouped list, first-class `Epics`, resizable split-pane and full-page task detail, command palette (`⌘K`), color/font/density customization, and live SSE updates.
- **Private-ledger redirects**: map any public repository to a separate private Git remote in daemon config — zero committed `.tuhdoo` or `.mcp.json` files.

## Quick start

```sh
# Build the single binary (requires Rust + pnpm)
pnpm --dir web install
make release
install -m 755 bin/tuhdoo ~/.local/bin/tuhdoo

# Start the user-level background daemon (launchd on macOS / systemd --user on Linux)
tuhdoo service install

# Optional: open the embedded Web App
tuhdoo open

# Optional: expose privately over Tailscale HTTPS for laptop/phone access
tailscale serve --bg --https=7420 http://127.0.0.1:7420
```

Configure your agent harness **once globally**:

```json
{
  "mcpServers": {
    "tuhdoo": {
      "url": "http://127.0.0.1:7420/mcp"
    }
  }
}
```

*(For stdio-only harnesses: `{"command": "tuhdoo", "args": ["mcp"]}`.)*

## Documentation

The full docs live in [`docs/`](docs/README.md) and are published statically by [`site/`](site/):

1. [Getting started](docs/getting-started.md)
2. [Agent workflow & MCP](docs/agent-workflow.md)
3. [Web App & Tailscale](docs/web-and-tailscale.md)
4. [Hidden ref & sync](docs/storage-and-sync.md)
5. [CLI & uninstalling](docs/cli-and-uninstall.md)

## Development

```sh
make check    # Rust fmt, clippy (-D warnings), cargo test, web typecheck/test/build, site lint/typecheck/build
make release  # Builds web/dist, embeds it into target/release/tuhdoo, copies to bin/tuhdoo
```

> tuhdoo v0 (Go daemon, TUI, and visible `refs/heads/tuhdoo` branch) is archived on the `v0` branch and `archive-v0` tag.
