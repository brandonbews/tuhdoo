#!/usr/bin/env bash
set -euo pipefail

die() {
  echo "seed-demo.sh: error: $*" >&2
  exit 1
}

[[ -n "${TUHDOO_URL:-}" ]] || die "TUHDOO_URL is not set (source \"\$RUN_DIR/env.sh\" first)"
[[ -n "${TUHDOO_VERIFY_RUN_DIR:-}" ]] || die "TUHDOO_VERIFY_RUN_DIR is not set (source \"\$RUN_DIR/env.sh\" first)"

case "$TUHDOO_URL" in
  http://127.0.0.1:7420|http://127.0.0.1:7420/*|http://localhost:7420|http://localhost:7420/*)
    die "refusing to seed default port 7420 ($TUHDOO_URL); use an isolated verify.sh daemon"
    ;;
esac

init_git_repo() {
  local dir="$1"
  local label="$2"
  if [[ -d "$dir/.git" ]]; then
    return 0
  fi
  mkdir -p "$dir"
  git -C "$dir" init -b main --quiet
  printf '# %s\n' "$label" >"$dir/README.md"
  git -C "$dir" add README.md
  GIT_AUTHOR_NAME="verify-tuhdoo" \
    GIT_AUTHOR_EMAIL="verify@local" \
    GIT_COMMITTER_NAME="verify-tuhdoo" \
    GIT_COMMITTER_EMAIL="verify@local" \
    git -C "$dir" -c commit.gpgsign=false commit -m "init $label" --quiet
}

SEED_LEDGER="$TUHDOO_VERIFY_RUN_DIR/seed-ledger.git"
ALPHA_REPO="$TUHDOO_VERIFY_RUN_DIR/alpha-web"
BROKEN_REPO="$TUHDOO_VERIFY_RUN_DIR/broken-sync"
MISSING_REMOTE="$TUHDOO_VERIFY_RUN_DIR/nonexistent-remote.git"

if [[ ! -d "$SEED_LEDGER" ]]; then
  git init --bare --quiet "$SEED_LEDGER"
fi
init_git_repo "$ALPHA_REPO" "alpha-web demo repo"
init_git_repo "$BROKEN_REPO" "broken-sync demo repo"

python3 - "$TUHDOO_URL" "$SEED_LEDGER" "$ALPHA_REPO" "$BROKEN_REPO" "$MISSING_REMOTE" <<'PY'
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

base_url, seed_ledger, alpha_repo, broken_repo, missing_remote = sys.argv[1:6]
token = os.environ.get("TUHDOO_AUTH_TOKEN", "").strip()


def api_call(method, path, body=None, allow_error=False):
    url = base_url.rstrip("/") + path
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, (json.loads(raw) if raw.strip() else None)
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        if allow_error:
            try:
                return e.code, json.loads(raw)
            except Exception:
                return e.code, {"error": raw}
        raise RuntimeError(f"{method} {path} failed with HTTP {e.code}: {raw}") from e


def must(method, path, body=None):
    _, payload = api_call(method, path, body=body, allow_error=False)
    return payload


repos = must("GET", "/api/v1/repos")
if not repos:
    raise RuntimeError("No repositories attached to daemon")
seed_repo_view = next((r for r in repos if r["id"] == "seed-repo"), repos[0])
seed_id = seed_repo_view["id"]

# Idempotent exit if already seeded
if any(r["id"] == "alpha-web" for r in repos) and any(r["id"] == "broken-sync" for r in repos):
    tasks = must("GET", "/api/v1/tasks")
    epics = must("GET", "/api/v1/epics")
    print(
        json.dumps(
            {
                "seeded": False,
                "note": "demo data already present",
                "repos": [r["id"] for r in repos],
                "epics": len(epics),
                "tasks": len(tasks),
            },
            indent=2,
        )
    )
    sys.exit(0)

# 1. Configure repos: seed-repo (emerald + synced), alpha-web (violet + never synced), broken-sync (failing)
must("PATCH", f"/api/v1/repos/{seed_id}", {"color": "#10b981", "ledger_remote": f"file://{seed_ledger}"})

alpha = must("POST", "/api/v1/repos", {"path": alpha_repo})
alpha_id = alpha["id"]
must("PATCH", f"/api/v1/repos/{alpha_id}", {"color": "#a855f7"})

broken = must("POST", "/api/v1/repos", {"path": broken_repo})
broken_id = broken["id"]
must("PATCH", f"/api/v1/repos/{broken_id}", {"color": "#f43f5e", "ledger_remote": f"file://{missing_remote}"})
# Trigger a sync failure against the nonexistent remote so sync.last_error is populated
api_call("POST", f"/api/v1/repos/{broken_id}/sync", allow_error=True)

# 2. Labels (8 in seed-repo + 3 in alpha-web)
seed_labels = [
    ("web", "#10b981"),
    ("sync", "#0ea5e9"),
    ("perf", "#f59e0b"),
    ("security", "#ef4444"),
    ("mcp", "#a855f7"),
    ("docs", "#06b6d4"),
    ("ops", "#6366f1"),
    ("v1.0", "#ec4899"),
]
for name, color in seed_labels:
    must("POST", "/api/v1/labels", {"repo": seed_id, "name": name, "color": color})

for name, color in [("ui", "#a855f7"), ("api", "#0ea5e9"), ("mobile", "#f59e0b")]:
    must("POST", "/api/v1/labels", {"repo": alpha_id, "name": name, "color": color})

# 3. Epics in every status: active, planned, paused, completed
epic_active = must(
    "POST",
    "/api/v1/epics",
    {
        "repo": seed_id,
        "title": "Workspace Shell",
        "description": "## Goal\nBuild the token-driven workspace shell and live store.",
        "status": "active",
        "priority": 1,
        "color": "#10b981",
    },
)
epic_sync = must(
    "POST",
    "/api/v1/epics",
    {
        "repo": seed_id,
        "title": "Sync Hardening",
        "description": "## Scope\nImprove background retry and conflict visibility.",
        "status": "active",
        "priority": 0,
        "color": "#0ea5e9",
    },
)
epic_planned = must(
    "POST",
    "/api/v1/epics",
    {
        "repo": seed_id,
        "title": "Keyboard Navigation",
        "description": "Command palette, pickers, and vim-style list traversal.",
        "status": "planned",
        "priority": 2,
        "color": "#f59e0b",
    },
)
epic_paused = must(
    "POST",
    "/api/v1/epics",
    {
        "repo": seed_id,
        "title": "Offline Export",
        "description": "Paused while ledger format stabilizes.",
        "status": "paused",
        "priority": 3,
        "color": "#64748b",
    },
)
epic_completed = must(
    "POST",
    "/api/v1/epics",
    {
        "repo": seed_id,
        "title": "Hidden Ref Storage",
        "description": "Zero-worktree Git ref storage and HLC merge.",
        "status": "completed",
        "priority": 1,
        "color": "#a855f7",
    },
)
epic_alpha = must(
    "POST",
    "/api/v1/epics",
    {
        "repo": alpha_id,
        "title": "Client Refresh",
        "description": "Cross-repo workspace integration for alpha-web.",
        "status": "active",
        "priority": 1,
        "color": "#a855f7",
    },
)

now_ms = int(time.time() * 1000)

# 4. Tasks in every status (inbox, ready, in_progress, blocked, on_hold, done, cancelled)
#    and every priority (0, 1, 2, 3, null)
t_inprog_1 = must(
    "POST",
    "/api/v1/tasks",
    {
        "repo": seed_id,
        "title": "Coalesce rapid writes before push",
        "description": "- [x] Add trailing debounce window\n- [x] Merge refresh levels\n- [ ] Verify under burst load",
        "status": "in_progress",
        "priority": 0,
        "epic_id": epic_sync["id"],
        "labels": ["sync", "perf"],
    },
)
must(
    "PATCH",
    f"/api/v1/tasks/{t_inprog_1['id']}",
    {
        "repo": seed_id,
        "active_agent": {"name": "codex-2", "machine": "vps-fra1", "started_at": now_ms - 45 * 60 * 1000},
    },
)
must(
    "POST",
    f"/api/v1/tasks/{t_inprog_1['id']}/notes",
    {
        "repo": seed_id,
        "actor": "codex-2",
        "is_agent": True,
        "body": "Trailing debounce coalesces 40 rapid events into a single refresh burst.",
    },
)

t_inprog_2 = must(
    "POST",
    "/api/v1/tasks",
    {
        "repo": seed_id,
        "title": "Persist appearance settings across reloads",
        "description": "- [x] Inline head bootstrap\n- [x] OKLCH adaptive accent\n- [ ] Contrast unit tests\n- [ ] Browser reload check",
        "status": "in_progress",
        "priority": 1,
        "epic_id": epic_active["id"],
        "labels": ["web"],
    },
)
must(
    "PATCH",
    f"/api/v1/tasks/{t_inprog_2['id']}",
    {
        "repo": seed_id,
        "active_agent": {
            "name": "claude-code-1",
            "machine": "dev-mbp",
            "started_at": now_ms - 18 * 60 * 1000,
        },
    },
)
must(
    "POST",
    f"/api/v1/tasks/{t_inprog_2['id']}/notes",
    {
        "repo": seed_id,
        "actor": "claude-code-1",
        "is_agent": True,
        "body": "Wired localStorage bootstrap and live matchMedia listener for system theme.",
    },
)

t_blocked = must(
    "POST",
    "/api/v1/tasks",
    {
        "repo": seed_id,
        "title": "Recover from non-fast-forward push during HLC merge",
        "description": "Waiting on retry policy decision before surfacing sync errors to the footer.",
        "status": "blocked",
        "priority": 0,
        "epic_id": epic_sync["id"],
        "blocked_reason": "Needs decision: retry budget before surfacing an error",
        "blocked_by": [t_inprog_1["id"]],
        "labels": ["sync", "ops"],
    },
)
must(
    "POST",
    f"/api/v1/tasks/{t_blocked['id']}/notes",
    {
        "repo": seed_id,
        "actor": "codex-2",
        "is_agent": True,
        "body": "Decision needed: retry 3 times with backoff (~7s) or keep retrying until back online?",
    },
)

must(
    "POST",
    "/api/v1/tasks",
    {
        "repo": seed_id,
        "title": "Audit every route and query parameter in the URL router for edge cases including long task titles that wrap or truncate gracefully in narrow viewports without clipping headers",
        "description": "Stress-tests truncation and layout stability with a long task title.",
        "status": "ready",
        "priority": 2,
        "epic_id": epic_active["id"],
        "labels": ["web", "docs"],
    },
)

must(
    "POST",
    "/api/v1/tasks",
    {
        "repo": seed_id,
        "title": "Verify multi-label chip wrapping and filter queries",
        "description": "Task carrying eight labels to exercise overflow handling.",
        "status": "ready",
        "priority": 1,
        "epic_id": epic_active["id"],
        "labels": [name for name, _ in seed_labels],
    },
)

must(
    "POST",
    "/api/v1/tasks",
    {
        "repo": seed_id,
        "title": "Unprioritized cleanup task for null priority handling",
        "description": "Verifies tasks with priority=null sort last.",
        "status": "ready",
        "priority": None,
        "epic_id": epic_planned["id"],
        "labels": ["docs"],
    },
)

must(
    "POST",
    "/api/v1/tasks",
    {
        "repo": seed_id,
        "title": "Investigate SSE reconnect after laptop sleep",
        "description": "Captured in inbox for triage.",
        "status": "inbox",
        "priority": None,
        "labels": ["sync"],
    },
)

must(
    "POST",
    "/api/v1/tasks",
    {
        "repo": seed_id,
        "title": "Document keyboard shortcuts in quick reference",
        "description": "Captured in inbox with low priority.",
        "status": "inbox",
        "priority": 3,
        "epic_id": epic_planned["id"],
        "labels": ["docs"],
    },
)

must(
    "POST",
    "/api/v1/tasks",
    {
        "repo": seed_id,
        "title": "Archive snapshot export format",
        "description": "Deferred until storage format settles.",
        "status": "on_hold",
        "priority": 3,
        "epic_id": epic_paused["id"],
        "labels": ["ops"],
    },
)

must(
    "POST",
    "/api/v1/tasks",
    {
        "repo": seed_id,
        "title": "Store repo identity color in meta.json",
        "description": "Completed and synced via hidden ref.",
        "status": "done",
        "priority": 1,
        "epic_id": epic_completed["id"],
        "labels": ["sync", "web"],
    },
)

must(
    "POST",
    "/api/v1/tasks",
    {
        "repo": seed_id,
        "title": "Legacy hash-based routing prototype",
        "description": "Replaced by History API router.",
        "status": "cancelled",
        "priority": 3,
        "epic_id": epic_active["id"],
        "labels": ["web"],
    },
)

# 5. Tasks in second repo (alpha-web) for cross-repo & identity color switching
must(
    "POST",
    "/api/v1/tasks",
    {
        "repo": alpha_id,
        "title": "Adopt OKLCH adaptive tint for repo headers",
        "description": "Verifies repo switch updates identity top bar and monogram.",
        "status": "ready",
        "priority": 1,
        "epic_id": epic_alpha["id"],
        "labels": ["ui"],
    },
)
must(
    "POST",
    "/api/v1/tasks",
    {
        "repo": alpha_id,
        "title": "Capture mobile viewport bug report",
        "description": "Second repo inbox item.",
        "status": "inbox",
        "priority": 2,
        "epic_id": epic_alpha["id"],
        "labels": ["mobile"],
    },
)

# Sync seed-repo to its local bare ledger so last_synced_at and head_oid are populated
must("POST", f"/api/v1/repos/{seed_id}/sync")

final_repos = must("GET", "/api/v1/repos")
final_epics = must("GET", "/api/v1/epics")
final_tasks = must("GET", "/api/v1/tasks")

print(
    json.dumps(
        {
            "seeded": True,
            "repos": [
                {
                    "id": r["id"],
                    "prefix": r["prefix"],
                    "color": r.get("color"),
                    "synced": bool(r["sync"]["last_synced_at"]),
                    "failing": bool(r["sync"]["last_error"]),
                }
                for r in final_repos
            ],
            "epics": len(final_epics),
            "tasks": len(final_tasks),
        },
        indent=2,
    )
)
PY
