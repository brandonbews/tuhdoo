import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import type { RepoView } from "../../types";
import { Button } from "../primitives/Button";
import { AlertIcon, CloseIcon } from "../primitives/Icons";
import { Input } from "../primitives/Input";
import { Tooltip } from "../primitives/Tooltip";
import { useDialogFocus } from "./Picker";

export interface AttachRepoModalProps {
  open: boolean;
  onAttachRepo: (pathOrUrl: string) => Promise<RepoView>;
  onSetLedgerRemote: (repoId: string, ledgerRemote: string) => Promise<RepoView>;
  onComplete: (repo: RepoView) => void;
  onClose: () => void;
}

function detectRepoSourceKind(raw: string): "Remote URL" | "Local path" | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes("://") || /^[^/\s]+@[^/\s:]+:/.test(trimmed)) {
    return "Remote URL";
  }
  return "Local path";
}

export function AttachRepoModal({
  open,
  onAttachRepo,
  onSetLedgerRemote,
  onComplete,
  onClose,
}: AttachRepoModalProps) {
  const [source, setSource] = useState("");
  const [ledgerRemote, setLedgerRemote] = useState("");
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [attachedRepo, setAttachedRepo] = useState<RepoView | null>(null);
  const [ledgerError, setLedgerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const formRef = useRef<HTMLFormElement>(null);
  const sourceInputRef = useRef<HTMLInputElement>(null);
  const ledgerInputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const prevOpenRef = useRef(false);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open || wasOpen) return;
    setSource("");
    setLedgerRemote("");
    setSourceError(null);
    setAttachedRepo(null);
    setLedgerError(null);
    setSubmitting(false);
  }, [open]);

  useDialogFocus({
    open,
    containerRef: formRef,
    initialFocusRef: sourceInputRef,
  });

  const submitFormRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape" && !submitting) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !submitting) {
        e.preventDefault();
        e.stopPropagation();
        void submitFormRef.current();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, submitting, onClose]);

  const runSubmit = async () => {
    if (submitting) return;

    const trimmedSource = source.trim();
    const trimmedLedger = ledgerRemote.trim();

    if (attachedRepo) {
      if (!trimmedLedger) {
        onComplete(attachedRepo);
        onClose();
        return;
      }
      setSubmitting(true);
      setLedgerError(null);
      try {
        const updated = await onSetLedgerRemote(attachedRepo.id, trimmedLedger);
        onComplete(updated);
        onClose();
      } catch (err) {
        setLedgerError(err instanceof Error ? err.message : String(err));
        window.requestAnimationFrame(() => ledgerInputRef.current?.focus());
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!trimmedSource) {
      setSourceError("Enter a local repository path or remote URL.");
      sourceInputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setSourceError(null);
    setLedgerError(null);
    let repo: RepoView;
    try {
      repo = await onAttachRepo(trimmedSource);
    } catch (err) {
      setSourceError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
      window.requestAnimationFrame(() => sourceInputRef.current?.focus());
      return;
    }

    if (!trimmedLedger) {
      setSubmitting(false);
      onComplete(repo);
      onClose();
      return;
    }

    try {
      const updated = await onSetLedgerRemote(repo.id, trimmedLedger);
      setSubmitting(false);
      onComplete(updated);
      onClose();
    } catch (err) {
      // Repo stays attached; inform the user and keep the modal open to retry or close.
      setAttachedRepo(repo);
      setLedgerError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
      window.requestAnimationFrame(() => ledgerInputRef.current?.focus());
    }
  };

  submitFormRef.current = runSubmit;

  if (!open || typeof document === "undefined") return null;

  const sourceKind = detectRepoSourceKind(source);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runSubmit();
  };

  return createPortal(
    <div
      className="overlay-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <form
        ref={formRef}
        className="modal-card attach-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        noValidate
        onSubmit={(e) => void handleSubmit(e)}
      >
        <div className="modal-head">
          <div>
            <h2 id={titleId} className="modal-title">
              Attach repository
            </h2>
            <div className="modal-subtitle">
              Register a local Git working tree or remote URL with the daemon.
            </div>
          </div>
          <Tooltip label="Close" shortcut="Esc" placement="bottom">
            <Button variant="icon" aria-label="Close" disabled={submitting} onClick={onClose}>
              <CloseIcon size={14} />
            </Button>
          </Tooltip>
        </div>

        <div className="modal-body">
          {attachedRepo && ledgerError && (
            <div className="partial-warn-box" role="alert">
              <div className="partial-warn-title">
                <AlertIcon size={14} />
                <strong>Repository attached, but ledger remote setup failed</strong>
              </div>
              <div className="partial-warn-text">
                <span className="mono">{attachedRepo.name}</span> is now attached and usable locally,
                but configuring its ledger remote returned:
              </div>
              <div className="error-code">{ledgerError}</div>
            </div>
          )}

          <Input
            ref={sourceInputRef}
            label="Repository"
            placeholder="~/code/my-repo or git@github.com:org/repo.git"
            mono
            spellCheck={false}
            autoComplete="off"
            value={source}
            disabled={submitting || attachedRepo !== null}
            affix={sourceKind}
            error={sourceError}
            help="A path on the daemon's machine, or a remote URL to mirror."
            onChange={(e) => {
              setSource(e.target.value);
              if (sourceError) setSourceError(null);
            }}
          />

          <Input
            ref={ledgerInputRef}
            label="Ledger remote"
            optionalTag="(optional)"
            placeholder="git@github.com:org/private-ledger.git"
            mono
            spellCheck={false}
            autoComplete="off"
            value={ledgerRemote}
            disabled={submitting}
            className={ledgerError ? "is-error" : undefined}
            aria-invalid={ledgerError ? true : undefined}
            help={
              <>
                Leave blank to keep tasks in the repo&apos;s own hidden ref,{" "}
                <span className="mono">refs/tuhdoo/data</span>.
              </>
            }
            onChange={(e) => {
              setLedgerRemote(e.target.value);
            }}
          />
        </div>

        <div className="modal-foot">
          {attachedRepo ? (
            <>
              <Button
                variant="secondary"
                disabled={submitting}
                onClick={() => {
                  onComplete(attachedRepo);
                  onClose();
                }}
              >
                Done
              </Button>
              <Button variant="primary" type="submit" loading={submitting}>
                {submitting ? "Retrying…" : "Retry ledger remote"}
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" disabled={submitting} onClick={onClose}>
                Cancel
              </Button>
              <Button
                variant="primary"
                type="submit"
                loading={submitting}
              >
                {submitting ? "Attaching…" : "Attach"}
              </Button>
            </>
          )}
        </div>
      </form>
    </div>,
    document.body,
  );
}
