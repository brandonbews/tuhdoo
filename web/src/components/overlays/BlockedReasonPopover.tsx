import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import type { TaskView } from "../../types";
import { Button } from "../primitives/Button";
import { AlertIcon, CloseIcon, StatusIcon } from "../primitives/Icons";
import { Kbd } from "../primitives/Kbd";
import { useDialogFocus, useIsPhone } from "./Picker";

export interface BlockedReasonPopoverProps {
  open: boolean;
  anchor: HTMLElement | null;
  tasks: readonly TaskView[];
  allTasks: readonly TaskView[];
  onConfirm: (result: { blockedReason: string; blockedBy?: string[] }) => void;
  onCancel: () => void;
}

export function BlockedReasonPopover({
  open,
  anchor,
  tasks,
  allTasks,
  onConfirm,
  onCancel,
}: BlockedReasonPopoverProps) {
  const isPhone = useIsPhone();
  const singleTask = tasks.length === 1 ? tasks[0] : null;
  const targetIds = useMemo(() => new Set(tasks.map((t) => t.id)), [tasks]);
  const sharedRepoId = useMemo(() => {
    if (tasks.length === 0) return null;
    const firstRepo = tasks[0].repo_id;
    return tasks.every((t) => t.repo_id === firstRepo) ? firstRepo : null;
  }, [tasks]);

  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [blockerIds, setBlockerIds] = useState<string[]>([]);
  const [blockerTouched, setBlockerTouched] = useState(false);
  const [blockerQuery, setBlockerQuery] = useState("");
  const [listOpen, setListOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 12, left: 12 });

  const dialogRef = useRef<HTMLFormElement>(null);
  const reasonInputRef = useRef<HTMLInputElement>(null);
  const prevOpenRef = useRef(false);
  const titleId = useId();
  const reasonId = useId();
  const errId = useId();
  const blockerId = useId();
  const listId = useId();

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open || wasOpen) return;
    // Never invent default text; only show existing reason if editing a single already-blocked task.
    setReason(singleTask?.blocked_reason ?? "");
    setReasonError(null);
    setBlockerIds(singleTask ? [...singleTask.blocked_by] : []);
    setBlockerTouched(false);
    setBlockerQuery("");
    setListOpen(false);
    setActiveIdx(0);
  }, [open, singleTask]);

  const candidateTasks = useMemo(() => {
    if (!sharedRepoId) return [];
    const selected = new Set(blockerIds);
    const q = blockerQuery.trim().toLowerCase();
    return allTasks
      .filter((t) => {
        if (t.repo_id !== sharedRepoId) return false;
        if (targetIds.has(t.id) || selected.has(t.id)) return false;
        if (!q) return true;
        return (
          t.display_id.toLowerCase().includes(q) ||
          t.title.toLowerCase().includes(q)
        );
      })
      .slice(0, 6);
  }, [allTasks, sharedRepoId, targetIds, blockerIds, blockerQuery]);

  const resolvedBlockers = useMemo(
    () =>
      blockerIds
        .map((id) => allTasks.find((t) => t.id === id))
        .filter((t): t is TaskView => Boolean(t)),
    [blockerIds, allTasks],
  );

  useEffect(() => {
    if (activeIdx >= candidateTasks.length) {
      setActiveIdx(Math.max(0, candidateTasks.length - 1));
    }
  }, [activeIdx, candidateTasks.length]);

  useLayoutEffect(() => {
    if (!open || isPhone || !dialogRef.current) return;
    const width = 340;
    const margin = 8;
    const popRect = dialogRef.current.getBoundingClientRect();
    const popH = popRect.height || 260;
    if (!anchor) {
      setPos({
        top: Math.max(margin, Math.round((window.innerHeight - popH) / 3)),
        left: Math.max(margin, Math.round((window.innerWidth - width) / 2)),
      });
      return;
    }
    const anchorRect = anchor.getBoundingClientRect();
    const left = Math.min(window.innerWidth - width - margin, Math.max(margin, anchorRect.left));
    const spaceBelow = window.innerHeight - anchorRect.bottom - margin;
    const top =
      spaceBelow >= popH + 6 || spaceBelow >= anchorRect.top
        ? Math.min(window.innerHeight - popH - margin, anchorRect.bottom + 6)
        : Math.max(margin, anchorRect.top - popH - 6);
    setPos({ top: Math.max(margin, top), left });
  }, [open, isPhone, anchor, listOpen, candidateTasks.length, blockerIds.length]);

  useDialogFocus({
    open,
    containerRef: dialogRef,
    initialFocusRef: isPhone ? undefined : reasonInputRef,
    skipAutoFocus: isPhone,
    restoreFocusTo: anchor,
  });

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (listOpen) {
          setListOpen(false);
          return;
        }
        onCancel();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, listOpen, onCancel]);

  const activeBlockerId =
    listOpen && candidateTasks[activeIdx] ? `${listId}-opt-${activeIdx}` : undefined;

  useEffect(() => {
    if (!open || !activeBlockerId) return;
    document.getElementById(activeBlockerId)?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeBlockerId]);

  if (!open || tasks.length === 0 || typeof document === "undefined") return null;

  const heading =
    tasks.length === 1 ? "Mark blocked" : `Mark ${tasks.length} tasks blocked`;

  const addBlocker = (taskId: string) => {
    setBlockerIds((prev) => (prev.includes(taskId) ? prev : [...prev, taskId]));
    setBlockerTouched(true);
    setBlockerQuery("");
    setListOpen(false);
    setActiveIdx(0);
  };

  const removeBlocker = (taskId: string) => {
    setBlockerIds((prev) => prev.filter((id) => id !== taskId));
    setBlockerTouched(true);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = reason.trim();
    if (!trimmed) {
      setReasonError(
        tasks.length === 1
          ? "Add a reason to mark this blocked"
          : "Add a reason to mark these blocked",
      );
      reasonInputRef.current?.focus();
      return;
    }
    onConfirm({
      blockedReason: trimmed,
      blockedBy: blockerTouched ? blockerIds : undefined,
    });
  };

  const handleBlockerKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "ArrowDown" && candidateTasks.length > 0) {
      e.preventDefault();
      setListOpen(true);
      setActiveIdx((i) => (i + 1) % candidateTasks.length);
      return;
    }
    if (e.key === "ArrowUp" && candidateTasks.length > 0) {
      e.preventDefault();
      setListOpen(true);
      setActiveIdx((i) => (i - 1 + candidateTasks.length) % candidateTasks.length);
      return;
    }
    if (e.key === "Enter" && listOpen && candidateTasks[activeIdx]) {
      e.preventDefault();
      addBlocker(candidateTasks[activeIdx].id);
      return;
    }
    if (e.key === "Backspace" && blockerQuery === "" && blockerIds.length > 0) {
      e.preventDefault();
      removeBlocker(blockerIds[blockerIds.length - 1]);
    }
  };

  const formInner = (
    <>
      <div className="reason-head">
        <StatusIcon status="blocked" size={14} />
        <span id={titleId} className="reason-head-title">
          {heading}
        </span>
        {singleTask && <span className="mono reason-head-id">{singleTask.display_id}</span>}
      </div>

      <div className="reason-body">
        <div className="field-card">
          <label className="field-label" htmlFor={reasonId}>
            Reason
          </label>
          <input
            ref={reasonInputRef}
            id={reasonId}
            type="text"
            className={`text-input${reasonError ? " is-error" : ""}`}
            placeholder="What is it waiting on?"
            autoComplete="off"
            aria-required="true"
            aria-invalid={reasonError ? true : undefined}
            aria-describedby={reasonError ? errId : undefined}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              if (reasonError) setReasonError(null);
            }}
          />
          {reasonError && (
            <span id={errId} className="field-error-msg" role="alert">
              <AlertIcon size={12} />
              <span>{reasonError}</span>
            </span>
          )}
        </div>

        {sharedRepoId && (
          <div
            className="field-card"
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setListOpen(false);
              }
            }}
          >
            <label className="field-label" htmlFor={blockerId}>
              Blocked by <span className="field-optional">(optional)</span>
            </label>
            <div className="chip-input">
              {resolvedBlockers.map((bt) => (
                <span key={bt.id} className="task-chip">
                  <StatusIcon status={bt.status} size={11} />
                  <span className="mono">{bt.display_id}</span>
                  <button
                    type="button"
                    className="chip-x"
                    aria-label={`Remove ${bt.display_id}`}
                    onClick={() => removeBlocker(bt.id)}
                  >
                    <CloseIcon size={10} />
                  </button>
                </span>
              ))}
              <input
                id={blockerId}
                type="text"
                role="combobox"
                aria-expanded={listOpen}
                aria-controls={listId}
                aria-autocomplete="list"
                aria-activedescendant={activeBlockerId}
                placeholder="Search tasks…"
                autoComplete="off"
                value={blockerQuery}
                onChange={(e) => {
                  const next = e.target.value;
                  setBlockerQuery(next);
                  setListOpen(next.trim().length > 0);
                  setActiveIdx(0);
                }}
                onKeyDown={handleBlockerKeyDown}
              />
            </div>

            {listOpen && candidateTasks.length > 0 && (
              <div id={listId} className="reason-results picker-list" role="listbox" aria-label="Tasks">
                {candidateTasks.map((t, idx) => (
                  <button
                    key={t.id}
                    id={`${listId}-opt-${idx}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={idx === activeIdx}
                    className={`picker-item${idx === activeIdx ? " is-active" : ""}`}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => addBlocker(t.id)}
                  >
                    <StatusIcon status={t.status} size={13} />
                    <span className="task-id">{t.display_id}</span>
                    <span className="truncate">{t.title}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="reason-foot">
        <span className="foot-hint">
          {listOpen ? (
            <>
              <Kbd>↵</Kbd> add task · <Kbd>Esc</Kbd> close list
            </>
          ) : (
            <>
              <Kbd>↵</Kbd> confirm · <Kbd>Esc</Kbd> cancel
            </>
          )}
        </span>
        <span className="foot-actions">
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" type="submit">
            Mark blocked
          </Button>
        </span>
      </div>
    </>
  );

  if (isPhone) {
    return createPortal(
      <div
        className="sheet-backdrop"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onCancel();
        }}
      >
        <form
          ref={dialogRef}
          className="bottom-sheet reason-sheet"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          noValidate
          onSubmit={handleSubmit}
        >
          <div className="sheet-grab" aria-hidden="true" />
          {formInner}
        </form>
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div
      className="popover-layer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <form
        ref={dialogRef}
        className="popover picker-pop reason-popover"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        noValidate
        style={{ top: pos.top, left: pos.left }}
        onSubmit={handleSubmit}
      >
        {formInner}
      </form>
    </div>,
    document.body,
  );
}
