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

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // ignore non-json error body
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export const api = {
  listRepos(): Promise<RepoView[]> {
    return request("/api/v1/repos");
  },

  attachRepo(path: string): Promise<RepoView> {
    return request("/api/v1/repos", {
      method: "POST",
      body: JSON.stringify({ path }),
    });
  },

  setLedgerRemote(repoId: string, ledgerRemote: string | null): Promise<RepoView> {
    return request(`/api/v1/repos/${encodeURIComponent(repoId)}`, {
      method: "PATCH",
      body: JSON.stringify({ ledger_remote: ledgerRemote }),
    });
  },

  syncRepo(repoId: string): Promise<{ ok: boolean; outcome: string }> {
    return request(`/api/v1/repos/${encodeURIComponent(repoId)}/sync`, {
      method: "POST",
    });
  },

  listLabels(repo?: string): Promise<LabelView[]> {
    const qs = repo && repo !== "all" ? `?repo=${encodeURIComponent(repo)}` : "";
    return request(`/api/v1/labels${qs}`);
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

  listEpics(repo?: string): Promise<EpicView[]> {
    const qs = repo && repo !== "all" ? `?repo=${encodeURIComponent(repo)}` : "";
    return request(`/api/v1/epics${qs}`);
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

  listTasks(params?: {
    repo?: string;
    q?: string;
    label?: string;
    exclude_label?: string;
    active_only?: boolean;
  }): Promise<TaskView[]> {
    const sp = new URLSearchParams();
    if (params?.repo && params.repo !== "all") sp.set("repo", params.repo);
    if (params?.q?.trim()) sp.set("q", params.q.trim());
    if (params?.label?.trim()) sp.set("label", params.label.trim());
    if (params?.exclude_label?.trim()) sp.set("exclude_label", params.exclude_label.trim());
    if (params?.active_only) sp.set("active_only", "true");
    const qs = sp.toString() ? `?${sp.toString()}` : "";
    return request(`/api/v1/tasks${qs}`);
  },

  getTask(id: string, repo?: string): Promise<TaskDetail> {
    const qs = repo ? `?repo=${encodeURIComponent(repo)}` : "";
    return request(`/api/v1/tasks/${encodeURIComponent(id)}${qs}`);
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

  subscribeEvents(onUpdate: () => void, onStatus: (connected: boolean) => void): () => void {
    const es = new EventSource("/api/v1/events");
    es.onopen = () => onStatus(true);
    es.onerror = () => onStatus(false);
    es.addEventListener("update", () => onUpdate());
    return () => {
      es.close();
      onStatus(false);
    };
  },
};
