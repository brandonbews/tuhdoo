// Repeatable screenshot capture for tuhdoo.com.
// Builds the Web App and tuhdoo binary from this checkout, starts an isolated
// daemon on an ephemeral loopback port with temporary config/data/git repos,
// seeds public-safe demo data, and captures 6 HiDPI (2x) WebP screenshots
// (Now desktop, Active board + split detail, and Now mobile in Signal Dark &
// Signal Light) via headless Chrome/Chromium CDP with zero npm dependencies.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const SCRIPT_DIR = import.meta.dirname;
const SITE_DIR = path.resolve(SCRIPT_DIR, "..");
const REPO_ROOT = path.resolve(SITE_DIR, "..");
const DEFAULT_OUT_DIR = path.join(SITE_DIR, "public", "screenshots");
const MAX_STDERR_BYTES = 16 * 1024;

const VIEWPORTS = {
  desktop: { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false },
  mobile: { width: 390, height: 820, deviceScaleFactor: 2, mobile: true },
};

const WEBP_QUALITY = 88;

function requireArgValue(argv, index, flag) {
  const value = argv[index];
  if (!value || value.startsWith("-")) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

function parseArgs(argv) {
  const opts = {
    build: true,
    outDir: DEFAULT_OUT_DIR,
    chromeBin: process.env.CHROME_BIN || "",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--no-build") {
      opts.build = false;
    } else if (arg === "--out-dir") {
      opts.outDir = path.resolve(requireArgValue(argv, ++i, "--out-dir"));
    } else if (arg === "--chrome") {
      opts.chromeBin = requireArgValue(argv, ++i, "--chrome");
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        [
          "Usage: node site/scripts/capture-screenshots.mjs [options]",
          "",
          "Options:",
          "  --no-build          Skip pnpm web build and cargo build",
          "  --out-dir <dir>     Output directory (default: site/public/screenshots)",
          "  --chrome <path>     Path to Chrome/Chromium executable (or set CHROME_BIN)",
          "  -h, --help          Show this help",
        ].join("\n"),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function commandExists(name) {
  try {
    return execFileSync("which", [name], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function findCargo() {
  const inPath = commandExists("cargo");
  if (inPath) return inPath;
  const homeCargo = path.join(os.homedir(), ".cargo", "bin", "cargo");
  if (fs.existsSync(homeCargo)) return homeCargo;
  throw new Error("cargo not found in PATH or ~/.cargo/bin/cargo");
}

function findPlaywrightChromium() {
  const cacheRoots = [
    path.join(os.homedir(), "Library", "Caches", "ms-playwright"),
    path.join(os.homedir(), ".cache", "ms-playwright"),
  ];
  const candidates = [];
  for (const root of cacheRoots) {
    if (!fs.existsSync(root)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(root);
    } catch {
      continue;
    }
    const chromiumDirs = entries
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
    for (const dir of chromiumDirs) {
      const base = path.join(root, dir);
      candidates.push(
        path.join(
          base,
          "chrome-mac-arm64",
          "Google Chrome for Testing.app",
          "Contents",
          "MacOS",
          "Google Chrome for Testing",
        ),
        path.join(
          base,
          "chrome-mac",
          "Chromium.app",
          "Contents",
          "MacOS",
          "Chromium",
        ),
        path.join(base, "chrome-linux", "chrome"),
        path.join(base, "chrome-linux64", "chrome"),
      );
    }
  }
  return candidates.find((p) => fs.existsSync(p)) || "";
}

function findChrome(explicit) {
  if (explicit) {
    if (!fs.existsSync(explicit)) {
      throw new Error(`Chrome binary not found at ${explicit}`);
    }
    return explicit;
  }
  const fixedPaths = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  for (const p of fixedPaths) {
    if (fs.existsSync(p)) return p;
  }
  const pw = findPlaywrightChromium();
  if (pw) return pw;
  for (const bin of [
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
  ]) {
    const found = commandExists(bin);
    if (found) return found;
  }
  throw new Error(
    "No Chrome/Chromium binary found. Install Chrome/Chromium or pass --chrome /path/to/chrome.",
  );
}

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Failed to allocate ephemeral port")));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

function runGit(cwd, args) {
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_AUTHOR_NAME: "Demo Maintainer",
    GIT_AUTHOR_EMAIL: "demo@example.com",
    GIT_COMMITTER_NAME: "Demo Maintainer",
    GIT_COMMITTER_EMAIL: "demo@example.com",
  };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;

  execFileSync("git", args, { cwd, stdio: "pipe", env });
}

function createDemoGitRepo(reposDir, remotesDir, name) {
  const bareDir = path.join(remotesDir, `${name}.git`);
  const repoDir = path.join(reposDir, name);
  fs.mkdirSync(bareDir, { recursive: true });
  fs.mkdirSync(repoDir, { recursive: true });

  runGit(bareDir, ["init", "--bare", "--quiet"]);
  runGit(repoDir, ["init", "-b", "main", "--quiet"]);
  fs.writeFileSync(path.join(repoDir, "README.md"), `# ${name}\n`, "utf8");
  runGit(repoDir, ["add", "README.md"]);
  runGit(repoDir, [
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "Initial commit",
    "--quiet",
  ]);
  runGit(repoDir, ["remote", "add", "origin", bareDir]);
  runGit(repoDir, ["push", "-u", "origin", "main", "--quiet"]);

  return fs.realpathSync(repoDir);
}

function createTailBuffer(stream) {
  let buf = "";
  stream?.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    if (buf.length > MAX_STDERR_BYTES) {
      buf = buf.slice(-MAX_STDERR_BYTES);
    }
  });
  return () => buf.trim();
}

function hasExited(proc) {
  return proc.exitCode !== null || proc.signalCode !== null;
}

function formatExitStatus(proc) {
  return proc.signalCode
    ? `signal ${proc.signalCode}`
    : `code ${proc.exitCode}`;
}

async function apiJson(baseUrl, method, apiPath, body) {
  const init = {
    method,
    headers:
      body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  };
  const res = await fetch(`${baseUrl}${apiPath}`, init);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${method} ${apiPath} failed (${res.status}): ${text}`);
  }
  return res.json();
}

function assertReposContainedInRunDir(repos, runDir) {
  const runReal = fs.realpathSync(runDir);
  for (const repo of repos) {
    const lp = fs.realpathSync(repo.local_path);
    if (lp !== runReal && !lp.startsWith(runReal + path.sep)) {
      throw new Error(
        `Safety check failed: daemon returned repo outside temp dir (${lp})`,
      );
    }
  }
}

async function waitForDaemon(
  baseUrl,
  daemonProc,
  getDaemonStderr,
  runDir,
  timeoutMs = 15000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (hasExited(daemonProc)) {
      const stderr = getDaemonStderr();
      throw new Error(
        `tuhdoo daemon exited early (${formatExitStatus(daemonProc)})${stderr ? `:\n${stderr}` : ""}`,
      );
    }
    let repos = null;
    try {
      const health = await apiJson(baseUrl, "GET", "/api/v1/health");
      if (health?.ok === true) {
        const list = await apiJson(baseUrl, "GET", "/api/v1/repos");
        if (Array.isArray(list) && list.length > 0) {
          repos = list;
        }
      }
    } catch {
      // Retry until daemon listens and finishes initial attach.
    }
    if (repos) {
      assertReposContainedInRunDir(repos, runDir);
      return repos;
    }
    await sleep(100);
  }
  const stderr = getDaemonStderr();
  throw new Error(
    `Timed out waiting for tuhdoo daemon at ${baseUrl}${stderr ? `:\n${stderr}` : ""}`,
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForExit(proc, timeoutMs) {
  if (hasExited(proc)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      proc.off("exit", onExit);
      resolve(false);
    }, timeoutMs);
    timer.unref?.();
    proc.once("exit", onExit);
  });
}

async function stopChild(proc) {
  if (!proc || hasExited(proc)) return;
  try {
    proc.kill("SIGTERM");
  } catch {
    return;
  }
  if (await waitForExit(proc, 5000)) return;
  try {
    proc.kill("SIGKILL");
  } catch {
    return;
  }
  await waitForExit(proc, 2000);
}

async function seedDemoData(baseUrl, apiRepoPath, webRepoPath) {
  const initialRepos = await apiJson(baseUrl, "GET", "/api/v1/repos");
  const apiRepo =
    initialRepos.find((r) => fs.realpathSync(r.local_path) === apiRepoPath) ??
    (await apiJson(baseUrl, "POST", "/api/v1/repos", { path: apiRepoPath }));
  const webRepo = await apiJson(baseUrl, "POST", "/api/v1/repos", {
    path: webRepoPath,
  });

  await apiJson(
    baseUrl,
    "PATCH",
    `/api/v1/repos/${encodeURIComponent(apiRepo.id)}`,
    {
      color: "#10b981",
    },
  );
  await apiJson(
    baseUrl,
    "PATCH",
    `/api/v1/repos/${encodeURIComponent(webRepo.id)}`,
    {
      color: "#0ea5e9",
    },
  );

  const labelDefs = [
    { repo: apiRepo.id, name: "auth", color: "#a855f7" },
    { repo: apiRepo.id, name: "security", color: "#f43f5e" },
    { repo: apiRepo.id, name: "perf", color: "#f59e0b" },
    { repo: apiRepo.id, name: "database", color: "#0ea5e9" },
    { repo: apiRepo.id, name: "api", color: "#10b981" },
    { repo: webRepo.id, name: "ui", color: "#6366f1" },
    { repo: webRepo.id, name: "a11y", color: "#14b8a6" },
    { repo: webRepo.id, name: "perf", color: "#f59e0b" },
  ];
  for (const label of labelDefs) {
    await apiJson(baseUrl, "POST", "/api/v1/labels", label);
  }

  const authEpic = await apiJson(baseUrl, "POST", "/api/v1/epics", {
    repo: apiRepo.id,
    title: "Session Hardening",
    description:
      "Rotate refresh tokens, enforce PKCE S256, and tighten session audit trails.",
    status: "active",
    priority: 1,
    color: "#10b981",
  });

  const cmdEpic = await apiJson(baseUrl, "POST", "/api/v1/epics", {
    repo: webRepo.id,
    title: "Command Palette",
    description:
      "Keyboard-first navigation, fuzzy action ranking, and resilient live search.",
    status: "active",
    priority: 1,
    color: "#0ea5e9",
  });

  // API-1: Featured in-progress task with live agent, checklist, and human+agent notes.
  const api1 = await apiJson(baseUrl, "POST", "/api/v1/tasks", {
    repo: apiRepo.id,
    title: "Rotate refresh tokens with grace window",
    description: [
      "Replace static refresh tokens with single-use rotating tokens and a 30s reuse grace window for concurrent tabs.",
      "",
      "- [x] Store `token_family_id` in `refresh_sessions`",
      "- [x] Revoke token family on replay past the grace window",
      "- [ ] Add concurrent tab refresh integration test",
    ].join("\n"),
    status: "in_progress",
    priority: 1,
    epic_id: authEpic.id,
    labels: ["auth", "security"],
  });
  const frozenDisplayNow = api1.created_at + (14 * 60 + 22) * 1000;
  await apiJson(
    baseUrl,
    "PATCH",
    `/api/v1/tasks/${encodeURIComponent(api1.id)}`,
    {
      repo: apiRepo.id,
      active_agent: {
        name: "claude-opus",
        machine: "dev-workstation",
        started_at: api1.created_at,
      },
    },
  );
  await apiJson(
    baseUrl,
    "POST",
    `/api/v1/tasks/${encodeURIComponent(api1.id)}/notes`,
    {
      repo: apiRepo.id,
      actor: "maya",
      is_agent: false,
      body: "Keep the grace window configurable via `AUTH_REFRESH_GRACE_SECS` for staging.",
    },
  );
  await apiJson(
    baseUrl,
    "POST",
    `/api/v1/tasks/${encodeURIComponent(api1.id)}/notes`,
    {
      repo: apiRepo.id,
      actor: "claude-opus",
      is_agent: true,
      body: "Added `AUTH_REFRESH_GRACE_SECS` (default 30s). Replay revocation tests pass; writing the concurrent race test next.",
    },
  );

  // API-2: Blocked "Needs You" task with clear architectural decision question and dependency link.
  const api2 = await apiJson(baseUrl, "POST", "/api/v1/tasks", {
    repo: apiRepo.id,
    title: "Enforce PKCE S256 for OAuth clients",
    description:
      "Require S256 code challenges on `/v1/oauth/authorize` and retire legacy `plain` challenges across public clients.",
    status: "blocked",
    priority: 0,
    epic_id: authEpic.id,
    blocked_reason: "Confirm legacy SDK fallback window",
    blocked_by: [api1.id],
    labels: ["auth", "api"],
  });
  await apiJson(
    baseUrl,
    "POST",
    `/api/v1/tasks/${encodeURIComponent(api2.id)}/notes`,
    {
      repo: apiRepo.id,
      actor: "claude-opus",
      is_agent: true,
      body: "Mobile SDKs (`v2.4`, `v2.5`) still send `plain` challenges. Allow a 14-day deprecation header, or enforce `S256` immediately?",
    },
  );

  // WEB-1: Second live agent task.
  const web1 = await apiJson(baseUrl, "POST", "/api/v1/tasks", {
    repo: webRepo.id,
    title: "Add keyboard-first command palette",
    description: [
      "Wire `Cmd+K` palette with prefix ranking, roving focus, and zero layout shift across mobile and desktop viewports.",
      "",
      "- [x] Fuzzy matcher prioritizing word-boundary prefix hits",
      "- [x] Keyboard navigation with `aria-activedescendant`",
      "- [ ] Recent command history persisted per workspace",
      "- [ ] Snapshot tests for dark and light contrast tokens",
    ].join("\n"),
    status: "in_progress",
    priority: 1,
    epic_id: cmdEpic.id,
    labels: ["ui", "a11y"],
  });
  await apiJson(
    baseUrl,
    "PATCH",
    `/api/v1/tasks/${encodeURIComponent(web1.id)}`,
    {
      repo: webRepo.id,
      active_agent: {
        name: "codex-agent",
        machine: "build-runner",
        started_at: frozenDisplayNow - (6 * 60 + 8) * 1000,
      },
    },
  );
  await apiJson(
    baseUrl,
    "POST",
    `/api/v1/tasks/${encodeURIComponent(web1.id)}/notes`,
    {
      repo: webRepo.id,
      actor: "codex-agent",
      is_agent: true,
      body: "Roving focus and prefix scoring are green across 18 unit tests. Wiring workspace history persistence next.",
    },
  );

  // Ready tasks (Up Next + Ready column).
  const readyTasks = [
    {
      repo: apiRepo.id,
      title: "Add p95 query latency histograms to /metrics",
      status: "ready",
      priority: 1,
      epic_id: authEpic.id,
      labels: ["perf"],
    },
    {
      repo: webRepo.id,
      title: "Debounce live filter search on SSE updates",
      status: "ready",
      priority: 1,
      epic_id: cmdEpic.id,
      labels: ["ui", "perf"],
    },
    {
      repo: apiRepo.id,
      title: "Add composite index on audit_events",
      status: "ready",
      priority: 2,
      labels: ["database", "perf"],
    },
    {
      repo: webRepo.id,
      title: "Audit focus rings on keyboard-only table rows",
      status: "ready",
      priority: 2,
      labels: ["a11y"],
    },
    {
      repo: apiRepo.id,
      title: "Rate-limit magic link requests per subnet",
      status: "ready",
      priority: 2,
      labels: ["security", "api"],
    },
  ];
  for (const task of readyTasks) {
    await apiJson(baseUrl, "POST", "/api/v1/tasks", task);
  }

  // Inbox tasks waiting for triage.
  const inboxTasks = [
    {
      repo: apiRepo.id,
      title: "Support webhook signature rotation with dual secrets",
      status: "inbox",
    },
    {
      repo: webRepo.id,
      title: "Add copy-as-curl to failed request inspector",
      status: "inbox",
    },
    {
      repo: apiRepo.id,
      title: "Emit structured JSON logs on pool saturation",
      status: "inbox",
    },
    {
      repo: webRepo.id,
      title: "Remember last-used sort order per saved filter",
      status: "inbox",
    },
  ];
  for (const task of inboxTasks) {
    await apiJson(baseUrl, "POST", "/api/v1/tasks", task);
  }

  // Done today tasks for realistic epic progress rings and Now footer.
  const doneTasks = [
    {
      repo: apiRepo.id,
      title: "Validate JWT audience claims against configured issuer allowlist",
      status: "done",
      priority: 1,
      epic_id: authEpic.id,
      labels: ["auth", "security"],
    },
    {
      repo: apiRepo.id,
      title: "Add automatic connection pool warm-up on daemon boot",
      status: "done",
      priority: 2,
      epic_id: authEpic.id,
      labels: ["database"],
    },
    {
      repo: webRepo.id,
      title: "Extract accessible roving-tabindex hook for toolbars",
      status: "done",
      priority: 2,
      epic_id: cmdEpic.id,
      labels: ["a11y"],
    },
  ];
  for (const task of doneTasks) {
    await apiJson(baseUrl, "POST", "/api/v1/tasks", task);
  }

  // Sync both repos to their local bare origins so the sidebar shows a healthy synced state.
  await apiJson(
    baseUrl,
    "POST",
    `/api/v1/repos/${encodeURIComponent(apiRepo.id)}/sync`,
  );
  await apiJson(
    baseUrl,
    "POST",
    `/api/v1/repos/${encodeURIComponent(webRepo.id)}/sync`,
  );

  return {
    apiRepo,
    webRepo,
    featuredTask: api1,
    frozenDisplayNow,
  };
}

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.ws = null;
    this.closed = false;
  }

  rejectPending(err) {
    for (const { reject } of this.pending.values()) {
      reject(err);
    }
    this.pending.clear();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      let opened = false;
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener("open", () => {
        opened = true;
        resolve();
      });
      ws.addEventListener("error", (ev) => {
        const err = new Error(`CDP WebSocket error: ${ev.type}`);
        this.closed = true;
        if (!opened) {
          reject(err);
        }
        this.rejectPending(err);
      });
      ws.addEventListener("close", (ev) => {
        this.closed = true;
        const err = new Error(`CDP WebSocket closed (code ${ev.code})`);
        if (!opened) {
          reject(err);
        }
        this.rejectPending(err);
      });
      ws.addEventListener("message", (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) {
            rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
          } else {
            res(msg.result);
          }
        }
      });
    });
  }

  send(method, params = {}) {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(
        new Error(`CDP WebSocket is not open (cannot send ${method})`),
      );
    }
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async evaluate(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Page evaluation failed: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`,
      );
    }
    return res.result?.value;
  }

  close() {
    this.closed = true;
    this.rejectPending(new Error("CDP session closed"));
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) {
      this.ws.close();
    }
  }
}

async function launchChrome(chromeBin, userDataDir) {
  const debugPort = await pickFreePort();
  const proc = spawn(
    chromeBin,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-default-apps",
      "--disable-extensions",
      "--disable-sync",
      "--metrics-recording-only",
      "--mute-audio",
      "--force-color-profile=srgb",
      `--user-data-dir=${userDataDir}`,
      `--remote-debugging-port=${debugPort}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );

  const getStderr = createTailBuffer(proc.stderr);

  const deadline = Date.now() + 15000;
  let pageWsUrl = "";
  while (Date.now() < deadline) {
    if (hasExited(proc)) {
      const stderr = getStderr();
      throw new Error(
        `Chrome exited early (${formatExitStatus(proc)})${stderr ? `:\n${stderr}` : ""}`,
      );
    }
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find(
          (t) => t.type === "page" && t.webSocketDebuggerUrl,
        );
        if (page) {
          pageWsUrl = page.webSocketDebuggerUrl;
          break;
        }
      }
    } catch {
      // Retry until DevTools HTTP endpoint responds.
    }
    await sleep(100);
  }
  if (!pageWsUrl) {
    await stopChild(proc);
    const stderr = getStderr();
    throw new Error(
      `Timed out connecting to Chrome DevTools on port ${debugPort}${stderr ? `:\n${stderr}` : ""}`,
    );
  }

  const cdp = new CdpSession(pageWsUrl);
  try {
    await cdp.connect();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    return { proc, cdp };
  } catch (err) {
    cdp.close();
    await stopChild(proc);
    throw err;
  }
}

async function waitForCondition(
  cdp,
  jsPredicate,
  description,
  timeoutMs = 15000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const ok = await cdp.evaluate(jsPredicate);
      if (ok) return;
    } catch (err) {
      if (cdp.closed) throw err;
      // Ignore transient execution-context destruction while Page.navigate commits.
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for: ${description}`);
}

let shotSequence = 0;

async function captureShot(
  cdp,
  {
    url,
    mode,
    viewport,
    readySelector,
    clickSelector,
    postClickSelector,
    frozenDisplayNow,
    outPath,
  },
) {
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: viewport.deviceScaleFactor,
    mobile: viewport.mobile,
  });
  await cdp.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: mode }],
  });

  const appearance = JSON.stringify({
    mode,
    pack: "signal",
    font: "system",
    density: "default",
    repoTint: "identity",
  });
  const uiPrefs = JSON.stringify({
    sidebarCollapsed: false,
    splitWidth: 460,
    lastRepo: "all",
    activeLayout: "board",
    inboxLayout: "stack",
    activeGroup: "status",
    activeOrder: "priority",
    showHoldCol: false,
    visibleProps: {
      priority: true,
      epic: true,
      labels: true,
      agent: true,
      age: true,
    },
  });

  const shotToken = `shot-${++shotSequence}-${mode}`;
  const script = await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `
      window.__tuhdooShotToken = ${JSON.stringify(shotToken)};
      Date.now = () => ${JSON.stringify(frozenDisplayNow)};
      try {
        localStorage.setItem("tuhdoo.appearance.v1", ${JSON.stringify(appearance)});
        localStorage.setItem("tuhdoo.ui.v1", ${JSON.stringify(uiPrefs)});
      } catch {}
    `,
  });

  try {
    await cdp.send("Page.navigate", { url });
    await waitForCondition(
      cdp,
      `window.__tuhdooShotToken === ${JSON.stringify(shotToken)} && document.documentElement.dataset.theme === ${JSON.stringify(mode)} && document.readyState === "complete" && Boolean(document.querySelector(${JSON.stringify(readySelector)}))`,
      `selector ${readySelector} (${mode}) on ${url}`,
    );

    if (clickSelector) {
      await cdp.evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(clickSelector)});
        if (!el) throw new Error("Missing element for click: " + ${JSON.stringify(clickSelector)});
        el.click();
      })()`);
      if (postClickSelector) {
        await waitForCondition(
          cdp,
          `Boolean(document.querySelector(${JSON.stringify(postClickSelector)}))`,
          `post-click selector ${postClickSelector}`,
        );
      }
    }

    // Wait for self-hosted fonts (Plus Jakarta Sans), images, and layout transitions to settle.
    await cdp.evaluate(`(async () => {
      await document.fonts.ready;
      const imgs = Array.from(document.images);
      await Promise.all(imgs.map((img) => img.complete ? Promise.resolve() : new Promise((r) => {
        img.addEventListener("load", r, { once: true });
        img.addEventListener("error", r, { once: true });
      })));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    })()`);
    await sleep(300);

    // Ensure no element holds an artificial focus ring in the captured shot.
    await cdp.evaluate(
      `if (document.activeElement instanceof HTMLElement) document.activeElement.blur();`,
    );
    await sleep(80);

    const { data } = await cdp.send("Page.captureScreenshot", {
      format: "webp",
      quality: WEBP_QUALITY,
      fromSurface: true,
    });

    const buf = Buffer.from(data, "base64");
    const dims = readWebpDimensions(buf);
    fs.writeFileSync(outPath, buf);
    return {
      outPath,
      bytes: buf.length,
      width: dims.width,
      height: dims.height,
    };
  } finally {
    try {
      await cdp.send("Page.removeScriptToEvaluateOnNewDocument", {
        identifier: script.identifier,
      });
    } catch {
      // Ignore cleanup errors if Chrome already disconnected.
    }
  }
}

function readWebpDimensions(buf) {
  if (
    buf.subarray(0, 4).toString("ascii") !== "RIFF" ||
    buf.subarray(8, 12).toString("ascii") !== "WEBP"
  ) {
    throw new Error("Captured buffer is not a valid WebP image");
  }
  const chunk = buf.subarray(12, 16).toString("ascii");
  if (chunk === "VP8X") {
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return { width, height };
  }
  if (chunk === "VP8 ") {
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return { width, height };
  }
  if (chunk === "VP8L") {
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return { width, height };
  }
  throw new Error(`Unsupported WebP chunk header: ${chunk}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const chromeBin = findChrome(opts.chromeBin);
  const targetDir = process.env.CARGO_TARGET_DIR
    ? path.resolve(process.env.CARGO_TARGET_DIR)
    : path.join(REPO_ROOT, "target");
  const binPath = path.join(targetDir, "debug", "tuhdoo");

  if (opts.build) {
    console.log("Building web/ assets...");
    execFileSync("pnpm", ["--dir", path.join(REPO_ROOT, "web"), "build"], {
      stdio: "inherit",
    });
    console.log("Building tuhdoo binary...");
    const cargo = findCargo();
    execFileSync(
      cargo,
      [
        "build",
        "--manifest-path",
        path.join(REPO_ROOT, "Cargo.toml"),
        "--bin",
        "tuhdoo",
      ],
      { stdio: "inherit" },
    );
  }

  if (!fs.existsSync(binPath)) {
    throw new Error(
      `tuhdoo binary not found at ${binPath}; rerun without --no-build`,
    );
  }

  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "tuhdoo-screenshots-"));
  let daemonProc = null;
  let chromeProc = null;
  let cdp = null;
  let cleanupPromise = null;

  const cleanup = () => {
    if (!cleanupPromise) {
      cleanupPromise = (async () => {
        try {
          cdp?.close();
        } catch {
          // ignore
        }
        await stopChild(chromeProc);
        await stopChild(daemonProc);
        fs.rmSync(runDir, { recursive: true, force: true });
      })();
    }
    return cleanupPromise;
  };

  const onSigint = () => {
    void cleanup().finally(() => process.exit(130));
  };
  const onSigterm = () => {
    void cleanup().finally(() => process.exit(143));
  };
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);

  try {
    const configDir = path.join(runDir, "config");
    const dataDir = path.join(runDir, "data");
    const reposDir = path.join(runDir, "repos");
    const remotesDir = path.join(runDir, "remotes");
    const chromeProfileDir = path.join(runDir, "chrome-profile");
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(reposDir, { recursive: true });
    fs.mkdirSync(remotesDir, { recursive: true });
    fs.mkdirSync(chromeProfileDir, { recursive: true });

    const apiRepoPath = createDemoGitRepo(reposDir, remotesDir, "api-server");
    const webRepoPath = createDemoGitRepo(reposDir, remotesDir, "web-client");

    const port = await pickFreePort();
    const bindAddr = `127.0.0.1:${port}`;
    const baseUrl = `http://${bindAddr}`;
    fs.writeFileSync(
      path.join(configDir, "config.toml"),
      `bind = "${bindAddr}"\n`,
      {
        encoding: "utf8",
        mode: 0o600,
      },
    );

    const daemonEnv = {
      ...process.env,
      TUHDOO_CONFIG_DIR: configDir,
      TUHDOO_DATA_DIR: dataDir,
    };
    delete daemonEnv.TUHDOO_AUTH_TOKEN;

    console.log(`Starting isolated tuhdoo daemon on ${baseUrl}...`);
    daemonProc = spawn(binPath, ["serve", "--bind", bindAddr], {
      cwd: apiRepoPath,
      env: daemonEnv,
      stdio: ["ignore", "ignore", "pipe"],
    });
    const getDaemonStderr = createTailBuffer(daemonProc.stderr);

    await waitForDaemon(baseUrl, daemonProc, getDaemonStderr, runDir);
    console.log("Seeding public-safe demo workspace...");
    const { featuredTask, frozenDisplayNow } = await seedDemoData(
      baseUrl,
      apiRepoPath,
      webRepoPath,
    );

    console.log(`Launching headless Chrome (${chromeBin})...`);
    const launched = await launchChrome(chromeBin, chromeProfileDir);
    chromeProc = launched.proc;
    cdp = launched.cdp;

    fs.mkdirSync(opts.outDir, { recursive: true });

    const shots = [
      {
        file: "now-dark.webp",
        url: `${baseUrl}/now?repo=all`,
        mode: "dark",
        viewport: VIEWPORTS.desktop,
        readySelector: ".needs-card .needs-quote",
      },
      {
        file: "now-light.webp",
        url: `${baseUrl}/now?repo=all`,
        mode: "light",
        viewport: VIEWPORTS.desktop,
        readySelector: ".needs-card .needs-quote",
      },
      {
        file: "active-dark.webp",
        url: `${baseUrl}/active?repo=all&layout=board`,
        mode: "dark",
        viewport: VIEWPORTS.desktop,
        readySelector: `.k-card[data-task-id="${featuredTask.display_id}"] .k-card-title`,
        clickSelector: `.k-card[data-task-id="${featuredTask.display_id}"] .k-card-title`,
        postClickSelector: ".task-detail-root .md-body",
      },
      {
        file: "active-light.webp",
        url: `${baseUrl}/active?repo=all&layout=board`,
        mode: "light",
        viewport: VIEWPORTS.desktop,
        readySelector: `.k-card[data-task-id="${featuredTask.display_id}"] .k-card-title`,
        clickSelector: `.k-card[data-task-id="${featuredTask.display_id}"] .k-card-title`,
        postClickSelector: ".task-detail-root .md-body",
      },
      {
        file: "mobile-now-dark.webp",
        url: `${baseUrl}/now?repo=all`,
        mode: "dark",
        viewport: VIEWPORTS.mobile,
        readySelector: ".mobile-header .mobile-brand-btn",
      },
      {
        file: "mobile-now-light.webp",
        url: `${baseUrl}/now?repo=all`,
        mode: "light",
        viewport: VIEWPORTS.mobile,
        readySelector: ".mobile-header .mobile-brand-btn",
      },
    ];

    const results = [];
    for (const shot of shots) {
      const result = await captureShot(cdp, {
        ...shot,
        frozenDisplayNow,
        outPath: path.join(opts.outDir, shot.file),
      });
      results.push({ file: shot.file, ...result });
      console.log(
        `Captured ${shot.file}: ${result.width}x${result.height} (${(result.bytes / 1024).toFixed(1)} KB)`,
      );
    }

    console.log(`\nSaved ${results.length} screenshots to ${opts.outDir}`);
  } finally {
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
    await cleanup();
  }
}

await main();
