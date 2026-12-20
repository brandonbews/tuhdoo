import { useEffect, useRef, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { epicRouteFor, formatRoute, type NavigableRoute } from "../../lib/router";
import { BOARD_STATUS_LABELS } from "../../lib/tasks";
import { formatElapsed, formatRelativeTime, useSecondTick } from "../../lib/time";
import type { VisibleRowProp } from "../../lib/uiPrefs";
import {
  PRIORITY_LABELS,
  defaultLabelColor,
  type LabelView,
  type RepoView,
  type TaskView,
} from "../../types";
import { Avatar } from "../primitives/Avatar";
import { CheckIcon, PriorityIcon, StatusIcon } from "../primitives/Icons";
import { LabelChip } from "../primitives/LabelChip";
import { RepoBadge } from "../primitives/RepoBadge";
import { Tooltip } from "../primitives/Tooltip";

export function LiveTimer({ startedAt, className = "" }: { startedAt: number; className?: string }) {
  const now = useSecondTick();
  return <span className={className}>{formatElapsed(startedAt, now)}</span>;
}

export interface TaskRowProps {
  task: TaskView;
  repo: RepoView | null;
  labelsCatalog: readonly LabelView[];
  visibleProps: Record<VisibleRowProp, boolean>;
  showRepoMonogram: boolean;
  focused: boolean;
  open: boolean;
  selected: boolean;
  mobileSelectMode?: boolean;
  onOpenTask: (task: TaskView) => void;
  onFocusTask: (taskId: string) => void;
  onToggleSelect: (taskId: string, shiftKey: boolean) => void;
  onLongPressSelect?: (taskId: string) => void;
  onOpenPicker: (
    task: TaskView,
    field: "status" | "priority" | "epic" | "labels",
    anchor: HTMLElement,
  ) => void;
  onNavigate: (route: NavigableRoute) => void;
  extraActions?: ReactNode;
}

export function TaskRow({
  task,
  repo,
  labelsCatalog,
  visibleProps,
  showRepoMonogram,
  focused,
  open,
  selected,
  mobileSelectMode = false,
  onOpenTask,
  onFocusTask,
  onToggleSelect,
  onLongPressSelect,
  onOpenPicker,
  onNavigate,
  extraActions,
}: TaskRowProps) {
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const suppressNextClickRef = useRef(false);

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
  };

  useEffect(() => {
    return () => {
      clearLongPress();
      if (suppressClearTimerRef.current !== null) {
        clearTimeout(suppressClearTimerRef.current);
        suppressClearTimerRef.current = null;
      }
    };
  }, []);

  const taskHref = formatRoute({
    kind: "task",
    repo: task.repo_id,
    displayId: task.display_id,
    full: false,
  });
  const epicTarget = task.epic_id
    ? epicRouteFor({
        repo_id: task.repo_id,
        id: task.epic_id,
        display_id: task.epic_display_id,
      })
    : null;
  const epicHref = epicTarget ? formatRoute(epicTarget) : null;
  const priorityLabel = task.priority === null ? "No priority" : PRIORITY_LABELS[task.priority];
  const statusLabel = BOARD_STATUS_LABELS[task.status];

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    suppressNextClickRef.current = false;
    if (suppressClearTimerRef.current !== null) {
      clearTimeout(suppressClearTimerRef.current);
      suppressClearTimerRef.current = null;
    }
    if (!onLongPressSelect || e.button !== 0) return;
    if (e.target instanceof HTMLElement && e.target.closest("button")) return;
    if (window.innerWidth > 640) return;
    clearLongPress();
    longPressOriginRef.current = { x: e.clientX, y: e.clientY };
    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      suppressNextClickRef.current = true;
      onLongPressSelect(task.id);
    }, 450);
  };

  const handlePointerUpOrCancel = () => {
    clearLongPress();
    if (suppressNextClickRef.current) {
      if (suppressClearTimerRef.current !== null) {
        clearTimeout(suppressClearTimerRef.current);
      }
      suppressClearTimerRef.current = setTimeout(() => {
        suppressClearTimerRef.current = null;
        suppressNextClickRef.current = false;
      }, 300);
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const origin = longPressOriginRef.current;
    if (!origin) return;
    if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 10) {
      clearLongPress();
    }
  };

  const handleRowLinkClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      if (suppressClearTimerRef.current !== null) {
        clearTimeout(suppressClearTimerRef.current);
        suppressClearTimerRef.current = null;
      }
      e.preventDefault();
      return;
    }
    if (mobileSelectMode) {
      e.preventDefault();
      onFocusTask(task.id);
      onToggleSelect(task.id, false);
      return;
    }
    if (e.shiftKey) {
      e.preventDefault();
      onFocusTask(task.id);
      onToggleSelect(task.id, true);
      return;
    }
    if (!e.metaKey && !e.ctrlKey && !e.altKey && e.button === 0) {
      e.preventDefault();
      onFocusTask(task.id);
      onOpenTask(task);
    }
  };

  const handleEpicClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!epicTarget) return;
    if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
      e.preventDefault();
      onNavigate(epicTarget);
    }
  };

  const rowClasses = [
    "task-row",
    focused ? "focused" : "",
    open ? "selected" : "",
    selected ? "checked" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={rowClasses}
      data-task-ulid={task.id}
      data-task-id={task.display_id}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUpOrCancel}
      onPointerCancel={handlePointerUpOrCancel}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={selected}
        aria-label={`Select ${task.display_id}`}
        className="row-check"
        onClick={(e) => {
          e.stopPropagation();
          onFocusTask(task.id);
          onToggleSelect(task.id, e.shiftKey);
        }}
      >
        {selected && <CheckIcon size={10} />}
      </button>

      {visibleProps.priority && (
        <Tooltip label={`Priority: ${priorityLabel}`} shortcut="P" placement="top">
          <button
            type="button"
            className="glyph-btn"
            data-prop-anchor="priority"
            aria-label={`Priority: ${priorityLabel}`}
            aria-haspopup="listbox"
            onClick={(e) => {
              e.stopPropagation();
              onFocusTask(task.id);
              onOpenPicker(task, "priority", e.currentTarget);
            }}
          >
            <PriorityIcon priority={task.priority} size={14} />
          </button>
        </Tooltip>
      )}

      {showRepoMonogram && repo && <RepoBadge repo={repo} compact showName={false} />}

      <span className="row-id">{task.display_id}</span>

      <Tooltip label={`Status: ${statusLabel}`} shortcut="S" placement="top">
        <button
          type="button"
          className="glyph-btn"
          data-prop-anchor="status"
          aria-label={`Status: ${statusLabel}`}
          aria-haspopup="listbox"
          onClick={(e) => {
            e.stopPropagation();
            onFocusTask(task.id);
            onOpenPicker(task, "status", e.currentTarget);
          }}
        >
          <StatusIcon status={task.status} size={14} />
        </button>
      </Tooltip>

      <a
        className="row-title-wrap stretched"
        href={taskHref}
        onClick={handleRowLinkClick}
        onContextMenu={(e) => {
          if (onLongPressSelect && window.innerWidth <= 640) e.preventDefault();
        }}
      >
        <span className="row-title">{task.title}</span>
        {task.blocked_reason && (
          <span className="row-blocked-tag truncate" title={task.blocked_reason}>
            {task.blocked_reason}
          </span>
        )}
      </a>

      <div className="row-right">
        {visibleProps.labels && task.labels.length > 0 && (
          <span
            className="row-labels"
            data-prop-anchor="labels"
            title={task.labels.length > 3 ? task.labels.join(", ") : undefined}
          >
            {task.labels.slice(0, 3).map((name) => {
              const def = labelsCatalog.find(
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
            {task.labels.length > 3 && (
              <span className="row-labels-more mono">+{task.labels.length - 3}</span>
            )}
          </span>
        )}

        {visibleProps.epic && task.epic_title && epicHref && (
          <a
            className="epic-pill"
            href={epicHref}
            data-prop-anchor="epic"
            title={
              task.epic_display_id ? `${task.epic_display_id} · ${task.epic_title}` : task.epic_title
            }
            onClick={handleEpicClick}
          >
            <span
              className="chip-dot"
              style={{ background: task.epic_color ?? "var(--accent)" }}
              aria-hidden="true"
            />
            <span className="truncate">{task.epic_title}</span>
          </a>
        )}

        {visibleProps.agent && task.active_agent && (
          <span className="agent-chip">
            <Avatar kind="agent" size="sm" live={task.status !== "blocked"} />
            <span className="agent-chip-name">{task.active_agent.name}</span>
            <LiveTimer startedAt={task.active_agent.started_at} className="agent-time" />
          </span>
        )}

        {extraActions}

        {visibleProps.age && (
          <span className="row-age">{formatRelativeTime(task.updated_at)}</span>
        )}
      </div>
    </div>
  );
}
