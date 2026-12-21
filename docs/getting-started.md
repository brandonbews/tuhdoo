---
title: Getting started
description: Install the tuhdoo binary, start the background daemon, and connect Claude Code, Codex, Cursor, or any MCP client globally.
---

# Getting started

Set tuhdoo up once on your machine. There is no per-repo `init` step and no config file to commit into your projects.

## 1. Install the binary

### Prebuilt binary (recommended)

Prebuilt tarballs are published on [GitHub Releases](https://github.com/brandonbews/tuhdoo/releases) alongside `checksums.txt`:

| Platform | Archive |
|---|---|
| macOS (Apple Silicon) | `tuhdoo_<version>_darwin_arm64.tar.gz` |
| macOS (Intel) | `tuhdoo_<version>_darwin_amd64.tar.gz` |
| Linux (`x86_64`) | `tuhdoo_<version>_linux_amd64.tar.gz` |
| Linux (`arm64`) | `tuhdoo_<version>_linux_arm64.tar.gz` |

Pick the latest tag from Releases, set `OS` (`darwin` or `linux`) and `ARCH` (`arm64` or `amd64`), and install the binary onto your `PATH`:

```sh
VERSION=v1.0.0-beta.1
OS=darwin   # or linux
ARCH=arm64  # or amd64

curl -fsSL "https://github.com/brandonbews/tuhdoo/releases/download/${VERSION}/tuhdoo_${VERSION}_${OS}_${ARCH}.tar.gz" \
  | tar -xz -C /tmp
mkdir -p ~/.local/bin
install -m 755 /tmp/tuhdoo ~/.local/bin/tuhdoo
rm -f /tmp/tuhdoo
```

Make sure `~/.local/bin` is on your `PATH`.

### Build from source

Requires Rust (`cargo`) and `pnpm`:

```sh
git clone https://github.com/brandonbews/tuhdoo
cd tuhdoo
pnpm --dir web install
make release
mkdir -p ~/.local/bin
install -m 755 bin/tuhdoo ~/.local/bin/tuhdoo
```

## 2. Start the daemon

Install tuhdoo as a user-level background service (`launchd` on macOS, `systemd --user` on Linux):

```sh
tuhdoo service install
```

To run in the foreground instead (useful while testing):

```sh
tuhdoo serve
```

By default the daemon binds to `127.0.0.1:7420` and serves:

- **Web App:** `http://127.0.0.1:7420`
- **Streamable HTTP MCP:** `http://127.0.0.1:7420/mcp`
- **REST & SSE API:** `http://127.0.0.1:7420/api/v1`

## 3. Connect your agents

Configure the single global MCP URL once for whichever harness you use.

### Claude Code

```sh
claude mcp add --transport http --scope user tuhdoo http://127.0.0.1:7420/mcp
```

### Codex

```sh
codex mcp add tuhdoo --url http://127.0.0.1:7420/mcp
```

Or add it directly to `~/.codex/config.toml`:

```toml
[mcp_servers.tuhdoo]
url = "http://127.0.0.1:7420/mcp"
```

### Cursor and generic JSON clients

Add to `~/.cursor/mcp.json` (or your client's global MCP JSON config):

```json
{
  "mcpServers": {
    "tuhdoo": {
      "url": "http://127.0.0.1:7420/mcp"
    }
  }
}
```

### Stdio-only clients

If a client does not support Streamable HTTP MCP yet, use the built-in stdio proxy — it talks to the same running daemon:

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

## 4. Verify it works

Check that the binary and daemon are healthy:

```sh
curl -fsS http://127.0.0.1:7420/api/v1/health && echo
tuhdoo info
```

You should see `{"data_ref":"refs/tuhdoo/data","ok":true,...}` followed by your local config and cache paths.

## 5. Attach your first repo

From inside any local Git repository:

```sh
tuhdoo add "Set up first task"
tuhdoo open
```

You can also let an agent attach a repo with `manage_repo(action: "attach")` — and any MCP write call (`create_task`, `upsert_epic`, `update_task`, `add_note`) auto-attaches an unregistered local Git repo on first write.

Want to keep a public repository's tasks in a separate private repo? See [Private-ledger redirects](storage-and-sync.md#private-ledger-redirects). Ready to put agents to work? Continue to [Agent workflow & MCP](agent-workflow.md).
