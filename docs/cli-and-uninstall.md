---
title: CLI & uninstalling
description: Complete command reference for the single tuhdoo binary and step-by-step instructions to remove tuhdoo cleanly with zero trace.
---

# CLI & uninstalling

tuhdoo ships as a single Rust binary (`tuhdoo`) with no external runtime dependencies beyond `git`.

## Command reference

| Command | Description |
|---|---|
| `tuhdoo serve [--bind 127.0.0.1:7420] [--hosted] [--token <secret>]` | Run the daemon in the foreground (Web App, REST/SSE API, and `/mcp`). `--hosted` binds `0.0.0.0:$PORT` and requires a bearer token (`--token`, `TUHDOO_AUTH_TOKEN`, or `config.toml`). |
| `tuhdoo service install [--bind ...]` | Install and start the background user service (`launchd` on macOS, `systemd --user` on Linux). |
| `tuhdoo service status` | Check whether the background daemon service is running. |
| `tuhdoo service uninstall` | Stop and remove the background daemon service. |
| `tuhdoo open [--url ...]` | Auto-attach the current Git repo (if inside one) and open the Web App in your browser. |
| `tuhdoo add <title> [--ready] [-p 0..3] [-e <epic>] [-l <label>] [-d <desc>]` | Quickly capture a task from the terminal (talks to the running daemon for instant SSE updates, or writes locally if stopped). |
| `tuhdoo repo list` | List all registered repositories and any private-ledger mappings (routed through the running daemon when available). |
| `tuhdoo repo map <ledger-remote>` | Redirect the current repo's `refs/tuhdoo/data` to a separate private Git remote. |
| `tuhdoo repo unmap` | Remove a private-ledger redirect and revert to the repo's own `refs/tuhdoo/data`. |
| `tuhdoo repo sync` | Force an immediate fetch/merge/push of `refs/tuhdoo/data`. |
| `tuhdoo import-v0 [--source <path>] [--ref refs/heads/tuhdoo] [--dry-run]` | Non-destructively migrate tasks, dependencies, and notes from a legacy tuhdoo v0 `tuhdoo` event branch into `refs/tuhdoo/data`. |
| `tuhdoo mcp [--url ...] [--repo ...]` | Lightweight stdio-to-HTTP MCP proxy for agent harnesses without native Streamable HTTP support. |
| `tuhdoo info` | Print version, schema version, ref name, and config/cache/mirror paths. |

## Local file locations

Run `tuhdoo info` to see exact paths for your OS (overridable via `TUHDOO_CONFIG_DIR` and `TUHDOO_DATA_DIR`):

- **macOS:** `~/Library/Application Support/tuhdoo/` (`config.toml`, `cache.db`, `mirrors/`) and `~/Library/Logs/tuhdoo.log` (when installed as a `launchd` service)
- **Linux:** `~/.config/tuhdoo/config.toml` and `~/.local/share/tuhdoo/` (`cache.db`, `mirrors/`)

## Uninstalling cleanly

Leaving tuhdoo takes no repo surgery — it never modifies your code branches, never installs Git hooks, and never requires committed repo files.

### Remove from your machine

```sh
# 1. Stop and uninstall the background service
tuhdoo service uninstall

# 2. If you exposed it over Tailscale, disable the proxy
tailscale serve --https=7420 off

# 3. Remove the binary, local config/cache, and logs
rm -f ~/.local/bin/tuhdoo
rm -rf ~/Library/Application\ Support/tuhdoo ~/Library/Logs/tuhdoo.log  # macOS
# rm -rf ~/.config/tuhdoo ~/.local/share/tuhdoo                         # Linux
```

Remove the `tuhdoo` entry from your agent harness's global MCP config.

### Retire a repository's hidden ref (optional)

If you also want to delete the stored backlog from a repository and its remote:

```sh
git update-ref -d refs/tuhdoo/data
git update-ref -d refs/tuhdoo/remote
git push origin :refs/tuhdoo/data
```
