import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "../primitives/Button";
import { useDialogFocus } from "./Picker";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  cancelLabel = "Cancel",
  danger = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const [running, setRunning] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const confirmBtnRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    if (!open) setRunning(false);
  }, [open]);

  useDialogFocus({
    open,
    containerRef: dialogRef,
    initialFocusRef: danger ? cancelBtnRef : confirmBtnRef,
  });

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !running) {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, running, onCancel]);

  if (!open || typeof document === "undefined") return null;

  const handleConfirm = async () => {
    if (running) return;
    setRunning(true);
    try {
      await onConfirm();
    } finally {
      setRunning(false);
    }
  };

  return createPortal(
    <div
      className="overlay-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !running) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        className="modal-card confirm-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
      >
        <div className="confirm-body">
          <h2 id={titleId} className="confirm-title">
            {title}
          </h2>
          <div id={descId} className="confirm-desc">
            {body}
          </div>
        </div>
        <div className="modal-foot">
          <Button
            ref={cancelBtnRef}
            variant={danger ? "secondary" : "ghost"}
            disabled={running}
            onClick={onCancel}
          >
            {cancelLabel}
          </Button>
          <Button
            ref={confirmBtnRef}
            variant={danger ? "danger" : "primary"}
            loading={running}
            onClick={() => void handleConfirm()}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
