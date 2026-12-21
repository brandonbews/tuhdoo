---
title: Hidden ref & sync
description: How tuhdoo stores tasks and epics in refs/tuhdoo/data without worktrees, merges offline edits per field, caches locally in SQLite, and maps private ledgers.
---

# Hidden ref & sync

tuhdoo keeps your tasks and epics inside the Git repository they belong to while leaving your code branches, working tree, and GitHub UI untouched.

## Why `refs/tuhdoo/data`

Instead of creating a visible branch under `refs/heads/*`, tuhdoo commits to a custom ref: **`refs/tuhdoo/data`**.

- **Invisible on GitHub:** Never shows up in the branch dropdown or `git branch -a`.
- **No CI or preview noise:** Pushing to a custom ref does not trigger branch-based GitHub Actions, preview deployments, or branch protection rules.
- **No worktrees:** Reads and writes go straight to `.git/objects`, so your checked-out files and Git index are never modified.
- **Reuses your Git credentials:** Fetches and pushes run through your system `git` binary, inheriting SSH keys, macOS Keychain, `gh` credential helpers, and `.gitconfig` rules automatically.

## Layout inside the ref

```text
meta.json                  # Repo prefix, sequence counters, repo color, and label catalog
epics/<ulid>.json          # Per-field HLC-stamped epic record (includes display_id, e.g. APP-E1)
tasks/<ulid>.json          # Per-field HLC-stamped task record (includes display_id, e.g. APP-12)
notes/<entity_ulid>.jsonl  # Append-only JSONL notes, merged by note ID set-union
```

Every task and epic has a stable ULID primary key (`id`) plus a short sequential display ID (`APP-12` for tasks, `APP-E1` for epics).

## Offline sync and merging

Local writes commit immediately to `refs/tuhdoo/data` and update the local SQLite cache in milliseconds. A background worker batches rapid edits and pushes after a ~2.5 s quiet window, backing off automatically when you are offline.

When two machines edit offline and diverge:

1. The daemon fetches `refs/tuhdoo/remote`, finds the common ancestor, and runs a deterministic 3-way merge.
2. **Per-field LWW with Hybrid Logical Clocks (HLC):** Edits to different fields on the same task (such as status on one machine and priority on another) both survive. Collisions on the same field pick the higher `(wall_ms, logical, node)` deterministically.
3. **No silent description overwrites:** If two offline machines rewrite the same description from the same ancestor, the newer HLC wins and the overwritten text is saved automatically as a note.
4. **Display-ID collision recovery:** If two offline machines allocate the same display ID for different entities, the earlier ULID keeps it and the newer one is deterministically renumbered. ULID references never break.
5. **Append-only notes:** Notes merge by ID set-union and sort chronologically.

## Disposable SQLite cache

The daemon maintains a local WAL-mode SQLite index (`cache.db`) with FTS5 full-text search across titles, descriptions, display IDs, labels, and notes. It is strictly a read cache: stop the daemon, delete `cache.db` (plus any `cache.db-wal` / `cache.db-shm` files next to it), and restart anytime to rebuild it cleanly from `refs/tuhdoo/data`.

## Private-ledger redirects

If you want to track work for a public repository without storing tasks on its public remote, map the repository to a separate private Git remote:

```sh
tuhdoo repo map https://github.com/you/private-ledger.git
```

tuhdoo keeps a lightweight bare mirror under its local data directory and syncs only `refs/tuhdoo/data` with that private remote. Nothing is committed to the public repository. Run `tuhdoo repo unmap` to revert to the repository's own ref, or manage mappings from MCP with `manage_repo`.

## Inspecting and debugging the ref

Because `refs/tuhdoo/data` is a standard Git ref, you can inspect it with normal Git commands:

```sh
# List files stored in the hidden ref
git ls-tree -r --name-only refs/tuhdoo/data

# View recent sync commits
git log --oneline -n 5 refs/tuhdoo/data

# Force an immediate fetch/merge/push and surface any remote error
tuhdoo repo sync
```
