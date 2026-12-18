import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { AttachRepoModal } from "./components/AttachRepoModal";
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
import { EPIC_COLORS, EPIC_STATUS_LABELS, defaultLabelColor } from "./types";

const ACTIVE_GROUPS: { status: TaskStatus; label: string }[] = [
  { status: "in_progress", label: "In Progress" },
  { status: "blocked", label: "Blocked / Waiting" },
  { status: "ready", label: "Ready" },
];

export function App() {
  const [repos, setRepos] = useState<RepoView[]>([]);
  const [selectedRepo, setSelectedRepo] = useState<string>("");
  const [epics, setEpics] = useState<EpicView[]>([]);
  const [labels, setLabels] = useState<LabelView[]>([]);
  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [nav, setNav] = useState<NavTarget>({ kind: "active" });
  const [agentOnly, setAgentOnly] = useState(false);
  const [selectedLabel, setSelectedLabel] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTask, setSelectedTask] = useState<TaskDetail | null>(null);
  const [focusIdx, setFocusIdx] = useState<number>(-1);
  const [sseConnected, setSseConnected] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [newEpicOpen, setNewEpicOpen] = useState(false);
  const [attachRepoOpen, setAttachRepoOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const refreshAll = useCallback(
    async (repoOverride?: string) => {
      try {
        const repoList = await api.listRepos();
        setRepos(repoList);
        const activeRepo =
          repoOverride ??
          (selectedRepo && (selectedRepo === "all" || repoList.some((r) => r.id === selectedRepo))
            ? selectedRepo
            : repoList[0]?.id ?? "");

        if (activeRepo !== selectedRepo) {
          setSelectedRepo(activeRepo);
        }

        const [epicList, labelList, taskList] = await Promise.all([
          api.listEpics(activeRepo || undefined),
          api.listLabels(activeRepo || undefined),
          api.listTasks({
            repo: activeRepo || undefined,
            q: searchQuery || undefined,
            label: selectedLabel || undefined,
            active_only: agentOnly,
          }),
        ]);
        setEpics(epicList);
        setLabels(labelList);
        setTasks(taskList);

        if (selectedTask) {
          try {
            const fresh = await api.getTask(selectedTask.id, selectedTask.repo_id);
            setSelectedTask(fresh);
          } catch {
            // task may have been removed
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [selectedRepo, searchQuery, selectedLabel, agentOnly, selectedTask],
  );

  useEffect(() => {
    void refreshAll();
  }, [selectedRepo, searchQuery, selectedLabel, agentOnly]);

  useEffect(() => {
    return api.subscribeEvents(
      () => {
        void refreshAll();
      },
      (connected) => setSseConnected(connected),
    );
  }, [refreshAll]);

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

  // Ordered visible task list for J/K keyboard navigation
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

  const openTask = useCallback(async (t: TaskView) => {
    try {
      const detail = await api.getTask(t.id, t.repo_id);
      setSelectedTask(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  // Global keyboard shortcuts: C (capture), / (search), J/K (move), Enter (open), Esc (close)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

      if (e.key === "Escape") {
        setNewTaskOpen(false);
        setNewEpicOpen(false);
        setAttachRepoOpen(false);
        setSelectedTask(null);
        return;
      }

      if (typing) return;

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
        e.preventDefault();
        void openTask(flatVisibleTasks[focusIdx]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [flatVisibleTasks, focusIdx, openTask, repos.length]);

  const changeTaskStatus = async (task: TaskView, next: TaskStatus) => {
    // Optimistic update
    setTasks((prev) =>
      prev.map((t) => (t.id === task.id ? { ...t, status: next } : t)),
    );
    try {
      await api.patchTask(task.id, { repo: task.repo_id, status: next });
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await refreshAll();
    }
  };

  const handleSyncNow = async () => {
    if (!selectedRepo || selectedRepo === "all") return;
    setSyncing(true);
    try {
      await api.syncRepo(selectedRepo);
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const currentEpic =
    nav.kind === "epic" ? epics.find((e) => e.id === nav.epicId) ?? null : null;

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
            </div>
          </header>

          {repos.length === 0 ? (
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
                  <div key={t.id} className="triage-card">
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
                      onClick={() => setNav({ kind: "epic", epicId: e.id })}
                    >
                      <ProgressRing
                        done={e.done_count}
                        total={e.total_count}
                        color={e.color || EPIC_COLORS[idx % EPIC_COLORS.length]}
                        size={32}
                      />
                      <div className="epic-card-body">
                        <div className="epic-card-head">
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
              {nav.kind === "epic" && currentEpic?.description && (
                <p style={{ color: "var(--muted-fg)", marginBottom: 12 }}>
                  {currentEpic.description}
                </p>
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
        epics={epics}
        labels={allRepoLabels}
        onClose={() => setSelectedTask(null)}
        onPatch={async (patch) => {
          if (!selectedTask) return;
          const updated = await api.patchTask(selectedTask.id, {
            repo: selectedTask.repo_id,
            ...patch,
          });
          setSelectedTask(updated);
          await refreshAll();
        }}
        onAddNote={async (body) => {
          if (!selectedTask) return;
          await api.addNote(selectedTask.id, {
            repo: selectedTask.repo_id,
            actor: "you",
            is_agent: false,
            body,
          });
          const updated = await api.getTask(selectedTask.id, selectedTask.repo_id);
          setSelectedTask(updated);
          await refreshAll();
        }}
      />

      <QuickCaptureModal
        open={newTaskOpen}
        repos={repos}
        defaultRepo={selectedRepo}
        defaultStatus={nav.kind === "inbox" ? "inbox" : "ready"}
        defaultEpicId={nav.kind === "epic" ? nav.epicId : undefined}
        epics={epics}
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
            await api.setLedgerRemote(attached.id, ledgerRemote);
          }
          await refreshAll(attached.id);
        }}
      />
    </div>
  );
}
