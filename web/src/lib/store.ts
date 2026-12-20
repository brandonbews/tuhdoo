import type { EpicDetail, EpicView, LabelView, RepoView, TaskDetail, TaskView } from "../types";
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
import { loadUiPrefs, saveUiPrefs } from "./uiPrefs";

export type RefreshLevel = "none" | "repos" | "lists" | "all";

export function mergeRefreshLevel(a: RefreshLevel, b: RefreshLevel): RefreshLevel {
  if (a === "none") return b;
  if (b === "none") return a;
  return a === b ? a : "all";
}

const COALESCE_MS = 60;

export interface ActiveTaskTarget {
  repo: string;
  displayId: string;
}

export interface StoreSnapshot {
  repos: RepoView[];
  epics: EpicView[];
  labels: LabelView[];
  tasks: TaskView[];
  activeTask: TaskDetail | null;
  activeTaskNotFound: boolean;
  activeEpic: EpicDetail | null;
  activeEpicNotFound: boolean;
  scope: string;
  loaded: boolean;
  error: string | null;
  sseConnected: boolean;
  authRequired: boolean;
  authReason: string | null;
  hasAuthToken: boolean;
  syncingRepoIds: Record<string, boolean>;
}

type Listener = () => void;

export interface StoreCallbacks {
  onDisplayIdChanged?: (repoId: string, newDisplayId: string) => void;
  onActiveTaskRemoved?: () => void;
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
  private activeEpicId: string | null = null;

  constructor(callbacks: StoreCallbacks = {}) {
    this.callbacks = callbacks;
    const prefs = loadUiPrefs();
    this.snapshot = {
      repos: [],
      epics: [],
      labels: [],
      tasks: [],
      activeTask: null,
      activeTaskNotFound: false,
      activeEpic: null,
      activeEpicNotFound: false,
      scope: prefs.lastRepo ?? "",
      loaded: false,
      error: null,
      sseConnected: false,
      authRequired: false,
      authReason: null,
      hasAuthToken: getStoredAuthToken() !== null,
      syncingRepoIds: {},
    };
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

  private syncRepoIdentityColor(repos: RepoView[], scope: string): void {
    if (!scope || scope === "all") {
      setActiveRepoColor(null);
      return;
    }
    const repo = repos.find((r) => r.id === scope);
    setActiveRepoColor(repo?.color ?? null);
  }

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
      this.emit({
        hasAuthToken: false,
        sseConnected: false,
        authRequired: true,
        authReason: hadToken
          ? "Your bearer token was rejected. Enter a valid token to continue."
          : this.snapshot.authReason,
      });
    });

    this.connectSse();
    void this.runRefresh("all");
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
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
        if (this.snapshot.sseConnected !== connected) {
          this.emit({ sseConnected: connected });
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
        repos = await api.listRepos(controller.signal);
        if (seq !== this.refreshSeq || controller.signal.aborted) return;
        scope = this.resolveScope(repos, scope);
        this.syncRepoIdentityColor(repos, scope);
        this.emit({ repos, scope });
        if (effectiveLevel === "repos" && this.snapshot.loaded) {
          return;
        }
      }

      const scopeParam = scope && scope !== "all" ? scope : undefined;
      const [epics, labels, tasks] = await Promise.all([
        api.listEpics(undefined, controller.signal),
        api.listLabels(scopeParam, controller.signal),
        api.listTasks({ repo: scopeParam }, controller.signal),
      ]);
      if (seq !== this.refreshSeq || controller.signal.aborted) return;

      this.emit({
        repos,
        epics,
        labels,
        tasks,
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

    const epicId = this.activeEpicId;
    if (epicId) {
      try {
        const freshEpic = await api.getEpic(epicId, undefined, signal);
        if (seq !== this.refreshSeq || signal.aborted) return;
        if (this.activeEpicId === epicId) {
          this.emit({ activeEpic: freshEpic, activeEpicNotFound: false });
        }
      } catch (err) {
        if (isAbortError(err) || seq !== this.refreshSeq) return;
        if (err instanceof ApiError && err.status === 404 && this.activeEpicId === epicId) {
          this.emit({ activeEpic: null, activeEpicNotFound: true });
        }
      }
    }
  }

  setScope(nextScope: string, options?: { persist?: boolean }): void {
    const trimmed = nextScope.trim();
    if (!trimmed) return;
    if (options?.persist !== false) {
      saveUiPrefs({ lastRepo: trimmed });
    }
    if (trimmed === this.snapshot.scope) {
      this.syncRepoIdentityColor(this.snapshot.repos, trimmed);
      return;
    }
    this.syncRepoIdentityColor(this.snapshot.repos, trimmed);
    this.emit({ scope: trimmed });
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

  setActiveEpicId(epicId: string | null): void {
    if (epicId === this.activeEpicId && (this.snapshot.activeEpic !== null || this.snapshot.activeEpicNotFound)) {
      return;
    }

    this.epicAbort?.abort();
    this.epicAbort = null;
    this.epicSeq += 1;
    this.activeEpicId = epicId;

    if (!epicId) {
      if (this.snapshot.activeEpic !== null || this.snapshot.activeEpicNotFound) {
        this.emit({ activeEpic: null, activeEpicNotFound: false });
      }
      return;
    }

    if (this.snapshot.authRequired) return;

    const controller = new AbortController();
    this.epicAbort = controller;
    const seq = this.epicSeq;

    void api
      .getEpic(epicId, undefined, controller.signal)
      .then((detail) => {
        if (seq !== this.epicSeq || controller.signal.aborted) return;
        this.emit({ activeEpic: detail, activeEpicNotFound: false });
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
    if (this.activeEpicId) {
      const epicId = this.activeEpicId;
      this.activeEpicId = null;
      this.setActiveEpicId(epicId);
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
    setActiveRepoColor(null);
    this.emit({
      repos: [],
      epics: [],
      labels: [],
      tasks: [],
      activeTask: null,
      activeTaskNotFound: false,
      activeEpic: null,
      activeEpicNotFound: false,
      loaded: false,
      error: null,
      sseConnected: false,
      hasAuthToken: false,
      authRequired: true,
      authReason: null,
    });
  }

  retryConnection(): void {
    if (!this.started || this.snapshot.authRequired) return;
    this.connectSse();
    void this.runRefresh("all");
  }
}
