---
title: CLI & uninstalling
description: CLI command reference, local config and log paths, troubleshooting, and clean uninstall steps for tuhdoo.
---

# CLI & uninstalling

tuhdoo is a single Rust binary (`tuhdoo`) with no runtime dependencies beyond `git`.

## Command reference

| Command | Description |
|---|---|
| `tuhdoo serve [--bind 127.0.0.1:7420]` | Run the daemon in the foreground (Web App, REST/SSE API, and `/mcp`). |
| `tuhdoo service install [--bind <addr>]` | Install and start the background user service (`launchd` on macOS, `systemd --user` on Linux). Saves `--bind` to `config.toml` when provided. |
| `tuhdoo service status` | Check whether the background service is running. |
| `tuhdoo service uninstall` | Stop and remove the background service. |
| `tuhdoo open [--url <url>]` | Attach the current Git repo (if inside one) and open the Web App in your browser. |
| `tuhdoo add <title> [--ready] [-p 0..3] [-e <epic>] [-l <label>] [-d <desc>]` | Capture a task from the terminal (writes through the running daemon, or locally if stopped). |
| `tuhdoo repo list` | List registered repositories and any private-ledger mappings. |
| `tuhdoo repo map <ledger-remote>` | Redirect the current repo's backlog to a private Git remote (see [Private-ledger redirects](storage-and-sync.md#private-ledger-redirects)). |
| `tuhdoo repo unmap` | Remove a private-ledger redirect and revert to the repo's own `refs/tuhdoo/data`. |
| `tuhdoo repo sync` | Force an immediate fetch/merge/push of `refs/tuhdoo/data`. |
| `tuhdoo import-v0 [--source <path>] [--ref refs/heads/tuhdoo] [--dry-run]` | Non-destructively migrate tasks and notes from a legacy tuhdoo v0 branch into `refs/tuhdoo/data`. |
| `tuhdoo mcp [--url <url>] [--repo <path>]` | Stdio-to-HTTP MCP proxy for clients without Streamable HTTP support. |
| `tuhdoo info` | Print version, schema version, ref name, and config/cache/mirror paths. |

## Local files & logs

Run `tuhdoo info` to print the exact paths on your machine (overridable via `TUHDOO_CONFIG_DIR` and `TUHDOO_DATA_DIR`):

- **macOS:** `~/Library/Application Support/tuhdoo/` (`config.toml`, `cache.db`, `mirrors/`) and service logs at `~/Library/Logs/tuhdoo.log`.
- **Linux:** `~/.config/tuhdoo/config.toml`, `~/.local/share/tuhdoo/` (`cache.db`, `mirrors/`), and service logs via `journalctl --user -u tuhdoo.service`.

## Troubleshooting

**Daemon not responding**
Check service status, health endpoint, and recent logs:

```sh
tuhdoo service status
curl -fsS http://127.0.0.1:7420/api/v1/health && echo
tail -n 50 ~/Library/Logs/tuhdoo.log              # macOS
# journalctl --user -u tuhdoo.service -n 50       # Linux
```

**Port 7420 already in use**
Reinstall the service on another loopback port and update your MCP URL to match:

```sh
tuhdoo service install --bind 127.0.0.1:7421
```

**Changes not syncing with remote**
Run `tuhdoo repo sync` inside the repository to print the exact Git fetch/push error. Verify your Git remote credentials can reach the ref directly with `git ls-remote origin refs/tuhdoo/data` (or the mapped private remote URL).

**Stale or corrupt local search index**
`cache.db` is strictly a read cache. Run `tuhdoo service uninstall`, remove `cache.db` along with any `cache.db-wal` and `cache.db-shm` sidecar files (path from `tuhdoo info`), and run `tuhdoo service install` to rebuild it from `refs/tuhdoo/data`.

## Uninstalling

tuhdoo never modifies code branches, installs Git hooks, or requires committed repo files.

### Remove from your machine

```sh
# 1. Stop and remove the background service
tuhdoo service uninstall

# 2. If you enabled Tailscale access, disable the proxy
tailscale serve --https=7420 off

# 3. Remove the binary and local config/cache/logs
rm -f ~/.local/bin/tuhdoo
rm -rf ~/Library/Application\ Support/tuhdoo ~/Library/Logs/tuhdoo.log  # macOS
# rm -rf ~/.config/tuhdoo ~/.local/share/tuhdoo                         # Linux
```

Remove the `tuhdoo` entry from your agent harness's global MCP config.

### Delete a repository's hidden ref (optional)

To also remove stored tasks and epics from a repository and its remote:

```sh
git update-ref -d refs/tuhdoo/data
git update-ref -d refs/tuhdoo/remote
git push origin :refs/tuhdoo/data
```
