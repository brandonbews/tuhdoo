import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { Button } from "../primitives/Button";
import { CloseIcon } from "../primitives/Icons";
import { Kbd } from "../primitives/Kbd";
import { Tooltip } from "../primitives/Tooltip";
import { useDialogFocus } from "./Picker";

export interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUT_GROUPS: ReadonlyArray<{
  title: string;
  rows: ReadonlyArray<readonly [string, string]>;
}> = [
  {
    title: "Anywhere",
    rows: [
      ["Command palette", "⌘K"],
      ["New task (lands in Inbox)", "C"],
      ["Filter this view, or search", "/"],
      ["Go to Now / Inbox / Active", "G N / G I / G A"],
      ["Go to Epics / On hold / Done", "G E / G H / G D"],
      ["Go to Settings", "G S"],
      ["Toggle sidebar", "["],
      ["Close popover, dialog, pane; clear selection", "Esc"],
      ["Show shortcuts", "?"],
    ],
  },
  {
    title: "List, board and split pane",
    rows: [
      ["Next / previous task", "J / K or ↓ / ↑"],
      ["Open in split pane", "↵ / O"],
      ["Split pane ↔ full page", "⌘↵"],
      ["Set status / priority", "S / P"],
      ["Set epic / labels", "E / L"],
      ["Select task; select a range", "X; Shift+click"],
      ["Move card one column", "← / →"],
      ["Post note from composer", "⌘↵"],
    ],
  },
  {
    title: "Now",
    rows: [["Answer the first task that needs you", "R"]],
  },
  {
    title: "Inbox stack",
    rows: [
      ["Accept to Ready", "1"],
      ["Put on hold", "2"],
      ["Urgent / High / Medium / Low", "3–6"],
      ["Set epic / labels", "E / L"],
      ["Open in split pane", "↵"],
      ["Next / previous card", "J / K"],
    ],
  },
  {
    title: "Pickers",
    rows: [
      ["Filter options", "type"],
      ["Move highlight", "↑ / ↓"],
      ["Pick by number (filter empty)", "1–7"],
      ["Confirm / cancel", "↵ / Esc"],
    ],
  },
];

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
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
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="overlay-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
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

        <div className="shortcuts-grid" tabIndex={0}>
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title} className="shortcuts-group">
              <div className="section-eyebrow">{group.title}</div>
              <div className="shortcuts-rows">
                {group.rows.map(([label, keys]) => (
                  <div key={label} className="sc-row">
                    <span>{label}</span>
                    <Kbd>{keys}</Kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
