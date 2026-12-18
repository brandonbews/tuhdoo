import { useEffect, useRef, useState } from "react";
import type { EpicView, LabelView, Priority, RepoView, TaskStatus } from "../types";
import { LabelPicker } from "./LabelPicker";

interface QuickCaptureModalProps {
  open: boolean;
  repos: RepoView[];
  defaultRepo: string;
  defaultStatus: TaskStatus;
  defaultEpicId?: string;
  epics: EpicView[];
  labels: LabelView[];
  onClose: () => void;
  onCreate: (input: {
    repo: string;
    title: string;
    description: string;
    status: TaskStatus;
    priority: Priority | null;
    epic_id: string | null;
    labels: string[];
  }) => Promise<void>;
}

export function QuickCaptureModal({
  open,
  repos,
  defaultRepo,
  defaultStatus,
  defaultEpicId,
  epics,
  labels,
  onClose,
  onCreate,
}: QuickCaptureModalProps) {
  const [repo, setRepo] = useState(defaultRepo);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<TaskStatus>(defaultStatus);
  const [priority, setPriority] = useState<string>("1");
  const [epicId, setEpicId] = useState<string>(defaultEpicId ?? "");
  const [selectedLabels, setSelectedLabels] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const prevOpenRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open || wasOpen) return;

    const defaultEpic = defaultEpicId ? epics.find((e) => e.id === defaultEpicId) : undefined;
    const initialRepo =
      defaultEpic?.repo_id ??
      (defaultRepo && defaultRepo !== "all" ? defaultRepo : repos[0]?.id ?? "");

    setRepo(initialRepo);
    setStatus(defaultStatus);
    setPriority("1");
    setEpicId(defaultEpic ? defaultEpic.id : "");
    setSelectedLabels([]);
    setTitle("");
    setDescription("");
    setError(null);
    const timer = setTimeout(() => inputRef.current?.focus(), 10);
    return () => clearTimeout(timer);
  }, [open, defaultRepo, defaultStatus, defaultEpicId, repos, epics]);

  if (!open) return null;

  const repoEpics = epics.filter((e) => e.repo_id === repo);
  const repoLabels = labels.filter((l) => l.repo_id === repo);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || !title.trim() || !repo) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await onCreate({
        repo,
        title: title.trim(),
        description: description.trim(),
        status,
        priority: priority === "" ? null : (Number(priority) as Priority),
        epic_id: epicId || null,
        labels: selectedLabels,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form className="modal" onSubmit={handleSubmit}>
        <div className="modal-title">New task</div>
        {error && <div className="inline-err">{error}</div>}
        <input
          ref={inputRef}
          className="sheet-title-input"
          placeholder="What needs doing?"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
        />
        <textarea
          className="desc-area"
          style={{ minHeight: 72 }}
          placeholder="Optional description or context..."
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void handleSubmit(e);
            }
          }}
        />
        <LabelPicker
          selected={selectedLabels}
          available={repoLabels}
          onChange={setSelectedLabels}
        />
        <div className="modal-foot">
          <div className="props-row">
            {repos.length > 1 && (
              <label className="prop-pill">
                <select
                  aria-label="Repository"
                  value={repo}
                  onChange={(e) => {
                    setRepo(e.target.value);
                    setEpicId("");
                    setSelectedLabels([]);
                  }}
                >
                  {repos.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="prop-pill">
              <select
                aria-label="Status"
                value={status}
                onChange={(e) => setStatus(e.target.value as TaskStatus)}
              >
                <option value="inbox">Inbox</option>
                <option value="ready">Ready</option>
                <option value="in_progress">In Progress</option>
                <option value="on_hold">On Hold</option>
              </select>
            </label>
            <label className="prop-pill">
              <select
                aria-label="Priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              >
                <option value="">No priority</option>
                <option value="0">Urgent</option>
                <option value="1">High</option>
                <option value="2">Medium</option>
                <option value="3">Low</option>
              </select>
            </label>
            <label className="prop-pill">
              <select aria-label="Epic" value={epicId} onChange={(e) => setEpicId(e.target.value)}>
                <option value="">No Epic</option>
                {repoEpics.map((ep) => (
                  <option key={ep.id} value={ep.id}>
                    {ep.title}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={submitting || !title.trim() || !repo}
            >
              {submitting ? "Creating…" : "Create"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
