import type {
  ActiveAgent,
  EpicStatus,
  EpicView,
  LabelView,
  Note,
  Priority,
  RepoView,
  TaskDetail,
  TaskStatus,
  TaskView,
} from "./types";

const AUTH_TOKEN_KEY = "tuhdoo_auth_token";
const SSE_BACKOFF_MS = [1000, 2000, 4000, 8000, 15000];

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === "AbortError"
    : err instanceof Error && err.name === "AbortError";
}

export function getStoredAuthToken(): string | null {
  try {
    const val = sessionStorage.getItem(AUTH_TOKEN_KEY);
    return val && val.trim().length > 0 ? val : null;
  } catch {
    return null;
  }
}

export function setStoredAuthToken(token: string | null): void {
  try {
    const trimmed = token?.trim() ?? "";
    if (trimmed) {
      sessionStorage.setItem(AUTH_TOKEN_KEY, trimmed);
    } else {
      sessionStorage.removeItem(AUTH_TOKEN_KEY);
    }
  } catch {
    // sessionStorage unavailable
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

interface RequestOptions extends RequestInit {
  tokenOverride?: string;
}

async function request<T>(url: string, init?: RequestOptions): Promise<T> {
  const { tokenOverride, ...fetchInit } = init ?? {};
  const headers = new Headers(fetchInit.headers);
  if (fetchInit.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const token = tokenOverride !== undefined ? tokenOverride : getStoredAuthToken();
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const res = await fetch(url, {
    ...fetchInit,
    headers,
  });

  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // ignore non-json error body
    }
    if (res.status === 401 && tokenOverride === undefined) {
      unauthorizedHandler?.();
    }
    throw new ApiError(res.status, msg);
  }
  return (await res.json()) as T;
}

export interface SubscribeEventsOptions {
  onUpdate: () => void;
  onStatus: (connected: boolean) => void;
  onReconnect?: () => void;
}

export const api = {
  verifyToken(token: string, signal?: AbortSignal): Promise<RepoView[]> {
    return request("/api/v1/repos", { tokenOverride: token.trim(), signal });
  },

  listRepos(signal?: AbortSignal): Promise<RepoView[]> {
    return request("/api/v1/repos", { signal });
  },

  attachRepo(path: string): Promise<RepoView> {
    return request("/api/v1/repos", {
      method: "POST",
      body: JSON.stringify({ path }),
    });
  },

  patchRepo(
    repoId: string,
    body: { color?: string | null; ledger_remote?: string | null },
  ): Promise<RepoView> {
    return request(`/api/v1/repos/${encodeURIComponent(repoId)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  },

  setLedgerRemote(repoId: string, ledgerRemote: string | null): Promise<RepoView> {
    return api.patchRepo(repoId, { ledger_remote: ledgerRemote });
  },

  syncRepo(repoId: string): Promise<{ ok: boolean; outcome: string }> {
    return request(`/api/v1/repos/${encodeURIComponent(repoId)}/sync`, {
      method: "POST",
    });
  },

  listLabels(repo?: string, signal?: AbortSignal): Promise<LabelView[]> {
    const qs = repo && repo !== "all" ? `?repo=${encodeURIComponent(repo)}` : "";
    return request(`/api/v1/labels${qs}`, { signal });
  },

  upsertLabel(body: { repo: string; name: string; color?: string }): Promise<LabelView> {
    return request("/api/v1/labels", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  deleteLabel(repo: string, name: string): Promise<{ ok: boolean }> {
    return request(
      `/api/v1/labels/${encodeURIComponent(name)}?repo=${encodeURIComponent(repo)}`,
      { method: "DELETE" },
    );
  },

  listEpics(repo?: string, signal?: AbortSignal): Promise<EpicView[]> {
    const qs = repo && repo !== "all" ? `?repo=${encodeURIComponent(repo)}` : "";
    return request(`/api/v1/epics${qs}`, { signal });
  },

  createEpic(body: {
    repo: string;
    title: string;
    description?: string;
    status?: EpicStatus;
    priority?: Priority | null;
    color?: string | null;
  }): Promise<EpicView> {
    return request("/api/v1/epics", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  patchEpic(
    id: string,
    body: {
      repo: string;
      title?: string;
      description?: string;
      status?: EpicStatus;
      priority?: Priority | null;
      color?: string | null;
    },
  ): Promise<EpicView> {
    return request(`/api/v1/epics/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  },

  listTasks(
    params?: {
      repo?: string;
      q?: string;
      label?: string;
      exclude_label?: string;
      active_only?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<TaskView[]> {
    const sp = new URLSearchParams();
    if (params?.repo && params.repo !== "all") sp.set("repo", params.repo);
    if (params?.q?.trim()) sp.set("q", params.q.trim());
    if (params?.label?.trim()) sp.set("label", params.label.trim());
    if (params?.exclude_label?.trim()) sp.set("exclude_label", params.exclude_label.trim());
    if (params?.active_only) sp.set("active_only", "true");
    const qs = sp.toString() ? `?${sp.toString()}` : "";
    return request(`/api/v1/tasks${qs}`, { signal });
  },

  getTask(id: string, repo?: string, signal?: AbortSignal): Promise<TaskDetail> {
    const qs = repo ? `?repo=${encodeURIComponent(repo)}` : "";
    return request(`/api/v1/tasks/${encodeURIComponent(id)}${qs}`, { signal });
  },

  createTask(body: {
    repo: string;
    title: string;
    description?: string;
    status?: TaskStatus;
    priority?: Priority | null;
    epic_id?: string | null;
    blocked_reason?: string | null;
    labels?: string[];
  }): Promise<TaskDetail> {
    return request("/api/v1/tasks", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  patchTask(
    id: string,
    body: {
      repo?: string;
      title?: string;
      description?: string;
      status?: TaskStatus;
      priority?: Priority | null;
      epic_id?: string | null;
      blocked_reason?: string | null;
      labels?: string[];
      active_agent?: ActiveAgent | null;
    },
  ): Promise<TaskDetail> {
    return request(`/api/v1/tasks/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  },

  addNote(
    taskId: string,
    body: { repo?: string; actor?: string; is_agent?: boolean; body: string },
  ): Promise<Note> {
    return request(`/api/v1/tasks/${encodeURIComponent(taskId)}/notes`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  subscribeEvents({
    onUpdate,
    onStatus,
    onReconnect,
  }: SubscribeEventsOptions): () => void {
    let closed = false;
    let attempt = 0;
    let hasConnectedBefore = false;
    let activeController: AbortController | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleReconnect = () => {
      if (closed) return;
      const delay = SSE_BACKOFF_MS[Math.min(attempt, SSE_BACKOFF_MS.length - 1)];
      attempt++;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void connect();
      }, delay);
    };

    const connect = async () => {
      if (closed) return;
      const controller = new AbortController();
      activeController = controller;

      const headers = new Headers({ Accept: "text/event-stream" });
      const token = getStoredAuthToken();
      if (token) {
        headers.set("Authorization", `Bearer ${token}`);
      }

      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      try {
        const res = await fetch("/api/v1/events", {
          method: "GET",
          headers,
          cache: "no-store",
          signal: controller.signal,
        });

        if (closed) return;

        if (res.status === 401) {
          onStatus(false);
          unauthorizedHandler?.();
          return;
        }

        if (!res.ok || !res.body) {
          throw new ApiError(res.status, `SSE failed (${res.status})`);
        }

        const isRecovery = hasConnectedBefore || attempt > 0;
        attempt = 0;
        onStatus(true);
        if (isRecovery) {
          onReconnect?.();
        }
        hasConnectedBefore = true;

        reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let eventName = "";
        let dataLines: string[] = [];

        const processLine = (line: string) => {
          if (line === "") {
            if (eventName === "update" || eventName === "resync" || (eventName === "" && dataLines.length > 0)) {
              onUpdate();
            }
            eventName = "";
            dataLines = [];
            return;
          }
          if (line.startsWith(":")) {
            return;
          }
          const colonIdx = line.indexOf(":");
          const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
          let value = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
          if (value.startsWith(" ")) {
            value = value.slice(1);
          }
          if (field === "event") {
            eventName = value;
          } else if (field === "data") {
            dataLines.push(value);
          }
        };

        while (!closed) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let idx = 0;
          while (idx < buffer.length) {
            const nl = buffer.indexOf("\n", idx);
            const cr = buffer.indexOf("\r", idx);
            let end = -1;
            let step = 1;
            if (cr !== -1 && (nl === -1 || cr < nl)) {
              if (cr === buffer.length - 1) {
                break;
              }
              end = cr;
              step = buffer[cr + 1] === "\n" ? 2 : 1;
            } else if (nl !== -1) {
              end = nl;
              step = 1;
            } else {
              break;
            }
            const line = buffer.slice(idx, end);
            idx = end + step;
            processLine(line);
          }
          buffer = buffer.slice(idx);
        }
      } catch (err) {
        if (closed || isAbortError(err)) {
          return;
        }
      } finally {
        if (reader) {
          void reader.cancel().catch(() => {});
        }
        if (activeController === controller) {
          activeController = null;
        }
      }

      if (!closed) {
        onStatus(false);
        scheduleReconnect();
      }
    };

    void connect();

    return () => {
      closed = true;
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      activeController?.abort();
      activeController = null;
      onStatus(false);
    };
  },
};
