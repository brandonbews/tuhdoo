import { useEffect, useRef, type DragEvent, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { epicRouteFor, formatRoute, type NavigableRoute } from "../../lib/router";
import { BOARD_STATUS_LABELS } from "../../lib/tasks";
import { formatRelativeTime } from "../../lib/time";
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
import { LiveTimer } from "./TaskRow";

export const DRAG_TASK_MIME = "application/x-tuhdoo-task-id";

export interface BoardCardProps {
  task: TaskView;
  repo: RepoView | null;
  labelsCatalog: readonly LabelView[];
  visibleProps: Record<VisibleRowProp, boolean>;
  showRepoMonogram: boolean;
  focused: boolean;
  open: boolean;
  selected: boolean;
  mobileSelectMode?: boolean;
  dragging: boolean;
  onDragStartTask: (taskId: string) => void;
  onDragEndTask: () => void;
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
}

export function BoardCard({
  task,
  repo,
  labelsCatalog,
  visibleProps,
  showRepoMonogram,
  focused,
  open,
  selected,
  mobileSelectMode = false,
  dragging,
  onDragStartTask,
  onDragEndTask,
  onOpenTask,
  onFocusTask,
  onToggleSelect,
  onLongPressSelect,
  onOpenPicker,
  onNavigate,
}: BoardCardProps) {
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

  const handleDragStart = (e: DragEvent<HTMLElement>) => {
    clearLongPress();
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData(DRAG_TASK_MIME, task.id);
    e.dataTransfer.setData("text/plain", task.id);
    onDragStartTask(task.id);
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLElement>) => {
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

  const handlePointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const origin = longPressOriginRef.current;
    if (!origin) return;
    if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 10) {
      clearLongPress();
    }
  };

  const handleCardClick = (e: MouseEvent<HTMLAnchorElement>) => {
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

  const cardClasses = [
    "k-card",
    focused ? "focused" : "",
    open ? "selected" : "",
    selected ? "checked" : "",
    task.active_agent ? "has-agent" : "",
    dragging ? "dragging" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const hasMeta =
    (visibleProps.epic && Boolean(task.epic_title)) ||
    (visibleProps.labels && task.labels.length > 0);

  return (
    <article
      className={cardClasses}
      draggable={!mobileSelectMode}
      data-task-ulid={task.id}
      data-task-id={task.display_id}
      onDragStart={handleDragStart}
      onDragEnd={onDragEndTask}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUpOrCancel}
      onPointerCancel={handlePointerUpOrCancel}
    >
      <div className="k-card-main">
        <div className="k-card-top">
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
                className="glyph-btn k-card-glyph"
                data-prop-anchor="priority"
                aria-label={`Priority: ${priorityLabel}`}
                aria-haspopup="listbox"
                onClick={(e) => {
                  e.stopPropagation();
                  onFocusTask(task.id);
                  onOpenPicker(task, "priority", e.currentTarget);
                }}
              >
                <PriorityIcon priority={task.priority} size={13} />
              </button>
            </Tooltip>
          )}

          {showRepoMonogram && repo && <RepoBadge repo={repo} compact showName={false} />}

          <span className="k-card-id">{task.display_id}</span>

          <Tooltip label={`Status: ${statusLabel}`} shortcut="S" placement="top">
            <button
              type="button"
              className="glyph-btn k-card-glyph"
              data-prop-anchor="status"
              aria-label={`Status: ${statusLabel}`}
              aria-haspopup="listbox"
              onClick={(e) => {
                e.stopPropagation();
                onFocusTask(task.id);
                onOpenPicker(task, "status", e.currentTarget);
              }}
            >
              <StatusIcon status={task.status} size={13} />
            </button>
          </Tooltip>

          {visibleProps.age && (
            <span className="k-card-age">{formatRelativeTime(task.updated_at)}</span>
          )}
        </div>

        <a
          className="k-card-title clamp-2 stretched"
          href={taskHref}
          draggable={false}
          onClick={handleCardClick}
          onContextMenu={(e) => {
            if (onLongPressSelect && window.innerWidth <= 640) e.preventDefault();
          }}
        >
          {task.title}
        </a>

        {task.blocked_reason && (
          <div className="k-card-blocked">
            <StatusIcon status="blocked" size={12} />
            <span className="clamp-2">{task.blocked_reason}</span>
          </div>
        )}

        {hasMeta && (
          <div className="k-card-meta">
            {visibleProps.epic && task.epic_title && epicHref && (
              <a
                className="epic-pill k-card-epic"
                href={epicHref}
                data-prop-anchor="epic"
                title={
                  task.epic_display_id
                    ? `${task.epic_display_id} · ${task.epic_title}`
                    : task.epic_title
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

            {visibleProps.labels && task.labels.length > 0 && (
              <span className="row-labels" data-prop-anchor="labels">
                {task.labels.map((name) => {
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
              </span>
            )}
          </div>
        )}
      </div>

      {visibleProps.agent && task.active_agent && (
        <div className="k-card-agent-foot">
          <Avatar kind="agent" size="sm" live={task.status !== "blocked"} />
          <span className="k-card-agent-name truncate">{task.active_agent.name}</span>
          <span className="k-card-agent-machine truncate">{task.active_agent.machine}</span>
          <LiveTimer startedAt={task.active_agent.started_at} className="k-card-agent-timer" />
        </div>
      )}
    </article>
  );
}
