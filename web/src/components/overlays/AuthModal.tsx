import { useEffect, useRef, useState, type FormEvent } from "react";
import brandMarkUrl from "../../assets/icon.svg";

interface AuthModalProps {
  open: boolean;
  reason: string | null;
  onSubmit: (token: string) => Promise<void>;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function AuthModal({ open, reason, onSubmit }: AuthModalProps) {
  const [token, setToken] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const prevOpenRef = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open || wasOpen) return;
    setToken("");
    setError(null);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !formRef.current) return;
      const focusables = Array.from(
        formRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!formRef.current.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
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
    <div className="overlay-backdrop">
      <form
        ref={formRef}
        className="modal-card auth-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Connect to tuhdoo daemon"
        onSubmit={handleSubmit}
      >
        <div className="auth-modal-head">
          <div className="auth-brand-row">
            <div className="auth-brand-badge">
              <img src={brandMarkUrl} alt="" width="22" height="22" />
            </div>
            <div>
              <h2 className="display auth-title">Connect to tuhdoo daemon</h2>
              <div className="auth-subtitle">
                {reason ?? "This daemon requires a bearer token to access tasks and live updates."}
              </div>
            </div>
          </div>
        </div>

        <div className="auth-body">
          {error && (
            <div className="auth-error" role="alert">
              {error}
            </div>
          )}
          <div>
            <label className="auth-field-label" htmlFor="auth-token-input">
              Bearer token
            </label>
            <input
              ref={inputRef}
              id="auth-token-input"
              type="password"
              className="auth-token-input"
              placeholder="Paste the token"
              autoComplete="current-password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              required
            />
          </div>
          <div className="auth-helper">
            Configured via <code>--token</code>, <code>TUHDOO_AUTH_TOKEN</code>, or{" "}
            <code>auth_token</code> in <code>config.toml</code>.
          </div>
        </div>

        <div className="auth-foot">
          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting || !token.trim()}
          >
            {submitting ? "Signing in…" : "Sign in"}
          </button>
        </div>
      </form>
    </div>
  );
}
