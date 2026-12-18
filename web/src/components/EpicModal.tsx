import { useEffect, useRef, useState } from "react";
import { PriorityGlyph } from "../icons";
import type { EpicStatus, Priority, RepoView } from "../types";
import { EPIC_COLORS, PRIORITIES, PRIORITY_LABELS } from "../types";

interface EpicModalProps {
  open: boolean;
  repos: RepoView[];
  defaultRepo: string;
  onClose: () => void;
  onCreate: (input: {
    repo: string;
    title: string;
    description: string;
    status: EpicStatus;
    priority: Priority | null;
    color: string;
  }) => Promise<void>;
}

export function EpicModal({ open, repos, defaultRepo, onClose, onCreate }: EpicModalProps) {
  const [repo, setRepo] = useState(defaultRepo);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<EpicStatus>("active");
  const [priority, setPriority] = useState<string>("");
  const [color, setColor] = useState(EPIC_COLORS[0]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const prevOpenRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open || wasOpen) return;

    setRepo(defaultRepo && defaultRepo !== "all" ? defaultRepo : repos[0]?.id ?? "");
    setTitle("");
    setDescription("");
    setStatus("active");
    setPriority("");
    setColor(EPIC_COLORS[0]);
    setError(null);
    const timer = setTimeout(() => inputRef.current?.focus(), 10);
    return () => clearTimeout(timer);
  }, [open, defaultRepo, repos]);

  if (!open) return null;

  const parsedPriority: Priority | null =
    priority === "" ? null : (Number(priority) as Priority);

  const submit = async (e: React.FormEvent) => {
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
        priority: parsedPriority,
        color,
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
      <form className="modal" onSubmit={submit}>
        <div className="modal-title">New Epic</div>
        {error && <div className="inline-err">{error}</div>}
        <input
          ref={inputRef}
          className="sheet-title-input"
          placeholder="Epic name (e.g. Rust Daemon)"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
        />
        <textarea
          className="desc-area"
          style={{ minHeight: 72 }}
          placeholder="Goal or scope summary..."
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void submit(e);
            }
          }}
        />
        <div className="modal-foot">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
            {repos.length > 1 && (
              <label className="prop-pill">
                <select
                  aria-label="Repository"
                  value={repo}
                  onChange={(e) => setRepo(e.target.value)}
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
                onChange={(e) => setStatus(e.target.value as EpicStatus)}
              >
                <option value="planned">Planned</option>
                <option value="active">Active</option>
                <option value="paused">Paused</option>
              </select>
            </label>
            <label className="prop-pill">
              <PriorityGlyph priority={parsedPriority} />
              <select
                aria-label="Priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              >
                <option value="">No priority</option>
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {PRIORITY_LABELS[p]}
                  </option>
                ))}
              </select>
            </label>
            <div className="swatch-row">
              {EPIC_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`swatch ${color === c ? "selected" : ""}`}
                  style={{ background: c }}
                  onClick={() => setColor(c)}
                  aria-label={`Color ${c}`}
                />
              ))}
            </div>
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
              {submitting ? "Creating…" : "Create Epic"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
