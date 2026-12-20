import type { ReactNode } from "react";
import type { NavigableRoute } from "../../lib/router";
import type { TaskGroup } from "../../lib/tasks";
import type { VisibleRowProp } from "../../lib/uiPrefs";
import type { LabelView, RepoView, TaskView } from "../../types";
import { ChevronIcon, PriorityIcon, StatusIcon } from "../primitives/Icons";
import { TaskRow } from "./TaskRow";

export interface TaskListProps {
  groups: readonly TaskGroup[];
  collapsedGroups: ReadonlySet<string>;
  repos: readonly RepoView[];
  labelsCatalog: readonly LabelView[];
  visibleProps: Record<VisibleRowProp, boolean>;
  showRepoMonogram: boolean;
  focusedTaskId: string | null;
  openTaskId: string | null;
  selectedIds: ReadonlySet<string>;
  mobileSelectMode?: boolean;
  embedded?: boolean;
  onToggleGroup: (groupKey: string) => void;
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
  renderRowActions?: (task: TaskView) => ReactNode;
}

export function TaskList({
  groups,
  collapsedGroups,
  repos,
  labelsCatalog,
  visibleProps,
  showRepoMonogram,
  focusedTaskId,
  openTaskId,
  selectedIds,
  mobileSelectMode = false,
  embedded = false,
  onToggleGroup,
  onOpenTask,
  onFocusTask,
  onToggleSelect,
  onLongPressSelect,
  onOpenPicker,
  onNavigate,
  renderRowActions,
}: TaskListProps) {
  const hasBulk = selectedIds.size > 0;
  const containerClass = embedded
    ? "task-list-embedded"
    : `view-scroll${hasBulk ? " has-bulk" : ""}`;

  return (
    <div className={containerClass}>
      {groups.map((group) => {
        const collapsed = Boolean(group.label && collapsedGroups.has(group.key));
        return (
          <section key={group.key} aria-label={group.label || "Tasks"}>
            {group.label && (
              <button
                type="button"
                className="group-header group-header-btn"
                aria-expanded={!collapsed}
                onClick={() => onToggleGroup(group.key)}
              >
                <span className="group-chevron" aria-hidden="true">
                  <ChevronIcon dir="down" size={11} />
                </span>
                {group.status !== undefined && <StatusIcon status={group.status} size={13} />}
                {group.priority !== undefined && <PriorityIcon priority={group.priority} size={13} />}
                {group.epicId !== undefined && group.epicColor && (
                  <span
                    className="chip-dot"
                    style={{ background: group.epicColor }}
                    aria-hidden="true"
                  />
                )}
                {group.epicDisplayId && (
                  <span className="mono group-epic-id">{group.epicDisplayId}</span>
                )}
                <span>{group.label}</span>
                <span className="cnt">{group.items.length}</span>
              </button>
            )}

            {!collapsed &&
              group.items.map((task) => {
                const repo = repos.find((r) => r.id === task.repo_id) ?? null;
                return (
                  <TaskRow
                    key={task.id}
                    task={task}
                    repo={repo}
                    labelsCatalog={labelsCatalog}
                    visibleProps={visibleProps}
                    showRepoMonogram={showRepoMonogram}
                    focused={focusedTaskId === task.id}
                    open={openTaskId === task.id}
                    selected={selectedIds.has(task.id)}
                    mobileSelectMode={mobileSelectMode}
                    onOpenTask={onOpenTask}
                    onFocusTask={onFocusTask}
                    onToggleSelect={onToggleSelect}
                    onLongPressSelect={onLongPressSelect}
                    onOpenPicker={onOpenPicker}
                    onNavigate={onNavigate}
                    extraActions={renderRowActions?.(task)}
                  />
                );
              })}
          </section>
        );
      })}
    </div>
  );
}
