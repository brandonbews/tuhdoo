import { useEffect, useRef, useState } from "react";

interface AuthModalProps {
  open: boolean;
  reason: string | null;
  onSubmit: (token: string) => Promise<void>;
}

export function AuthModal({ open, reason, onSubmit }: AuthModalProps) {
  const [token, setToken] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const prevOpenRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open || wasOpen) return;
    setToken("");
    setError(null);
    const timer = setTimeout(() => inputRef.current?.focus(), 10);
    return () => clearTimeout(timer);
  }, [open]);

  if (!open) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = token.trim();
    if (!trimmed || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(trimmed);
      setToken("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop auth-backdrop">
      <form className="modal" onSubmit={submit}>
        <div className="modal-title">Sign in to tuhdoo</div>
        <p className="modal-hint">
          {reason ?? "This daemon requires a bearer token to access tasks and live updates."}
        </p>
        {error && <div className="inline-err">{error}</div>}
        <input
          ref={inputRef}
          className="field-input"
          type="password"
          autoComplete="current-password"
          placeholder="Bearer token"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          required
        />
        <div className="modal-foot">
          <span className="modal-foot-note">Stored only for this browser session</span>
          <button type="submit" className="btn btn-primary" disabled={submitting || !token.trim()}>
            {submitting ? "Signing in…" : "Sign in"}
          </button>
        </div>
      </form>
    </div>
  );
}
