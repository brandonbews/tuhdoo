import { useEffect, useState } from "react";
import type { EpicStatus, RepoView } from "../types";
import { EPIC_COLORS } from "../types";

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
    color: string;
  }) => Promise<void>;
}

export function EpicModal({ open, repos, defaultRepo, onClose, onCreate }: EpicModalProps) {
  const [repo, setRepo] = useState(defaultRepo);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<EpicStatus>("active");
  const [color, setColor] = useState(EPIC_COLORS[0]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setRepo(defaultRepo && defaultRepo !== "all" ? defaultRepo : repos[0]?.id ?? "");
    setTitle("");
    setDescription("");
    setStatus("active");
  }, [open, defaultRepo, repos]);

  if (!open) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !repo) return;
    setSubmitting(true);
    try {
      await onCreate({
        repo,
        title: title.trim(),
        description: description.trim(),
        status,
        color,
      });
      onClose();
    } finally {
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
        <input
          className="sheet-title-input"
          placeholder="Epic name (e.g. Rust Daemon)"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          autoFocus
          required
        />
        <textarea
          className="desc-area"
          style={{ minHeight: 72 }}
          placeholder="Goal or scope summary..."
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <div className="modal-foot">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <label className="prop-pill">
              <select value={status} onChange={(e) => setStatus(e.target.value as EpicStatus)}>
                <option value="planned">Planned</option>
                <option value="active">Active</option>
                <option value="paused">Paused</option>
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
            <button type="submit" className="btn btn-primary" disabled={submitting || !title.trim()}>
              {submitting ? "Creating…" : "Create Epic"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
