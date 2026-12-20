import { useEffect, useRef, useState } from "react";
import type { ToastItem } from "../../lib/store";
import { AlertIcon, CheckIcon, CloseIcon } from "./Icons";

export const TOAST_AUTO_DISMISS_MS = 5000;

interface ToastRowProps {
  toast: ToastItem;
  onDismiss: (id: number) => void;
}

function ToastRow({ toast, onDismiss }: ToastRowProps) {
  const isError = toast.tone === "error";
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const remainingRef = useRef(TOAST_AUTO_DISMISS_MS);
  const startedAtRef = useRef<number | null>(null);

  useEffect(() => {
    if (isError || paused) return;
    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => {
      onDismiss(toast.id);
    }, Math.max(0, remainingRef.current));

    return () => {
      window.clearTimeout(timer);
      if (startedAtRef.current !== null) {
        const elapsed = Date.now() - startedAtRef.current;
        remainingRef.current = Math.max(0, remainingRef.current - elapsed);
        startedAtRef.current = null;
      }
    };
  }, [isError, paused, toast.id, onDismiss]);

  return (
    <div
      className={`toast-spec${isError ? " is-error" : ""}`}
      role={isError ? "alert" : "status"}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setFocused(false);
        }
      }}
    >
      <span className={isError ? "toast-icon is-error" : "toast-icon"} aria-hidden="true">
        {isError ? <AlertIcon size={14} /> : <CheckIcon size={13} />}
      </span>
      <span className="toast-text">
        <span>{toast.message}</span>
        {toast.subtext && <span className="toast-sub">{toast.subtext}</span>}
      </span>
      <span className="toast-actions">
        {toast.undo && (
          <button type="button" className="toast-action" onClick={toast.undo}>
            Undo
          </button>
        )}
        {toast.retry && (
          <button type="button" className="toast-action err" onClick={toast.retry}>
            Retry
          </button>
        )}
        {isError && (
          <button
            type="button"
            className="btn btn-icon toast-dismiss"
            aria-label="Dismiss"
            onClick={() => onDismiss(toast.id)}
          >
            <CloseIcon size={12} />
          </button>
        )}
      </span>
    </div>
  );
}

export interface ToastStackProps {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
}

export function ToastStack({ toasts, onDismiss }: ToastStackProps) {
  if (toasts.length === 0) return null;

  return (
    <div className="toast-stack" aria-live="polite" aria-atomic="false">
      {toasts.map((toast) => (
        <ToastRow key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>
  );
}
