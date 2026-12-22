import { useEffect, useMemo, type MouseEvent } from "react";
import { countMarkdownCheckboxes, renderMarkdown } from "../../lib/markdown";
import { formatRepoDisplayName } from "../../lib/repoName";
import { epicRouteFor, formatRoute, type NavigableRoute, type NowRoute } from "../../lib/router";
import type { StoreSnapshot } from "../../lib/store";
import { deriveNowViewModel, getNowVisualOrderIds } from "../../lib/tasks";
import { formatRelativeTime } from "../../lib/time";
import { defaultLabelColor, type TaskStatus, type TaskView } from "../../types";
import { Avatar } from "../primitives/Avatar";
import { Button } from "../primitives/Button";
import {
  CheckIcon,
  PlusIcon,
  PriorityIcon,
  SidebarIcon,
  StatusIcon,
} from "../primitives/Icons";
import { Kbd } from "../primitives/Kbd";
import { LabelChip } from "../primitives/LabelChip";
import { RepoBadge } from "../primitives/RepoBadge";
import { NowViewSkeleton } from "../primitives/Skeleton";
import { Tooltip } from "../primitives/Tooltip";
import { ShortcutsTrigger } from "../shell/ShortcutsTrigger";
import { LiveTimer } from "../tasks/TaskRow";

export interface NowViewProps {
  route: NowRoute;
  store: StoreSnapshot;
  focusedTaskId: string | null;
  openTaskId: string | null;
  shortcutsOpen: boolean;
  onToggleShortcuts: () => void;
  onVisualOrderChange: (ids: string[]) => void;
  onToggleSidebar: (anchor?: HTMLElement | null) => void;
  onOpenCapture: () => void;
  onOpenTask: (task: TaskView) => void;
  onFocusTask: (taskId: string) => void;
  onAnswerTask: (task: TaskView) => void;
  onMoveStatus: (taskId: string, nextStatus: TaskStatus, anchor: HTMLElement | null) => void;
  onNavigate: (route: NavigableRoute) => void;
}

function isPlainClick(e: MouseEvent<HTMLAnchorElement>): boolean {
  return !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0;
}

function shortAge(ms: number | null): string {
  const rel = formatRelativeTime(ms);
  return rel.endsWith(" ago") ? rel.slice(0, -4) : rel;
}

function scrollToSection(id: string): void {
  const el = document.getElementById(id);
  const reduced =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
}

export function NowView({
  route,
  store,
  focusedTaskId,
  openTaskId,
  shortcutsOpen,
  onToggleShortcuts,
  onVisualOrderChange,
  onToggleSidebar,
  onOpenCapture,
  onOpenTask,
  onFocusTask,
  onAnswerTask,
  onMoveStatus,
  onNavigate,
}: NowViewProps) {
  const model = useMemo(() => deriveNowViewModel(store.tasks), [store.tasks]);
  const visualOrderIds = useMemo(() => getNowVisualOrderIds(model), [model]);

  useEffect(() => {
    onVisualOrderChange(visualOrderIds);
  }, [visualOrderIds, onVisualOrderChange]);

  const currentRepo =
    store.scope === "all" ? null : store.repos.find((r) => r.id === store.scope) ?? null;
  const currentRepoDisplayName = currentRepo
    ? formatRepoDisplayName(currentRepo, store.repos)
    : null;
  const showRepoMonogram = store.scope === "all";
  const repoLabel = currentRepoDisplayName ?? "all repos";
  const explicitRepo = route.repo;

  const taskById = useMemo(() => {
    const map = new Map<string, TaskView>();
    for (const task of store.tasks) {
      map.set(task.id, task);
    }
    return map;
  }, [store.tasks]);

  const repoById = useMemo(() => {
    const map = new Map(store.repos.map((r) => [r.id, r]));
    return map;
  }, [store.repos]);

  const withRepo = <T extends Exclude<NavigableRoute, { kind: "task" }>>(target: T): T =>
    explicitRepo && !target.repo ? { ...target, repo: explicitRepo } : target;

  const inboxTarget = withRepo({ kind: "inbox" });
  const boardTarget = withRepo({ kind: "active", layout: "board" });
  const doneTarget = withRepo({ kind: "done" });

  const handleLinkClick = (target: NavigableRoute) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (isPlainClick(e)) {
      e.preventDefault();
      onNavigate(target);
    }
  };

  const handleTaskLinkClick = (task: TaskView) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (isPlainClick(e)) {
      e.preventDefault();
      onFocusTask(task.id);
      onOpenTask(task);
    }
  };

  const taskHref = (task: TaskView) =>
    formatRoute({
      kind: "task",
      repo: task.repo_id,
      displayId: task.display_id,
      full: false,
    });

  const taskStateClass = (taskId: string) =>
    [focusedTaskId === taskId ? "focused" : "", openTaskId === taskId ? "selected" : ""]
      .filter(Boolean)
      .join(" ");

  const primaryBlocked = model.needs[0] ?? null;
  const secondaryBlocked = model.needs.slice(1);
  const primaryBlockers = useMemo(() => {
    if (!primaryBlocked) return [];
    return primaryBlocked.blocked_by
      .map((ulid) => taskById.get(ulid))
      .filter((t): t is TaskView => Boolean(t));
  }, [primaryBlocked, taskById]);

  const renderBriefRow = (
    task: TaskView,
    options: { icon?: React.ReactNode; when: string; showEpic?: boolean },
  ) => {
    const repo = repoById.get(task.repo_id) ?? null;
    const stateCls = taskStateClass(task.id);
    return (
      <a
        key={task.id}
        className={`brief-row${stateCls ? ` ${stateCls}` : ""}`}
        href={taskHref(task)}
        data-task-ulid={task.id}
        data-task-id={task.display_id}
        onClick={handleTaskLinkClick(task)}
      >
        {options.icon}
        {showRepoMonogram && repo && <RepoBadge repo={repo} compact showName={false} />}
        <span className="mono">{task.display_id}</span>
        <span className="title truncate">{task.title}</span>
        {options.showEpic && task.epic_title && (
          <span
            className="epic-pill"
            title={
              task.epic_display_id ? `${task.epic_display_id} · ${task.epic_title}` : task.epic_title
            }
          >
            <span
              className="chip-dot"
              style={{ background: task.epic_color ?? "var(--accent)" }}
              aria-hidden="true"
            />
            <span className="truncate">{task.epic_title}</span>
          </span>
        )}
        <span className="age">{options.when}</span>
      </a>
    );
  };

  return (
    <div className="now-view-root">
      <header className="view-header">
        <div className="vh-left">
          <Tooltip label="Expand sidebar" shortcut="[" placement="bottom">
            <button
              type="button"
              className="icon-btn sidebar-open-btn"
              aria-label="Open navigation"
              onClick={(e) => onToggleSidebar(e.currentTarget)}
            >
              <SidebarIcon size={14} />
            </button>
          </Tooltip>

          <h1 className="vh-title">Now</h1>

          {store.repos.length > 0 &&
            (currentRepo ? (
              <span className="vh-repo">
                <span className="vh-sep" aria-hidden="true">
                  ·
                </span>
                {currentRepo.color && <span className="repo-dot" aria-hidden="true" />}
                <span
                  className="truncate"
                  title={
                    currentRepoDisplayName !== currentRepo.name ? currentRepo.name : undefined
                  }
                >
                  {currentRepoDisplayName}
                </span>
              </span>
            ) : (
              <span className="vh-sub">· All repos</span>
            ))}

          <div className="kpi-strip" aria-label="Workspace summary">
            <button
              type="button"
              className={`kpi-pill${model.live.length > 0 ? " is-live" : ""}`}
              data-kpi="live"
              onClick={() => scrollToSection("now-agents")}
            >
              {model.live.length > 0 && (
                <span className="live-dot kpi-live-dot" aria-hidden="true" />
              )}
              <span>{model.live.length} working</span>
            </button>
            <button
              type="button"
              className={`kpi-pill${model.needs.length > 0 ? " is-warn" : ""}`}
              data-kpi="needs"
              onClick={() => scrollToSection("now-needs")}
            >
              <span>
                {model.needs.length} {model.needs.length === 1 ? "needs" : "need"} you
              </span>
            </button>
            <a
              className="kpi-pill is-secondary"
              data-kpi="inbox"
              href={formatRoute(inboxTarget)}
              onClick={handleLinkClick(inboxTarget)}
            >
              {model.inbox.length} to triage
            </a>
            <button
              type="button"
              className="kpi-pill is-secondary"
              data-kpi="ready"
              onClick={() => scrollToSection("now-upnext")}
            >
              {model.ready.length} ready
            </button>
          </div>
        </div>

        <div className="vh-right">
          {store.repos.length > 0 && (
            <Tooltip label="New task" shortcut="C" placement="bottom">
              <Button variant="primary" size="sm" className="hide-mobile" onClick={onOpenCapture}>
                <PlusIcon size={12} />
                <span className="btn-label-keep">New</span>
              </Button>
            </Tooltip>
          )}
          <ShortcutsTrigger open={shortcutsOpen} onToggle={onToggleShortcuts} />
        </div>
      </header>

      <div className="view-scroll">
        {!store.loaded && store.tasks.length === 0 ? (
          <NowViewSkeleton />
        ) : (
        <div className="now-wrap">
          {primaryBlocked ? (
            <section className="panel-card needs-card" id="now-needs" aria-label="Needs you">
              <div className="needs-head">
                <div className="section-eyebrow needs-eyebrow">
                  <StatusIcon status="blocked" size={13} />
                  <span>Needs you</span>
                  <span className="nav-blocked-dot">{model.needs.length}</span>
                </div>
                <span className="mono needs-updated">
                  Updated {formatRelativeTime(primaryBlocked.updated_at)}
                </span>
              </div>

              <div className="needs-item">
                <a
                  className={`needs-title-row${
                    taskStateClass(primaryBlocked.id) ? ` ${taskStateClass(primaryBlocked.id)}` : ""
                  }`}
                  href={taskHref(primaryBlocked)}
                  data-task-ulid={primaryBlocked.id}
                  data-task-id={primaryBlocked.display_id}
                  onClick={handleTaskLinkClick(primaryBlocked)}
                >
                  <span className="needs-pri-wrap">
                    <PriorityIcon priority={primaryBlocked.priority} size={14} />
                  </span>
                  {showRepoMonogram && repoById.get(primaryBlocked.repo_id) && (
                    <RepoBadge
                      repo={repoById.get(primaryBlocked.repo_id)!}
                      compact
                      showName={false}
                    />
                  )}
                  <span className="mono needs-id">{primaryBlocked.display_id}</span>
                  <span className="needs-title">{primaryBlocked.title}</span>
                </a>

                {primaryBlocked.blocked_reason && (
                  <div className="needs-reason">{primaryBlocked.blocked_reason}</div>
                )}

                {primaryBlocked.latest_note && (
                  <div className="needs-quote">
                    <div className="needs-quote-meta">
                      <Avatar
                        kind={primaryBlocked.latest_note.is_agent ? "agent" : "human"}
                        size="sm"
                      />
                      <strong className="needs-quote-actor">
                        {primaryBlocked.latest_note.actor}
                      </strong>
                      <span>{formatRelativeTime(primaryBlocked.latest_note.created_at)}</span>
                    </div>
                    <div className="md-body">
                      {renderMarkdown(primaryBlocked.latest_note.body)}
                    </div>
                  </div>
                )}

                <div className="needs-foot">
                  <div className="needs-blockers">
                    {primaryBlockers.map((blocker) => (
                      <a
                        key={blocker.id}
                        className="blocker-chip"
                        href={taskHref(blocker)}
                        onClick={handleTaskLinkClick(blocker)}
                      >
                        <span className="blocker-chip-label">blocked by</span>
                        <StatusIcon status={blocker.status} size={12} />
                        <span className="mono blocker-chip-id">{blocker.display_id}</span>
                        {blocker.active_agent && (
                          <>
                            <span className="live-dot blocker-live-dot" aria-hidden="true" />
                            <LiveTimer
                              startedAt={blocker.active_agent.started_at}
                              className="mono blocker-chip-timer"
                            />
                          </>
                        )}
                      </a>
                    ))}
                  </div>
                  <div className="needs-actions">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={(e) => onMoveStatus(primaryBlocked.id, "ready", e.currentTarget)}
                    >
                      Mark ready
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      aria-keyshortcuts="R"
                      onClick={() => onAnswerTask(primaryBlocked)}
                    >
                      <span>Answer</span>
                      <Kbd onAccent>R</Kbd>
                    </Button>
                  </div>
                </div>

                {secondaryBlocked.length > 0 && (
                  <div className="needs-others">
                    {secondaryBlocked.map((task) => {
                      const repo = repoById.get(task.repo_id) ?? null;
                      const stateCls = taskStateClass(task.id);
                      return (
                        <a
                          key={task.id}
                          className={`dep-row${stateCls ? ` ${stateCls}` : ""}`}
                          href={taskHref(task)}
                          data-task-ulid={task.id}
                          data-task-id={task.display_id}
                          onClick={handleTaskLinkClick(task)}
                        >
                          <PriorityIcon priority={task.priority} size={13} />
                          {showRepoMonogram && repo && (
                            <RepoBadge repo={repo} compact showName={false} />
                          )}
                          <span className="mono dep-row-id">{task.display_id}</span>
                          <span className="truncate dep-row-title">{task.title}</span>
                          {task.blocked_reason && (
                            <span className="why truncate">{task.blocked_reason}</span>
                          )}
                        </a>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          ) : (
            <div className="now-quiet" id="now-needs" role="status">
              <span className="tick" aria-hidden="true">
                <CheckIcon size={10} />
              </span>
              <span>
                <strong>Nothing needs you</strong> · no blocked tasks in {repoLabel}
              </span>
            </div>
          )}

          <section className="now-section" id="now-agents" aria-label="Agents live">
            <div className="now-section-head">
              <div className="section-eyebrow">
                {model.live.length > 0 && (
                  <span className="live-dot kpi-live-dot" aria-hidden="true" />
                )}
                <span>Agents live</span>
                <span className="mono now-live-count">{model.live.length}</span>
              </div>
            </div>

            {model.live.length > 0 ? (
              <div className="agents-grid">
                {model.live.map((task) => {
                  const ag = task.active_agent!;
                  const repo = repoById.get(task.repo_id) ?? null;
                  const note = task.latest_note;
                  const checklist = countMarkdownCheckboxes(task.description);
                  const stateCls = taskStateClass(task.id);
                  const epicTarget = task.epic_id
                    ? epicRouteFor({
                        repo_id: task.repo_id,
                        id: task.epic_id,
                        display_id: task.epic_display_id,
                      })
                    : null;
                  const epicHref = epicTarget ? formatRoute(epicTarget) : null;

                  return (
                    <article
                      key={task.id}
                      className={`agent-card${stateCls ? ` ${stateCls}` : ""}`}
                      data-task-ulid={task.id}
                      data-task-id={task.display_id}
                    >
                      <div className="agent-card-top">
                        <div className="agent-identity">
                          <Avatar kind="agent" size="lg" live />
                          <div className="agent-identity-text">
                            <div className="agent-name truncate">{ag.name}</div>
                            <div className="agent-machine truncate">{ag.machine}</div>
                          </div>
                        </div>
                        <div className="agent-timer">
                          <span className="live-dot kpi-live-dot" aria-hidden="true" />
                          <LiveTimer startedAt={ag.started_at} />
                        </div>
                      </div>

                      <div className="agent-task-line">
                        <span className="agent-pri-wrap">
                          <PriorityIcon priority={task.priority} size={13} />
                        </span>
                        {showRepoMonogram && repo && (
                          <RepoBadge repo={repo} compact showName={false} />
                        )}
                        <span className="agent-task-id">{task.display_id}</span>
                        <a
                          className="agent-task-title clamp-2 stretched"
                          href={taskHref(task)}
                          onClick={handleTaskLinkClick(task)}
                        >
                          {task.title}
                        </a>
                      </div>

                      {note && (
                        <div className={`agent-latest-note${note.is_agent ? "" : " is-human"}`}>
                          <span className="clamp-2">
                            {note.actor !== ag.name && <strong>{note.actor}: </strong>}
                            {renderMarkdown(note.body, { inline: true })}
                          </span>
                        </div>
                      )}

                      {checklist.total > 0 && (
                        <div className="agent-checklist">
                          <span className="mono">
                            {checklist.checked}/{checklist.total}
                          </span>
                          <div className="progress-track">
                            <div
                              className="progress-fill"
                              style={{
                                width: `${Math.round((checklist.checked / checklist.total) * 100)}%`,
                              }}
                            />
                          </div>
                          <span>acceptance</span>
                        </div>
                      )}

                      <div className="agent-card-foot">
                        <div className="agent-tags">
                          {task.epic_title && epicHref && epicTarget && (
                            <a
                              className="epic-pill agent-card-interactive"
                              href={epicHref}
                              title={
                                task.epic_display_id
                                  ? `${task.epic_display_id} · ${task.epic_title}`
                                  : task.epic_title
                              }
                              onClick={handleLinkClick(epicTarget)}
                            >
                              <span
                                className="chip-dot"
                                style={{ background: task.epic_color ?? "var(--accent)" }}
                                aria-hidden="true"
                              />
                              <span className="truncate">{task.epic_title}</span>
                            </a>
                          )}
                          {task.labels.map((name) => {
                            const def = store.labels.find(
                              (l) => l.repo_id === task.repo_id && l.name === name,
                            );
                            return (
                              <LabelChip
                                key={name}
                                name={name}
                                color={def?.color ?? defaultLabelColor(name)}
                              />
                            );
                          })}
                        </div>
                        <span className="agent-inspect" aria-hidden="true">
                          Inspect →
                        </span>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="panel-card now-empty-card">
                No agent has a task claimed in {repoLabel}.
              </div>
            )}
          </section>

          <div className="now-pair">
            <section className="panel-card" id="now-upnext" aria-label="Up next">
              <div className="now-section-head">
                <div className="section-eyebrow">
                  <span>Up next</span>
                  <span className="mono">
                    {model.upNext.length < model.ready.length
                      ? `${model.upNext.length} of ${model.ready.length}`
                      : model.ready.length}
                  </span>
                </div>
                <span className="mono now-sub-hint">Ready · by priority</span>
              </div>

              {model.upNext.length > 0 ? (
                <div className="brief-list">
                  {model.upNext.map((t) =>
                    renderBriefRow(t, {
                      icon: <PriorityIcon priority={t.priority} size={13} />,
                      when: shortAge(t.updated_at),
                      showEpic: true,
                    }),
                  )}
                </div>
              ) : (
                <div className="brief-empty">
                  Nothing is ready to pick up. Accept something from the inbox to queue it.
                </div>
              )}

              <div className="brief-foot">
                <a
                  className="btn btn-secondary now-panel-link"
                  href={formatRoute(boardTarget)}
                  onClick={handleLinkClick(boardTarget)}
                >
                  <span>Open board →</span>
                  <span className="now-key-chord">
                    <Kbd>G</Kbd>
                    <Kbd>A</Kbd>
                  </span>
                </a>
              </div>
            </section>

            <section className="panel-card" id="now-inbox" aria-label="Inbox summary">
              <div className="now-section-head">
                <div className="section-eyebrow">Inbox</div>
                <span className="mono now-sub-hint">Newest first</span>
              </div>

              <div className="inbox-hero-num">
                <span className="inbox-big-count">{model.inbox.length}</span>
                <span className="inbox-hero-label">
                  {model.inbox.length === 1 ? "task to triage" : "tasks to triage"}
                </span>
              </div>

              {model.inboxPreview.length > 0 ? (
                <div className="brief-list">
                  {model.inboxPreview.map((t) =>
                    renderBriefRow(t, {
                      when: shortAge(t.created_at),
                    }),
                  )}
                </div>
              ) : (
                <div className="brief-empty">Inbox zero. Every capture has been triaged.</div>
              )}

              <div className="brief-foot">
                <a
                  className="btn btn-secondary now-panel-link"
                  href={formatRoute(inboxTarget)}
                  onClick={handleLinkClick(inboxTarget)}
                >
                  <span>Start triage →</span>
                  <span className="now-key-chord">
                    <Kbd>G</Kbd>
                    <Kbd>I</Kbd>
                  </span>
                </a>
              </div>
            </section>
          </div>

          <section className="now-section" id="now-done" aria-label="Done today">
            <div className="now-section-head">
              <div className="section-eyebrow">
                <StatusIcon status="done" size={13} />
                <span>Done today</span>
                <span className="mono">{model.doneToday.length}</span>
              </div>
              <a
                className="btn btn-sm btn-ghost"
                href={formatRoute(doneTarget)}
                onClick={handleLinkClick(doneTarget)}
              >
                All done →
              </a>
            </div>

            {model.doneToday.length > 0 ? (
              <div className="brief-list is-framed">
                {model.doneToday.map((t) =>
                  renderBriefRow(t, {
                    icon: <StatusIcon status={t.status} size={13} />,
                    when: formatRelativeTime(t.closed_at),
                    showEpic: true,
                  }),
                )}
              </div>
            ) : (
              <div className="now-quiet">Nothing closed yet today.</div>
            )}
          </section>
        </div>
        )}
      </div>
    </div>
  );
}
