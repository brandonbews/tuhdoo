---
title: Hidden ref & sync
description: How tuhdoo stores per-entity HLC JSON inside hidden refs/tuhdoo/data without worktrees, merges offline edits automatically, and indexes locally in SQLite.
---

# Hidden ref & sync

tuhdoo keeps your coordination data inside the Git repository it plans, while keeping GitHub and your working checkout completely clean.

## Why `refs/tuhdoo/data`

Instead of a regular branch under `refs/heads/*`, tuhdoo commits into a custom Git ref namespace: **`refs/tuhdoo/data`**.

- **Invisible on GitHub:** Does not appear in the branch dropdown or `git branch -a`.
- **Zero CI or preview noise:** Never triggers push-to-branch GitHub Actions, Vercel/Netlify preview builds, or branch-protection rules.
- **Zero worktrees:** Every read and write operates directly on Git blobs, trees, and commits in `.git/objects` (`git cat-file --batch`, `hash-object`, `mktree`, `commit-tree`, `update-ref`). Your checked-out files and index are never touched.
- **Automatic credential inheritance:** Remote `fetch` and `push` use your system `git` binary, so SSH keys, macOS Keychain, `gh` credential helpers, and `.gitconfig` rules work with zero extra setup.

## Object layout inside the ref

```text
meta.json                  # { schema_version: 1, prefix: "TUH", next_seq: 15, next_epic_seq: 3, color: { ... }, labels: { ... } }
epics/<ulid>.json          # Per-field HLC-stamped JSON (includes seq & display_id, e.g. TUH-E1)
tasks/<ulid>.json          # Per-field HLC-stamped JSON (includes seq & display_id, e.g. TUH-14)
notes/<entity_ulid>.jsonl  # Append-only JSONL, merged by note ID set-union
```

Every entity has a stable ULID primary key (`id`); tasks carry a human-friendly sequential display ID (`TUH-14`) and epics carry a distinct sequential display ID (`TUH-E1`). Existing epics written by older versions without `seq` / `display_id` are backfilled deterministically in `(created_at, id)` order.

When syncing a repository across multiple machines, upgrade every machine before setting `meta.json` `color` or relying on persisted epic display IDs — older binaries ignore unknown fields in `meta.json` and `epics/<ulid>.json` and will drop them on their next write.

## Conflict-free offline merging

Local writes commit immediately to `refs/tuhdoo/data` and update the local SQLite cache in milliseconds, while a background worker coalesces rapid edits and pushes after a ~2.5 s quiet window (with exponential backoff if offline).

If two machines edit offline and diverge:

1. The daemon fetches `refs/tuhdoo/remote`, finds the common ancestor via `git merge-base`, and runs a deterministic 3-way merge.
2. **Per-field LWW via Hybrid Logical Clocks (HLC):** Independent field edits on the same task (for example status on one machine, priority on another) both survive. Same-field collisions pick the higher `(wall_ms, logical, node)` deterministically.
3. **No silent description loss:** If two offline replicas concurrently rewrite the same description relative to the common ancestor, the newer HLC wins and the overwritten text is automatically preserved as a deterministic note.
4. **Display-ID collision recovery:** If two offline machines both mint `TUH-14` for different tasks (or `TUH-E1` for different epics), the earlier-created ULID keeps the original ID and the later one is deterministically renumbered to `next_seq` / `next_epic_seq` (ULID links never break).
5. **Notes set-union:** Append-only notes merge by ID without conflict and sort chronologically.

## Disposable SQLite read cache

For instant filtering, epic progress counts, multi-repo views, and full-text search (FTS5 across titles, descriptions, display IDs, labels, and notes), the daemon maintains a local WAL-mode SQLite index (`cache.db`). It is strictly a cache: delete it anytime and tuhdoo rebuilds it cleanly from `refs/tuhdoo/data` on startup.

## Private-ledger redirects

Public repositories do not need to carry their internal roadmap on their public remote. Map a repository in the daemon to any separate private Git remote:

```sh
tuhdoo repo map https://github.com/you/private-ledger.git
```

tuhdoo maintains a lightweight bare mirror under its local data directory and syncs only `refs/tuhdoo/data` with that private remote — zero files are committed to the public repository.
