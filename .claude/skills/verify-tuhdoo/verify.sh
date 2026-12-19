#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  verify.sh start [--release] [--no-build] [--token <secret>] [--run-dir <dir>]
  verify.sh health <run-dir>
  verify.sh stop <run-dir>

Notes:
  - Always runs an isolated tuhdoo daemon on an ephemeral 127.0.0.1 port with
    temporary TUHDOO_CONFIG_DIR, TUHDOO_DATA_DIR, and seed Git repository.
  - Prefer passing bearer tokens via TUHDOO_VERIFY_TOKEN env var instead of --token.
  - Never touches 127.0.0.1:7420 or the user's real tuhdoo config/data directories.
EOF
}

die() {
  echo "verify.sh: error: $*" >&2
  exit 1
}

find_repo_root() {
  if git rev-parse --show-toplevel >/dev/null 2>&1; then
    git rev-parse --show-toplevel
  else
    local script_dir
    script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    (cd "$script_dir/../../.." && pwd)
  fi
}

find_cargo() {
  if command -v cargo >/dev/null 2>&1; then
    command -v cargo
  elif [[ -x "${HOME}/.cargo/bin/cargo" ]]; then
    echo "${HOME}/.cargo/bin/cargo"
  else
    die "cargo not found in PATH or \$HOME/.cargo/bin/cargo"
  fi
}

sha256_file() {
  python3 - "$1" <<'PY'
import hashlib, sys
with open(sys.argv[1], "rb") as f:
    print(hashlib.sha256(f.read()).hexdigest())
PY
}

realpath_py() {
  python3 - "$1" <<'PY'
import os, sys
print(os.path.realpath(sys.argv[1]))
PY
}

pick_free_port() {
  python3 - <<'PY'
import socket
with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
    s.bind(("127.0.0.1", 0))
    print(s.getsockname()[1])
PY
}

stop_pid() {
  local pid="$1"
  if ! [[ "$pid" =~ ^[0-9]+$ ]]; then
    die "invalid PID in daemon.pid: $pid"
  fi
  if ! kill -0 "$pid" 2>/dev/null; then
    return 0
  fi
  kill -TERM "$pid" 2>/dev/null || true
  local i
  for i in $(seq 1 50); do
    if ! kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
    sleep 0.1
  done
  kill -KILL "$pid" 2>/dev/null || true
  for i in $(seq 1 20); do
    if ! kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
    sleep 0.1
  done
  die "PID $pid did not exit after SIGKILL"
}

cmd_start() {
  local profile="debug"
  local do_build=1
  local token="${TUHDOO_VERIFY_TOKEN:-}"
  local run_dir=""

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --release)
        profile="release"
        shift
        ;;
      --no-build)
        do_build=0
        shift
        ;;
      --token)
        [[ $# -ge 2 ]] || die "--token requires a value"
        token="$2"
        shift 2
        ;;
      --run-dir)
        [[ $# -ge 2 ]] || die "--run-dir requires a path"
        run_dir="$2"
        shift 2
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        die "unknown option for start: $1"
        ;;
    esac
  done

  local repo_root
  repo_root="$(realpath_py "$(find_repo_root)")"

  if [[ -z "$run_dir" ]]; then
    run_dir="$(mktemp -d /tmp/verify-tuhdoo-XXXXXX)"
  else
    mkdir -p "$run_dir"
  fi
  run_dir="$(realpath_py "$run_dir")"

  case "$run_dir" in
    "$repo_root"|"$repo_root"/*)
      die "run-dir ($run_dir) must be outside the git checkout ($repo_root)"
      ;;
  esac

  if [[ -f "$run_dir/daemon.pid" ]]; then
    local existing_pid
    existing_pid="$(cat "$run_dir/daemon.pid")"
    if [[ "$existing_pid" =~ ^[0-9]+$ ]] && kill -0 "$existing_pid" 2>/dev/null; then
      die "daemon already running in $run_dir (PID $existing_pid); stop it first"
    fi
    rm -f "$run_dir/daemon.pid"
  fi

  local bin_path
  if [[ "$profile" == "release" ]]; then
    bin_path="$repo_root/target/release/tuhdoo"
  else
    bin_path="$repo_root/target/debug/tuhdoo"
  fi

  if [[ "$do_build" -eq 1 ]]; then
    [[ -d "$repo_root/web/node_modules" ]] || die "web/node_modules missing; run: pnpm --dir web install"
    command -v pnpm >/dev/null 2>&1 || die "pnpm not found in PATH"
    local cargo_bin
    cargo_bin="$(find_cargo)"
    pnpm --dir "$repo_root/web" build >&2
    if [[ "$profile" == "release" ]]; then
      "$cargo_bin" build --manifest-path "$repo_root/Cargo.toml" --release --bin tuhdoo >&2
    else
      "$cargo_bin" build --manifest-path "$repo_root/Cargo.toml" --bin tuhdoo >&2
    fi
  fi

  [[ -x "$bin_path" ]] || die "built binary not found at $bin_path"
  [[ -f "$repo_root/web/dist/index.html" ]] || die "web/dist/index.html not found; build web assets first"

  local config_dir="$run_dir/config"
  local data_dir="$run_dir/data"
  local seed_repo="$run_dir/seed-repo"
  local proof_dir="$run_dir/proof"
  local log_file="$run_dir/daemon.log"

  mkdir -p "$config_dir" "$data_dir" "$proof_dir"
  chmod 700 "$config_dir"

  if [[ ! -d "$seed_repo/.git" ]]; then
    mkdir -p "$seed_repo"
    git -C "$seed_repo" init -b main --quiet
    printf '# verify-tuhdoo seed repo\n' >"$seed_repo/README.md"
    git -C "$seed_repo" add README.md
    GIT_AUTHOR_NAME="verify-tuhdoo" \
      GIT_AUTHOR_EMAIL="verify@local" \
      GIT_COMMITTER_NAME="verify-tuhdoo" \
      GIT_COMMITTER_EMAIL="verify@local" \
      git -C "$seed_repo" -c commit.gpgsign=false commit -m "init seed repo" --quiet
  fi
  seed_repo="$(realpath_py "$seed_repo")"

  local port
  port="$(pick_free_port)"
  local bind_addr="127.0.0.1:${port}"
  local url="http://${bind_addr}"

  (
    umask 077
    printf 'bind = "%s"\n' "$bind_addr" >"$config_dir/config.toml"
  )

  local bin_sha256
  bin_sha256="$(sha256_file "$bin_path")"

  local pid
  if [[ -n "$token" ]]; then
    (
      cd "$seed_repo"
      exec env \
        TUHDOO_CONFIG_DIR="$config_dir" \
        TUHDOO_DATA_DIR="$data_dir" \
        TUHDOO_AUTH_TOKEN="$token" \
        "$bin_path" serve --bind "$bind_addr" \
        </dev/null >>"$log_file" 2>&1
    ) &
    pid=$!
  else
    (
      cd "$seed_repo"
      exec env -u TUHDOO_AUTH_TOKEN \
        TUHDOO_CONFIG_DIR="$config_dir" \
        TUHDOO_DATA_DIR="$data_dir" \
        "$bin_path" serve --bind "$bind_addr" \
        </dev/null >>"$log_file" 2>&1
    ) &
    pid=$!
  fi

  printf '%s\n' "$pid" >"$run_dir/daemon.pid"

  local env_file="$run_dir/env.sh"
  (
    umask 077
    python3 - "$env_file" "$run_dir" "$repo_root" "$bin_path" "$bin_sha256" "$port" "$url" "$pid" "$config_dir" "$data_dir" "$seed_repo" "$proof_dir" "$token" <<'PY'
import shlex, sys
(
    env_file, run_dir, repo_root, bin_path, bin_sha256,
    port, url, pid, config_dir, data_dir, seed_repo, proof_dir, token
) = sys.argv[1:]
pairs = [
    ("TUHDOO_VERIFY_RUN_DIR", run_dir),
    ("TUHDOO_VERIFY_REPO_ROOT", repo_root),
    ("TUHDOO_BIN", bin_path),
    ("TUHDOO_BIN_SHA256", bin_sha256),
    ("TUHDOO_PORT", port),
    ("TUHDOO_URL", url),
    ("TUHDOO_PID", pid),
    ("TUHDOO_CONFIG_DIR", config_dir),
    ("TUHDOO_DATA_DIR", data_dir),
    ("SEED_REPO", seed_repo),
    ("PROOF_DIR", proof_dir),
]
with open(env_file, "w", encoding="utf-8") as f:
    for k, v in pairs:
        f.write(f"export {k}={shlex.quote(v)}\n")
    if token:
        f.write(f"export TUHDOO_AUTH_TOKEN={shlex.quote(token)}\n")
    else:
        f.write("unset TUHDOO_AUTH_TOKEN\n")
PY
  )

  local ready=0
  local last_err=""
  local i
  for i in $(seq 1 150); do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "verify.sh: daemon exited during startup; log follows:" >&2
      cat "$log_file" >&2 || true
      rm -f "$run_dir/daemon.pid"
      exit 1
    fi
    if last_err="$(( cmd_health "$run_dir" ) 2>&1)"; then
      ready=1
      break
    fi
    sleep 0.1
  done

  if [[ "$ready" -ne 1 ]]; then
    echo "verify.sh: daemon failed readiness check within 15s; cleaning up PID $pid" >&2
    if [[ -n "$last_err" ]]; then
      echo "last health error: $last_err" >&2
    fi
    stop_pid "$pid" || true
    rm -f "$run_dir/daemon.pid"
    cat "$log_file" >&2 || true
    exit 1
  fi

  cat <<EOF
RUN_DIR=$run_dir
TUHDOO_URL=$url
TUHDOO_PID=$pid
SEED_REPO=$seed_repo
PROOF_DIR=$proof_dir
ENV_FILE=$env_file
EOF
}

cmd_health() {
  [[ $# -eq 1 ]] || die "usage: verify.sh health <run-dir>"
  local run_dir
  run_dir="$(realpath_py "$1")"
  local env_file="$run_dir/env.sh"
  local pid_file="$run_dir/daemon.pid"
  local log_file="$run_dir/daemon.log"

  [[ -f "$env_file" ]] || die "missing $env_file (was this run started by verify.sh?)"
  [[ -f "$pid_file" ]] || die "missing $pid_file (daemon not running)"

  # shellcheck disable=SC1090
  source "$env_file"
  local pid
  pid="$(cat "$pid_file")"
  [[ "$pid" == "$TUHDOO_PID" ]] || die "PID mismatch between daemon.pid ($pid) and env.sh ($TUHDOO_PID)"

  if ! kill -0 "$pid" 2>/dev/null; then
    die "daemon PID $pid is not running"
  fi

  case "$TUHDOO_BIN" in
    "$TUHDOO_VERIFY_REPO_ROOT"/*) ;;
    *) die "binary ($TUHDOO_BIN) is outside checkout ($TUHDOO_VERIFY_REPO_ROOT)" ;;
  esac
  [[ -x "$TUHDOO_BIN" ]] || die "binary missing or not executable: $TUHDOO_BIN"

  local current_sha256
  current_sha256="$(sha256_file "$TUHDOO_BIN")"
  if [[ "$current_sha256" != "$TUHDOO_BIN_SHA256" ]]; then
    die "binary changed since daemon start (rebuilt without restart); stop and restart"
  fi

  if [[ -r "/proc/$pid/exe" ]]; then
    local proc_exe
    proc_exe="$(realpath_py "/proc/$pid/exe")"
    [[ "$proc_exe" == "$TUHDOO_BIN" ]] || die "PID $pid executable ($proc_exe) != $TUHDOO_BIN"
  elif ps_args="$(ps -p "$pid" -o args= 2>/dev/null)"; then
    case "$ps_args" in
      *"$TUHDOO_BIN"*"127.0.0.1:${TUHDOO_PORT}"*) ;;
      *) die "PID $pid args ($ps_args) do not match this run's binary and port" ;;
    esac
  fi

  if [[ ! -f "$log_file" ]] || ! grep -Fq "Web UI:  http://127.0.0.1:${TUHDOO_PORT}" "$log_file"; then
    die "daemon.log does not confirm listener on http://127.0.0.1:${TUHDOO_PORT}"
  fi

  local expected_version
  expected_version="$("$TUHDOO_BIN" info | awk 'NR==1 { print $2 }')"

  python3 - "$TUHDOO_URL" "$TUHDOO_VERIFY_REPO_ROOT" "$TUHDOO_VERIFY_RUN_DIR" "$SEED_REPO" "$expected_version" "$TUHDOO_PID" "$TUHDOO_BIN" "${TUHDOO_AUTH_TOKEN:-}" <<'PY'
import json, os, re, sys, urllib.error, urllib.request

url, repo_root, run_dir, seed_repo, expected_version, pid, bin_path, token = sys.argv[1:]

def fetch(path, auth=False):
    req = urllib.request.Request(url + path, method="GET")
    if auth and token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        sys.exit(f"health check failed: GET {path} returned HTTP {e.code}")
    except Exception as e:
        sys.exit(f"health check failed: GET {path} error: {e}")

# 1. API health
status, body = fetch("/api/v1/health")
if status != 200:
    sys.exit(f"health check failed: /api/v1/health returned {status}")
health = json.loads(body.decode("utf-8"))
if health.get("ok") is not True:
    sys.exit(f"health check failed: ok != true ({health})")
if health.get("data_ref") != "refs/tuhdoo/data":
    sys.exit(f"health check failed: unexpected data_ref ({health})")
if health.get("version") != expected_version:
    sys.exit(f"health check failed: version {health.get('version')} != binary version {expected_version}")

# 2. Isolated repo registry proves this run started the answering daemon
status, body = fetch("/api/v1/repos", auth=True)
repos = json.loads(body.decode("utf-8"))
if not isinstance(repos, list) or not repos:
    sys.exit("health check failed: /api/v1/repos returned no attached repositories")
seed_real = os.path.realpath(seed_repo)
run_real = os.path.realpath(run_dir)
found_seed = False
for repo in repos:
    lp = os.path.realpath(repo.get("local_path", ""))
    if lp == seed_real:
        found_seed = True
    if not (lp == run_real or lp.startswith(run_real + os.sep)):
        sys.exit(f"health check failed: daemon has repo outside run_dir ({lp}); refusing to drive")
if not found_seed:
    sys.exit(f"health check failed: seed repo {seed_real} not found in /api/v1/repos")

# 3. Embedded Web App HTML + primary JS asset match this checkout's web/dist/
index_disk_path = os.path.join(repo_root, "web", "dist", "index.html")
with open(index_disk_path, "rb") as f:
    index_disk = f.read()
status, index_live = fetch("/")
if index_live != index_disk:
    sys.exit("health check failed: GET / does not match this checkout's web/dist/index.html")
if b'<div id="root"></div>' not in index_live:
    sys.exit("health check failed: GET / missing React mount point")

match = re.search(rb'<script[^>]+src="([^"]+)"', index_live)
if not match:
    sys.exit("health check failed: could not locate built script asset in index.html")
asset_url_path = match.group(1).decode("utf-8")
asset_rel = asset_url_path.lstrip("/")
asset_disk_path = os.path.join(repo_root, "web", "dist", asset_rel)
with open(asset_disk_path, "rb") as f:
    asset_disk = f.read()
status, asset_live = fetch("/" + asset_rel)
if asset_live != asset_disk:
    sys.exit(f"health check failed: GET /{asset_rel} does not match web/dist/{asset_rel}")

print(json.dumps({
    "ok": True,
    "url": url,
    "pid": int(pid),
    "version": health["version"],
    "data_ref": health["data_ref"],
    "binary": bin_path,
    "seed_repo": seed_real,
    "web_asset": "/" + asset_rel,
    "auth_enabled": bool(token),
}, indent=2))
PY
}

cmd_stop() {
  [[ $# -eq 1 ]] || die "usage: verify.sh stop <run-dir>"
  local run_dir
  run_dir="$(realpath_py "$1")"
  local pid_file="$run_dir/daemon.pid"

  if [[ ! -f "$pid_file" ]]; then
    echo "verify.sh: already stopped ($pid_file not present); proof kept at $run_dir/proof"
    return 0
  fi

  local pid
  pid="$(cat "$pid_file")"
  stop_pid "$pid"
  rm -f "$pid_file"
  echo "verify.sh: stopped PID $pid; proof kept at $run_dir/proof"
}

main() {
  [[ $# -ge 1 ]] || { usage; exit 1; }
  local subcmd="$1"
  shift
  case "$subcmd" in
    start) cmd_start "$@" ;;
    health) cmd_health "$@" ;;
    stop) cmd_stop "$@" ;;
    -h|--help) usage ;;
    *) die "unknown subcommand: $subcmd" ;;
  esac
}

main "$@"
