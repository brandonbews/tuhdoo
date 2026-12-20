import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  DENSITIES,
  FONTS,
  PACKS,
  type AppearanceMode,
  type AppearanceState,
  type PersistedAppearance,
} from "../../lib/appearance";
import { CheckIcon, CloseIcon } from "../primitives/Icons";
import { SegmentedControl } from "../primitives/SegmentedControl";
import { useDialogFocus, useIsPhone } from "./Picker";

interface AppearancePopoverProps {
  anchor: HTMLElement | null;
  appearance: AppearanceState;
  onUpdate: (patch: Partial<PersistedAppearance>) => void;
  onClose: () => void;
}

const MODES: readonly { value: AppearanceMode; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

const REPO_TINT_OPTIONS = [
  { value: "identity", label: "Identity" },
  { value: "adaptive", label: "Match repo" },
] as const;

export function AppearancePopover({
  anchor,
  appearance,
  onUpdate,
  onClose,
}: AppearancePopoverProps) {
  const isPhone = useIsPhone();
  const popoverRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 12, left: 12 });

  useLayoutEffect(() => {
    if (!anchor || isPhone || !popoverRef.current) return;
    const anchorRect = anchor.getBoundingClientRect();
    const popRect = popoverRef.current.getBoundingClientRect();
    const margin = 8;
    const left = Math.min(
      window.innerWidth - popRect.width - margin,
      Math.max(margin, anchorRect.left),
    );
    const spaceAbove = anchorRect.top - margin;
    const top =
      spaceAbove >= popRect.height + 6
        ? anchorRect.top - popRect.height - 6
        : Math.max(
            margin,
            Math.min(window.innerHeight - popRect.height - margin, anchorRect.bottom + 6),
          );
    setPos({ top, left });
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
          <span className="section-eyebrow">Appearance</span>
        </div>
      )}

      <div className="appearance-group">
        <span className="appearance-label">Color pack</span>
        <div className="appearance-grid-2">
          {PACKS.map((pk) => {
            const palette = pk[appearance.resolved];
            const active = appearance.pack === pk.id;
            return (
              <button
                key={pk.id}
                type="button"
                className={`popover-item pack-option${active ? " selected" : ""}`}
                aria-pressed={active}
                onClick={() => onUpdate({ pack: pk.id })}
              >
                <span className="pack-swatch" aria-hidden="true">
                  <span className="pack-swatch-half" style={{ background: palette.bg }} />
                  <span className="pack-swatch-half" style={{ background: palette.accent }} />
                </span>
                <span className="pack-option-name">{pk.name}</span>
                {active && (
                  <span className="popover-check">
                    <CheckIcon size={11} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="appearance-group">
        <span className="appearance-label">Repo theme</span>
        <SegmentedControl
          ariaLabel="Repo theme"
          fill
          value={appearance.repoTint}
          options={REPO_TINT_OPTIONS}
          onChange={(repoTint) => onUpdate({ repoTint })}
        />
        <span className="appearance-hint">
          {appearance.repoTint === "adaptive"
            ? "Tint surfaces & accent to match repo"
            : "Identity bar only"}
        </span>
      </div>

      <div className="appearance-group">
        <span className="appearance-label">Theme</span>
        <SegmentedControl
          ariaLabel="Theme"
          fill
          value={appearance.mode}
          options={MODES}
          onChange={(mode) => onUpdate({ mode })}
        />
      </div>

      <div className="appearance-group">
        <span className="appearance-label">Font profile</span>
        <div className="appearance-grid-2">
          {FONTS.map((f) => {
            const active = appearance.font === f.id;
            return (
              <button
                key={f.id}
                type="button"
                className={`btn btn-sm font-option ${active ? "btn-primary" : "btn-secondary"}`}
                aria-pressed={active}
                onClick={() => onUpdate({ font: f.id })}
              >
                {f.name}
              </button>
            );
          })}
        </div>
      </div>

      <div className="appearance-group">
        <span className="appearance-label">Density</span>
        <SegmentedControl
          ariaLabel="Density"
          fill
          value={appearance.density}
          options={DENSITIES.map((d) => ({ value: d.id, label: d.name }))}
          onChange={(density) => onUpdate({ density })}
        />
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
              Appearance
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
        className="popover appearance-popover"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Appearance"
        style={{ top: pos.top, left: pos.left }}
      >
        {content}
      </div>
    </div>,
    document.body,
  );
}
