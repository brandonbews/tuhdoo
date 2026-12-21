import { useEffect, useId, useMemo, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  getShortcutModalSections,
  isEditableElement,
  resolveShortcut,
  type ShortcutGroup,
  type ShortcutKeyEvent,
  type ShortcutModalContext,
  type ShortcutViewKind,
} from "../../lib/shortcuts";
import { Button } from "../primitives/Button";
import { CloseIcon } from "../primitives/Icons";
import { Kbd } from "../primitives/Kbd";
import { Tooltip } from "../primitives/Tooltip";
import { useDialogFocus } from "./Picker";

export interface ShortcutsModalProps {
  open: boolean;
  context: ShortcutModalContext;
  onClose: () => void;
}

export interface ShortcutsModalKeyEvent extends ShortcutKeyEvent {
  target: EventTarget | null;
  preventDefault: () => void;
  stopPropagation: () => void;
}

export function handleShortcutsModalKeyDown(
  e: ShortcutsModalKeyEvent,
  view: ShortcutViewKind,
  onClose: () => void,
): boolean {
  const action = resolveShortcut(
    {
      key: e.key,
      metaKey: e.metaKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      repeat: e.repeat,
      isComposing: e.isComposing,
      keyCode: e.keyCode,
    },
    {
      view,
      isEditable: isEditableElement(e.target),
      modalOpen: true,
      shortcutsOpen: true,
    },
  );
  if (action?.type === "close_modal" || action?.type === "close_shortcuts") {
    e.preventDefault();
    e.stopPropagation();
    onClose();
    return true;
  }
  return false;
}

function ShortcutGroupBlock({
  group,
  highlighted = false,
}: {
  group: ShortcutGroup;
  highlighted?: boolean;
}) {
  return (
    <section
      className={`shortcuts-group${highlighted ? " shortcuts-spotlight" : ""}`}
      aria-label={group.title}
    >
      <div className="section-eyebrow">{group.title}</div>
      <div className="shortcuts-rows">
        {group.rows.map((row) => (
          <div key={`${row.label}:${row.keys}`} className="sc-row">
            <span>{row.label}</span>
            <Kbd>{row.keys}</Kbd>
          </div>
        ))}
      </div>
      {group.note && <p className="shortcuts-note">{group.note}</p>}
    </section>
  );
}

export function ShortcutsModalContent({
  context,
  titleId,
  dialogRef,
  closeBtnRef,
  onClose,
}: {
  context: ShortcutModalContext;
  titleId: string;
  dialogRef?: RefObject<HTMLDivElement | null>;
  closeBtnRef?: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const { view, activeLayout, inboxLayout, splitPaneOpen, hasRepos, isWelcome } = context;
  const sections = useMemo(
    () =>
      getShortcutModalSections({
        view,
        activeLayout,
        inboxLayout,
        splitPaneOpen,
        hasRepos,
        isWelcome,
      }),
    [view, activeLayout, inboxLayout, splitPaneOpen, hasRepos, isWelcome],
  );

  return (
    <div
      ref={dialogRef}
      className="modal-card shortcuts-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
    >
      <div className="modal-head">
        <h2 id={titleId} className="modal-title">
          Keyboard shortcuts
        </h2>
        <Tooltip label="Close" shortcut="Esc" placement="bottom">
          <Button ref={closeBtnRef} variant="icon" aria-label="Close" onClick={onClose}>
            <CloseIcon size={14} />
          </Button>
        </Tooltip>
      </div>

      <div className="shortcuts-body" role="region" aria-label="Shortcut reference" tabIndex={0}>
        <div className="shortcuts-primary">
          <ShortcutGroupBlock group={sections.inThisView} highlighted />
          <ShortcutGroupBlock group={sections.anywhere} />
        </div>

        <div className="shortcuts-secondary">
          <div className="shortcuts-secondary-title">Other views &amp; pickers</div>
          <div className="shortcuts-grid">
            {sections.otherViews.map((group) => (
              <ShortcutGroupBlock key={group.id} group={group} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function ShortcutsModal({ open, context, onClose }: ShortcutsModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  useDialogFocus({
    open,
    containerRef: dialogRef,
    initialFocusRef: closeBtnRef,
  });

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      handleShortcutsModalKeyDown(e, context.view, onClose);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, context.view, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="overlay-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <ShortcutsModalContent
        context={context}
        titleId={titleId}
        dialogRef={dialogRef}
        closeBtnRef={closeBtnRef}
        onClose={onClose}
      />
    </div>,
    document.body,
  );
}
