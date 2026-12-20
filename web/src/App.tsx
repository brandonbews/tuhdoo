import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./styles.css";
import {
  ApiError,
  api,
  getStoredAuthToken,
  isAbortError,
  setStoredAuthToken,
  setUnauthorizedHandler,
} from "./lib/api";
import { AttachRepoModal } from "./components/AttachRepoModal";
import { AuthModal } from "./components/AuthModal";
import { EpicHeader } from "./components/EpicHeader";
import { EpicModal } from "./components/EpicModal";
import { QuickCaptureModal } from "./components/QuickCaptureModal";
import { Sidebar } from "./components/Sidebar";
import { TaskRow } from "./components/TaskRow";
import { TaskSheet } from "./components/TaskSheet";
import { PriorityGlyph, ProgressRing, StatusGlyph } from "./icons";
import type {
  EpicView,
  LabelView,
  NavTarget,
  RepoView,
  TaskDetail,
  TaskStatus,
  TaskView,
} from "./types";
import { EPIC_COLORS, EPIC_STATUS_LABELS, PRIORITY_LABELS, defaultLabelColor } from "./types";

const ACTIVE_GROUPS: { status: TaskStatus; label: string }[] = [
  { status: "in_progress", label: "In Progress" },
  { status: "blocked", label: "Blocked / Waiting" },
  { status: "ready", label: "Ready" },
];

const INTERACTIVE_SELECTOR = 'button, a[href], input, select, textarea, [role="button"]';

function makeFetchKey(
  authVersion: number,
  repo: string,
  q: string,
  label: string,
  activeOnly: boolean,
): string {
  return JSON.stringify([authVersion, repo, q, label, activeOnly]);
}

export function App() {
  const [repos, setRepos] = useState<RepoView[]>([]);
  const [selectedRepo, setSelectedRepo] = useState<string>("");
  const [allEpics, setAllEpics] = useState<EpicView[]>([]);
  const [labels, setLabels] = useState<LabelView[]>([]);
  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [nav, setNav] = useState<NavTarget>({ kind: "active" });
  const [agentOnly, setAgentOnly] = useState(false);
  const [selectedLabel, setSelectedLabel] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selectedTask, setSelectedTask] = useState<TaskDetail | null>(null);
  const [focusIdx, setFocusIdx] = useState<number>(-1);
  const [sseConnected, setSseConnected] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [hasAuthToken, setHasAuthToken] = useState<boolean>(() => getStoredAuthToken() !== null);
  const [authRequired, setAuthRequired] = useState(false);
  const [authReason, setAuthReason] = useState<string | null>(null);
  const [authVersion, setAuthVersion] = useState(0);

  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [newEpicOpen, setNewEpicOpen] = useState(false);
  const [attachRepoOpen, setAttachRepoOpen] = useState(false);

  const searchRef = useRef<HTMLInputElement>(null);
  const taskSheetFlushCloseRef = useRef<(() => Promise<void>) | null>(null);

  const hasAuthTokenRef = useRef(hasAuthToken);
  hasAuthTokenRef.current = hasAuthToken;

  const selectedRepoRef = useRef(selectedRepo);
  selectedRepoRef.current = selectedRepo;

  const selectedTaskRef = useRef<TaskDetail | null>(selectedTask);
  selectedTaskRef.current = selectedTask;

  const refreshAbortRef = useRef<AbortController | null>(null);
  const refreshSeqRef = useRef(0);
  const lastFetchKeyRef = useRef<string | null>(null);

  const openTaskAbortRef = useRef<AbortController | null>(null);
  const openTaskSeqRef = useRef(0);

  const effectiveActiveOnly = nav.kind === "active" && agentOnly;

  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (hasAuthTokenRef.current) {
        hasAuthTokenRef.current = false;
        setStoredAuthToken(null);
        setHasAuthToken(false);
        setAuthReason("Your bearer token was rejected. Enter a valid token to continue.");
      }
      setSseConnected(false);
      setAuthRequired(true);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    if (searchQuery.trim() === "") {
      setDebouncedSearch("");
      return;
    }
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 200);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const closeTaskSheet = useCallback(() => {
    openTaskSeqRef.current += 1;
    openTaskAbortRef.current?.abort();
    openTaskAbortRef.current = null;
    selectedTaskRef.current = null;
    setSelectedTask(null);
  }, []);

  const refreshAll = useCallback(
    async (repoOverride?: string) => {
      refreshAbortRef.current?.abort();
      const controller = new AbortController();
      refreshAbortRef.current = controller;
      const seq = ++refreshSeqRef.current;

      if (repoOverride !== undefined) {
        lastFetchKeyRef.current = makeFetchKey(
          authVersion,
          repoOverride,
          debouncedSearch,
          selectedLabel,
          effectiveActiveOnly,
        );
        selectedRepoRef.current = repoOverride;
        setSelectedRepo(repoOverride);
      }

      try {
        const repoList = await api.listRepos(controller.signal);
        if (seq !== refreshSeqRef.current || controller.signal.aborted) return;

        const curRepo = selectedRepoRef.current;
        const activeRepo =
          repoOverride ??
          (curRepo && (curRepo === "all" || repoList.some((r) => r.id === curRepo))
            ? curRepo
            : repoList[0]?.id ?? "");

        lastFetchKeyRef.current = makeFetchKey(
          authVersion,
          activeRepo,
          debouncedSearch,
          selectedLabel,
          effectiveActiveOnly,
        );

        setRepos(repoList);
        if (activeRepo !== curRepo) {
          selectedRepoRef.current = activeRepo;
          setSelectedRepo(activeRepo);
        }

        const [epicList, labelList, taskList] = await Promise.all([
          api.listEpics(undefined, controller.signal),
          api.listLabels(activeRepo || undefined, controller.signal),
          api.listTasks(
            {
              repo: activeRepo || undefined,
              q: debouncedSearch || undefined,
              label: selectedLabel || undefined,
              active_only: effectiveActiveOnly,
            },
            controller.signal,
          ),
        ]);
        if (seq !== refreshSeqRef.current || controller.signal.aborted) return;

        setAllEpics(epicList);
        setLabels(labelList);
        setTasks(taskList);
        setLoaded(true);
        setError(null);

        const openTaskSnapshot = selectedTaskRef.current;
        if (openTaskSnapshot) {
          try {
            const fresh = await api.getTask(
              openTaskSnapshot.id,
              openTaskSnapshot.repo_id,
              controller.signal,
            );
            if (
              seq === refreshSeqRef.current &&
              !controller.signal.aborted &&
              selectedTaskRef.current?.id === openTaskSnapshot.id
            ) {
              selectedTaskRef.current = fresh;
              setSelectedTask(fresh);
            }
          } catch (err) {
            if (isAbortError(err) || seq !== refreshSeqRef.current) return;
            if (
              err instanceof ApiError &&
              err.status === 404 &&
              selectedTaskRef.current?.id === openTaskSnapshot.id
            ) {
              closeTaskSheet();
            }
          }
        }
      } catch (err) {
        if (isAbortError(err) || seq !== refreshSeqRef.current) return;
        lastFetchKeyRef.current = null;
        if (err instanceof ApiError && err.status === 401) return;
        setLoaded(true);
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [authVersion, debouncedSearch, selectedLabel, effectiveActiveOnly, closeTaskSheet],
  );

  const refreshAllRef = useRef(refreshAll);
  useEffect(() => {
    refreshAllRef.current = refreshAll;
  }, [refreshAll]);

  useEffect(() => {
    return () => {
      refreshAbortRef.current?.abort();
      openTaskAbortRef.current?.abort();
      lastFetchKeyRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (authRequired) return;
    const key = makeFetchKey(
      authVersion,
      selectedRepo,
      debouncedSearch,
      selectedLabel,
      effectiveActiveOnly,
    );
    if (lastFetchKeyRef.current === key) return;
    lastFetchKeyRef.current = key;
    void refreshAll();
  }, [
    authRequired,
    authVersion,
    selectedRepo,
    debouncedSearch,
    selectedLabel,
    effectiveActiveOnly,
    refreshAll,
  ]);

  useEffect(() => {
    if (authRequired) {
      setSseConnected(false);
      return;
    }
    return api.subscribeEvents({
      onUpdate: () => {
        void refreshAllRef.current();
      },
      onReconnect: () => {
        void refreshAllRef.current();
      },
      onStatus: (connected) => setSseConnected(connected),
    });
  }, [authRequired, authVersion]);

  const handleAuthSubmit = async (token: string) => {
    await api.verifyToken(token);
    setStoredAuthToken(token);
    setHasAuthToken(true);
    setAuthRequired(false);
    setAuthReason(null);
    setError(null);
    lastFetchKeyRef.current = null;
    setAuthVersion((v) => v + 1);
  };

  const handleSignOut = () => {
    setStoredAuthToken(null);
    setHasAuthToken(false);
    refreshAbortRef.current?.abort();
    refreshSeqRef.current += 1;
    lastFetchKeyRef.current = null;
    closeTaskSheet();
    setNewTaskOpen(false);
    setNewEpicOpen(false);
    setAttachRepoOpen(false);
    setRepos([]);
    setAllEpics([]);
    setLabels([]);
    setTasks([]);
    setLoaded(false);
    setError(null);
    setSseConnected(false);
    setAuthReason(null);
    setAuthRequired(true);
  };

  const epics = useMemo(
    () =>
      selectedRepo && selectedRepo !== "all"
        ? allEpics.filter((e) => e.repo_id === selectedRepo)
        : allEpics,
    [allEpics, selectedRepo],
  );

  const counts = useMemo(() => {
    let inbox = 0;
    let active = 0;
    let hold = 0;
    let done = 0;
    for (const t of tasks) {
      if (t.status === "inbox") inbox++;
      else if (t.status === "in_progress" || t.status === "blocked" || t.status === "ready")
        active++;
      else if (t.status === "on_hold") hold++;
      else if (t.status === "done" || t.status === "cancelled") done++;
    }
    return { inbox, active, epics: epics.length, hold, done };
  }, [tasks, epics.length]);

  const allRepoLabels = useMemo<LabelView[]>(
    () => repos.flatMap((r) => r.labels ?? []),
    [repos],
  );

  const labelColors = useMemo<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const l of allRepoLabels) {
      map[`${l.repo_id}:${l.name}`] = l.color;
      map[l.name] = l.color;
    }
    for (const l of labels) {
      map[`${l.repo_id}:${l.name}`] = l.color;
      map[l.name] = l.color;
    }
    return map;
  }, [allRepoLabels, labels]);

  const filterLabelOptions = useMemo<{ name: string; count: number }[]>(() => {
    const map = new Map<string, number>();
    for (const l of labels) {
      map.set(l.name, (map.get(l.name) ?? 0) + l.task_count);
    }
    return Array.from(map.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [labels]);

  const activeAgentCount = useMemo(
    () => tasks.filter((t) => t.active_agent !== null).length,
    [tasks],
  );

  const flatVisibleTasks = useMemo<TaskView[]>(() => {
    if (nav.kind === "active") {
      return ACTIVE_GROUPS.flatMap((g) => tasks.filter((t) => t.status === g.status));
    }
    if (nav.kind === "inbox") return tasks.filter((t) => t.status === "inbox");
    if (nav.kind === "hold") return tasks.filter((t) => t.status === "on_hold");
    if (nav.kind === "done")
      return tasks.filter((t) => t.status === "done" || t.status === "cancelled");
    if (nav.kind === "epic") return tasks.filter((t) => t.epic_id === nav.epicId);
    return [];
  }, [nav, tasks]);

  useEffect(() => {
    setFocusIdx(-1);
  }, [selectedRepo, debouncedSearch, selectedLabel, effectiveActiveOnly, nav]);

  useEffect(() => {
    setFocusIdx((cur) => {
      if (flatVisibleTasks.length === 0) return -1;
      if (cur >= flatVisibleTasks.length) return flatVisibleTasks.length - 1;
      return cur;
    });
  }, [flatVisibleTasks.length]);

  const openTask = useCallback(
    async (t: TaskView) => {
      openTaskAbortRef.current?.abort();
      const controller = new AbortController();
      openTaskAbortRef.current = controller;
      const seq = ++openTaskSeqRef.current;

      try {
        const detail = await api.getTask(t.id, t.repo_id, controller.signal);
        if (seq !== openTaskSeqRef.current || controller.signal.aborted) return;
        selectedTaskRef.current = detail;
        setSelectedTask(detail);
      } catch (err) {
        if (isAbortError(err) || seq !== openTaskSeqRef.current) return;
        if (err instanceof ApiError && err.status === 401) return;
        if (err instanceof ApiError && err.status === 404) {
          const msg = err.message;
          if (selectedTaskRef.current?.id === t.id) {
            closeTaskSheet();
          }
          await refreshAllRef.current();
          setError(msg);
          return;
        }
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [closeTaskSheet],
  );

  useEffect(() => {
    const anyOverlayOpen =
      authRequired || newTaskOpen || newEpicOpen || attachRepoOpen || selectedTask !== null;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const typing =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        Boolean(target?.isContentEditable);

      if (e.key === "Escape") {
        if (e.defaultPrevented || tag === "SELECT") return;
        if (authRequired) return;
        if (newTaskOpen) {
          setNewTaskOpen(false);
        } else if (newEpicOpen) {
          setNewEpicOpen(false);
        } else if (attachRepoOpen) {
          setAttachRepoOpen(false);
        } else if (selectedTask) {
          void taskSheetFlushCloseRef.current?.();
        } else if (document.activeElement === searchRef.current) {
          searchRef.current?.blur();
        }
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (typing || anyOverlayOpen) return;

      if (e.key.toLowerCase() === "c") {
        e.preventDefault();
        if (repos.length === 0) setAttachRepoOpen(true);
        else setNewTaskOpen(true);
      } else if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key.toLowerCase() === "j" && flatVisibleTasks.length > 0) {
        e.preventDefault();
        setFocusIdx((i) => Math.min(flatVisibleTasks.length - 1, i + 1));
      } else if (e.key.toLowerCase() === "k" && flatVisibleTasks.length > 0) {
        e.preventDefault();
        setFocusIdx((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter" && focusIdx >= 0 && focusIdx < flatVisibleTasks.length) {
        if (target instanceof Element && target.closest(INTERACTIVE_SELECTOR)) return;
        e.preventDefault();
        void openTask(flatVisibleTasks[focusIdx]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    authRequired,
    newTaskOpen,
    newEpicOpen,
    attachRepoOpen,
    selectedTask,
    flatVisibleTasks,
    focusIdx,
    openTask,
    repos.length,
  ]);

  const changeTaskStatus = async (task: TaskView, next: TaskStatus) => {
    setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, status: next } : t)));
    try {
      await api.patchTask(task.id, { repo: task.repo_id, status: next });
      await refreshAll();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      const msg = err instanceof Error ? err.message : String(err);
      await refreshAll();
      setError(msg);
    }
  };

  const handleSyncNow = async () => {
    if (!selectedRepo || selectedRepo === "all") return;
    setSyncing(true);
    try {
      await api.syncRepo(selectedRepo);
      await refreshAll();
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setSyncing(false);
    }
  };

  const currentEpic =
    nav.kind === "epic" ? allEpics.find((e) => e.id === nav.epicId) ?? null : null;

  const headerTitle =
    nav.kind === "active"
      ? "Active"
      : nav.kind === "inbox"
        ? "Inbox"
        : nav.kind === "epics"
          ? "Epics"
          : nav.kind === "hold"
            ? "On Hold"
            : nav.kind === "done"
              ? "Done"
              : currentEpic?.title ?? "Epic";

  const headerSub =
    nav.kind === "inbox"
      ? "Quick triage"
      : nav.kind === "epics"
        ? `${epics.length} project${epics.length === 1 ? "" : "s"}`
        : nav.kind === "epic" && currentEpic
          ? `${currentEpic.done_count}/${currentEpic.total_count} completed`
          : selectedRepo === "all"
            ? "All repos"
            : "";

  const focusedTaskId =
    focusIdx >= 0 && focusIdx < flatVisibleTasks.length ? flatVisibleTasks[focusIdx].id : null;

  return (
    <div className="app-shell">
      <Sidebar
        repos={repos}
        selectedRepo={selectedRepo}
        onSelectRepo={(r) => {
          setSelectedRepo(r);
          setSelectedLabel("");
          if (nav.kind === "epic") setNav({ kind: "active" });
        }}
        onOpenAttachRepo={() => setAttachRepoOpen(true)}
        nav={nav}
        onNavigate={(target) => {
          setNav(target);
          setFocusIdx(-1);
        }}
        counts={counts}
        epics={epics}
        onOpenNewEpic={() => setNewEpicOpen(true)}
        sseConnected={sseConnected}
        activeAgentCount={activeAgentCount}
        onSyncNow={() => void handleSyncNow()}
        syncing={syncing}
        onSignOut={hasAuthToken ? handleSignOut : undefined}
      />

      <main className="canvas">
        <div className="canvas-inner">
          {error && (
            <div className="banner-err">
              <span>{error}</span>
              <button type="button" className="btn btn-sm" onClick={() => setError(null)}>
                Dismiss
              </button>
            </div>
          )}

          <header className="canvas-header">
            <div className="canvas-title-wrap">
              <h1 className="canvas-title">{headerTitle}</h1>
              {headerSub && <span className="canvas-sub">{headerSub}</span>}
            </div>

            <div className="header-controls">
              <input
                ref={searchRef}
                className="search-input"
                type="search"
                placeholder="Search tasks… (/)"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {nav.kind !== "epics" && (filterLabelOptions.length > 0 || selectedLabel) && (
                <select
                  className={`label-filter-select ${selectedLabel ? "active" : ""}`}
                  aria-label="Filter by label"
                  value={selectedLabel}
                  onChange={(e) => setSelectedLabel(e.target.value)}
                >
                  <option value="">All labels</option>
                  {filterLabelOptions.map((opt) => (
                    <option key={opt.name} value={opt.name}>
                      #{opt.name} ({opt.count})
                    </option>
                  ))}
                  {selectedLabel &&
                    !filterLabelOptions.some((opt) => opt.name === selectedLabel) && (
                      <option value={selectedLabel}>#{selectedLabel}</option>
                    )}
                </select>
              )}
              {nav.kind === "active" && (
                <div className="seg">
                  <button
                    type="button"
                    className={`seg-btn ${!agentOnly ? "active" : ""}`}
                    onClick={() => setAgentOnly(false)}
                  >
                    All
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${agentOnly ? "active" : ""}`}
                    onClick={() => setAgentOnly(true)}
                  >
                    Agents
                  </button>
                </div>
              )}
              {nav.kind === "epics" ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={repos.length === 0}
                  onClick={() => setNewEpicOpen(true)}
                >
                  + New Epic
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    if (repos.length === 0) setAttachRepoOpen(true);
                    else setNewTaskOpen(true);
                  }}
                >
                  + New
                </button>
              )}
              {hasAuthToken && (
                <button
                  type="button"
                  className="btn btn-sm mobile-only"
                  onClick={handleSignOut}
                >
                  Sign out
                </button>
              )}
            </div>
          </header>

          {!loaded && repos.length === 0 ? (
            <div className="empty-state">Loading…</div>
          ) : repos.length === 0 ? (
            <div className="empty-state">
              <div>No Git repositories attached yet.</div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setAttachRepoOpen(true)}
              >
                Attach a local Git repo
              </button>
            </div>
          ) : nav.kind === "active" ? (
            <div className="sections">
              {ACTIVE_GROUPS.map((g) => {
                const items = tasks.filter((t) => t.status === g.status);
                if (items.length === 0) return null;
                return (
                  <section key={g.status}>
                    <div className="section-head">
                      <StatusGlyph status={g.status} size={14} />
                      <span>{g.label}</span>
                      <span className="section-count">{items.length}</span>
                    </div>
                    <div className="task-rows">
                      {items.map((t) => (
                        <TaskRow
                          key={t.id}
                          task={t}
                          focused={t.id === focusedTaskId || t.id === selectedTask?.id}
                          showEpic
                          showRepo={selectedRepo === "all"}
                          labelColors={labelColors}
                          onSelect={() => void openTask(t)}
                          onChangeStatus={(next) => void changeTaskStatus(t, next)}
                          onClickLabel={(lbl) =>
                            setSelectedLabel((cur) => (cur === lbl ? "" : lbl))
                          }
                        />
                      ))}
                    </div>
                  </section>
                );
              })}
              {flatVisibleTasks.length === 0 && (
                <div className="empty-state">
                  No active tasks right now. Press <kbd>C</kbd> to capture one.
                </div>
              )}
            </div>
          ) : nav.kind === "inbox" ? (
            flatVisibleTasks.length === 0 ? (
              <div className="empty-state">
                Inbox zero. Press <kbd>C</kbd> anytime to capture an idea.
              </div>
            ) : (
              <div className="triage-list">
                {flatVisibleTasks.map((t) => (
                  <div
                    key={t.id}
                    className={`triage-card ${t.id === focusedTaskId || t.id === selectedTask?.id ? "focused" : ""}`}
                  >
                    <div className="triage-top">
                      <div>
                        <div className="triage-title">{t.title}</div>
                        {t.description && <div className="triage-desc">{t.description}</div>}
                        {t.labels.length > 0 && (
                          <div className="triage-labels">
                            {t.labels.map((lbl) => (
                              <button
                                key={lbl}
                                type="button"
                                className="label-chip label-chip-btn"
                                onClick={() =>
                                  setSelectedLabel((cur) => (cur === lbl ? "" : lbl))
                                }
                              >
                                <span
                                  className="label-dot"
                                  style={{
                                    backgroundColor:
                                      labelColors[`${t.repo_id}:${lbl}`] ??
                                      labelColors[lbl] ??
                                      defaultLabelColor(lbl),
                                  }}
                                />
                                {lbl}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <PriorityGlyph priority={t.priority} />
                    </div>
                    <div className="triage-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void changeTaskStatus(t, "ready")}
                      >
                        Promote to Ready
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void changeTaskStatus(t, "on_hold")}
                      >
                        On Hold
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void openTask(t)}
                      >
                        Inspect
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : nav.kind === "epics" ? (
            epics.length === 0 ? (
              <div className="empty-state">
                <div>No epics yet. Group multi-task work into first-class Epics.</div>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setNewEpicOpen(true)}
                >
                  Create your first Epic
                </button>
              </div>
            ) : (
              <div className="epic-cards">
                {epics.map((e, idx) => {
                  const pct =
                    e.total_count > 0 ? Math.round((e.done_count / e.total_count) * 100) : 0;
                  return (
                    <div
                      key={e.id}
                      className="epic-card"
                      role="button"
                      tabIndex={0}
                      onClick={() => setNav({ kind: "epic", epicId: e.id })}
                      onKeyDown={(ev) => {
                        if (
                          ev.target === ev.currentTarget &&
                          (ev.key === "Enter" || ev.key === " ")
                        ) {
                          ev.preventDefault();
                          setNav({ kind: "epic", epicId: e.id });
                        }
                      }}
                    >
                      <ProgressRing
                        done={e.done_count}
                        total={e.total_count}
                        color={e.color || EPIC_COLORS[idx % EPIC_COLORS.length]}
                        size={32}
                      />
                      <div className="epic-card-body">
                        <div className="epic-card-head">
                          <span
                            className="epic-priority"
                            title={
                              e.priority === null
                                ? "No priority"
                                : `Priority: ${PRIORITY_LABELS[e.priority]}`
                            }
                          >
                            <PriorityGlyph priority={e.priority} />
                          </span>
                          <span className="epic-card-title">{e.title}</span>
                          <span className="pill">{EPIC_STATUS_LABELS[e.status]}</span>
                        </div>
                        {e.description && <div className="epic-card-desc">{e.description}</div>}
                      </div>
                      <div className="epic-card-stats">
                        <div style={{ color: "var(--fg)", fontWeight: 600 }}>{pct}%</div>
                        <div>
                          {e.done_count}/{e.total_count}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : (
            <div>
              {nav.kind === "epic" && currentEpic && (
                <EpicHeader
                  epic={currentEpic}
                  onPatch={async (epicId, repoId, patch) => {
                    const updated = await api.patchEpic(epicId, {
                      repo: repoId,
                      ...patch,
                    });
                    setAllEpics((prev) => prev.map((e) => (e.id === epicId ? updated : e)));
                    await refreshAll();
                  }}
                  onBackgroundError={(msg) => setError(msg)}
                />
              )}
              {flatVisibleTasks.length === 0 ? (
                <div className="empty-state">No tasks in this view.</div>
              ) : (
                <div className="task-rows">
                  {flatVisibleTasks.map((t) => (
                    <TaskRow
                      key={t.id}
                      task={t}
                      focused={t.id === focusedTaskId || t.id === selectedTask?.id}
                      showEpic={nav.kind !== "epic"}
                      showRepo={selectedRepo === "all"}
                      labelColors={labelColors}
                      onSelect={() => void openTask(t)}
                      onChangeStatus={(next) => void changeTaskStatus(t, next)}
                      onClickLabel={(lbl) =>
                        setSelectedLabel((cur) => (cur === lbl ? "" : lbl))
                      }
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      <TaskSheet
        task={selectedTask}
        epics={allEpics}
        labels={allRepoLabels}
        flushCloseRef={taskSheetFlushCloseRef}
        onClose={closeTaskSheet}
        onPatch={async (taskId, repoId, patch) => {
          const updated = await api.patchTask(taskId, {
            repo: repoId,
            ...patch,
          });
          if (selectedTaskRef.current?.id === taskId) {
            selectedTaskRef.current = updated;
            setSelectedTask(updated);
          }
          await refreshAll();
        }}
        onAddNote={async (taskId, repoId, body) => {
          await api.addNote(taskId, {
            repo: repoId,
            actor: "you",
            is_agent: false,
            body,
          });
          const updated = await api.getTask(taskId, repoId);
          if (selectedTaskRef.current?.id === taskId) {
            selectedTaskRef.current = updated;
            setSelectedTask(updated);
          }
          await refreshAll();
        }}
      />

      <QuickCaptureModal
        open={newTaskOpen}
        repos={repos}
        defaultRepo={selectedRepo}
        defaultStatus={nav.kind === "inbox" ? "inbox" : "ready"}
        defaultEpicId={nav.kind === "epic" ? nav.epicId : undefined}
        epics={allEpics}
        labels={allRepoLabels}
        onClose={() => setNewTaskOpen(false)}
        onCreate={async (input) => {
          await api.createTask(input);
          await refreshAll();
        }}
      />

      <EpicModal
        open={newEpicOpen}
        repos={repos}
        defaultRepo={selectedRepo}
        onClose={() => setNewEpicOpen(false)}
        onCreate={async (input) => {
          await api.createEpic(input);
          await refreshAll();
        }}
      />

      <AttachRepoModal
        open={attachRepoOpen}
        onClose={() => setAttachRepoOpen(false)}
        onAttach={async (path, ledgerRemote) => {
          const attached = await api.attachRepo(path);
          if (ledgerRemote) {
            try {
              await api.setLedgerRemote(attached.id, ledgerRemote);
            } catch (err) {
              await refreshAll(attached.id);
              const detail = err instanceof Error ? err.message : String(err);
              throw new Error(`Repository attached, but setting ledger remote failed: ${detail}`);
            }
          }
          await refreshAll(attached.id);
        }}
      />

      <AuthModal open={authRequired} reason={authReason} onSubmit={handleAuthSubmit} />
    </div>
  );
}
