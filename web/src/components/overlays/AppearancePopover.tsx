import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  DENSITIES,
  FONTS,
  PACKS,
  type AppearanceMode,
  type AppearanceState,
  type PersistedAppearance,
} from "../../lib/appearance";
import { CheckIcon } from "../shell/icons";

interface AppearancePopoverProps {
  anchor: HTMLElement | null;
  appearance: AppearanceState;
  onUpdate: (patch: Partial<PersistedAppearance>) => void;
  onClose: () => void;
}

const MODES: readonly { id: AppearanceMode; label: string }[] = [
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
  { id: "system", label: "System" },
];

export function AppearancePopover({
  anchor,
  appearance,
  onUpdate,
  onClose,
}: AppearancePopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 12, left: 12 });

  useLayoutEffect(() => {
    if (!anchor || !popoverRef.current) return;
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
        : Math.max(margin, Math.min(window.innerHeight - popRect.height - margin, anchorRect.bottom + 6));
    setPos({ top, left });
  }, [anchor]);

  useEffect(() => {
    if (!anchor) return;
    popoverRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [anchor, onClose]);

  if (!anchor) return null;

  return (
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
        aria-label="Appearance"
        style={{ top: pos.top, left: pos.left }}
      >
        <div className="popover-section">
          <div className="popover-head">
            <span className="section-eyebrow">Appearance</span>
          </div>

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
            <div className="segmented appearance-segmented" role="group" aria-label="Repo theme">
              <button
                type="button"
                className={appearance.repoTint === "identity" ? "active" : undefined}
                aria-pressed={appearance.repoTint === "identity"}
                onClick={() => onUpdate({ repoTint: "identity" })}
              >
                Identity
              </button>
              <button
                type="button"
                className={appearance.repoTint === "adaptive" ? "active" : undefined}
                aria-pressed={appearance.repoTint === "adaptive"}
                onClick={() => onUpdate({ repoTint: "adaptive" })}
              >
                Match repo
              </button>
            </div>
            <span className="appearance-hint">
              {appearance.repoTint === "adaptive"
                ? "Tint surfaces & accent to match repo"
                : "Identity bar only"}
            </span>
          </div>

          <div className="appearance-group">
            <span className="appearance-label">Theme</span>
            <div className="segmented appearance-segmented" role="group" aria-label="Theme">
              {MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={appearance.mode === m.id ? "active" : undefined}
                  aria-pressed={appearance.mode === m.id}
                  onClick={() => onUpdate({ mode: m.id })}
                >
                  {m.label}
                </button>
              ))}
            </div>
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
            <div className="segmented appearance-segmented" role="group" aria-label="Density">
              {DENSITIES.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className={appearance.density === d.id ? "active" : undefined}
                  aria-pressed={appearance.density === d.id}
                  onClick={() => onUpdate({ density: d.id })}
                >
                  {d.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
