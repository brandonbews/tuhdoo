import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaskDetail, TaskView } from "../types";
import { AUTH_TOKEN_KEY, ApiError, api, getStoredAuthToken, parseSseEvent } from "./api";
import { REPO_MRU_STORAGE_KEY, REPO_ORDER_STORAGE_KEY } from "./repoOrder";
import { TuhdooStore, buildUndoPatch, mergeRefreshLevel } from "./store";

function createMemoryStorage(options?: { throwOnSet?: boolean }): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      if (options?.throwOnSet) throw new Error("QuotaExceededError");
      map.set(key, value);
    },
  };
}

function makeTask(overrides: Partial<TaskView> = {}): TaskView {
  return {
    repo_id: "seed-repo",
    id: "01TASK00000000000000000001",
    seq: 1,
    display_id: "SEE-1",
    title: "Test task",
    description: "",
    status: "ready",
    priority: 1,
    epic_id: null,
    epic_display_id: null,
    epic_title: null,
    epic_color: null,
    blocked_reason: null,
    blocked_by: [],
    labels: ["web"],
    active_agent: null,
    created_at: 1_000,
    updated_at: 2_000,
    closed_at: null,
    note_count: 0,
    latest_note: null,
    ...overrides,
  };
}

function asDetail(task: TaskView): TaskDetail {
  return { ...task, notes: [] };
}

describe("mergeRefreshLevel", () => {
  it("treats repos and lists as orthogonal whose union is all", () => {
    expect(mergeRefreshLevel("none", "repos")).toBe("repos");
    expect(mergeRefreshLevel("none", "lists")).toBe("lists");
    expect(mergeRefreshLevel("repos", "none")).toBe("repos");
    expect(mergeRefreshLevel("repos", "repos")).toBe("repos");
    expect(mergeRefreshLevel("lists", "lists")).toBe("lists");
    expect(mergeRefreshLevel("repos", "lists")).toBe("all");
    expect(mergeRefreshLevel("lists", "repos")).toBe("all");
    expect(mergeRefreshLevel("all", "repos")).toBe("all");
    expect(mergeRefreshLevel("lists", "all")).toBe("all");
  });
});

describe("parseSseEvent", () => {
  it("parses all daemon event variants and falls back to resync on unknown data", () => {
    expect(
      parseSseEvent("update", JSON.stringify({ type: "sync_updated", repo_id: "r1", ok: true, detail: "pushed" })),
    ).toEqual({ type: "sync_updated", repo_id: "r1", ok: true, detail: "pushed" });
    expect(
      parseSseEvent("update", JSON.stringify({ type: "task_changed", repo_id: "r1", task_id: "t1" })),
    ).toEqual({ type: "task_changed", repo_id: "r1", task_id: "t1" });
    expect(
      parseSseEvent("update", JSON.stringify({ type: "epic_changed", repo_id: "r1", epic_id: "e1" })),
    ).toEqual({ type: "epic_changed", repo_id: "r1", epic_id: "e1" });
    expect(
      parseSseEvent("update", JSON.stringify({ type: "note_added", repo_id: "r1", entity_id: "t1" })),
    ).toEqual({ type: "note_added", repo_id: "r1", entity_id: "t1" });
    expect(
      parseSseEvent("update", JSON.stringify({ type: "repo_updated", repo_id: "r1" })),
    ).toEqual({ type: "repo_updated", repo_id: "r1" });
    expect(
      parseSseEvent("update", JSON.stringify({ type: "resync", skipped: 4 })),
    ).toEqual({ type: "resync", skipped: 4 });
    expect(parseSseEvent("update", "not-json")).toEqual({ type: "resync" });
  });
});

describe("getStoredAuthToken migration", () => {
  const originalLocalDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const originalSessionDesc = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");

  afterEach(() => {
    if (originalLocalDesc) {
      Object.defineProperty(globalThis, "localStorage", originalLocalDesc);
    } else {
      delete (globalThis as Record<string, unknown>).localStorage;
    }
    if (originalSessionDesc) {
      Object.defineProperty(globalThis, "sessionStorage", originalSessionDesc);
    } else {
      delete (globalThis as Record<string, unknown>).sessionStorage;
    }
  });

  it("migrates legacy sessionStorage token into localStorage and clears sessionStorage", () => {
    const local = createMemoryStorage();
    const session = createMemoryStorage();
    session.setItem(AUTH_TOKEN_KEY, "secret-123");
    Object.defineProperty(globalThis, "localStorage", { value: local, configurable: true, writable: true });
    Object.defineProperty(globalThis, "sessionStorage", { value: session, configurable: true, writable: true });

    expect(getStoredAuthToken()).toBe("secret-123");
    expect(local.getItem(AUTH_TOKEN_KEY)).toBe("secret-123");
    expect(session.getItem(AUTH_TOKEN_KEY)).toBeNull();
  });

  it("keeps legacy sessionStorage token if localStorage.setItem fails", () => {
    const local = createMemoryStorage({ throwOnSet: true });
    const session = createMemoryStorage();
    session.setItem(AUTH_TOKEN_KEY, "secret-456");
    Object.defineProperty(globalThis, "localStorage", { value: local, configurable: true, writable: true });
    Object.defineProperty(globalThis, "sessionStorage", { value: session, configurable: true, writable: true });

    expect(getStoredAuthToken()).toBe("secret-456");
    expect(session.getItem(AUTH_TOKEN_KEY)).toBe("secret-456");
    expect(getStoredAuthToken()).toBe("secret-456");
  });
});

describe("buildUndoPatch", () => {
  it("sends previous status, blocked_reason (including null), and expected_status", () => {
    const before = makeTask({ status: "blocked", blocked_reason: "Waiting on API key" });
    const after = makeTask({ status: "ready", blocked_reason: null });
    expect(buildUndoPatch(before, after, { status: "ready" })).toEqual({
      status: "blocked",
      blocked_reason: "Waiting on API key",
      expected_status: "ready",
    });

    const beforeUnblocked = makeTask({ status: "ready", blocked_reason: null });
    const afterBlocked = makeTask({ status: "blocked", blocked_reason: "Blocked now" });
    expect(
      buildUndoPatch(beforeUnblocked, afterBlocked, {
        status: "blocked",
        blocked_reason: "Blocked now",
      }),
    ).toEqual({
      status: "ready",
      blocked_reason: null,
      expected_status: "blocked",
    });
  });

  it("restores cleared active_agent with expected_active_agent: null", () => {
    const claim = { name: "claude-1", machine: "mbp", started_at: 123456 };
    const before = makeTask({ status: "in_progress", active_agent: claim });
    const after = makeTask({ status: "done", active_agent: null, closed_at: 999999 });

    expect(buildUndoPatch(before, after, { status: "done" })).toEqual({
      status: "in_progress",
      blocked_reason: null,
      expected_status: "done",
      active_agent: claim,
      expected_active_agent: null,
    });
  });
});

describe("TuhdooStore optimistic writes, rollback, Retry, and Undo", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("applies optimistically, replaces with server response, and Undo sends guarded compensating PATCH", async () => {
    const claim = { name: "agent-a", machine: "box", started_at: 5000 };
    const initial = makeTask({
      status: "in_progress",
      blocked_reason: null,
      active_agent: claim,
    });
    const afterRelease = makeTask({
      status: "ready",
      blocked_reason: null,
      active_agent: null,
      updated_at: 9000,
    });
    const afterUndo = makeTask({
      status: "in_progress",
      blocked_reason: null,
      active_agent: claim,
      updated_at: 10000,
    });

    const patchSpy = vi
      .spyOn(api, "patchTask")
      .mockResolvedValueOnce(asDetail(afterRelease))
      .mockResolvedValueOnce(asDetail(afterUndo));

    const store = new TuhdooStore();
    store.hydrateForTest({ tasks: [initial], loaded: true, scope: "seed-repo" });

    const writePromise = store.patchTask(
      initial.id,
      { status: "ready", active_agent: null },
      { toastMessage: "Moved SEE-1 to Ready" },
    );

    // Optimistic state is applied immediately before PATCH resolves.
    expect(store.getSnapshot().tasks[0].status).toBe("ready");
    expect(store.getSnapshot().tasks[0].active_agent).toBeNull();

    const ok = await writePromise;
    expect(ok).toBe(true);
    expect(store.getSnapshot().tasks[0].updated_at).toBe(9000);
    expect(store.getSnapshot().toasts).toHaveLength(1);
    const toast = store.getSnapshot().toasts[0];
    expect(toast.tone).toBe("default");
    expect(toast.undo).toBeTypeOf("function");

    // Trigger Undo and verify guarded compensating PATCH.
    toast.undo?.();
    await vi.waitFor(() => {
      expect(patchSpy).toHaveBeenCalledTimes(2);
    });

    expect(patchSpy).toHaveBeenNthCalledWith(2, initial.id, {
      repo: "seed-repo",
      status: "in_progress",
      blocked_reason: null,
      expected_status: "ready",
      active_agent: claim,
      expected_active_agent: null,
    });
    expect(store.getSnapshot().tasks[0].status).toBe("in_progress");
    expect(store.getSnapshot().tasks[0].active_agent).toEqual(claim);
  });

  it("shows conflict toast and writes nothing further when Undo gets 409", async () => {
    const initial = makeTask({ status: "ready" });
    const afterMove = makeTask({ status: "done", closed_at: 5000 });

    vi.spyOn(api, "patchTask")
      .mockResolvedValueOnce(asDetail(afterMove))
      .mockRejectedValueOnce(new ApiError(409, "status mismatch"));

    const store = new TuhdooStore();
    store.hydrateForTest({ tasks: [initial], loaded: true, scope: "seed-repo" });

    await store.patchTask(initial.id, { status: "done" }, { toastMessage: "Moved SEE-1 to Done" });
    const undoFn = store.getSnapshot().toasts[0].undo!;
    undoFn();

    await vi.waitFor(() => {
      expect(store.getSnapshot().toasts.some((t) => t.message.includes("changed since"))).toBe(true);
    });

    // Rolled back optimistic undo to server's post-move state.
    expect(store.getSnapshot().tasks[0].status).toBe("done");
  });

  it("rolls back optimistic change on failure and shows persistent error toast with Retry", async () => {
    const initial = makeTask({ status: "ready" });
    const afterSuccess = makeTask({ status: "in_progress" });

    const patchSpy = vi
      .spyOn(api, "patchTask")
      .mockRejectedValueOnce(new Error("Network offline"))
      .mockResolvedValueOnce(asDetail(afterSuccess));

    const store = new TuhdooStore();
    store.hydrateForTest({ tasks: [initial], loaded: true, scope: "seed-repo" });

    const ok = await store.patchTask(initial.id, { status: "in_progress" });
    expect(ok).toBe(false);
    // Rolled back to ready
    expect(store.getSnapshot().tasks[0].status).toBe("ready");

    const errToast = store.getSnapshot().toasts[0];
    expect(errToast.tone).toBe("error");
    expect(errToast.retry).toBeTypeOf("function");

    // Retry resends the PATCH and succeeds
    errToast.retry?.();
    await vi.waitFor(() => {
      expect(patchSpy).toHaveBeenCalledTimes(2);
      expect(store.getSnapshot().tasks[0].status).toBe("in_progress");
    });
  });

  it("bulk partial failure rolls back only failed tasks and Retry resends only failed items", async () => {
    const t1 = makeTask({ id: "t1", display_id: "SEE-1", status: "ready" });
    const t2 = makeTask({ id: "t2", display_id: "SEE-2", status: "ready" });
    const t1Done = makeTask({ id: "t1", display_id: "SEE-1", status: "done" });
    const t2Done = makeTask({ id: "t2", display_id: "SEE-2", status: "done" });

    const patchSpy = vi
      .spyOn(api, "patchTask")
      .mockResolvedValueOnce(asDetail(t1Done))
      .mockRejectedValueOnce(new Error("503 unavailable"))
      .mockResolvedValueOnce(asDetail(t2Done));

    const store = new TuhdooStore();
    store.hydrateForTest({ tasks: [t1, t2], loaded: true, scope: "seed-repo" });

    await store.patchTasks(["t1", "t2"], () => ({ status: "done" }));

    // t1 stayed done; t2 rolled back to ready
    expect(store.getSnapshot().tasks.find((t) => t.id === "t1")?.status).toBe("done");
    expect(store.getSnapshot().tasks.find((t) => t.id === "t2")?.status).toBe("ready");

    const errToast = store.getSnapshot().toasts[0];
    expect(errToast.tone).toBe("error");
    expect(errToast.message).toContain("1 of 2");

    // Retry only resends t2 and uses accurate count instead of original bulk toast message
    errToast.retry?.();
    await vi.waitFor(() => {
      expect(patchSpy).toHaveBeenCalledTimes(3);
      expect(store.getSnapshot().tasks.find((t) => t.id === "t2")?.status).toBe("done");
      expect(store.getSnapshot().toasts).toHaveLength(1);
    });
    expect(patchSpy).toHaveBeenNthCalledWith(3, "t2", { repo: "seed-repo", status: "done" });
    expect(store.getSnapshot().toasts[0].message).toContain("SEE-2");
  });

  it("bulk undo with mixed 409 conflict and network failure shows both conflict and Retry error toasts", async () => {
    const t1 = makeTask({ id: "t1", display_id: "SEE-1", status: "ready" });
    const t2 = makeTask({ id: "t2", display_id: "SEE-2", status: "ready" });
    const t1Done = makeTask({ id: "t1", display_id: "SEE-1", status: "done" });
    const t2Done = makeTask({ id: "t2", display_id: "SEE-2", status: "done" });

    vi.spyOn(api, "patchTask")
      .mockResolvedValueOnce(asDetail(t1Done))
      .mockResolvedValueOnce(asDetail(t2Done))
      .mockRejectedValueOnce(new ApiError(409, "conflict"))
      .mockRejectedValueOnce(new Error("503 unavailable"));

    const store = new TuhdooStore();
    store.hydrateForTest({ tasks: [t1, t2], loaded: true, scope: "seed-repo" });

    await store.patchTasks(["t1", "t2"], () => ({ status: "done" }), {
      toastMessage: "Moved 2 tasks to Done",
    });
    store.getSnapshot().toasts[0].undo?.();

    await vi.waitFor(() => {
      const toasts = store.getSnapshot().toasts;
      expect(toasts.some((t) => t.message.includes("changed since"))).toBe(true);
      expect(toasts.some((t) => t.tone === "error" && typeof t.retry === "function")).toBe(true);
    });
  });

  it("non-optimistic text PATCH does not emit unconfirmed draft before server settles", async () => {
    const t1 = makeTask({ id: "t1", display_id: "SEE-1", title: "Original" });
    let rejectPatch!: (err: Error) => void;
    vi.spyOn(api, "patchTask").mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectPatch = reject;
        }),
    );

    const store = new TuhdooStore();
    store.hydrateForTest({
      tasks: [t1],
      activeTask: asDetail(t1),
      loaded: true,
      scope: "seed-repo",
    });

    const promise = store.patchTask(
      "t1",
      { title: "Draft" },
      { undoable: false, optimistic: false },
    );

    // Snapshot remains untouched while PATCH is in flight
    expect(store.getSnapshot().activeTask?.title).toBe("Original");

    rejectPatch(new Error("503 unavailable"));
    const ok = await promise;
    expect(ok).toBe(false);
    expect(store.getSnapshot().activeTask?.title).toBe("Original");
  });

  it("addTaskNote appends note immediately and respects silent toast option", async () => {
    const t1 = makeTask({ id: "t1", display_id: "SEE-1" });
    const note = {
      id: "n1",
      entity_id: "t1",
      actor: "you",
      is_agent: false,
      body: "Unblocked",
      created_at: 5_000,
    };
    vi.spyOn(api, "addNote").mockResolvedValueOnce(note);

    const store = new TuhdooStore();
    store.hydrateForTest({
      tasks: [t1],
      activeTask: asDetail(t1),
      loaded: true,
      scope: "seed-repo",
    });

    await store.addTaskNote("t1", { repo: "seed-repo", body: "Unblocked" }, { silent: true });
    expect(store.getSnapshot().activeTask?.notes).toEqual([note]);
    expect(store.getSnapshot().tasks[0].latest_note).toEqual(note);
    expect(store.getSnapshot().toasts).toHaveLength(0);
  });

  it("invokes onUndo with restored task IDs when Undo runs", async () => {
    const initial = makeTask({ id: "t-inbox", display_id: "SEE-9", status: "inbox" });
    const afterAccept = makeTask({ id: "t-inbox", display_id: "SEE-9", status: "ready" });
    const afterUndo = makeTask({ id: "t-inbox", display_id: "SEE-9", status: "inbox" });

    vi.spyOn(api, "patchTask")
      .mockResolvedValueOnce(asDetail(afterAccept))
      .mockResolvedValueOnce(asDetail(afterUndo));

    const store = new TuhdooStore();
    store.hydrateForTest({ tasks: [initial], loaded: true, scope: "seed-repo" });

    const onUndo = vi.fn();
    await store.patchTask("t-inbox", { status: "ready" }, { onUndo });
    expect(onUndo).not.toHaveBeenCalled();

    store.getSnapshot().toasts[0].undo?.();
    expect(onUndo).toHaveBeenCalledWith(["t-inbox"]);
    expect(store.getSnapshot().tasks[0].status).toBe("inbox");
  });

  it("patchEpic sends repo, rolls back on error with Retry, and addEpicNote appends live", async () => {
    const epic = {
      repo_id: "seed-repo",
      id: "01EPIC00000000000000000001",
      seq: 1,
      display_id: "SEE-E1",
      title: "Initial Epic",
      description: "Spec v1",
      status: "planned" as const,
      priority: null,
      color: "#10b981",
      created_at: 1000,
      updated_at: 2000,
      done_count: 1,
      total_count: 3,
      active_count: 2,
    };
    const updatedEpic = { ...epic, title: "Renamed Epic", status: "active" as const };
    const patchSpy = vi
      .spyOn(api, "patchEpic")
      .mockRejectedValueOnce(new Error("503 down"))
      .mockResolvedValueOnce(updatedEpic);

    const store = new TuhdooStore();
    store.hydrateForTest({
      epics: [epic],
      activeEpic: { ...epic, notes: [], tasks: [] },
      loaded: true,
      scope: "seed-repo",
    });

    const okFail = await store.patchEpic(epic.id, epic.repo_id, {
      title: "Renamed Epic",
      status: "active",
    });
    expect(okFail).toBe(false);
    expect(store.getSnapshot().activeEpic?.title).toBe("Initial Epic");
    const errToast = store.getSnapshot().toasts[0];
    expect(errToast.tone).toBe("error");
    expect(errToast.retry).toBeTypeOf("function");

    errToast.retry?.();
    await vi.waitFor(() => {
      expect(patchSpy).toHaveBeenCalledTimes(2);
      expect(store.getSnapshot().activeEpic?.title).toBe("Renamed Epic");
    });
    expect(patchSpy).toHaveBeenLastCalledWith(epic.id, {
      repo: "seed-repo",
      title: "Renamed Epic",
      status: "active",
    });

    const epicNote = {
      id: "en1",
      entity_id: epic.id,
      actor: "you",
      is_agent: false,
      body: "Decision logged",
      created_at: 4000,
    };
    vi.spyOn(api, "addEpicNote").mockResolvedValueOnce(epicNote);
    await store.addEpicNote(epic.id, { repo: "seed-repo", body: "Decision logged" });
    expect(store.getSnapshot().activeEpic?.notes).toEqual([epicNote]);
  });

  it("createEpic, upsertLabel, deleteLabel, setActiveEpicTarget canonicalization, and signOut keep store consistent", async () => {
    const repo = {
      id: "seed-repo",
      name: "seed-repo",
      local_path: "/tmp/seed-repo",
      prefix: "SEE",
      color: "#10b981",
      ledger_remote: null,
      labels: [{ repo_id: "seed-repo", name: "web", color: "#3b82f6", task_count: 1 }],
      sync: { head_oid: null, last_synced_at: null, last_error: null },
    };
    const task = makeTask({ labels: ["web"] });
    const createdEpic = {
      repo_id: "seed-repo",
      id: "01EPIC00000000000000000002",
      seq: 2,
      display_id: "SEE-E2",
      title: "New Epic",
      description: "",
      status: "active" as const,
      priority: null,
      color: "#10b981",
      created_at: 1000,
      updated_at: 1000,
      done_count: 0,
      total_count: 0,
      active_count: 0,
    };

    const canonicalized: Array<[string, string]> = [];
    vi.spyOn(api, "createEpic").mockResolvedValueOnce(createdEpic);
    const updatedLabel = { repo_id: "seed-repo", name: "web", color: "#ef4444", task_count: 1 };
    vi.spyOn(api, "upsertLabel").mockResolvedValueOnce(updatedLabel);
    vi.spyOn(api, "deleteLabel").mockResolvedValueOnce({ ok: true });
    vi.spyOn(api, "getEpic").mockResolvedValueOnce({ ...createdEpic, notes: [], tasks: [] });

    const store = new TuhdooStore({
      onEpicRouteCanonicalized: (repoId, displayId) => canonicalized.push([repoId, displayId]),
    });
    store.hydrateForTest({
      repos: [repo],
      labels: repo.labels,
      tasks: [task],
      activeEpicNotFound: true,
      hasAuthToken: true,
      loaded: true,
      scope: "seed-repo",
    });

    await store.createEpic({ repo: "seed-repo", title: "New Epic", status: "active" });
    expect(store.getSnapshot().epics.map((e) => e.id)).toEqual([createdEpic.id]);
    expect(store.getSnapshot().toasts.at(-1)?.message).toContain("SEE-E2");

    await store.upsertLabel({ repo: "seed-repo", name: "web", color: "#ef4444" });
    expect(store.getSnapshot().labels[0].color).toBe("#ef4444");
    expect(store.getSnapshot().repos[0].labels[0].color).toBe("#ef4444");

    await store.deleteLabel("seed-repo", "web");
    expect(store.getSnapshot().labels).toEqual([]);
    expect(store.getSnapshot().repos[0].labels).toEqual([]);
    expect(store.getSnapshot().tasks[0].labels).toEqual([]);

    // Legacy ULID target resolves and triggers canonical route callback
    store.setActiveEpicTarget({ id: createdEpic.id });
    expect(store.getSnapshot().activeEpicNotFound).toBe(false);
    await vi.waitFor(() => {
      expect(store.getSnapshot().activeEpic?.display_id).toBe("SEE-E2");
      expect(canonicalized).toEqual([["seed-repo", "SEE-E2"]]);
    });

    store.signOut();
    expect(store.getSnapshot().hasAuthToken).toBe(false);
  });

  it("tracks sseStatus connecting -> connected -> disconnected -> connected without false initial offline flash", async () => {
    let statusCb: ((connected: boolean) => void) | undefined;
    vi.spyOn(api, "subscribeEvents").mockImplementation((opts) => {
      statusCb = opts.onStatus;
      return () => {};
    });
    vi.spyOn(api, "listRepos").mockResolvedValue([]);
    vi.spyOn(api, "listTasks").mockResolvedValue([]);
    vi.spyOn(api, "listEpics").mockResolvedValue([]);
    vi.spyOn(api, "listLabels").mockResolvedValue([]);

    const store = new TuhdooStore();
    expect(store.getSnapshot().sseStatus).toBe("connecting");
    expect(store.getSnapshot().sseConnected).toBe(false);

    store.start();
    expect(store.getSnapshot().sseStatus).toBe("connecting");

    statusCb?.(true);
    expect(store.getSnapshot().sseStatus).toBe("connected");
    expect(store.getSnapshot().sseConnected).toBe(true);

    statusCb?.(false);
    expect(store.getSnapshot().sseStatus).toBe("disconnected");
    expect(store.getSnapshot().sseConnected).toBe(false);

    statusCb?.(true);
    expect(store.getSnapshot().sseStatus).toBe("connected");
    expect(store.getSnapshot().sseConnected).toBe(true);

    store.stop();
  });

  it("records MRU scope transitions on persisted setScope and falls back cleanly in private mode", () => {
    const originalLocalDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    try {
      const storage = createMemoryStorage();
      Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });

      const store = new TuhdooStore();
      store.hydrateForTest({ scope: "alpha" });

      // First persisted switch from alpha -> beta records both so alpha becomes slot 1 for ping-pong
      store.setScope("beta", { persist: true });
      expect(store.getSnapshot().scope).toBe("beta");
      expect(store.getSnapshot().repoMru).toEqual(["beta", "alpha"]);
      expect(JSON.parse(storage.getItem(REPO_MRU_STORAGE_KEY) ?? "[]")).toEqual(["beta", "alpha"]);

      // Non-persisted route sync does not mutate MRU
      store.setScope("gamma", { persist: false });
      expect(store.getSnapshot().repoMru).toEqual(["beta", "alpha"]);

      // Switching back to alpha puts gamma (current) at slot 1
      store.setScope("alpha", { persist: true });
      expect(store.getSnapshot().repoMru).toEqual(["alpha", "gamma", "beta"]);

      // Works in-memory even if localStorage throws
      const throwing = createMemoryStorage({ throwOnSet: true });
      Object.defineProperty(globalThis, "localStorage", { value: throwing, configurable: true });
      store.setScope("all", { persist: true });
      expect(store.getPersistedScope()).toBe("all");
      expect(store.getSnapshot().repoMru).toEqual(["all", "alpha", "gamma", "beta"]);
    } finally {
      if (originalLocalDesc) {
        Object.defineProperty(globalThis, "localStorage", originalLocalDesc);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
    }
  });

  it("populates cross-repo blocked and active-agent activity while scoped to a single repo", async () => {
    vi.spyOn(api, "subscribeEvents").mockReturnValue(() => {});
    vi.spyOn(api, "listRepos").mockResolvedValue([
      {
        id: "alpha",
        name: "Alpha",
        local_path: "/tmp/alpha",
        prefix: "ALP",
        color: "#2fe884",
        ledger_remote: null,
        labels: [],
        sync: { head_oid: null, last_synced_at: null, last_error: null },
      },
      {
        id: "beta",
        name: "Beta",
        local_path: "/tmp/beta",
        prefix: "BET",
        color: "#7c8aff",
        ledger_remote: null,
        labels: [],
        sync: { head_oid: null, last_synced_at: null, last_error: null },
      },
    ]);
    vi.spyOn(api, "listEpics").mockResolvedValue([]);
    vi.spyOn(api, "listLabels").mockResolvedValue([]);
    vi.spyOn(api, "listTasks").mockImplementation(async (params) => {
      if (params?.repo === "alpha") {
        return [makeTask({ id: "t-a1", repo_id: "alpha", status: "ready" })];
      }
      if (params?.status === "blocked") {
        return [makeTask({ id: "t-b1", repo_id: "beta", status: "blocked" })];
      }
      if (params?.active_only) {
        return [
          makeTask({
            id: "t-b2",
            repo_id: "beta",
            status: "in_progress",
            active_agent: { name: "claude", machine: "mac", started_at: 1000 },
          }),
        ];
      }
      return [];
    });

    const store = new TuhdooStore();
    store.hydrateForTest({ scope: "alpha" });
    store.start();
    await vi.waitFor(() => {
      expect(store.getSnapshot().loaded).toBe(true);
    });

    // Tasks are scoped to alpha, yet repoActivity reflects beta's blocked + active agent too
    expect(store.getSnapshot().tasks.map((t) => t.id)).toEqual(["t-a1"]);
    expect(store.getSnapshot().repoActivity).toEqual({
      beta: { hasBlocked: true, hasActiveAgent: true },
    });

    // Local optimistic patch in alpha updates alpha's activity without wiping beta's
    vi.spyOn(api, "patchTask").mockResolvedValueOnce(
      asDetail(makeTask({ id: "t-a1", repo_id: "alpha", status: "blocked" })),
    );
    await store.patchTask("t-a1", { status: "blocked" });
    expect(store.getSnapshot().repoActivity).toEqual({
      alpha: { hasBlocked: true, hasActiveAgent: false },
      beta: { hasBlocked: true, hasActiveAgent: true },
    });

    store.stop();
  });

  it("loads, moves, reorders, resets, and persists custom repo ordering cleanly", () => {
    const originalLocalDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const makeRepo = (id: string, name: string, prefix: string) => ({
      id,
      name,
      local_path: `/tmp/${id}`,
      prefix,
      color: null,
      ledger_remote: null,
      labels: [],
      sync: { head_oid: null, last_synced_at: null, last_error: null },
    });
    const rawRepos = [
      makeRepo("alpha", "Alpha", "ALP"),
      makeRepo("beta", "Beta", "BET"),
      makeRepo("gamma", "Gamma", "GAM"),
    ];

    try {
      const storage = createMemoryStorage();
      storage.setItem(REPO_ORDER_STORAGE_KEY, JSON.stringify(["gamma", "alpha"]));
      Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });

      const store = new TuhdooStore();
      store.hydrateForTest({ repos: rawRepos, loaded: true, scope: "all" });

      // Saved order applied on hydration; newly seen repo "beta" appended to end
      expect(store.getSnapshot().repos.map((r) => r.id)).toEqual(["gamma", "alpha", "beta"]);
      expect(store.getSnapshot().hasCustomRepoOrder).toBe(true);

      // Move beta up one slot -> [gamma, beta, alpha]
      store.moveRepo("beta", -1);
      expect(store.getSnapshot().repos.map((r) => r.id)).toEqual(["gamma", "beta", "alpha"]);
      expect(store.getSnapshot().hasCustomRepoOrder).toBe(true);
      expect(JSON.parse(storage.getItem(REPO_ORDER_STORAGE_KEY) ?? "[]")).toEqual([
        "gamma",
        "beta",
        "alpha",
      ]);

      // Out-of-bounds move is a no-op
      store.moveRepo("gamma", -1);
      store.moveRepo("alpha", 1);
      expect(store.getSnapshot().repos.map((r) => r.id)).toEqual(["gamma", "beta", "alpha"]);

      // Reordering back into exact daemon order clears custom state and storage key
      store.setRepoOrder(["alpha", "beta", "gamma"]);
      expect(store.getSnapshot().repos.map((r) => r.id)).toEqual(["alpha", "beta", "gamma"]);
      expect(store.getSnapshot().hasCustomRepoOrder).toBe(false);
      expect(storage.getItem(REPO_ORDER_STORAGE_KEY)).toBeNull();

      // Custom drag-and-drop reorder then resetRepoOrder restores daemon order
      store.setRepoOrder(["beta", "gamma", "alpha"]);
      expect(store.getSnapshot().repos.map((r) => r.id)).toEqual(["beta", "gamma", "alpha"]);
      expect(store.getSnapshot().hasCustomRepoOrder).toBe(true);
      expect(JSON.parse(storage.getItem(REPO_ORDER_STORAGE_KEY) ?? "[]")).toEqual([
        "beta",
        "gamma",
        "alpha",
      ]);

      store.resetRepoOrder();
      expect(store.getSnapshot().repos.map((r) => r.id)).toEqual(["alpha", "beta", "gamma"]);
      expect(store.getSnapshot().hasCustomRepoOrder).toBe(false);
      expect(storage.getItem(REPO_ORDER_STORAGE_KEY)).toBeNull();
    } finally {
      if (originalLocalDesc) {
        Object.defineProperty(globalThis, "localStorage", originalLocalDesc);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
    }
  });

  it("reconciles detached and newly attached repos on refresh, preserves custom order across attachRepo, and syncs across tabs", async () => {
    const originalLocalDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const originalWindowDesc = Object.getOwnPropertyDescriptor(globalThis, "window");
    const makeRepo = (id: string, name: string, prefix: string) => ({
      id,
      name,
      local_path: `/tmp/${id}`,
      prefix,
      color: null,
      ledger_remote: null,
      labels: [],
      sync: { head_oid: null, last_synced_at: null, last_error: null },
    });

    const storageListeners = new Set<(e: StorageEvent) => void>();
    const fakeWindow = {
      addEventListener(type: string, fn: (e: StorageEvent) => void) {
        if (type === "storage") storageListeners.add(fn);
      },
      removeEventListener(type: string, fn: (e: StorageEvent) => void) {
        if (type === "storage") storageListeners.delete(fn);
      },
    };

    try {
      const storage = createMemoryStorage();
      storage.setItem(REPO_ORDER_STORAGE_KEY, JSON.stringify(["gamma", "detached", "alpha"]));
      Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
      Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true });

      vi.spyOn(api, "subscribeEvents").mockReturnValue(() => {});
      vi.spyOn(api, "listRepos").mockResolvedValue([
        makeRepo("alpha", "Alpha", "ALP"),
        makeRepo("beta", "Beta", "BET"),
        makeRepo("gamma", "Gamma", "GAM"),
      ]);
      vi.spyOn(api, "listEpics").mockResolvedValue([]);
      vi.spyOn(api, "listLabels").mockResolvedValue([]);
      vi.spyOn(api, "listTasks").mockResolvedValue([]);

      const store = new TuhdooStore();
      store.start();
      await vi.waitFor(() => {
        expect(store.getSnapshot().loaded).toBe(true);
      });

      // Detached repo pruned from storage; new repo "beta" appended cleanly
      expect(store.getSnapshot().repos.map((r) => r.id)).toEqual(["gamma", "alpha", "beta"]);
      expect(store.getSnapshot().hasCustomRepoOrder).toBe(true);
      expect(JSON.parse(storage.getItem(REPO_ORDER_STORAGE_KEY) ?? "[]")).toEqual([
        "gamma",
        "alpha",
      ]);

      // Attaching a new repo appends it to the end without corrupting custom order
      vi.spyOn(api, "attachRepo").mockResolvedValueOnce(makeRepo("delta", "Delta", "DEL"));
      await store.attachRepo("/tmp/delta");
      expect(store.getSnapshot().repos.map((r) => r.id)).toEqual([
        "gamma",
        "alpha",
        "beta",
        "delta",
      ]);
      expect(store.getSnapshot().hasCustomRepoOrder).toBe(true);

      // Repo metadata & label mutations preserve custom repo order
      vi.spyOn(api, "patchRepo").mockResolvedValueOnce({
        ...makeRepo("alpha", "Alpha", "ALP"),
        color: "#2fe884",
      });
      await store.patchRepo("alpha", { color: "#2fe884" });
      expect(store.getSnapshot().repos.map((r) => r.id)).toEqual([
        "gamma",
        "alpha",
        "beta",
        "delta",
      ]);

      vi.spyOn(api, "upsertLabel").mockResolvedValueOnce({
        repo_id: "alpha",
        name: "web",
        color: "#3b82f6",
        task_count: 0,
      });
      await store.upsertLabel({ repo: "alpha", name: "web", color: "#3b82f6" });
      expect(store.getSnapshot().repos.map((r) => r.id)).toEqual([
        "gamma",
        "alpha",
        "beta",
        "delta",
      ]);

      vi.spyOn(api, "deleteLabel").mockResolvedValueOnce({ ok: true });
      await store.deleteLabel("alpha", "web");
      expect(store.getSnapshot().repos.map((r) => r.id)).toEqual([
        "gamma",
        "alpha",
        "beta",
        "delta",
      ]);

      // Detaching the only reordered repo clears stale non-custom order from localStorage on refresh
      vi.spyOn(api, "listRepos").mockResolvedValueOnce([
        makeRepo("alpha", "Alpha", "ALP"),
        makeRepo("beta", "Beta", "BET"),
        makeRepo("delta", "Delta", "DEL"),
      ]);
      await store.runRefresh("repos");
      expect(store.getSnapshot().repos.map((r) => r.id)).toEqual(["alpha", "beta", "delta"]);
      expect(store.getSnapshot().hasCustomRepoOrder).toBe(false);
      expect(storage.getItem(REPO_ORDER_STORAGE_KEY)).toBeNull();

      // Cross-tab storage update refreshes ordering live
      storage.setItem(REPO_ORDER_STORAGE_KEY, JSON.stringify(["delta", "beta", "alpha"]));
      storageListeners.forEach((fn) =>
        fn({ key: REPO_ORDER_STORAGE_KEY } as StorageEvent),
      );
      expect(store.getSnapshot().repos.map((r) => r.id)).toEqual(["delta", "beta", "alpha"]);
      expect(store.getSnapshot().hasCustomRepoOrder).toBe(true);

      // Cross-tab reset clears custom order live
      storage.removeItem(REPO_ORDER_STORAGE_KEY);
      storageListeners.forEach((fn) =>
        fn({ key: REPO_ORDER_STORAGE_KEY } as StorageEvent),
      );
      expect(store.getSnapshot().repos.map((r) => r.id)).toEqual(["alpha", "beta", "delta"]);
      expect(store.getSnapshot().hasCustomRepoOrder).toBe(false);

      store.stop();
      expect(storageListeners.size).toBe(0);
    } finally {
      if (originalLocalDesc) {
        Object.defineProperty(globalThis, "localStorage", originalLocalDesc);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
      if (originalWindowDesc) {
        Object.defineProperty(globalThis, "window", originalWindowDesc);
      } else {
        delete (globalThis as Record<string, unknown>).window;
      }
    }
  });
});
