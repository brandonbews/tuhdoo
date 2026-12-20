import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ActiveGroup, ActiveOrder, VisibleRowProp } from "../../lib/uiPrefs";
import { CloseIcon } from "../primitives/Icons";
import { Switch } from "../primitives/Input";
import { SegmentedControl } from "../primitives/SegmentedControl";
import { useDialogFocus, useIsPhone } from "./Picker";

export interface DisplayPopoverProps {
  anchor: HTMLElement | null;
  groupBy: ActiveGroup;
  orderBy: ActiveOrder;
  showHoldCol: boolean;
  visibleProps: Record<VisibleRowProp, boolean>;
  onChangeGroup: (group: ActiveGroup) => void;
  onChangeOrder: (order: ActiveOrder) => void;
  onToggleHoldCol: (next: boolean) => void;
  onToggleProp: (prop: VisibleRowProp) => void;
  onClose: () => void;
}

const GROUP_OPTIONS: ReadonlyArray<{ value: ActiveGroup; label: string }> = [
  { value: "status", label: "Status" },
  { value: "epic", label: "Epic" },
  { value: "priority", label: "Priority" },
  { value: "none", label: "None" },
];

const ORDER_OPTIONS: ReadonlyArray<{ value: ActiveOrder; label: string }> = [
  { value: "priority", label: "Priority" },
  { value: "updated", label: "Updated" },
  { value: "created", label: "Created" },
];

const PROP_OPTIONS: ReadonlyArray<{ key: VisibleRowProp; label: string }> = [
  { key: "priority", label: "Priority" },
  { key: "epic", label: "Epic" },
  { key: "labels", label: "Labels" },
  { key: "agent", label: "Agent" },
  { key: "age", label: "Age" },
];

export function DisplayPopover({
  anchor,
  groupBy,
  orderBy,
  showHoldCol,
  visibleProps,
  onChangeGroup,
  onChangeOrder,
  onToggleHoldCol,
  onToggleProp,
  onClose,
}: DisplayPopoverProps) {
  const isPhone = useIsPhone();
  const popoverRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 12, left: 12 });

  useLayoutEffect(() => {
    if (!anchor || isPhone || !popoverRef.current) return;
    const anchorRect = anchor.getBoundingClientRect();
    const popRect = popoverRef.current.getBoundingClientRect();
    const margin = 8;
    const width = popRect.width || 276;
    const height = popRect.height || 260;

    const preferredLeft = anchorRect.right - width;
    const left = Math.min(window.innerWidth - width - margin, Math.max(margin, preferredLeft));
    const spaceBelow = window.innerHeight - anchorRect.bottom - margin;
    const top =
      spaceBelow >= height + 6 || spaceBelow >= anchorRect.top
        ? Math.min(window.innerHeight - height - margin, anchorRect.bottom + 6)
        : Math.max(margin, anchorRect.top - height - 6);
    setPos({ top: Math.max(margin, top), left });
  }, [anchor, isPhone]);

  useDialogFocus({
    open: Boolean(anchor),
    containerRef: popoverRef,
    skipAutoFocus: isPhone,
    restoreFocusTo: anchor,
  });

  useEffect(() => {
    if (!anchor) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [anchor, onClose]);

  if (!anchor || typeof document === "undefined") return null;

  const content = (
    <div className={isPhone ? "sheet-body-section" : "popover-section"}>
      {!isPhone && (
        <div className="popover-head">
          <span className="section-eyebrow">Display options</span>
        </div>
      )}

      <div className="appearance-group">
        <span className="appearance-label">Group by (List)</span>
        <SegmentedControl
          ariaLabel="Group by"
          value={groupBy}
          options={GROUP_OPTIONS}
          onChange={onChangeGroup}
          fill
        />
      </div>

      <div className="appearance-group">
        <span className="appearance-label">Order by</span>
        <SegmentedControl
          ariaLabel="Order by"
          value={orderBy}
          options={ORDER_OPTIONS}
          onChange={onChangeOrder}
          fill
        />
      </div>

      <Switch
        label="Show On hold column on Board"
        checked={showHoldCol}
        onChange={onToggleHoldCol}
      />

      <div className="popover-sep" />

      <div className="appearance-group">
        <span className="appearance-label">Visible properties</span>
        <div className="display-prop-grid">
          {PROP_OPTIONS.map((prop) => {
            const active = visibleProps[prop.key];
            return (
              <button
                key={prop.key}
                type="button"
                className={`btn btn-sm ${active ? "btn-primary" : "btn-secondary"}`}
                aria-pressed={active}
                onClick={() => onToggleProp(prop.key)}
              >
                {prop.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );

  if (isPhone) {
    return createPortal(
      <div
        className="sheet-backdrop"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          ref={popoverRef}
          className="bottom-sheet"
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
        >
          <div className="sheet-grab" aria-hidden="true" />
          <div className="sheet-head">
            <span id={titleId} className="sheet-title">
              Display options
            </span>
            <button type="button" className="btn btn-icon" aria-label="Close" onClick={onClose}>
              <CloseIcon size={15} />
            </button>
          </div>
          <div className="sheet-scroll">{content}</div>
        </div>
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div
      className="popover-layer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={popoverRef}
        className="popover display-popover"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Display options"
        style={{ top: pos.top, left: pos.left }}
      >
        {content}
      </div>
    </div>,
    document.body,
  );
}
