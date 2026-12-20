# tuhdoo feature map

Run these steps after starting an isolated daemon with `.agents/skills/verify-tuhdoo/verify.sh start`, sourcing `"$RUN_DIR/env.sh"`, and passing `verify.sh health "$RUN_DIR"`.

All proof files go into `"$PROOF_DIR"` (`$RUN_DIR/proof`, outside git). Never point commands at `127.0.0.1:7420` or the checkout's own repository.

### Seeding demo data (`seed-demo.sh`)

To populate an isolated daemon with rich demo data spanning multiple repositories, sync states, epic statuses, task statuses/priorities, agent claims/notes, blocked dependencies, a long title, and an 8-label task, run after sourcing `"$RUN_DIR/env.sh"`:

```sh
.agents/skills/verify-tuhdoo/seed-demo.sh | tee "$PROOF_DIR/seed-demo.json"
```

`seed-demo.sh` creates all additional local Git repos and bare remotes inside `"$TUHDOO_VERIFY_RUN_DIR"` (never touching `127.0.0.1:7420` or the checkout):
- `seed-repo` (`#10b981`, synced to a local bare remote)
- `alpha-web` (`#a855f7`, never synced)
- `broken-sync` (`#f43f5e`, mapped to a nonexistent `file://` ledger remote with sync triggered once to populate `sync.last_error`)

It is safe to re-run against an already seeded daemon (prints a summary without duplicating records).

---

## 1. CLI Quick Capture & Hidden Git Ref Persistence

**What a user sees:** Capture a task from the terminal into a Git repository without modifying the working tree or creating any visible branch. The task appears immediately in the live daemon and is persisted under `refs/tuhdoo/data`.

**Ways a user reaches it:**
- CLI: `tuhdoo add <title> [--ready] [-p 0..3] [-e <epic>] [-l <label>] [-d <desc>]`
- Web App: press `C` (Quick Capture modal) -> `POST /api/v1/tasks`
- MCP: `create_task` tool on `/mcp`

**How to drive it:**

```sh
# 1. Confirm only the isolated seed repo is registered
"$TUHDOO_BIN" repo list --url "$TUHDOO_URL" | tee "$PROOF_DIR/01-repo-list.txt"

# 2. Capture a ready task with priority, description, and labels via the live daemon
"$TUHDOO_BIN" add "Ship verify-tuhdoo proof" \
  --ready -p 1 -l ops,verify -d "Captured through CLI" \
  --repo "$SEED_REPO" --url "$TUHDOO_URL" \
  | tee "$PROOF_DIR/01-cli-add.txt"
# Expected: Created SEE-1 (ready) — Ship verify-tuhdoo proof

# 3. Read the task back from the live REST API
curl -fsS "$TUHDOO_URL/api/v1/tasks?repo=seed-repo&status=ready" \
  | python3 -m json.tool | tee "$PROOF_DIR/01-rest-tasks.json"

# 4. Inspect hidden Git ref storage side effects and working-tree cleanliness
{
  echo "=== rev-parse refs/tuhdoo/data ==="
  git -C "$SEED_REPO" rev-parse refs/tuhdoo/data
  echo "=== ls-tree refs/tuhdoo/data ==="
  git -C "$SEED_REPO" ls-tree -r --name-only refs/tuhdoo/data
  echo "=== meta.json ==="
  git -C "$SEED_REPO" show refs/tuhdoo/data:meta.json
  echo "=== git status --short (must be empty) ==="
  git -C "$SEED_REPO" status --short
  echo "=== git branch -a (must show only main) ==="
  git -C "$SEED_REPO" branch -a
} | tee "$PROOF_DIR/01-git-ref.txt"
```

**What proves it works:**
- `01-cli-add.txt` prints `Created SEE-1 (ready) — Ship verify-tuhdoo proof` (without `(local; daemon not running)`).
- `01-rest-tasks.json` contains `SEE-1` with `status: "ready"`, `priority: 1`, and `labels: ["ops", "verify"]`.
- `01-git-ref.txt` shows a commit SHA at `refs/tuhdoo/data`, `meta.json` and `tasks/<ulid>.json` in its tree, empty `git status --short`, and only `main` in `git branch -a`.

**Gotchas:**
- Always pass `--url "$TUHDOO_URL"` so CLI commands fail loudly instead of silently falling back offline if the daemon dies.
- Display ID prefix is the first three alphanumeric characters of the repo directory name uppercased (`seed-repo` -> `SEE`).
- Keep `TUHDOO_CONFIG_DIR` and `TUHDOO_DATA_DIR` exported (via `source "$RUN_DIR/env.sh"`) whenever running `$TUHDOO_BIN`.

---

## 2. MCP Agent Execution Loop (Epics, Tasks, Atomic Claiming & Notes)

**What a user sees:** A coding agent initializes MCP, discovers the 9 tools, creates an Epic with a Markdown spec, creates a child task, claims it atomically with compare-and-set (`expected_status`, `expected_active_agent`), rejects a competing claim, appends a note, marks it `done`, and reads back updated Epic completion counts — over Streamable HTTP (`/mcp`) or the stdio proxy (`tuhdoo mcp`).

**Ways a user reaches it:**
- Streamable HTTP MCP: `POST /mcp` (JSON-RPC 2.0)
- Stdio MCP proxy: `tuhdoo mcp --url "$TUHDOO_URL/mcp" --repo "$SEED_REPO"`

**How to drive it:**

```sh
# 1. Streamable HTTP MCP full lifecycle (initialize -> tools/list -> upsert_epic ->
#    create_task -> atomic claim -> competing claim conflict -> add_note -> done -> get_epic)
python3 - "$TUHDOO_URL" "$SEED_REPO" "$PROOF_DIR/02-mcp-http.json" <<'PY'
import json, sys, urllib.request

url, repo, out_path = sys.argv[1], sys.argv[2], sys.argv[3]
transcript = []

def rpc(req_id, method, params=None):
    payload = {"jsonrpc": "2.0", "method": method}
    if req_id is not None:
        payload["id"] = req_id
    if params is not None:
        payload["params"] = params
    req = urllib.request.Request(
        f"{url}/mcp",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "Accept": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        raw = resp.read().decode("utf-8")
        parsed = json.loads(raw) if raw.strip() else None
        transcript.append({"request": payload, "status": resp.status, "response": parsed})
        return resp.status, parsed

def call_tool(req_id, name, arguments):
    status, resp = rpc(req_id, "tools/call", {"name": name, "arguments": arguments})
    assert status == 200 and "result" in resp, resp
    res = resp["result"]
    text = res["content"][0]["text"]
    return res["isError"], (json.loads(text) if not res["isError"] else text)

# Handshake
status, init = rpc(1, "initialize", {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "verify", "version": "1"}})
assert status == 200 and init["result"]["serverInfo"]["name"] == "tuhdoo", init

status, notif = rpc(None, "notifications/initialized")
assert status == 202 and notif is None, (status, notif)

status, listed = rpc(2, "tools/list")
tool_names = [t["name"] for t in listed["result"]["tools"]]
assert len(tool_names) == 9, tool_names

# Create Epic
is_err, epic = call_tool(3, "upsert_epic", {
    "repo": repo,
    "title": "MCP Verification Epic",
    "description": "## Spec\nVerify MCP lifecycle end to end.",
    "status": "active",
    "priority": 1,
})
assert not is_err, epic
epic_id = epic["id"]

# Create ready task in Epic
is_err, created = call_tool(4, "create_task", {
    "repo": repo,
    "title": "Claim and finish via MCP",
    "status": "ready",
    "priority": 1,
    "epic_id": epic_id,
    "labels": ["agent"],
})
assert not is_err, created
task_id = created["id"]

# Atomic claim succeeds
is_err, claimed = call_tool(5, "update_task", {
    "repo": repo,
    "id": task_id,
    "status": "in_progress",
    "active_agent": "agent-alpha",
    "expected_status": "ready",
    "expected_active_agent": None,
})
assert not is_err and claimed["status"] == "in_progress", claimed
assert claimed["active_agent"]["name"] == "agent-alpha", claimed

# Competing claim fails CAS conflict
is_err, conflict = call_tool(6, "update_task", {
    "repo": repo,
    "id": task_id,
    "status": "in_progress",
    "active_agent": "agent-beta",
    "expected_status": "ready",
    "expected_active_agent": None,
})
assert is_err is True, f"expected CAS conflict, got: {conflict}"

# Append note
is_err, note = call_tool(7, "add_note", {
    "repo": repo,
    "id": task_id,
    "actor": "agent-alpha",
    "body": "Verified CAS conflict rejection.",
})
assert not is_err and note["actor"] == "agent-alpha", note

# Finish task (clears active_agent and sets closed_at)
is_err, done = call_tool(8, "update_task", {
    "repo": repo,
    "id": task_id,
    "status": "done",
})
assert not is_err and done["status"] == "done" and done["active_agent"] is None and done["closed_at"], done

# Verify Epic progress count updated
is_err, epic_detail = call_tool(9, "get_epic", {"repo": repo, "id": epic_id})
assert not is_err and epic_detail["done_count"] == 1 and epic_detail["total_count"] == 1, epic_detail

with open(out_path, "w", encoding="utf-8") as f:
    json.dump({"tool_names": tool_names, "transcript": transcript}, f, indent=2)
print(f"MCP HTTP loop ok: epic={epic_id} task={created['display_id']} tools={len(tool_names)}")
PY

# 2. Verify stdio proxy (`tuhdoo mcp`) forwards JSON-RPC and default repo header
printf '%s\n%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"ping"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"manage_repo","arguments":{"action":"list"}}}' \
  | "$TUHDOO_BIN" mcp --url "$TUHDOO_URL/mcp" --repo "$SEED_REPO" \
  | tee "$PROOF_DIR/02-mcp-stdio.jsonl"

# 3. Verify epic, task, and notes files landed in refs/tuhdoo/data
git -C "$SEED_REPO" ls-tree -r --name-only refs/tuhdoo/data | tee "$PROOF_DIR/02-git-tree.txt"
```

**What proves it works:**
- `02-mcp-http.json` captures all 9 tool names, `202` on `notifications/initialized`, atomic claim success, `isError: true` on the competing claim, note creation, `done` clearing `active_agent`, and `get_epic` reporting `done_count == 1`.
- `02-mcp-stdio.jsonl` prints two valid JSON-RPC responses including the `seed-repo` entry.
- `02-git-tree.txt` lists `epics/<ulid>.json`, `tasks/<ulid>.json`, and `notes/<ulid>.jsonl` in `refs/tuhdoo/data`.

**Gotchas:**
- Domain errors in `tools/call` (such as CAS conflicts) return HTTP `200` with `result.isError: true`, not JSON-RPC transport errors.
- `notifications/initialized` omits `id` and returns HTTP `202 Accepted` with an empty body.
- When Bearer auth is enabled, include `Authorization: Bearer $TUHDOO_AUTH_TOKEN` on `/mcp` requests (`tuhdoo mcp` automatically reads `TUHDOO_AUTH_TOKEN` from the environment).

---

## 3. REST API & Live SSE Event Stream (Triage & Search)

**What a user sees:** Tasks created in `inbox` can be triaged (`ready` -> `in_progress` -> `done`), tagged with labels, commented on, searched with full-text search (SQLite FTS5), and broadcast in real time over Server-Sent Events (`/api/v1/events`) so open Web App tabs update immediately.

**Ways a user reaches it:**
- Embedded Web App views (`Now`, `Inbox`, `Active` board + list, `Epics`, `On hold`, `Done`, `Settings`, resizable split-pane & full-page task detail at `/t/:repo/:displayId`, `⌘K` command palette, `/` search)
- Direct REST/SSE clients against `/api/v1/*` and `/api/v1/events`

**How to drive it:**

```sh
# 1. Start an SSE listener in the background (auto-exits via --max-time as a safety net)
: >"$PROOF_DIR/03-sse.log"
curl -sS -N --max-time 10 "$TUHDOO_URL/api/v1/events" >"$PROOF_DIR/03-sse.log" &
SSE_PID=$!
sleep 0.3

# 2. Create an inbox task via REST
TASK_JSON="$(curl -fsS -X POST "$TUHDOO_URL/api/v1/tasks" \
  -H "Content-Type: application/json" \
  -d '{"repo":"seed-repo","title":"Triage SSE search check","description":"NeedleToken42 in body","status":"inbox","priority":2}')"
printf '%s\n' "$TASK_JSON" | python3 -m json.tool >"$PROOF_DIR/03-create.json"
TASK_ID="$(printf '%s' "$TASK_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')"

# 3. Promote inbox -> ready and add a label via PATCH
curl -fsS -X PATCH "$TUHDOO_URL/api/v1/tasks/$TASK_ID" \
  -H "Content-Type: application/json" \
  -d '{"repo":"seed-repo","status":"ready","labels":["triage"]}' \
  | python3 -m json.tool >"$PROOF_DIR/03-patch.json"

# 4. Add a note via REST
curl -fsS -X POST "$TUHDOO_URL/api/v1/tasks/$TASK_ID/notes" \
  -H "Content-Type: application/json" \
  -d '{"repo":"seed-repo","actor":"you","body":"Promoted during verification"}' \
  | python3 -m json.tool >"$PROOF_DIR/03-note.json"

# 5. Search via SQLite FTS5 (`q` query parameter)
curl -fsS "$TUHDOO_URL/api/v1/tasks?repo=seed-repo&q=NeedleToken42&label=triage" \
  | python3 -m json.tool | tee "$PROOF_DIR/03-search.json"

# 6. Stop only the SSE curl PID we started and inspect captured events
sleep 0.3
kill "$SSE_PID" 2>/dev/null || true
wait "$SSE_PID" 2>/dev/null || true
cat "$PROOF_DIR/03-sse.log"
```

**What proves it works:**
- `03-patch.json` shows `status: "ready"` and `labels: ["triage"]`.
- `03-note.json` shows the appended note with `actor: "you"`.
- `03-search.json` returns the task matching `NeedleToken42` and label `triage`.
- `03-sse.log` contains `event: update` frames with JSON `data:` payloads emitted for the task and note writes.

**Gotchas:**
- Full-text search parameter is `q` on REST (`GET /api/v1/tasks?q=...`) and `query` on MCP (`list_tasks`).
- Always track and terminate `$SSE_PID` (never `pkill curl`).
- If Bearer auth is enabled, pass `-H "Authorization: Bearer $TUHDOO_AUTH_TOKEN"` (or `?token=...` on `GET /api/v1/events`).

---

## 4. Embedded Web App Serving, SPA Fallback & Auth / Host Guard

**What a user sees:** Visiting the daemon URL serves the React Web App directly from the single binary (no Node runtime), falls back unknown client routes to `index.html`, returns JSON `404` for unknown `/api/*` paths, rejects non-local `Host` / mismatched `Origin` headers with `403` when unauthenticated, and enforces Bearer auth (`401` vs `200`) when configured.

**Ways a user reaches it:**
- `tuhdoo open` or browser at `http://127.0.0.1:<port>` (routes: `/`, `/now`, `/inbox`, `/active`, `/epics`, `/epics/:repo/:displayId`, `/hold`, `/done`, `/settings`, `/t/:repo/:displayId`, `/t/:repo/:displayId/full`)
- Hosted/authenticated mode: `TUHDOO_AUTH_TOKEN=<secret> tuhdoo serve --hosted`

**How to drive it:**

```sh
# 1. Verify SPA root, cache headers, client route fallback, API 404, and Host/Origin guard
{
  echo "=== GET / headers ==="
  curl -sS -D - -o "$PROOF_DIR/04-index.html" "$TUHDOO_URL/"
  echo "=== GET /epics (SPA fallback) ==="
  curl -sS -o /dev/null -w 'HTTP %{http_code} %{content_type}\n' "$TUHDOO_URL/epics"
  echo "=== GET /api/v1/nonexistent (must be JSON 404, not HTML) ==="
  curl -sS -w '\nHTTP %{http_code}\n' "$TUHDOO_URL/api/v1/nonexistent"
  echo "=== Host guard (evil.example must be 403) ==="
  curl -sS -H 'Host: evil.example' -w '\nHTTP %{http_code}\n' "$TUHDOO_URL/api/v1/repos"
  echo "=== Cross-origin guard (Origin mismatch must be 403) ==="
  curl -sS -H 'Origin: http://evil.example' -w '\nHTTP %{http_code}\n' "$TUHDOO_URL/api/v1/repos"
} | tee "$PROOF_DIR/04-web-and-guards.txt"

# 2. Optional: spin up a second side-by-side daemon with Bearer auth to prove 401/200
AUTH_INFO="$(TUHDOO_VERIFY_TOKEN="verify-secret-token" .agents/skills/verify-tuhdoo/verify.sh start --no-build)"
AUTH_DIR="$(printf '%s\n' "$AUTH_INFO" | awk -F= '$1=="RUN_DIR"{print $2}')"
AUTH_URL="$(printf '%s\n' "$AUTH_INFO" | awk -F= '$1=="TUHDOO_URL"{print $2}')"
{
  echo "=== health stays 200 without token ==="
  curl -sS -o /dev/null -w 'HTTP %{http_code}\n' "$AUTH_URL/api/v1/health"
  echo "=== /api/v1/repos without token (must be 401) ==="
  curl -sS -w '\nHTTP %{http_code}\n' "$AUTH_URL/api/v1/repos"
  echo "=== /api/v1/repos with Bearer token (must be 200) ==="
  curl -sS -H 'Authorization: Bearer verify-secret-token' -o /dev/null -w 'HTTP %{http_code}\n' "$AUTH_URL/api/v1/repos"
} | tee "$PROOF_DIR/04-bearer-auth.txt"
.agents/skills/verify-tuhdoo/verify.sh stop "$AUTH_DIR"
```

**What proves it works:**
- `04-web-and-guards.txt` shows `200` + `cache-control: no-cache` on `/`, `200 text/html` on `/epics`, JSON `404` on `/api/v1/nonexistent`, and `403` on both disallowed `Host` and mismatched `Origin`.
- `04-bearer-auth.txt` shows `200` on `/api/v1/health`, `401` on unauthenticated `/api/v1/repos`, and `200` with the Bearer header (and proves two isolated daemons run side by side).

**Gotchas:**
- No headless browser driver is bundled in this repo, so interactive DOM clicks, React state rendering, responsive layouts, and keyboard shortcuts (`⌘K`, `C`, `/`, `[`, `?`, `G N/I/A/E/H/D/S`, `J`/`K`, `Enter`/`O`, `⌘↵`, `S`/`P`/`E`/`L`, `X`, `R`, `1`–`6`, `Esc`) are not exercised by `curl`. Open `$TUHDOO_URL` in a browser or use a browser tool when verifying frontend UI changes.
- Debug builds (`target/debug/tuhdoo`) read `web/dist/` from disk via `rust-embed`, while release builds (`--release` / `make release`) compile `web/dist/` into the binary. Rebuild `web/dist/` after any `web/` change.

---

## 5. Private-Ledger Mapping & Remote Sync

**What a user sees:** A repository's backlog can be redirected to a separate private Git remote (`tuhdoo repo map`) and synced (`tuhdoo repo sync`) without committing any `.tuhdoo` file into the source repository, then unmapped cleanly (`tuhdoo repo unmap`).

**Ways a user reaches it:**
- CLI: `tuhdoo repo map <url>`, `tuhdoo repo sync`, `tuhdoo repo unmap`
- REST: `PATCH /api/v1/repos/{id}`, `POST /api/v1/repos/{id}/sync`
- MCP: `manage_repo` with `action: "map_ledger" | "sync" | "unmap_ledger"`

**How to drive it:**

```sh
# 1. Create a local bare Git repo inside $TUHDOO_VERIFY_RUN_DIR to act as a private ledger remote
LEDGER_REMOTE="$TUHDOO_VERIFY_RUN_DIR/private-ledger.git"
git init --bare --quiet "$LEDGER_REMOTE"

# 2. Map seed-repo to the private ledger remote
"$TUHDOO_BIN" repo map "file://$LEDGER_REMOTE" \
  --repo "$SEED_REPO" --url "$TUHDOO_URL" \
  | tee "$PROOF_DIR/05-repo-map.txt"

# 3. Create a task and force an immediate sync
"$TUHDOO_BIN" add "Synced to private ledger" --ready \
  --repo "$SEED_REPO" --url "$TUHDOO_URL" \
  | tee "$PROOF_DIR/05-add-task.txt"
"$TUHDOO_BIN" repo sync --repo "$SEED_REPO" --url "$TUHDOO_URL" \
  | tee "$PROOF_DIR/05-repo-sync.txt"

# 4. Verify refs/tuhdoo/data arrived in the bare private ledger and seed-repo stayed clean
{
  echo "=== private ledger ref ==="
  git --git-dir "$LEDGER_REMOTE" rev-parse refs/tuhdoo/data
  echo "=== private ledger tree ==="
  git --git-dir "$LEDGER_REMOTE" ls-tree -r --name-only refs/tuhdoo/data
  echo "=== seed-repo status (must be empty; zero committed config files) ==="
  git -C "$SEED_REPO" status --short
} | tee "$PROOF_DIR/05-ledger-proof.txt"

# 5. Unmap the private ledger redirect
"$TUHDOO_BIN" repo unmap --repo "$SEED_REPO" --url "$TUHDOO_URL" \
  | tee "$PROOF_DIR/05-repo-unmap.txt"
```

**What proves it works:**
- `05-repo-map.txt` prints `Mapped seed-repo -> file://.../private-ledger.git (live daemon updated)`.
- `05-repo-sync.txt` prints `Sync seed-repo: pushed (via daemon)` (or `uptodate` if background debounce pushed first).
- `05-ledger-proof.txt` resolves `refs/tuhdoo/data` inside `private-ledger.git` with `meta.json` and `tasks/<ulid>.json`, while `seed-repo` has empty `git status --short`.
- `05-repo-unmap.txt` confirms the redirect was removed.

**Gotchas:**
- The fresh `seed-repo` created by `verify.sh start` has no `origin` remote, so calling `tuhdoo repo sync` before mapping a remote (or adding a local bare `origin`) returns `noremote` — that is expected behavior, not a failure.
- Background sync debounces after ~2.5s; if you wait longer than 2.5s between `add` and `sync`, `repo sync` will report `uptodate` instead of `pushed` (and the bare ledger will already contain `refs/tuhdoo/data`).

---

## Other surfaces not mapped above

- **Static docs site (`site/`):** Verify with `npm --prefix site run lint && npm --prefix site run typecheck && npm --prefix site run build` (enforces zero JavaScript in `site/dist/`). Preview locally with `npm --prefix site run preview` and stop with `npm --prefix site run preview -- stop`.
- **Legacy migration (`tuhdoo import-v0`):** Requires a repository seeded with a legacy `refs/heads/tuhdoo` event branch; not seeded by `verify.sh start`.
- **OS background service (`tuhdoo service install/status/uninstall`):** Modifies real `launchd` / `systemd --user` state; never invoke during isolated verification.
