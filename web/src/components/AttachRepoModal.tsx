import { useEffect, useRef, useState } from "react";

interface AttachRepoModalProps {
  open: boolean;
  onClose: () => void;
  onAttach: (path: string, ledgerRemote: string | null) => Promise<void>;
}

export function AttachRepoModal({ open, onClose, onAttach }: AttachRepoModalProps) {
  const [path, setPath] = useState("");
  const [ledger, setLedger] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const prevOpenRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open || wasOpen) return;
    setPath("");
    setLedger("");
    setError(null);
    const timer = setTimeout(() => inputRef.current?.focus(), 10);
    return () => clearTimeout(timer);
  }, [open]);

  if (!open) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || !path.trim()) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await onAttach(path.trim(), ledger.trim() || null);
      setPath("");
      setLedger("");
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
        <div className="modal-title">Attach local Git repository</div>
        {error && <div className="inline-err">{error}</div>}
        <input
          ref={inputRef}
          className="field-input"
          placeholder="/Users/you/Development/my-repo"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          required
        />
        <input
          className="field-input"
          placeholder="Optional private ledger remote URL (leave blank to use repo's hidden ref)"
          value={ledger}
          onChange={(e) => setLedger(e.target.value)}
        />
        <div className="modal-foot">
          <span style={{ fontSize: 11.5, color: "var(--muted-fg)" }}>
            Stores tasks in hidden refs/tuhdoo/data
          </span>
          <div style={{ display: "flex", gap: 6 }}>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting || !path.trim()}>
              {submitting ? "Attaching…" : "Attach"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
