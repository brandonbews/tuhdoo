import { type MutableRefObject, useEffect, useRef, useState } from "react";
import { PriorityGlyph, StatusGlyph } from "../icons";
import type { EpicView, LabelView, Priority, TaskDetail, TaskStatus } from "../types";
import { PRIORITY_LABELS, STATUS_LABELS, formatRelativeTime } from "../types";
import { LabelPicker } from "./LabelPicker";

export interface TaskPatchInput {
  title?: string;
  description?: string;
  status?: TaskStatus;
  priority?: Priority | null;
  epic_id?: string | null;
  blocked_reason?: string | null;
  labels?: string[];
  active_agent?: null;
}

interface TaskSheetProps {
  task: TaskDetail | null;
  epics: EpicView[];
  labels: LabelView[];
  flushCloseRef: MutableRefObject<(() => Promise<void>) | null>;
  onClose: () => void;
  onPatch: (taskId: string, repoId: string, patch: TaskPatchInput) => Promise<void>;
  onAddNote: (taskId: string, repoId: string, body: string) => Promise<void>;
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

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function TaskSheet({
  task,
  epics,
  labels,
  flushCloseRef,
  onClose,
  onPatch,
  onAddNote,
}: TaskSheetProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [blockedReason, setBlockedReason] = useState("");
  const [localLabels, setLocalLabels] = useState<string[]>([]);
  const [noteText, setNoteText] = useState("");
  const [saving, setSaving] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);

  const prevTaskRef = useRef<TaskDetail | null>(null);
  const activeTaskIdRef = useRef<string | null>(null);
  const savePromiseRef = useRef<Promise<boolean> | null>(null);
  const textSaveFailedRef = useRef(false);
  const noteInFlightRef = useRef(false);
  const labelQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingLabelOpsRef = useRef(0);

  useEffect(() => {
    if (!task) {
      prevTaskRef.current = null;
      activeTaskIdRef.current = null;
      pendingLabelOpsRef.current = 0;
      textSaveFailedRef.current = false;
      setSheetError(null);
      return;
    }

    const prev = prevTaskRef.current;
    prevTaskRef.current = task;
    activeTaskIdRef.current = task.id;

    if (!prev || prev.id !== task.id) {
      setTitle(task.title);
      setDescription(task.description);
      setBlockedReason(task.blocked_reason ?? "");
      setLocalLabels(task.labels);
      setNoteText("");
      setSheetError(null);
      textSaveFailedRef.current = false;
      pendingLabelOpsRef.current = 0;
      return;
    }

    setTitle((cur) => (cur === prev.title ? task.title : cur));
    setDescription((cur) => (cur === prev.description ? task.description : cur));
    setBlockedReason((cur) =>
      cur === (prev.blocked_reason ?? "") ? (task.blocked_reason ?? "") : cur,
    );
    if (pendingLabelOpsRef.current === 0) {
      setLocalLabels(task.labels);
    }
  }, [task]);

  const buildDirtyTextPatch = (): Pick<TaskPatchInput, "title" | "description" | "blocked_reason"> => {
    if (!task) return {};
    const patch: Pick<TaskPatchInput, "title" | "description" | "blocked_reason"> = {};
    const trimmedTitle = title.trim();
    if (trimmedTitle && trimmedTitle !== task.title) {
      patch.title = trimmedTitle;
    }
    if (description !== task.description) {
      patch.description = description;
    }
    if (
      task.status === "blocked" &&
      (blockedReason.trim() || null) !== (task.blocked_reason ?? null)
    ) {
      patch.blocked_reason = blockedReason.trim() || null;
    }
    return patch;
  };

  const dirtyText = Boolean(
    task &&
      (title.trim() !== task.title ||
        description !== task.description ||
        (task.status === "blocked" &&
          (blockedReason.trim() || null) !== (task.blocked_reason ?? null))),
  );

  const saveText = async (): Promise<boolean> => {
    if (!task) return true;
    if (savePromiseRef.current) return savePromiseRef.current;
    if (!title.trim()) {
      textSaveFailedRef.current = true;
      setSheetError("Task title cannot be empty.");
      return false;
    }
    const patch = buildDirtyTextPatch();
    if (Object.keys(patch).length === 0) return true;

    const targetTaskId = task.id;
    const rawTitle = title;
    const rawBlocked = blockedReason;
    setSaving(true);
    setSheetError(null);

    const run = (async (): Promise<boolean> => {
      try {
        await onPatch(task.id, task.repo_id, patch);
        if (activeTaskIdRef.current === targetTaskId) {
          textSaveFailedRef.current = false;
          if (patch.title !== undefined) {
            setTitle((cur) => (cur === rawTitle ? patch.title! : cur));
          }
          if (patch.blocked_reason !== undefined) {
            setBlockedReason((cur) => (cur === rawBlocked ? (patch.blocked_reason ?? "") : cur));
          }
        }
        return true;
      } catch (err) {
        if (activeTaskIdRef.current === targetTaskId) {
          textSaveFailedRef.current = true;
          setSheetError(formatError(err));
        }
        return false;
      } finally {
        savePromiseRef.current = null;
        setSaving(false);
      }
    })();

    savePromiseRef.current = run;
    return run;
  };

  const applyPropertyPatch = async (patch: TaskPatchInput) => {
    if (!task) return;
    const targetTaskId = task.id;
    const dirtyPatch = buildDirtyTextPatch();
    const rawTitle = title;
    const rawBlocked = blockedReason;
    const merged: TaskPatchInput = { ...dirtyPatch, ...patch };
    setSheetError(null);
    try {
      await onPatch(task.id, task.repo_id, merged);
      if (activeTaskIdRef.current === targetTaskId) {
        if (Object.keys(dirtyPatch).length > 0) {
          textSaveFailedRef.current = false;
        }
        if (dirtyPatch.title !== undefined) {
          setTitle((cur) => (cur === rawTitle ? dirtyPatch.title! : cur));
        }
        if (dirtyPatch.blocked_reason !== undefined) {
          setBlockedReason((cur) =>
            cur === rawBlocked ? (dirtyPatch.blocked_reason ?? "") : cur,
          );
        }
      }
    } catch (err) {
      if (activeTaskIdRef.current === targetTaskId) {
        setSheetError(formatError(err));
      }
    }
  };

  const handleLabelsChange = (next: string[]) => {
    if (!task) return;
    const targetTaskId = task.id;
    const targetRepoId = task.repo_id;
    setLocalLabels(next);
    setSheetError(null);
    pendingLabelOpsRef.current += 1;

    labelQueueRef.current = labelQueueRef.current.then(async () => {
      try {
        await onPatch(targetTaskId, targetRepoId, { labels: next });
      } catch (err) {
        if (activeTaskIdRef.current === targetTaskId) {
          setSheetError(formatError(err));
        }
      } finally {
        if (activeTaskIdRef.current === targetTaskId) {
          pendingLabelOpsRef.current = Math.max(0, pendingLabelOpsRef.current - 1);
          if (pendingLabelOpsRef.current === 0 && prevTaskRef.current?.id === targetTaskId) {
            setLocalLabels(prevTaskRef.current.labels);
          }
        }
      }
    });
  };

  const handleClose = async () => {
    if (!task) {
      onClose();
      return;
    }
    if (savePromiseRef.current) {
      const saved = await savePromiseRef.current;
      if (!saved) return;
    } else if (dirtyText && title.trim() && !textSaveFailedRef.current) {
      const saved = await saveText();
      if (!saved) return;
    }
    onClose();
  };

  flushCloseRef.current = task ? handleClose : null;

  if (!task) return null;

  const repoEpics = epics.filter((e) => e.repo_id === task.repo_id);
  const repoLabels = labels.filter((l) => l.repo_id === task.repo_id);

  const submitNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (noteInFlightRef.current || !noteText.trim()) return;
    const targetTaskId = task.id;
    const body = noteText.trim();
    noteInFlightRef.current = true;
    setSaving(true);
    setSheetError(null);
    try {
      await onAddNote(task.id, task.repo_id, body);
      if (activeTaskIdRef.current === targetTaskId) {
        setNoteText("");
      }
    } catch (err) {
      if (activeTaskIdRef.current === targetTaskId) {
        setSheetError(formatError(err));
      }
    } finally {
      noteInFlightRef.current = false;
      setSaving(false);
    }
  };

  return (
    <div
      className="backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) void handleClose();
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
                onClick={() => void saveText()}
              >
                {saving ? "Saving…" : "Save"}
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={() => void handleClose()}>
              Esc
            </button>
          </div>
        </div>

        {sheetError && <div className="inline-err">{sheetError}</div>}

        <input
          className="sheet-title-input"
          value={title}
          onChange={(e) => {
            textSaveFailedRef.current = false;
            setTitle(e.target.value);
          }}
          onBlur={() => void saveText()}
          aria-label="Task title"
        />

        <div className="props-row">
          <label className="prop-pill">
            <StatusGlyph status={task.status} size={13} />
            <select
              aria-label="Status"
              value={task.status}
              onChange={(e) => void applyPropertyPatch({ status: e.target.value as TaskStatus })}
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
              aria-label="Priority"
              value={task.priority === null ? "" : String(task.priority)}
              onChange={(e) =>
                void applyPropertyPatch({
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
              aria-label="Epic"
              value={task.epic_id ?? ""}
              onChange={(e) => void applyPropertyPatch({ epic_id: e.target.value || null })}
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
          selected={localLabels}
          available={repoLabels}
          onChange={handleLabelsChange}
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
              onClick={() => void applyPropertyPatch({ active_agent: null })}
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
            onChange={(e) => {
              textSaveFailedRef.current = false;
              setBlockedReason(e.target.value);
            }}
            onBlur={() => void saveText()}
          />
        )}

        <textarea
          className="desc-area"
          placeholder="Add Markdown description, acceptance criteria, or context..."
          value={description}
          onChange={(e) => {
            textSaveFailedRef.current = false;
            setDescription(e.target.value);
          }}
          onBlur={() => void saveText()}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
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
