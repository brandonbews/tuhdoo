import { PriorityGlyph, StatusGlyph } from "../icons";
import type { TaskStatus, TaskView } from "../types";
import { defaultLabelColor } from "../types";

interface TaskRowProps {
  task: TaskView;
  focused: boolean;
  showEpic: boolean;
  showRepo: boolean;
  labelColors: Record<string, string>;
  onSelect: () => void;
  onChangeStatus: (next: TaskStatus) => void;
  onClickLabel?: (label: string) => void;
}

const CYCLE_ORDER: TaskStatus[] = ["ready", "in_progress", "blocked", "done"];

export function TaskRow({
  task,
  focused,
  showEpic,
  showRepo,
  labelColors,
  onSelect,
  onChangeStatus,
  onClickLabel,
}: TaskRowProps) {
  const nextStatus = (): TaskStatus => {
    const idx = CYCLE_ORDER.indexOf(task.status);
    return CYCLE_ORDER[(idx + 1) % CYCLE_ORDER.length];
  };

  const visibleLabels = task.labels.slice(0, 3);
  const extraLabelCount = Math.max(0, task.labels.length - visibleLabels.length);

  const hasMeta = Boolean(
    task.active_agent ||
      (task.blocked_reason && task.status === "blocked") ||
      task.labels.length > 0 ||
      (showEpic && task.epic_title),
  );

  return (
    <div
      className={`task-row ${focused ? "focused" : ""} ${task.status === "done" || task.status === "cancelled" ? "is-done" : ""}`}
      onClick={onSelect}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && e.key === "Enter") {
          e.preventDefault();
          onSelect();
        }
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
        {visibleLabels.map((lbl) => (
          <button
            key={lbl}
            type="button"
            className="label-chip label-chip-btn"
            title={`Filter by label: ${lbl}`}
            onClick={(e) => {
              e.stopPropagation();
              onClickLabel?.(lbl);
            }}
          >
            <span
              className="label-dot"
              style={{
                backgroundColor:
                  labelColors[`${task.repo_id}:${lbl}`] ??
                  labelColors[lbl] ??
                  defaultLabelColor(lbl),
              }}
            />
            {lbl}
          </button>
        ))}
        {extraLabelCount > 0 && <span className="label-chip">+{extraLabelCount}</span>}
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
