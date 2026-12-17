import { PriorityGlyph, StatusGlyph } from "../icons";
import type { TaskStatus, TaskView } from "../types";

interface TaskRowProps {
  task: TaskView;
  focused: boolean;
  showEpic: boolean;
  showRepo: boolean;
  onSelect: () => void;
  onChangeStatus: (next: TaskStatus) => void;
}

const CYCLE_ORDER: TaskStatus[] = ["ready", "in_progress", "blocked", "done"];

export function TaskRow({
  task,
  focused,
  showEpic,
  showRepo,
  onSelect,
  onChangeStatus,
}: TaskRowProps) {
  const nextStatus = (): TaskStatus => {
    const idx = CYCLE_ORDER.indexOf(task.status);
    return CYCLE_ORDER[(idx + 1) % CYCLE_ORDER.length];
  };

  const hasMeta = Boolean(
    task.active_agent ||
      (task.blocked_reason && task.status === "blocked") ||
      (showEpic && task.epic_title),
  );

  return (
    <div
      className={`task-row ${focused ? "focused" : ""} ${task.status === "done" || task.status === "cancelled" ? "is-done" : ""}`}
      onClick={onSelect}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter") onSelect();
      }}
    >
      <PriorityGlyph priority={task.priority} />
      <button
        type="button"
        className="status-btn"
        title="Click to advance status"
        onClick={(e) => {
          e.stopPropagation();
          onChangeStatus(nextStatus());
        }}
      >
        <StatusGlyph status={task.status} />
      </button>

      <div className="task-main">
        <span className="task-title">{task.title}</span>
        {showRepo && <span className="repo-tag">{task.repo_id}</span>}
      </div>

      <div className={`task-right ${hasMeta ? "has-meta" : ""}`}>
        {task.active_agent && (
          <span className="agent-chip hide-on-hover">@{task.active_agent.name}</span>
        )}
        {task.blocked_reason && task.status === "blocked" && (
          <span className="wait-chip hide-on-hover">{task.blocked_reason}</span>
        )}
        {showEpic && task.epic_title && (
          <span className="epic-chip hide-on-hover">
            <span
              className="epic-dot"
              style={{ background: task.epic_color || "#a855f7" }}
            />
            {task.epic_title}
          </span>
        )}

        <span className="row-actions" onClick={(e) => e.stopPropagation()}>
          {task.status === "ready" && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onChangeStatus("in_progress")}
            >
              Start
            </button>
          )}
          {task.status !== "done" ? (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onChangeStatus("done")}
            >
              Done
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onChangeStatus("ready")}
            >
              Reopen
            </button>
          )}
        </span>
      </div>
    </div>
  );
}
