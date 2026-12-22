import type {
  ActiveAgent,
  EpicDetail,
  EpicStatus,
  EpicView,
  LabelView,
  Note,
  Priority,
  RepoView,
  TaskDetail,
  TaskStatus,
  TaskView,
} from "../types";
import {
  ApiError,
  api,
  getStoredAuthToken,
  isAbortError,
  setStoredAuthToken,
  setUnauthorizedHandler,
  type StoreEvent,
} from "./api";
import { setActiveRepoColor } from "./appearance";
import {
  REPO_ORDER_STORAGE_KEY,
  applyRepoOrder,
  clearRepoOrder,
  hasCustomRepoOrder,
  loadRepoMru,
  loadRepoOrder,
  moveRepoInOrder,
  pruneRepoOrder,
  recordScopeVisit,
  saveRepoMru,
  saveRepoOrder,
} from "./repoOrder";
import { loadUiPrefs, saveUiPrefs } from "./uiPrefs";

export type RefreshLevel = "none" | "repos" | "lists" | "all";

export function mergeRefreshLevel(a: RefreshLevel, b: RefreshLevel): RefreshLevel {
  if (a === "none") return b;
  if (b === "none") return a;
  return a === b ? a : "all";
}

const COALESCE_MS = 60;
const MAX_NON_ERROR_TOASTS = 3;

export interface ActiveTaskTarget {
  repo: string;
  displayId: string;
}

export type ActiveEpicTarget =
  | { repo: string; displayId: string }
  | { id: string; repo?: string };

export interface ToastItem {
  id: number;
  message: string;
  subtext?: string;
  tone: "default" | "error";
  undo?: () => void;
  retry?: () => void;
  createdAt: number;
}

export interface TaskPatchFields {
  title?: string;
  description?: string;
  status?: TaskStatus;
  priority?: Priority | null;
  epic_id?: string | null;
  blocked_reason?: string | null;
  blocked_by?: string[];
  labels?: string[];
  active_agent?: ActiveAgent | null;
  expected_status?: TaskStatus;
  expected_active_agent?: string | null;
}

export interface EpicPatchFields {
  title?: string;
  description?: string;
  status?: EpicStatus;
  priority?: Priority | null;
  color?: string | null;
}

export interface PatchEpicOptions {
  toastMessage?: string;
  errorLabel?: string;
  optimistic?: boolean;
}

export interface PatchTasksOptions {
  toastMessage?: string;
  undoMessage?: string;
  errorLabel?: string;
  undoable?: boolean;
  optimistic?: boolean;
  onUndo?: (restoredIds: string[]) => void;
}

export type SseConnectionStatus = "connecting" | "connected" | "disconnected";

export interface RepoActivity {
  hasBlocked: boolean;
  hasActiveAgent: boolean;
}

export function computeRepoActivity(
  tasks: readonly TaskView[],
): Record<string, RepoActivity> {
  const map: Record<string, RepoActivity> = {};
  const ensure = (repoId: string): RepoActivity => {
    let entry = map[repoId];
    if (!entry) {
      entry = { hasBlocked: false, hasActiveAgent: false };
      map[repoId] = entry;
    }
    return entry;
  };
  for (const task of tasks) {
    if (task.status === "blocked") {
      ensure(task.repo_id).hasBlocked = true;
    } else if (
      task.active_agent !== null &&
      task.status !== "done" &&
      task.status !== "cancelled"
    ) {
      ensure(task.repo_id).hasActiveAgent = true;
    }
  }
  return map;
}

export interface StoreSnapshot {
  repos: RepoView[];
  epics: EpicView[];
  labels: LabelView[];
  tasks: TaskView[];
  repoActivity: Record<string, RepoActivity>;
  activeTask: TaskDetail | null;
  activeTaskNotFound: boolean;
  activeEpic: EpicDetail | null;
  activeEpicNotFound: boolean;
  scope: string;
  repoOrder: string[];
  hasCustomRepoOrder: boolean;
  repoMru: string[];
  loaded: boolean;
  error: string | null;
  sseConnected: boolean;
  sseStatus: SseConnectionStatus;
  authRequired: boolean;
  authReason: string | null;
  hasAuthToken: boolean;
  syncingRepoIds: Record<string, boolean>;
  toasts: ToastItem[];
}

type Listener = () => void;

export interface StoreCallbacks {
  onDisplayIdChanged?: (repoId: string, newDisplayId: string) => void;
  onActiveTaskRemoved?: () => void;
  onEpicRouteCanonicalized?: (repoId: string, displayId: string) => void;
}

function cloneTask(task: TaskView): TaskView {
  return {
    ...task,
    blocked_by: [...task.blocked_by],
    labels: [...task.labels],
    active_agent: task.active_agent ? { ...task.active_agent } : null,
    latest_note: task.latest_note ? { ...task.latest_note } : null,
  };
}

function applyOptimisticPatch(
  task: TaskView,
  patch: TaskPatchFields,
  epics: EpicView[],
): TaskView {
  const next = cloneTask(task);
  const prevStatus = task.status;

  if (patch.title !== undefined) next.title = patch.title;
  if (patch.description !== undefined) next.description = patch.description;
  if (patch.priority !== undefined) next.priority = patch.priority;
  if (patch.epic_id !== undefined) {
    next.epic_id = patch.epic_id;
    const ep = patch.epic_id ? epics.find((e) => e.id === patch.epic_id) ?? null : null;
    next.epic_display_id = ep ? ep.display_id : null;
    next.epic_title = ep ? ep.title : null;
    next.epic_color = ep ? ep.color : null;
  }
  if (patch.labels !== undefined) next.labels = [...patch.labels];
  if (patch.blocked_by !== undefined) next.blocked_by = [...patch.blocked_by];
  if (patch.active_agent !== undefined) {
    next.active_agent = patch.active_agent ? { ...patch.active_agent } : null;
  }

  if (patch.status !== undefined) {
    next.status = patch.status;
    if (patch.status !== "blocked" && patch.blocked_reason === undefined) {
      next.blocked_reason = null;
    }
    const wasClosed = prevStatus === "done" || prevStatus === "cancelled";
    const isClosed = patch.status === "done" || patch.status === "cancelled";
    if (isClosed && !wasClosed) {
      next.closed_at = Date.now();
      if (patch.active_agent === undefined) {
        next.active_agent = null;
      }
    } else if (!isClosed) {
      next.closed_at = null;
    }
  }

  if (patch.blocked_reason !== undefined) {
    next.blocked_reason = patch.blocked_reason;
  }

  next.updated_at = Date.now();
  return next;
}

/**
 * Builds the compensating PATCH payload to undo a task change, using the pre-change
 * snapshot and the post-change state returned by the server.
 */
export function buildUndoPatch(
  before: TaskView,
  after: TaskView,
  appliedPatch: TaskPatchFields,
): TaskPatchFields {
  const undo: TaskPatchFields = {};

  if ("status" in appliedPatch) {
    undo.status = before.status;
    undo.blocked_reason = before.blocked_reason;
    undo.expected_status = after.status;
  } else if ("blocked_reason" in appliedPatch) {
    undo.blocked_reason = before.blocked_reason;
  }

  if ("priority" in appliedPatch) {
    undo.priority = before.priority;
  }

  if ("epic_id" in appliedPatch) {
    undo.epic_id = before.epic_id;
  }

  if ("labels" in appliedPatch) {
    undo.labels = [...before.labels];
  }

  if ("blocked_by" in appliedPatch) {
    undo.blocked_by = [...before.blocked_by];
  }

  if (before.active_agent !== null && after.active_agent === null) {
    undo.active_agent = { ...before.active_agent };
    undo.expected_active_agent = null;
  }

  return undo;
}

function toTaskView(detail: TaskDetail): TaskView {
  const { notes: _notes, ...view } = detail;
  return view;
}

export class TuhdooStore {
  private snapshot: StoreSnapshot;
  private listeners = new Set<Listener>();
  private callbacks: StoreCallbacks;

  private started = false;
  private unsubscribeSse: (() => void) | null = null;

  private refreshAbort: AbortController | null = null;
  private refreshSeq = 0;
  private inFlightLevel: RefreshLevel = "none";
  private pendingLevel: RefreshLevel = "none";
  private coalesceTimer: ReturnType<typeof setTimeout> | null = null;

  private taskAbort: AbortController | null = null;
  private taskSeq = 0;
  private activeTaskTarget: ActiveTaskTarget | null = null;
  private activeTaskUlid: { id: string; repoId: string } | null = null;

  private epicAbort: AbortController | null = null;
  private epicSeq = 0;
  private activeEpicTarget: ActiveEpicTarget | null = null;
  private activeEpicUlid: { id: string; repoId: string } | null = null;

  private toastSeq = 0;
  private pendingWrites = 0;
  private deferredRefresh: RefreshLevel = "none";
  private persistedScope: string | null;
  private rawRepos: RepoView[] = [];

  constructor(callbacks: StoreCallbacks = {}) {
    this.callbacks = callbacks;
    const prefs = loadUiPrefs();
    this.persistedScope = prefs.lastRepo;
    this.snapshot = {
      repos: [],
      epics: [],
      labels: [],
      tasks: [],
      repoActivity: {},
      activeTask: null,
      activeTaskNotFound: false,
      activeEpic: null,
      activeEpicNotFound: false,
      scope: prefs.lastRepo ?? "",
      repoOrder: loadRepoOrder(),
      hasCustomRepoOrder: false,
      repoMru: loadRepoMru(),
      loaded: false,
      error: null,
      sseConnected: false,
      sseStatus: "connecting",
      authRequired: false,
      authReason: null,
      hasAuthToken: getStoredAuthToken() !== null,
      syncingRepoIds: {},
      toasts: [],
    };
  }

  getPersistedScope(): string | null {
    return loadUiPrefs().lastRepo ?? this.persistedScope;
  }

  setCallbacks(callbacks: StoreCallbacks): void {
    this.callbacks = callbacks;
  }

  getSnapshot = (): StoreSnapshot => this.snapshot;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(patch: Partial<StoreSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((fn) => fn());
  }

  private orderRepos(
    rawRepos: readonly RepoView[],
    order: readonly string[],
  ): { repos: RepoView[]; hasCustomRepoOrder: boolean } {
    return {
      repos: applyRepoOrder(rawRepos, order),
      hasCustomRepoOrder: hasCustomRepoOrder(rawRepos, order),
    };
  }

  private handleStorageEvent = (e: StorageEvent): void => {
    if (e.key !== REPO_ORDER_STORAGE_KEY && e.key !== null) return;
    const nextOrder = loadRepoOrder();
    const { repos, hasCustomRepoOrder: custom } = this.orderRepos(this.rawRepos, nextOrder);
    this.emit({ repos, repoOrder: nextOrder, hasCustomRepoOrder: custom });
  };

  /**
   * Seed snapshot state in unit tests without needing a live server.
   */
  hydrateForTest(patch: Partial<StoreSnapshot>): void {
    const hasReposPatch = patch.repos !== undefined;
    const hasOrderPatch = patch.repoOrder !== undefined;
    if (hasReposPatch) {
      this.rawRepos = [...patch.repos!];
    }
    if (hasReposPatch || hasOrderPatch) {
      const nextOrder = hasOrderPatch ? [...patch.repoOrder!] : this.snapshot.repoOrder;
      const { repos, hasCustomRepoOrder: custom } = this.orderRepos(this.rawRepos, nextOrder);
      this.emit({
        ...patch,
        repos,
        repoOrder: nextOrder,
        hasCustomRepoOrder: patch.hasCustomRepoOrder ?? custom,
      });
      return;
    }
    this.emit(patch);
  }

  private syncRepoIdentityColor(repos: RepoView[], scope: string): void {
    if (!scope || scope === "all") {
      setActiveRepoColor(null);
      return;
    }
    const repo = repos.find((r) => r.id === scope);
    setActiveRepoColor(repo?.color ?? null);
  }

  pushToast(input: {
    message: string;
    subtext?: string;
    tone?: "default" | "error";
    undo?: () => void;
    retry?: () => void;
  }): number {
    const id = ++this.toastSeq;
    const item: ToastItem = {
      id,
      message: input.message,
      subtext: input.subtext,
      tone: input.tone ?? "default",
      undo: input.undo,
      retry: input.retry,
      createdAt: Date.now(),
    };

    const existing = [...this.snapshot.toasts, item];
    // Keep all error toasts intact; trim oldest non-error toasts beyond MAX_NON_ERROR_TOASTS.
    let nonErrorCount = existing.filter((t) => t.tone !== "error").length;
    const trimmed: ToastItem[] = [];
    for (const toast of existing) {
      if (toast.tone !== "error" && nonErrorCount > MAX_NON_ERROR_TOASTS) {
        nonErrorCount--;
        continue;
      }
      trimmed.push(toast);
    }

    this.emit({ toasts: trimmed });
    return id;
  }

  dismissToast = (id: number): void => {
    if (!this.snapshot.toasts.some((t) => t.id === id)) return;
    this.emit({ toasts: this.snapshot.toasts.filter((t) => t.id !== id) });
  };

  start(): void {
    if (this.started) return;
    this.started = true;

    setUnauthorizedHandler(() => {
      const hadToken = this.snapshot.hasAuthToken || getStoredAuthToken() !== null;
      if (hadToken) {
        setStoredAuthToken(null);
      }
      this.stopSse();
      this.clearCoalesceTimer();
      this.refreshAbort?.abort();
      this.refreshAbort = null;
      this.inFlightLevel = "none";
      this.taskAbort?.abort();
      this.taskAbort = null;
      this.epicAbort?.abort();
      this.epicAbort = null;
      this.rawRepos = [];
      this.emit({
        repos: [],
        hasCustomRepoOrder: false,
        epics: [],
        labels: [],
        tasks: [],
        repoActivity: {},
        activeTask: null,
        activeTaskNotFound: false,
        activeEpic: null,
        activeEpicNotFound: false,
        loaded: false,
        hasAuthToken: false,
        sseConnected: false,
        sseStatus: "connecting",
        authRequired: true,
        authReason: hadToken
          ? "Your bearer token was rejected. Enter a valid token to continue."
          : this.snapshot.authReason,
      });
    });

    if (typeof window !== "undefined") {
      window.addEventListener("storage", this.handleStorageEvent);
    }

    this.connectSse();
    void this.runRefresh("all");
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", this.handleStorageEvent);
    }
    setUnauthorizedHandler(null);
    this.stopSse();
    this.clearCoalesceTimer();
    this.refreshAbort?.abort();
    this.refreshAbort = null;
    this.inFlightLevel = "none";
    this.taskAbort?.abort();
    this.taskAbort = null;
    this.epicAbort?.abort();
    this.epicAbort = null;
  }

  private connectSse(): void {
    this.stopSse();
    if (!this.started || this.snapshot.authRequired) return;
    this.unsubscribeSse = api.subscribeEvents({
      onUpdate: (event) => this.handleSseEvent(event),
      onReconnect: () => this.scheduleRefresh("all"),
      onStatus: (connected) => {
        const nextStatus: SseConnectionStatus = connected ? "connected" : "disconnected";
        if (this.snapshot.sseConnected !== connected || this.snapshot.sseStatus !== nextStatus) {
          this.emit({ sseConnected: connected, sseStatus: nextStatus });
        }
      },
    });
  }

  private stopSse(): void {
    if (this.unsubscribeSse) {
      const unsub = this.unsubscribeSse;
      this.unsubscribeSse = null;
      unsub();
    }
  }

  private clearCoalesceTimer(): void {
    if (this.coalesceTimer !== null) {
      clearTimeout(this.coalesceTimer);
      this.coalesceTimer = null;
    }
    this.pendingLevel = "none";
  }

  private handleSseEvent(event: StoreEvent): void {
    switch (event.type) {
      case "sync_updated":
        this.scheduleRefresh("repos");
        break;
      case "task_changed":
      case "epic_changed":
      case "note_added":
        this.scheduleRefresh("lists");
        break;
      case "repo_updated":
      case "resync":
        this.scheduleRefresh("all");
        break;
    }
  }

  scheduleRefresh(level: RefreshLevel): void {
    if (!this.started || this.snapshot.authRequired || level === "none") return;
    if (this.pendingWrites > 0) {
      this.deferredRefresh = mergeRefreshLevel(this.deferredRefresh, level);
      return;
    }
    this.pendingLevel = mergeRefreshLevel(this.pendingLevel, level);
    if (this.coalesceTimer !== null) {
      clearTimeout(this.coalesceTimer);
    }
    this.coalesceTimer = setTimeout(() => {
      const next = this.pendingLevel;
      this.coalesceTimer = null;
      this.pendingLevel = "none";
      if (next !== "none") {
        void this.runRefresh(next);
      }
    }, COALESCE_MS);
  }

  private pauseInFlightRefreshForWrite(): void {
    if (this.refreshAbort) {
      this.deferredRefresh = mergeRefreshLevel(this.deferredRefresh, this.inFlightLevel);
      this.refreshAbort.abort();
      this.refreshAbort = null;
      this.inFlightLevel = "none";
    }
  }

  private flushDeferredRefresh(): void {
    if (this.pendingWrites > 0) return;
    const next = this.deferredRefresh;
    this.deferredRefresh = "none";
    if (next !== "none") {
      this.scheduleRefresh(next);
    }
  }

  private resolveScope(repos: RepoView[], requestedScope: string): string {
    if (requestedScope === "all") return "all";
    if (requestedScope && repos.some((r) => r.id === requestedScope)) {
      return requestedScope;
    }
    return repos[0]?.id ?? "";
  }

  async runRefresh(requestedLevel: RefreshLevel): Promise<void> {
    if (!this.started || this.snapshot.authRequired || requestedLevel === "none") return;

    const effectiveLevel = mergeRefreshLevel(this.inFlightLevel, requestedLevel);
    this.refreshAbort?.abort();
    const controller = new AbortController();
    this.refreshAbort = controller;
    this.inFlightLevel = effectiveLevel;
    const seq = ++this.refreshSeq;

    try {
      let repos = this.snapshot.repos;
      let scope = this.snapshot.scope;

      if (effectiveLevel === "repos" || effectiveLevel === "all" || !this.snapshot.loaded) {
        const fetchedRepos = await api.listRepos(controller.signal);
        if (seq !== this.refreshSeq || controller.signal.aborted) return;
        this.rawRepos = fetchedRepos;
        let nextOrder = this.snapshot.repoOrder;
        if (fetchedRepos.length > 0 && nextOrder.length > 0) {
          const pruned = pruneRepoOrder(fetchedRepos, nextOrder);
          if (pruned.length === 0 || !hasCustomRepoOrder(fetchedRepos, pruned)) {
            clearRepoOrder();
            nextOrder = [];
          } else if (pruned.length !== nextOrder.length) {
            nextOrder = saveRepoOrder(pruned);
          }
        }
        const ordered = this.orderRepos(fetchedRepos, nextOrder);
        repos = ordered.repos;
        scope = this.resolveScope(repos, scope);
        this.syncRepoIdentityColor(repos, scope);
        this.emit({
          repos,
          repoOrder: nextOrder,
          hasCustomRepoOrder: ordered.hasCustomRepoOrder,
          scope,
        });
        if (effectiveLevel === "repos" && this.snapshot.loaded) {
          return;
        }
      }

      const scopeParam = scope && scope !== "all" ? scope : undefined;
      const needCrossRepoActivity = Boolean(scopeParam && repos.length > 1);
      const [epics, labels, tasks, crossBlocked, crossClaimed] = await Promise.all([
        api.listEpics(undefined, controller.signal),
        api.listLabels(scopeParam, controller.signal),
        api.listTasks({ repo: scopeParam }, controller.signal),
        needCrossRepoActivity
          ? api.listTasks({ status: "blocked" }, controller.signal)
          : Promise.resolve<TaskView[]>([]),
        needCrossRepoActivity
          ? api.listTasks({ active_only: true }, controller.signal)
          : Promise.resolve<TaskView[]>([]),
      ]);
      if (seq !== this.refreshSeq || controller.signal.aborted || this.pendingWrites > 0) return;

      const repoActivity = needCrossRepoActivity
        ? computeRepoActivity([...tasks, ...crossBlocked, ...crossClaimed])
        : computeRepoActivity(tasks);

      this.emit({
        epics,
        labels,
        tasks,
        repoActivity,
        scope,
        loaded: true,
        error: null,
      });

      await this.refreshActiveDetails(controller.signal, seq);
    } catch (err) {
      if (isAbortError(err) || seq !== this.refreshSeq) return;
      if (err instanceof ApiError && err.status === 401) return;
      this.emit({
        loaded: true,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (seq === this.refreshSeq) {
        this.refreshAbort = null;
        this.inFlightLevel = "none";
      }
    }
  }

  private async refreshActiveDetails(signal: AbortSignal, seq: number): Promise<void> {
    const taskRef = this.activeTaskUlid;
    if (taskRef) {
      try {
        const fresh = await api.getTask(taskRef.id, taskRef.repoId, signal);
        if (seq !== this.refreshSeq || signal.aborted) return;
        if (this.activeTaskUlid?.id === taskRef.id) {
          const prevDisplayId = this.activeTaskTarget?.displayId;
          this.activeTaskTarget = { repo: fresh.repo_id, displayId: fresh.display_id };
          this.emit({ activeTask: fresh, activeTaskNotFound: false });
          if (prevDisplayId && prevDisplayId !== fresh.display_id) {
            this.callbacks.onDisplayIdChanged?.(fresh.repo_id, fresh.display_id);
          }
        }
      } catch (err) {
        if (isAbortError(err) || seq !== this.refreshSeq) return;
        if (err instanceof ApiError && err.status === 404 && this.activeTaskUlid?.id === taskRef.id) {
          this.activeTaskUlid = null;
          this.emit({ activeTask: null, activeTaskNotFound: true });
          this.callbacks.onActiveTaskRemoved?.();
        }
      }
    }

    const epicRef = this.activeEpicUlid;
    if (epicRef) {
      try {
        const freshEpic = await api.getEpic(epicRef.id, epicRef.repoId, signal);
        if (seq !== this.refreshSeq || signal.aborted) return;
        if (this.activeEpicUlid?.id === epicRef.id) {
          const prevDisplayId =
            this.activeEpicTarget && "displayId" in this.activeEpicTarget
              ? this.activeEpicTarget.displayId
              : null;
          this.activeEpicTarget = { repo: freshEpic.repo_id, displayId: freshEpic.display_id };
          this.emit({ activeEpic: freshEpic, activeEpicNotFound: false });
          if (prevDisplayId && prevDisplayId !== freshEpic.display_id) {
            this.callbacks.onEpicRouteCanonicalized?.(freshEpic.repo_id, freshEpic.display_id);
          }
        }
      } catch (err) {
        if (isAbortError(err) || seq !== this.refreshSeq) return;
        if (err instanceof ApiError && err.status === 404 && this.activeEpicUlid?.id === epicRef.id) {
          this.activeEpicUlid = null;
          this.emit({ activeEpic: null, activeEpicNotFound: true });
        }
      }
    }
  }

  private replaceTasksInSnapshot(
    updates: Map<string, TaskView>,
    details?: Map<string, TaskDetail>,
  ): void {
    const nextTasks = this.snapshot.tasks.map((t) => updates.get(t.id) ?? t);
    let nextActiveTask = this.snapshot.activeTask;
    if (nextActiveTask) {
      const freshDetail = details?.get(nextActiveTask.id);
      const freshView = updates.get(nextActiveTask.id);
      if (freshDetail) {
        nextActiveTask = freshDetail;
      } else if (freshView) {
        nextActiveTask = { ...freshView, notes: nextActiveTask.notes };
      }
    }
    let nextActiveEpic = this.snapshot.activeEpic;
    if (nextActiveEpic) {
      const updatedEpicTasks = nextActiveEpic.tasks.map((t) => updates.get(t.id) ?? t);
      nextActiveEpic = { ...nextActiveEpic, tasks: updatedEpicTasks };
    }
    const scope = this.snapshot.scope;
    const computed = computeRepoActivity(nextTasks);
    const nextRepoActivity =
      scope && scope !== "all"
        ? {
            ...this.snapshot.repoActivity,
            [scope]: computed[scope] ?? { hasBlocked: false, hasActiveAgent: false },
          }
        : computed;
    this.emit({
      tasks: nextTasks,
      repoActivity: nextRepoActivity,
      activeTask: nextActiveTask,
      activeEpic: nextActiveEpic,
    });
  }

  private findTaskById(taskId: string): TaskView | null {
    const fromList = this.snapshot.tasks.find((t) => t.id === taskId);
    if (fromList) return fromList;
    if (this.snapshot.activeTask?.id === taskId) {
      return toTaskView(this.snapshot.activeTask);
    }
    return this.snapshot.activeEpic?.tasks.find((t) => t.id === taskId) ?? null;
  }

  async patchTask(
    taskId: string,
    patch: TaskPatchFields,
    options: PatchTasksOptions = {},
  ): Promise<boolean> {
    return this.patchTasks([taskId], () => patch, options);
  }

  async patchTasks(
    taskIds: string[],
    patchFor: (task: TaskView) => TaskPatchFields,
    options: PatchTasksOptions = {},
  ): Promise<boolean> {
    const entries: Array<{ before: TaskView; patch: TaskPatchFields }> = [];
    const seen = new Set<string>();
    for (const id of taskIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const task = this.findTaskById(id);
      if (!task) continue;
      entries.push({ before: cloneTask(task), patch: patchFor(task) });
    }
    if (entries.length === 0) return false;

    if (options.optimistic !== false) {
      const optimisticMap = new Map<string, TaskView>();
      for (const { before, patch } of entries) {
        optimisticMap.set(before.id, applyOptimisticPatch(before, patch, this.snapshot.epics));
      }
      this.replaceTasksInSnapshot(optimisticMap);
    }

    this.pauseInFlightRefreshForWrite();
    this.pendingWrites++;
    try {
      const settled = await Promise.allSettled(
        entries.map(({ before, patch }) =>
          api.patchTask(before.id, { repo: before.repo_id, ...patch }),
        ),
      );

      const serverUpdates = new Map<string, TaskView>();
      const serverDetails = new Map<string, TaskDetail>();
      const succeeded: Array<{ before: TaskView; after: TaskView; patch: TaskPatchFields }> = [];
      const failed: Array<{ before: TaskView; patch: TaskPatchFields; error: unknown }> = [];
      let hadUnauthorized = false;

      settled.forEach((result, idx) => {
        const entry = entries[idx];
        if (result.status === "fulfilled") {
          const view = toTaskView(result.value);
          serverUpdates.set(entry.before.id, view);
          serverDetails.set(entry.before.id, result.value);
          succeeded.push({ before: entry.before, after: view, patch: entry.patch });
        } else {
          if (result.reason instanceof ApiError && result.reason.status === 401) {
            hadUnauthorized = true;
          }
          // Roll back only the failed task to its pre-change snapshot.
          serverUpdates.set(entry.before.id, entry.before);
          failed.push({ before: entry.before, patch: entry.patch, error: result.reason });
        }
      });

      this.replaceTasksInSnapshot(serverUpdates, serverDetails);

      if (failed.length === 0) {
        const defaultMsg =
          succeeded.length === 1
            ? `Updated ${succeeded[0].before.display_id}`
            : `Updated ${succeeded.length} tasks`;
        const message = options.toastMessage ?? defaultMsg;
        if (options.undoable !== false) {
          let undoToastId = 0;
          undoToastId = this.pushToast({
            message,
            undo: () => {
              this.dismissToast(undoToastId);
              void this.executeUndo(succeeded, options.undoMessage, options.onUndo);
            },
          });
        } else if (options.toastMessage) {
          this.pushToast({ message: options.toastMessage });
        }
        return true;
      }

      if (!hadUnauthorized) {
        const firstErr = failed[0].error;
        const errDetail = firstErr instanceof Error ? firstErr.message : String(firstErr);
        const total = entries.length;
        const message =
          total === 1
            ? options.errorLabel ?? `Couldn't update ${failed[0].before.display_id}`
            : `Couldn't update ${failed.length} of ${total} tasks`;
        const failedIds = failed.map((f) => f.before.id);
        const failedPatchById = new Map(failed.map((f) => [f.before.id, f.patch]));

        const retryOptions: PatchTasksOptions =
          failed.length < total
            ? { errorLabel: options.errorLabel, undoable: options.undoable }
            : options;

        let errToastId = 0;
        errToastId = this.pushToast({
          message,
          subtext: errDetail,
          tone: "error",
          retry: () => {
            this.dismissToast(errToastId);
            void this.patchTasks(
              failedIds,
              (task) => failedPatchById.get(task.id) ?? patchFor(task),
              retryOptions,
            );
          },
        });
      }
      return false;
    } finally {
      this.pendingWrites = Math.max(0, this.pendingWrites - 1);
      if (this.pendingWrites === 0) {
        this.deferredRefresh = mergeRefreshLevel(this.deferredRefresh, "lists");
        this.flushDeferredRefresh();
      }
    }
  }

  private async executeUndo(
    items: Array<{ before: TaskView; after: TaskView; patch: TaskPatchFields }>,
    undoMessage?: string,
    onUndo?: (restoredIds: string[]) => void,
  ): Promise<void> {
    const plan = items.map(({ before, after, patch }) => {
      const current = this.findTaskById(before.id) ?? after;
      const undoPatch = buildUndoPatch(before, after, patch);
      return { current: cloneTask(current), before, after, undoPatch };
    });

    const optimisticMap = new Map<string, TaskView>();
    for (const item of plan) {
      optimisticMap.set(
        item.before.id,
        applyOptimisticPatch(item.current, item.undoPatch, this.snapshot.epics),
      );
    }
    this.replaceTasksInSnapshot(optimisticMap);
    onUndo?.(plan.map((item) => item.before.id));

    this.pauseInFlightRefreshForWrite();
    this.pendingWrites++;
    try {
      const settled = await Promise.allSettled(
        plan.map(({ before, undoPatch }) =>
          api.patchTask(before.id, { repo: before.repo_id, ...undoPatch }),
        ),
      );

      const updates = new Map<string, TaskView>();
      const details = new Map<string, TaskDetail>();
      const conflicts: TaskView[] = [];
      const otherFailed: Array<{ item: (typeof plan)[number]; error: unknown }> = [];
      let hadUnauthorized = false;

      settled.forEach((result, idx) => {
        const item = plan[idx];
        if (result.status === "fulfilled") {
          updates.set(item.before.id, toTaskView(result.value));
          details.set(item.before.id, result.value);
        } else {
          updates.set(item.before.id, item.current);
          if (result.reason instanceof ApiError && result.reason.status === 401) {
            hadUnauthorized = true;
          } else if (result.reason instanceof ApiError && result.reason.status === 409) {
            conflicts.push(item.before);
          } else {
            otherFailed.push({ item, error: result.reason });
          }
        }
      });

      this.replaceTasksInSnapshot(updates, details);

      if (conflicts.length > 0) {
        const msg =
          plan.length === 1
            ? `Couldn't undo — ${conflicts[0].display_id} changed since`
            : `Couldn't undo — ${conflicts.length} of ${plan.length} tasks changed since`;
        this.pushToast({ message: msg });
      }

      if (otherFailed.length > 0) {
        if (!hadUnauthorized) {
          const errMsg =
            otherFailed[0].error instanceof Error
              ? otherFailed[0].error.message
              : String(otherFailed[0].error);
          const msg =
            plan.length === 1
              ? `Couldn't undo ${otherFailed[0].item.before.display_id}`
              : `Couldn't undo ${otherFailed.length} of ${plan.length} tasks`;
          let errToastId = 0;
          const retryItems = otherFailed.map((f) => ({
            before: f.item.before,
            after: f.item.after,
            patch: items.find((i) => i.before.id === f.item.before.id)?.patch ?? {},
          }));
          errToastId = this.pushToast({
            message: msg,
            subtext: errMsg,
            tone: "error",
            retry: () => {
              this.dismissToast(errToastId);
              void this.executeUndo(retryItems, undoMessage, onUndo);
            },
          });
        }
      }

      if (conflicts.length > 0 || otherFailed.length > 0) {
        return;
      }

      const okMsg =
        undoMessage ??
        (plan.length === 1
          ? `Restored ${plan[0].before.display_id}`
          : `Restored ${plan.length} tasks`);
      this.pushToast({ message: okMsg });
    } finally {
      this.pendingWrites = Math.max(0, this.pendingWrites - 1);
      if (this.pendingWrites === 0) {
        this.deferredRefresh = mergeRefreshLevel(this.deferredRefresh, "lists");
        this.flushDeferredRefresh();
      }
    }
  }

  async createTask(body: {
    repo: string;
    title: string;
    description?: string;
    status?: TaskStatus;
    priority?: Priority | null;
    epic_id?: string | null;
    labels?: string[];
  }): Promise<TaskDetail> {
    this.pauseInFlightRefreshForWrite();
    this.pendingWrites++;
    try {
      const created = await api.createTask(body);
      const inScope = this.snapshot.scope === "all" || this.snapshot.scope === created.repo_id;
      if (inScope) {
        const view = toTaskView(created);
        const exists = this.snapshot.tasks.some((t) => t.id === view.id);
        const nextTasks = exists
          ? this.snapshot.tasks.map((t) => (t.id === view.id ? view : t))
          : [view, ...this.snapshot.tasks];
        this.emit({ tasks: nextTasks });
      }
      this.pushToast({ message: `Created ${created.display_id} in Inbox` });
      return created;
    } finally {
      this.pendingWrites = Math.max(0, this.pendingWrites - 1);
      if (this.pendingWrites === 0) {
        this.deferredRefresh = mergeRefreshLevel(this.deferredRefresh, "lists");
        this.flushDeferredRefresh();
      }
    }
  }

  async upsertLabel(body: { repo: string; name: string; color?: string }): Promise<LabelView> {
    const label = await api.upsertLabel(body);
    const matchesScope = this.snapshot.scope === "all" || this.snapshot.scope === label.repo_id;
    let nextLabels = this.snapshot.labels;
    if (matchesScope) {
      const exists = this.snapshot.labels.some(
        (l) => l.repo_id === label.repo_id && l.name === label.name,
      );
      nextLabels = exists
        ? this.snapshot.labels.map((l) =>
            l.repo_id === label.repo_id && l.name === label.name ? label : l,
          )
        : [...this.snapshot.labels, label];
    }
    this.rawRepos = this.rawRepos.map((r) => {
      if (r.id !== label.repo_id) return r;
      const existsInRepo = r.labels.some((l) => l.name === label.name);
      return {
        ...r,
        labels: existsInRepo
          ? r.labels.map((l) => (l.name === label.name ? label : l))
          : [...r.labels, label],
      };
    });
    const { repos: nextRepos } = this.orderRepos(this.rawRepos, this.snapshot.repoOrder);
    this.emit({ labels: nextLabels, repos: nextRepos });
    this.scheduleRefresh("all");
    return label;
  }

  async deleteLabel(repoId: string, name: string): Promise<void> {
    await api.deleteLabel(repoId, name);
    this.rawRepos = this.rawRepos.map((r) =>
      r.id === repoId ? { ...r, labels: r.labels.filter((l) => l.name !== name) } : r,
    );
    const { repos: nextRepos } = this.orderRepos(this.rawRepos, this.snapshot.repoOrder);
    const nextTasks = this.snapshot.tasks.map((t) =>
      t.repo_id === repoId && t.labels.includes(name)
        ? { ...t, labels: t.labels.filter((l) => l !== name) }
        : t,
    );
    this.emit({
      labels: this.snapshot.labels.filter((l) => !(l.repo_id === repoId && l.name === name)),
      repos: nextRepos,
      tasks: nextTasks,
    });
    this.pushToast({ message: `Deleted label ${name}` });
    this.scheduleRefresh("all");
  }

  async createEpic(body: {
    repo: string;
    title: string;
    description?: string;
    status?: EpicStatus;
    priority?: Priority | null;
    color?: string | null;
  }): Promise<EpicView> {
    const created = await api.createEpic(body);
    const exists = this.snapshot.epics.some((e) => e.id === created.id);
    const nextEpics = exists
      ? this.snapshot.epics.map((e) => (e.id === created.id ? created : e))
      : [created, ...this.snapshot.epics];
    this.emit({ epics: nextEpics });
    this.pushToast({ message: `Created ${created.display_id} — ${created.title}` });
    this.scheduleRefresh("lists");
    return created;
  }

  async patchEpic(
    epicId: string,
    repoId: string,
    patch: EpicPatchFields,
    options: PatchEpicOptions = {},
  ): Promise<boolean> {
    const prevEpic =
      this.snapshot.activeEpic?.id === epicId
        ? this.snapshot.activeEpic
        : this.snapshot.epics.find((e) => e.id === epicId) ?? null;

    if (options.optimistic !== false && prevEpic) {
      const optimisticView: EpicView = {
        ...prevEpic,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
        ...(patch.color !== undefined ? { color: patch.color } : {}),
        updated_at: Date.now(),
      };
      this.applyEpicViewUpdate(optimisticView);
    }

    this.pauseInFlightRefreshForWrite();
    this.pendingWrites++;
    try {
      const updated = await api.patchEpic(epicId, { repo: repoId, ...patch });
      this.applyEpicViewUpdate(updated);
      if (options.toastMessage) {
        this.pushToast({ message: options.toastMessage });
      }
      return true;
    } catch (err) {
      if (options.optimistic !== false && prevEpic) {
        this.applyEpicViewUpdate(prevEpic);
      }
      if (!(err instanceof ApiError && err.status === 401)) {
        const detail = err instanceof Error ? err.message : String(err);
        let errToastId = 0;
        errToastId = this.pushToast({
          message: options.errorLabel ?? "Couldn't update epic",
          subtext: detail,
          tone: "error",
          retry: () => {
            this.dismissToast(errToastId);
            void this.patchEpic(epicId, repoId, patch, options);
          },
        });
      }
      return false;
    } finally {
      this.pendingWrites = Math.max(0, this.pendingWrites - 1);
      if (this.pendingWrites === 0) {
        this.deferredRefresh = mergeRefreshLevel(this.deferredRefresh, "lists");
        this.flushDeferredRefresh();
      }
    }
  }

  private applyEpicViewUpdate(updated: EpicView): void {
    const exists = this.snapshot.epics.some((e) => e.id === updated.id);
    const nextEpics = exists
      ? this.snapshot.epics.map((e) => (e.id === updated.id ? updated : e))
      : [updated, ...this.snapshot.epics];
    const curActive = this.snapshot.activeEpic;
    const nextActiveEpic: EpicDetail | null =
      curActive && curActive.id === updated.id
        ? {
            ...updated,
            notes: curActive.notes,
            tasks: curActive.tasks.map((t) => ({
              ...t,
              epic_display_id: updated.display_id,
              epic_title: updated.title,
              epic_color: updated.color,
            })),
          }
        : curActive;
    const nextTasks = this.snapshot.tasks.map((t) =>
      t.epic_id === updated.id
        ? {
            ...t,
            epic_display_id: updated.display_id,
            epic_title: updated.title,
            epic_color: updated.color,
          }
        : t,
    );
    this.emit({
      epics: nextEpics,
      activeEpic: nextActiveEpic,
      tasks: nextTasks,
    });
  }

  async addEpicNote(
    epicId: string,
    body: { repo?: string; actor?: string; is_agent?: boolean; body: string },
    options?: { silent?: boolean },
  ): Promise<Note> {
    const note = await api.addEpicNote(epicId, body);
    const curActive = this.snapshot.activeEpic;
    if (curActive && curActive.id === epicId) {
      const alreadyPresent = curActive.notes.some((n) => n.id === note.id);
      const nextNotes = alreadyPresent ? curActive.notes : [...curActive.notes, note];
      this.emit({
        activeEpic: {
          ...curActive,
          notes: nextNotes,
          updated_at: Math.max(curActive.updated_at, note.created_at),
        },
      });
    }
    if (!options?.silent) {
      this.pushToast({ message: "Note posted" });
    }
    this.scheduleRefresh("lists");
    return note;
  }

  async attachRepo(path: string): Promise<RepoView> {
    const repo = await api.attachRepo(path);
    const exists = this.rawRepos.some((r) => r.id === repo.id);
    this.rawRepos = exists
      ? this.rawRepos.map((r) => (r.id === repo.id ? repo : r))
      : [...this.rawRepos, repo];
    const { repos: nextRepos, hasCustomRepoOrder: custom } = this.orderRepos(
      this.rawRepos,
      this.snapshot.repoOrder,
    );
    const nextScope = this.snapshot.scope || repo.id;
    this.syncRepoIdentityColor(nextRepos, nextScope);
    this.emit({ repos: nextRepos, hasCustomRepoOrder: custom, scope: nextScope });
    this.scheduleRefresh("all");
    return repo;
  }

  async patchRepo(
    repoId: string,
    body: { color?: string | null; ledger_remote?: string | null },
  ): Promise<RepoView> {
    const updated = await api.patchRepo(repoId, body);
    this.rawRepos = this.rawRepos.map((r) => (r.id === updated.id ? updated : r));
    const { repos: nextRepos } = this.orderRepos(this.rawRepos, this.snapshot.repoOrder);
    this.syncRepoIdentityColor(nextRepos, this.snapshot.scope);
    this.emit({ repos: nextRepos });
    this.scheduleRefresh("repos");
    return updated;
  }

  setRepoOrder(order: readonly string[]): void {
    const nextOrder =
      this.rawRepos.length > 0
        ? applyRepoOrder(this.rawRepos, order).map((r) => r.id)
        : order.filter((id) => typeof id === "string" && id.trim().length > 0);
    const custom = hasCustomRepoOrder(this.rawRepos, nextOrder);
    let persistedOrder: string[];
    if ((this.rawRepos.length > 0 && !custom) || nextOrder.length === 0) {
      clearRepoOrder();
      persistedOrder = [];
    } else {
      persistedOrder = saveRepoOrder(nextOrder);
    }
    const { repos, hasCustomRepoOrder: nextCustom } = this.orderRepos(
      this.rawRepos,
      persistedOrder,
    );
    this.emit({
      repos,
      repoOrder: persistedOrder,
      hasCustomRepoOrder: nextCustom,
    });
  }

  moveRepo(repoId: string, delta: -1 | 1): void {
    if (this.rawRepos.length <= 1) return;
    const currentIds = this.snapshot.repos.map((r) => r.id);
    const nextOrder = moveRepoInOrder(this.rawRepos, this.snapshot.repoOrder, repoId, delta);
    if (
      nextOrder.length === currentIds.length &&
      nextOrder.every((id, i) => id === currentIds[i])
    ) {
      return;
    }
    this.setRepoOrder(nextOrder);
  }

  resetRepoOrder(): void {
    clearRepoOrder();
    const repos = [...this.rawRepos];
    this.emit({
      repos,
      repoOrder: [],
      hasCustomRepoOrder: false,
    });
  }

  async addTaskNote(
    taskId: string,
    body: { repo?: string; actor?: string; is_agent?: boolean; body: string },
    options?: { silent?: boolean },
  ): Promise<Note> {
    const note = await api.addNote(taskId, body);
    const curActive = this.snapshot.activeTask;
    let nextActiveTask = curActive;
    if (curActive && curActive.id === taskId) {
      const alreadyPresent = curActive.notes.some((n) => n.id === note.id);
      const nextNotes = alreadyPresent ? curActive.notes : [...curActive.notes, note];
      nextActiveTask = {
        ...curActive,
        notes: nextNotes,
        note_count: nextNotes.length,
        latest_note: note,
        updated_at: Math.max(curActive.updated_at, note.created_at),
      };
    }
    const nextTasks = this.snapshot.tasks.map((t) =>
      t.id === taskId
        ? {
            ...t,
            note_count: t.latest_note?.id === note.id ? t.note_count : t.note_count + 1,
            latest_note: note,
            updated_at: Math.max(t.updated_at, note.created_at),
          }
        : t,
    );
    this.emit({ tasks: nextTasks, activeTask: nextActiveTask });
    if (!options?.silent) {
      this.pushToast({ message: "Note posted" });
    }
    this.scheduleRefresh("lists");
    return note;
  }

  setScope(nextScope: string, options?: { persist?: boolean }): void {
    const trimmed = nextScope.trim();
    if (!trimmed) return;
    const prevScope = this.snapshot.scope;
    let nextMru = this.snapshot.repoMru;
    if (options?.persist !== false) {
      this.persistedScope = trimmed;
      saveUiPrefs({ lastRepo: trimmed });
      const storedMru = loadRepoMru();
      const baseMru = storedMru.length > 0 ? storedMru : this.snapshot.repoMru;
      const withPrev =
        prevScope && prevScope !== trimmed ? recordScopeVisit(baseMru, prevScope) : baseMru;
      nextMru = saveRepoMru(recordScopeVisit(withPrev, trimmed));
    }
    if (trimmed === this.snapshot.scope) {
      this.syncRepoIdentityColor(this.snapshot.repos, trimmed);
      if (nextMru !== this.snapshot.repoMru) {
        this.emit({ repoMru: nextMru });
      }
      return;
    }
    this.syncRepoIdentityColor(this.snapshot.repos, trimmed);
    this.emit({ scope: trimmed, repoMru: nextMru });
    if (this.started && !this.snapshot.authRequired) {
      void this.runRefresh(this.snapshot.loaded ? "lists" : "all");
    }
  }

  setActiveTaskTarget(target: ActiveTaskTarget | null): void {
    const same =
      target?.repo === this.activeTaskTarget?.repo &&
      target?.displayId === this.activeTaskTarget?.displayId;
    if (same && (this.snapshot.activeTask !== null || this.snapshot.activeTaskNotFound)) {
      return;
    }

    this.taskAbort?.abort();
    this.taskAbort = null;
    this.taskSeq += 1;
    this.activeTaskTarget = target;
    this.activeTaskUlid = null;

    if (!target) {
      if (this.snapshot.activeTask !== null || this.snapshot.activeTaskNotFound) {
        this.emit({ activeTask: null, activeTaskNotFound: false });
      }
      return;
    }

    const matchesCurrent =
      this.snapshot.activeTask?.repo_id === target.repo &&
      this.snapshot.activeTask?.display_id === target.displayId;
    if (!matchesCurrent && (this.snapshot.activeTask !== null || this.snapshot.activeTaskNotFound)) {
      this.emit({ activeTask: null, activeTaskNotFound: false });
    }

    if (this.snapshot.authRequired) return;

    const controller = new AbortController();
    this.taskAbort = controller;
    const seq = this.taskSeq;

    void api
      .getTask(target.displayId, target.repo, controller.signal)
      .then((detail) => {
        if (seq !== this.taskSeq || controller.signal.aborted) return;
        this.activeTaskUlid = { id: detail.id, repoId: detail.repo_id };
        this.emit({ activeTask: detail, activeTaskNotFound: false });
        if (detail.display_id !== target.displayId) {
          this.activeTaskTarget = { repo: detail.repo_id, displayId: detail.display_id };
          this.callbacks.onDisplayIdChanged?.(detail.repo_id, detail.display_id);
        }
      })
      .catch((err) => {
        if (isAbortError(err) || seq !== this.taskSeq) return;
        if (err instanceof ApiError && err.status === 401) return;
        if (err instanceof ApiError && err.status === 404) {
          this.emit({ activeTask: null, activeTaskNotFound: true });
        }
      });
  }

  setActiveEpicTarget(target: ActiveEpicTarget | null): void {
    const same =
      target === null
        ? this.activeEpicTarget === null
        : this.activeEpicTarget !== null &&
          ("displayId" in target && "displayId" in this.activeEpicTarget
            ? target.repo === this.activeEpicTarget.repo &&
              target.displayId === this.activeEpicTarget.displayId
            : "id" in target &&
              "id" in this.activeEpicTarget &&
              target.id === this.activeEpicTarget.id &&
              target.repo === this.activeEpicTarget.repo);
    if (same && (this.snapshot.activeEpic !== null || this.snapshot.activeEpicNotFound)) {
      return;
    }

    this.epicAbort?.abort();
    this.epicAbort = null;
    this.epicSeq += 1;
    this.activeEpicTarget = target;
    this.activeEpicUlid = null;

    if (!target) {
      if (this.snapshot.activeEpic !== null || this.snapshot.activeEpicNotFound) {
        this.emit({ activeEpic: null, activeEpicNotFound: false });
      }
      return;
    }

    const matchesCurrent =
      this.snapshot.activeEpic !== null &&
      ("displayId" in target
        ? this.snapshot.activeEpic.repo_id === target.repo &&
          this.snapshot.activeEpic.display_id.toLowerCase() === target.displayId.toLowerCase()
        : this.snapshot.activeEpic.id === target.id);
    if (!matchesCurrent && (this.snapshot.activeEpic !== null || this.snapshot.activeEpicNotFound)) {
      this.emit({ activeEpic: null, activeEpicNotFound: false });
    }

    if (this.snapshot.authRequired) return;

    const controller = new AbortController();
    this.epicAbort = controller;
    const seq = this.epicSeq;
    const lookupKey = "displayId" in target ? target.displayId : target.id;
    const lookupRepo = target.repo;

    void api
      .getEpic(lookupKey, lookupRepo, controller.signal)
      .then((detail) => {
        if (seq !== this.epicSeq || controller.signal.aborted) return;
        this.activeEpicUlid = { id: detail.id, repoId: detail.repo_id };
        const needsCanonicalize =
          !("displayId" in target) ||
          target.repo !== detail.repo_id ||
          target.displayId !== detail.display_id;
        this.activeEpicTarget = { repo: detail.repo_id, displayId: detail.display_id };
        this.emit({ activeEpic: detail, activeEpicNotFound: false });
        if (needsCanonicalize) {
          this.callbacks.onEpicRouteCanonicalized?.(detail.repo_id, detail.display_id);
        }
      })
      .catch((err) => {
        if (isAbortError(err) || seq !== this.epicSeq) return;
        if (err instanceof ApiError && err.status === 401) return;
        if (err instanceof ApiError && err.status === 404) {
          this.emit({ activeEpic: null, activeEpicNotFound: true });
        }
      });
  }

  async syncRepo(repoId: string): Promise<void> {
    if (this.snapshot.syncingRepoIds[repoId]) return;
    this.emit({
      syncingRepoIds: { ...this.snapshot.syncingRepoIds, [repoId]: true },
    });
    try {
      await api.syncRepo(repoId);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        return;
      }
    } finally {
      const next = { ...this.snapshot.syncingRepoIds };
      delete next[repoId];
      this.emit({ syncingRepoIds: next });
      await this.runRefresh("repos");
    }
  }

  async signIn(token: string): Promise<void> {
    const trimmed = token.trim();
    await api.verifyToken(trimmed);
    setStoredAuthToken(trimmed);
    this.emit({
      hasAuthToken: true,
      authRequired: false,
      authReason: null,
      error: null,
    });
    this.connectSse();
    await this.runRefresh("all");
    if (this.activeTaskTarget) {
      const target = this.activeTaskTarget;
      this.activeTaskTarget = null;
      this.setActiveTaskTarget(target);
    }
    if (this.activeEpicTarget) {
      const target = this.activeEpicTarget;
      this.activeEpicTarget = null;
      this.setActiveEpicTarget(target);
    }
  }

  signOut(): void {
    setStoredAuthToken(null);
    this.stopSse();
    this.clearCoalesceTimer();
    this.refreshAbort?.abort();
    this.refreshAbort = null;
    this.inFlightLevel = "none";
    this.taskAbort?.abort();
    this.taskAbort = null;
    this.epicAbort?.abort();
    this.epicAbort = null;
    this.emit({
      sseConnected: false,
      sseStatus: "connecting",
      hasAuthToken: false,
      authReason: null,
    });
    if (this.started) {
      this.connectSse();
      void this.runRefresh("all");
    }
  }

  retryConnection(): void {
    if (!this.started || this.snapshot.authRequired) return;
    this.connectSse();
    void this.runRefresh("all");
  }
}
