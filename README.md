# tuhdoo (v2 — in progress)

A local-first task tracker for humans and coding agents:

- **One user-level Rust daemon** managing all your repos (`127.0.0.1:7420`, Tailscale-ready).
- **Hidden Git ref storage** (`refs/tuhdoo/data`) synced through your existing remote — zero worktrees, invisible in GitHub Branches and CI.
- **Global Streamable HTTP MCP** (`/mcp`) with a minimal 7-tool surface.
- **Embedded Web App** (`web/`) built into the single binary.

> v1 (Go daemon, TUI, and `refs/heads/tuhdoo`) is archived on the `v1` branch and `v1-archive` tag.
