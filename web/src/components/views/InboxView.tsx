import { useCallback, useEffect, useMemo, useRef, type MouseEvent } from "react";
import { renderMarkdown } from "../../lib/markdown";
import { formatRepoDisplayName } from "../../lib/repoName";
import { formatRoute, type InboxRoute, type NavigableRoute } from "../../lib/router";
import type { StoreSnapshot } from "../../lib/store";
import { getInboxTasks, type TaskGroup } from "../../lib/tasks";
import { formatRelativeTime } from "../../lib/time";
import type { InboxLayout, UiPrefs } from "../../lib/uiPrefs";
import {
  PRIORITIES,
  PRIORITY_LABELS,
  defaultLabelColor,
  type Priority,
  type TaskView,
} from "../../types";
import { Avatar } from "../primitives/Avatar";
import { Button } from "../primitives/Button";
import { EmptyState } from "../primitives/EmptyState";
import {
  CheckIcon,
  ChevronIcon,
  PlusIcon,
  PriorityIcon,
  SidebarIcon,
  StatusIcon,
} from "../primitives/Icons";
import { Kbd } from "../primitives/Kbd";
import { LabelChip } from "../primitives/LabelChip";
import { RepoBadge } from "../primitives/RepoBadge";
import { SegmentedControl } from "../primitives/SegmentedControl";
import { InboxStackSkeleton, SkeletonList } from "../primitives/Skeleton";
import { Tooltip } from "../primitives/Tooltip";
import { ShortcutsTrigger } from "../shell/ShortcutsTrigger";
import { TaskList } from "../tasks/TaskList";

export interface InboxViewProps {
  route: InboxRoute;
  store: StoreSnapshot;
  uiPrefs: UiPrefs;
  focusedTaskId: string | null;
  openTaskId: string | null;
  selectedIds: ReadonlySet<string>;
  mobileSelectMode: boolean;
  shortcutsOpen: boolean;
  onToggleShortcuts: () => void;
  onUpdateRoute: (next: InboxRoute, options?: { replace?: boolean }) => void;
  onUpdateUiPrefs: (patch: Partial<UiPrefs>) => void;
  onVisualOrderChange: (ids: string[]) => void;
  onActiveTaskIdsChange: (ids: string[]) => void;
  onToggleSidebar: (anchor?: HTMLElement | null) => void;
  onToggleMobileSelectMode: () => void;
  onLongPressSelect?: (taskId: string) => void;
  onOpenCapture: () => void;
  onOpenTask: (task: TaskView) => void;
  onFocusTask: (taskId: string | null) => void;
  onStepStack: (delta: 1 | -1) => void;
  onToggleSelect: (taskId: string, shiftKey: boolean) => void;
  onTriageAccept: (task: TaskView, nextFocusId: string | null, anchor: HTMLElement | null) => void;
  onTriageHold: (task: TaskView, nextFocusId: string | null, anchor: HTMLElement | null) => void;
  onTriageSetPriority: (task: TaskView, priority: Priority) => void;
  onOpenPicker: (
    task: TaskView,
    field: "status" | "priority" | "epic" | "labels",
    anchor: HTMLElement,
  ) => void;
  onNavigate: (route: NavigableRoute) => void;
}

const EMPTY_COLLAPSED: ReadonlySet<string> = new Set();

function isPlainClick(e: MouseEvent<HTMLAnchorElement>): boolean {
  return !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0;
}

function shortAge(ms: number | null): string {
  const rel = formatRelativeTime(ms);
  return rel.endsWith(" ago") ? rel.slice(0, -4) : rel;
}

function blurOnPointerClick(e: MouseEvent<HTMLButtonElement>): void {
  if (e.detail > 0) {
    e.currentTarget.blur();
  }
}

export function InboxView({
  route,
  store,
  uiPrefs,
  focusedTaskId,
  openTaskId,
  selectedIds,
  mobileSelectMode,
  shortcutsOpen,
  onToggleShortcuts,
  onUpdateRoute,
  onUpdateUiPrefs,
  onVisualOrderChange,
  onActiveTaskIdsChange,
  onToggleSidebar,
  onToggleMobileSelectMode,
  onLongPressSelect,
  onOpenCapture,
  onOpenTask,
  onFocusTask,
  onStepStack,
  onToggleSelect,
  onTriageAccept,
  onTriageHold,
  onTriageSetPriority,
  onOpenPicker,
  onNavigate,
}: InboxViewProps) {
  const viewMode: InboxLayout = route.view ?? uiPrefs.inboxLayout;
  const epicPillRef = useRef<HTMLButtonElement>(null);
  const labelsPillRef = useRef<HTMLButtonElement>(null);

  const inboxItems = useMemo(() => getInboxTasks(store.tasks), [store.tasks]);
  const inboxIds = useMemo(() => inboxItems.map((t) => t.id), [inboxItems]);

  useEffect(() => {
    onVisualOrderChange(inboxIds);
    onActiveTaskIdsChange(inboxIds);
  }, [inboxIds, onVisualOrderChange, onActiveTaskIdsChange]);

  const currentIdx = useMemo(() => {
    if (inboxItems.length === 0) return -1;
    if (focusedTaskId) {
      const idx = inboxItems.findIndex((t) => t.id === focusedTaskId);
      if (idx !== -1) return idx;
    }
    return 0;
  }, [inboxItems, focusedTaskId]);

  const currentTask = currentIdx >= 0 ? inboxItems[currentIdx] : null;

  // Keep focusedTaskId anchored to a valid stack item in Stack mode (and clear if Inbox hits zero).
  useEffect(() => {
    if (viewMode === "stack") {
      if (currentTask && focusedTaskId !== currentTask.id) {
        onFocusTask(currentTask.id);
      } else if (!currentTask && focusedTaskId && openTaskId !== focusedTaskId) {
        onFocusTask(null);
      }
      return;
    }
    if (focusedTaskId && openTaskId !== focusedTaskId && !inboxIds.includes(focusedTaskId)) {
      onFocusTask(null);
    }
  }, [viewMode, currentTask, focusedTaskId, openTaskId, inboxIds, onFocusTask]);

  const handleSetViewMode = useCallback(
    (nextMode: InboxLayout) => {
      onUpdateUiPrefs({ inboxLayout: nextMode });
      onUpdateRoute({ ...route, view: nextMode });
    },
    [route, onUpdateRoute, onUpdateUiPrefs],
  );

  const currentRepo =
    store.scope === "all" ? null : store.repos.find((r) => r.id === store.scope) ?? null;
  const currentRepoDisplayName = currentRepo
    ? formatRepoDisplayName(currentRepo, store.repos)
    : null;
  const showRepoMonogram = store.scope === "all";
  const repoById = useMemo(() => new Map(store.repos.map((r) => [r.id, r])), [store.repos]);

  const activeTarget: NavigableRoute = route.repo
    ? { kind: "active", repo: route.repo }
    : { kind: "active" };

  const layoutOptions = useMemo(
    () => [
      { value: "stack" as const, label: "Stack" },
      { value: "list" as const, label: "List" },
    ],
    [],
  );

  const listGroups = useMemo<TaskGroup[]>(
    () => (inboxItems.length > 0 ? [{ key: "inbox:all", label: "", items: inboxItems }] : []),
    [inboxItems],
  );

  const nextFocusAfter = useCallback(
    (taskId: string): string | null => {
      const idx = inboxItems.findIndex((t) => t.id === taskId);
      if (idx === -1) return inboxItems[0]?.id ?? null;
      return inboxItems[idx + 1]?.id ?? inboxItems[idx - 1]?.id ?? null;
    },
    [inboxItems],
  );

  const renderListRowActions = useCallback(
    (task: TaskView) => (
      <span className="inbox-row-actions">
        <button
          type="button"
          className="btn btn-sm btn-secondary"
          onClick={(e) => {
            e.stopPropagation();
            onTriageAccept(task, nextFocusAfter(task.id), e.currentTarget);
          }}
        >
          Ready
        </button>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={(e) => {
            e.stopPropagation();
            onTriageHold(task, nextFocusAfter(task.id), e.currentTarget);
          }}
        >
          Hold
        </button>
      </span>
    ),
    [nextFocusAfter, onTriageAccept, onTriageHold],
  );

  const curRepo = currentTask ? repoById.get(currentTask.repo_id) ?? null : null;
  const curHref = currentTask
    ? formatRoute({
        kind: "task",
        repo: currentTask.repo_id,
        displayId: currentTask.display_id,
        full: false,
      })
    : "";
  const pct =
    currentIdx >= 0 && inboxItems.length > 0
      ? Math.round(((currentIdx + 1) / inboxItems.length) * 100)
      : 0;

  return (
    <div className="inbox-view-root">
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

          <h1 className="vh-title">Inbox</h1>
          <span className="vh-count">{inboxItems.length}</span>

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
        </div>

        <div className="vh-right">
          {viewMode === "list" && inboxItems.length > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-secondary mobile-only-select"
              aria-pressed={mobileSelectMode}
              onClick={onToggleMobileSelectMode}
            >
              {mobileSelectMode ? "Done" : "Select"}
            </button>
          )}

          <SegmentedControl
            ariaLabel="Inbox layout"
            value={viewMode}
            options={layoutOptions}
            onChange={handleSetViewMode}
          />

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

      {!store.loaded && store.tasks.length === 0 ? (
        <div className="view-scroll">
          {viewMode === "list" ? (
            <div className="skel-page-pad" aria-busy="true" aria-label="Loading inbox">
              <SkeletonList rows={6} />
            </div>
          ) : (
            <InboxStackSkeleton />
          )}
        </div>
      ) : inboxItems.length === 0 ? (
        <div className="view-scroll">
          <EmptyState
            icon={<CheckIcon size={24} />}
            title="Inbox zero"
            description="Every capture has been triaged. New items from you or agents will land here for quick review."
            action={
              <div className="empty-actions-row">
                {store.repos.length > 0 && (
                  <Button variant="primary" onClick={onOpenCapture}>
                    <span>Capture task</span>
                    <Kbd onAccent>C</Kbd>
                  </Button>
                )}
                <a
                  className="btn btn-secondary"
                  href={formatRoute(activeTarget)}
                  onClick={(e) => {
                    if (isPlainClick(e)) {
                      e.preventDefault();
                      onNavigate(activeTarget);
                    }
                  }}
                >
                  Go to Active
                </a>
              </div>
            }
          />
        </div>
      ) : viewMode === "list" ? (
        <TaskList
          groups={listGroups}
          collapsedGroups={EMPTY_COLLAPSED}
          repos={store.repos}
          labelsCatalog={store.labels}
          visibleProps={uiPrefs.visibleProps}
          showRepoMonogram={showRepoMonogram}
          focusedTaskId={focusedTaskId}
          openTaskId={openTaskId}
          selectedIds={selectedIds}
          mobileSelectMode={mobileSelectMode}
          onToggleGroup={() => {}}
          onOpenTask={onOpenTask}
          onFocusTask={(id) => onFocusTask(id)}
          onToggleSelect={onToggleSelect}
          onLongPressSelect={onLongPressSelect}
          onOpenPicker={onOpenPicker}
          onNavigate={onNavigate}
          renderRowActions={renderListRowActions}
        />
      ) : (
        currentTask && (
          <div className="view-scroll">
            <div className="triage-shell">
              <div className="triage-progress-bar">
                <span className="mono triage-progress-label">
                  {currentIdx + 1} of {inboxItems.length}
                </span>
                <div className="progress-track triage-progress-track">
                  <div className="progress-fill triage-progress-fill" style={{ width: `${pct}%` }} />
                </div>
                <div className="triage-step-btns">
                  <button
                    type="button"
                    className="btn btn-sm btn-secondary"
                    disabled={currentIdx <= 0}
                    aria-keyshortcuts="K"
                    onClick={(e) => {
                      blurOnPointerClick(e);
                      onStepStack(-1);
                    }}
                  >
                    <ChevronIcon dir="left" size={11} />
                    <span>Prev</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-secondary"
                    disabled={currentIdx >= inboxItems.length - 1}
                    aria-keyshortcuts="J"
                    onClick={(e) => {
                      blurOnPointerClick(e);
                      onStepStack(1);
                    }}
                  >
                    <span>Next</span>
                    <ChevronIcon dir="right" size={11} />
                  </button>
                </div>
              </div>

              <div className="triage-grid">
                <article
                  className="triage-card"
                  data-task-ulid={currentTask.id}
                  data-task-id={currentTask.display_id}
                >
                  <div className="triage-card-meta">
                    <StatusIcon status="inbox" size={14} />
                    {showRepoMonogram && curRepo && (
                      <RepoBadge repo={curRepo} compact showName={false} />
                    )}
                    <span className="mono triage-card-id">{currentTask.display_id}</span>
                    <span className="triage-card-age">
                      · Captured {formatRelativeTime(currentTask.created_at)}
                    </span>
                  </div>

                  <h2 className="triage-title">{currentTask.title}</h2>

                  {currentTask.description.trim() && (
                    <div className="md-body">{renderMarkdown(currentTask.description)}</div>
                  )}

                  {currentTask.latest_note && (
                    <div
                      className={`needs-quote${
                        currentTask.latest_note.is_agent ? " is-agent" : " is-human"
                      }`}
                    >
                      <div className="needs-quote-meta">
                        <Avatar
                          kind={currentTask.latest_note.is_agent ? "agent" : "human"}
                          size="sm"
                        />
                        <strong className="needs-quote-actor">
                          {currentTask.latest_note.actor}
                        </strong>
                        <span>{formatRelativeTime(currentTask.latest_note.created_at)}</span>
                      </div>
                      <div className="md-body">
                        {renderMarkdown(currentTask.latest_note.body)}
                      </div>
                    </div>
                  )}

                  <div className="triage-props">
                    <button
                      type="button"
                      className="prop-pill"
                      data-prop-anchor="priority"
                      aria-haspopup="listbox"
                      onClick={(e) => onOpenPicker(currentTask, "priority", e.currentTarget)}
                    >
                      <PriorityIcon priority={currentTask.priority} size={13} />
                      <span>
                        {currentTask.priority === null
                          ? "No priority"
                          : PRIORITY_LABELS[currentTask.priority]}
                      </span>
                    </button>

                    <button
                      ref={epicPillRef}
                      type="button"
                      className="prop-pill"
                      data-prop-anchor="epic"
                      aria-haspopup="listbox"
                      aria-keyshortcuts="E"
                      title={
                        currentTask.epic_title
                          ? currentTask.epic_display_id
                            ? `${currentTask.epic_display_id} · ${currentTask.epic_title}`
                            : currentTask.epic_title
                          : undefined
                      }
                      onClick={(e) => onOpenPicker(currentTask, "epic", e.currentTarget)}
                    >
                      {currentTask.epic_color && (
                        <span
                          className="chip-dot"
                          style={{ background: currentTask.epic_color }}
                          aria-hidden="true"
                        />
                      )}
                      <span className="truncate">{currentTask.epic_title ?? "Add epic"}</span>
                    </button>

                    <button
                      ref={labelsPillRef}
                      type="button"
                      className="prop-pill"
                      data-prop-anchor="labels"
                      aria-haspopup="listbox"
                      aria-keyshortcuts="L"
                      onClick={(e) => onOpenPicker(currentTask, "labels", e.currentTarget)}
                    >
                      <span>
                        Labels
                        {currentTask.labels.length > 0 ? ` (${currentTask.labels.length})` : ""}
                      </span>
                    </button>

                    {currentTask.labels.map((name) => {
                      const def = store.labels.find(
                        (l) => l.repo_id === currentTask.repo_id && l.name === name,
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

                  <div className="triage-actions">
                    <div className="triage-action-row">
                      <button
                        type="button"
                        className="triage-key-btn primary"
                        aria-keyshortcuts="1"
                        onClick={(e) => {
                          blurOnPointerClick(e);
                          onTriageAccept(
                            currentTask,
                            nextFocusAfter(currentTask.id),
                            e.currentTarget,
                          );
                        }}
                      >
                        <Kbd onAccent>1</Kbd>
                        <span>Accept to Ready</span>
                      </button>

                      <button
                        type="button"
                        className="triage-key-btn"
                        aria-keyshortcuts="2"
                        onClick={(e) => {
                          blurOnPointerClick(e);
                          onTriageHold(
                            currentTask,
                            nextFocusAfter(currentTask.id),
                            e.currentTarget,
                          );
                        }}
                      >
                        <Kbd>2</Kbd>
                        <span>Put on hold</span>
                      </button>

                      <a
                        className="triage-key-btn"
                        href={curHref}
                        aria-keyshortcuts="Enter"
                        onClick={(e) => {
                          if (isPlainClick(e)) {
                            e.preventDefault();
                            onOpenTask(currentTask);
                          }
                        }}
                      >
                        <Kbd>↵</Kbd>
                        <span>Open in pane</span>
                      </a>

                      <button
                        type="button"
                        className="triage-key-btn triage-skip-btn"
                        disabled={currentIdx >= inboxItems.length - 1}
                        aria-keyshortcuts="J"
                        onClick={(e) => {
                          blurOnPointerClick(e);
                          onStepStack(1);
                        }}
                      >
                        <Kbd>J</Kbd>
                        <span>Skip</span>
                      </button>
                    </div>

                    <div className="triage-action-row">
                      {PRIORITIES.map((p, idx) => (
                        <button
                          key={p}
                          type="button"
                          className={`btn btn-sm btn-secondary${
                            currentTask.priority === p ? " is-active-pri" : ""
                          }`}
                          aria-pressed={currentTask.priority === p}
                          aria-keyshortcuts={String(idx + 3)}
                          onClick={(e) => {
                            blurOnPointerClick(e);
                            onTriageSetPriority(currentTask, p);
                          }}
                        >
                          <Kbd>{idx + 3}</Kbd>
                          <PriorityIcon priority={p} size={12} />
                          <span>{PRIORITY_LABELS[p]}</span>
                        </button>
                      ))}

                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        aria-keyshortcuts="E"
                        onClick={(e) =>
                          onOpenPicker(currentTask, "epic", epicPillRef.current ?? e.currentTarget)
                        }
                      >
                        <Kbd>E</Kbd>
                        <span>Epic</span>
                      </button>

                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        aria-keyshortcuts="L"
                        onClick={(e) =>
                          onOpenPicker(
                            currentTask,
                            "labels",
                            labelsPillRef.current ?? e.currentTarget,
                          )
                        }
                      >
                        <Kbd>L</Kbd>
                        <span>Labels</span>
                      </button>
                    </div>
                  </div>
                </article>

                <aside className="triage-queue" aria-label="Up next">
                  <div className="triage-queue-head">
                    <span>Up next</span>
                    <span className="mono">{inboxItems.length}</span>
                  </div>
                  {inboxItems.map((item, idx) => {
                    const active = idx === currentIdx;
                    const itemRepo = repoById.get(item.repo_id) ?? null;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`triage-q-item${active ? " active" : ""}`}
                        aria-current={active ? "true" : undefined}
                        onClick={(e) => {
                          blurOnPointerClick(e);
                          onFocusTask(item.id);
                          if (openTaskId !== null) {
                            onOpenTask(item);
                          }
                        }}
                      >
                        <div className="triage-q-meta">
                          <PriorityIcon priority={item.priority} size={11} />
                          {showRepoMonogram && itemRepo && (
                            <RepoBadge repo={itemRepo} compact showName={false} />
                          )}
                          <span className="mono">{item.display_id}</span>
                          <span className="triage-q-age">{shortAge(item.created_at)}</span>
                        </div>
                        <div className="triage-q-title clamp-2">{item.title}</div>
                      </button>
                    );
                  })}
                </aside>
              </div>
            </div>
          </div>
        )
      )}
    </div>
  );
}
