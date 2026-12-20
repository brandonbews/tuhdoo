import { useEffect, useState, type DragEvent } from "react";
import type { NavigableRoute } from "../../lib/router";
import type { BoardColumn } from "../../lib/tasks";
import type { VisibleRowProp } from "../../lib/uiPrefs";
import type { LabelView, RepoView, TaskStatus, TaskView } from "../../types";
import { useIsPhone } from "../overlays/Picker";
import { StatusIcon } from "../primitives/Icons";
import { BoardCard, DRAG_TASK_MIME } from "./BoardCard";

export interface TaskBoardProps {
  columns: readonly BoardColumn[];
  repos: readonly RepoView[];
  labelsCatalog: readonly LabelView[];
  visibleProps: Record<VisibleRowProp, boolean>;
  showRepoMonogram: boolean;
  focusedTaskId: string | null;
  openTaskId: string | null;
  selectedIds: ReadonlySet<string>;
  mobileSelectMode?: boolean;
  onMoveStatus: (taskId: string, nextStatus: TaskStatus, anchor: HTMLElement | null) => void;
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

export function TaskBoard({
  columns,
  repos,
  labelsCatalog,
  visibleProps,
  showRepoMonogram,
  focusedTaskId,
  openTaskId,
  selectedIds,
  mobileSelectMode = false,
  onMoveStatus,
  onOpenTask,
  onFocusTask,
  onToggleSelect,
  onLongPressSelect,
  onOpenPicker,
  onNavigate,
}: TaskBoardProps) {
  const isPhone = useIsPhone();
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<TaskStatus | null>(null);
  const [activeMobileCol, setActiveMobileCol] = useState<TaskStatus>(
    () => columns[0]?.status ?? "ready",
  );

  useEffect(() => {
    if (!columns.some((c) => c.status === activeMobileCol)) {
      setActiveMobileCol(columns[0]?.status ?? "ready");
    }
  }, [columns, activeMobileCol]);

  const hasBulk = selectedIds.size > 0;
  const hasHoldCol = columns.some((c) => c.status === "on_hold");
  const visibleColumns = isPhone
    ? columns.filter((c) => c.status === activeMobileCol)
    : columns;

  const findTaskStatus = (taskId: string): TaskStatus | null => {
    for (const col of columns) {
      if (col.items.some((t) => t.id === taskId)) return col.status;
    }
    return null;
  };

  const handleDragOver = (status: TaskStatus) => (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverCol !== status) {
      setDragOverCol(status);
    }
  };

  const handleDragLeave = (status: TaskStatus) => (e: DragEvent<HTMLElement>) => {
    const related = e.relatedTarget;
    if (related instanceof Node && e.currentTarget.contains(related)) return;
    if (dragOverCol === status) {
      setDragOverCol(null);
    }
  };

  const handleDrop = (status: TaskStatus) => (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setDragOverCol(null);
    const taskId =
      e.dataTransfer.getData(DRAG_TASK_MIME) ||
      e.dataTransfer.getData("text/plain") ||
      draggingId;
    setDraggingId(null);
    if (!taskId) return;
    const currentStatus = findTaskStatus(taskId);
    // Board drag changes status only; dropping in the same column is a no-op.
    if (currentStatus === status) return;
    const anchor = e.currentTarget.querySelector<HTMLElement>(".kanban-col-head") ?? e.currentTarget;
    onMoveStatus(taskId, status, anchor);
  };

  return (
    <>
      {isPhone && (
        <div className="mobile-col-pills" role="tablist" aria-label="Board columns">
          {columns.map((col) => {
            const active = col.status === activeMobileCol;
            return (
              <button
                key={col.status}
                type="button"
                role="tab"
                aria-selected={active}
                className={`mobile-col-pill${active ? " active" : ""}`}
                data-mobile-col={col.status}
                onClick={() => setActiveMobileCol(col.status)}
              >
                <StatusIcon status={col.status} size={13} />
                <span>{col.label}</span>
                <span className="mobile-col-pill-count mono">{col.items.length}</span>
              </button>
            );
          })}
        </div>
      )}

      <div
        className={`kanban-wrap${hasBulk ? " has-bulk" : ""}${hasHoldCol ? " has-hold-col" : ""}${isPhone ? " is-single-col" : ""}`}
      >
        {visibleColumns.map((col) => {
          const countLabel = col.items.length === 1 ? "1 task" : `${col.items.length} tasks`;
          const isOver = dragOverCol === col.status;
          return (
            <section
              key={col.status}
              className={`kanban-col${isOver ? " drag-over" : ""}`}
              data-col-status={col.status}
              aria-label={`${col.label}, ${countLabel}`}
              onDragOver={handleDragOver(col.status)}
              onDragLeave={handleDragLeave(col.status)}
              onDrop={handleDrop(col.status)}
            >
              <div className="kanban-col-head">
                <StatusIcon status={col.status} size={14} />
                <span className="kanban-col-title">{col.label}</span>
                <span className="kanban-col-count">{col.items.length}</span>
              </div>

              <div className="kanban-col-body">
                {col.items.map((task) => {
                  const repo = repos.find((r) => r.id === task.repo_id) ?? null;
                  return (
                    <BoardCard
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
                      dragging={draggingId === task.id}
                      onDragStartTask={setDraggingId}
                      onDragEndTask={() => {
                        setDraggingId(null);
                        setDragOverCol(null);
                      }}
                      onOpenTask={onOpenTask}
                      onFocusTask={onFocusTask}
                      onToggleSelect={onToggleSelect}
                      onLongPressSelect={onLongPressSelect}
                      onOpenPicker={onOpenPicker}
                      onNavigate={onNavigate}
                    />
                  );
                })}
                {col.items.length === 0 && (
                  <div className="kanban-col-empty">No {col.label.toLowerCase()} tasks</div>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}
