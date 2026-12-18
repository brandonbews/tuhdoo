import { useEffect, useState } from "react";
import { PriorityGlyph, StatusGlyph } from "../icons";
import type { EpicView, LabelView, Priority, TaskDetail, TaskStatus } from "../types";
import { PRIORITY_LABELS, STATUS_LABELS, formatRelativeTime } from "../types";
import { LabelPicker } from "./LabelPicker";

interface TaskSheetProps {
  task: TaskDetail | null;
  epics: EpicView[];
  labels: LabelView[];
  onClose: () => void;
  onPatch: (patch: {
    title?: string;
    description?: string;
    status?: TaskStatus;
    priority?: Priority | null;
    epic_id?: string | null;
    blocked_reason?: string | null;
    labels?: string[];
    active_agent?: null;
  }) => Promise<void>;
  onAddNote: (body: string) => Promise<void>;
}

const ALL_STATUSES: TaskStatus[] = [
  "inbox",
  "on_hold",
  "ready",
  "in_progress",
  "blocked",
  "done",
  "cancelled",
];

export function TaskSheet({ task, epics, labels, onClose, onPatch, onAddNote }: TaskSheetProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [blockedReason, setBlockedReason] = useState("");
  const [noteText, setNoteText] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!task) return;
    setTitle(task.title);
    setDescription(task.description);
    setBlockedReason(task.blocked_reason ?? "");
  }, [task?.id, task?.updated_at, task?.title, task?.description, task?.blocked_reason]);

  if (!task) return null;

  const repoEpics = epics.filter((e) => e.repo_id === task.repo_id);
  const repoLabels = labels.filter((l) => l.repo_id === task.repo_id);
  const dirtyText =
    title.trim() !== task.title ||
    description !== task.description ||
    (task.status === "blocked" && (blockedReason.trim() || null) !== (task.blocked_reason ?? null));

  const saveText = async () => {
    if (!dirtyText || !title.trim()) return;
    setSaving(true);
    try {
      await onPatch({
        title: title.trim(),
        description,
        ...(task.status === "blocked"
          ? { blocked_reason: blockedReason.trim() || null }
          : {}),
      });
    } finally {
      setSaving(false);
    }
  };

  const submitNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteText.trim()) return;
    setSaving(true);
    try {
      await onAddNote(noteText.trim());
      setNoteText("");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="sheet">
        <div className="sheet-top">
          <span className="sheet-key">
            {task.display_id} · {task.repo_id}
          </span>
          <div style={{ display: "flex", gap: 6 }}>
            {dirtyText && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={saving}
                onClick={saveText}
              >
                {saving ? "Saving…" : "Save"}
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={onClose}>
              Esc
            </button>
          </div>
        </div>

        <input
          className="sheet-title-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={saveText}
          aria-label="Task title"
        />

        <div className="props-row">
          <label className="prop-pill">
            <StatusGlyph status={task.status} size={13} />
            <select
              value={task.status}
              onChange={(e) => onPatch({ status: e.target.value as TaskStatus })}
            >
              {ALL_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </label>

          <label className="prop-pill">
            <PriorityGlyph priority={task.priority} />
            <select
              value={task.priority === null ? "" : String(task.priority)}
              onChange={(e) =>
                onPatch({
                  priority: e.target.value === "" ? null : (Number(e.target.value) as Priority),
                })
              }
            >
              <option value="">No priority</option>
              {([0, 1, 2, 3] as Priority[]).map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABELS[p]}
                </option>
              ))}
            </select>
          </label>

          <label className="prop-pill">
            <select
              value={task.epic_id ?? ""}
              onChange={(e) => onPatch({ epic_id: e.target.value || null })}
            >
              <option value="">No Epic</option>
              {repoEpics.map((ep) => (
                <option key={ep.id} value={ep.id}>
                  {ep.title}
                </option>
              ))}
            </select>
          </label>
        </div>

        <LabelPicker
          selected={task.labels}
          available={repoLabels}
          onChange={(next) => void onPatch({ labels: next })}
        />

        {task.active_agent && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span className="agent-chip">
              @{task.active_agent.name} on {task.active_agent.machine} · started{" "}
              {formatRelativeTime(task.active_agent.started_at)}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onPatch({ active_agent: null })}
            >
              Release
            </button>
          </div>
        )}

        {task.status === "blocked" && (
          <input
            className="field-input"
            placeholder="Waiting / blocked reason..."
            value={blockedReason}
            onChange={(e) => setBlockedReason(e.target.value)}
            onBlur={saveText}
          />
        )}

        <textarea
          className="desc-area"
          placeholder="Add Markdown description, acceptance criteria, or context..."
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void saveText();
            }
          }}
        />

        <div className="notes-section">
          <div className="nav-label">Activity ({task.notes.length})</div>
          {task.notes.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--muted-fg)" }}>
              No notes yet. Add a decision or let agents post progress here.
            </div>
          ) : (
            task.notes.map((n) => (
              <div key={n.id} className="note-item">
                <div className="note-meta">
                  <span className={`note-actor ${n.is_agent ? "agent" : ""}`}>
                    {n.is_agent ? `@${n.actor}` : n.actor}
                  </span>
                  <span className="note-time">{formatRelativeTime(n.created_at)}</span>
                </div>
                <div className="note-body">{n.body}</div>
              </div>
            ))
          )}

          <form className="note-form" onSubmit={submitNote}>
            <input
              className="field-input"
              placeholder="Add a note or decision..."
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
            />
            <button type="submit" className="btn btn-primary" disabled={saving || !noteText.trim()}>
              Post
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
