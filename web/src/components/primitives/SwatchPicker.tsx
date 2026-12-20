import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";
import { createPortal } from "react-dom";
import { useDialogFocus, useIsPhone } from "../overlays/Picker";
import { CloseIcon } from "./Icons";

export interface SwatchOption {
  name: string;
  hex: string;
}

export const DEFAULT_SWATCHES: readonly SwatchOption[] = [
  { name: "Emerald", hex: "#10b981" },
  { name: "Blue", hex: "#3b82f6" },
  { name: "Violet", hex: "#a855f7" },
  { name: "Pink", hex: "#ec4899" },
  { name: "Rose", hex: "#f43f5e" },
  { name: "Amber", hex: "#f59e0b" },
  { name: "Cyan", hex: "#06b6d4" },
  { name: "Indigo", hex: "#6366f1" },
];

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

export function isValidHexColor(raw: string): boolean {
  return HEX_RE.test(raw.trim());
}

export function normalizeHexColor(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withHash = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  if (!HEX_RE.test(withHash)) return null;
  return withHash.toLowerCase();
}

export interface SwatchPickerProps {
  value: string | null;
  onChange: (hex: string | null) => void;
  swatches?: readonly SwatchOption[];
  allowClear?: boolean;
  ariaLabel?: string;
  disabled?: boolean;
  showLabel?: boolean;
  aboveModal?: boolean;
  resetKey?: number;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}

export function SwatchPicker({
  value,
  onChange,
  swatches = DEFAULT_SWATCHES,
  allowClear = true,
  ariaLabel = "Pick color",
  disabled = false,
  showLabel = false,
  aboveModal = false,
  resetKey,
  onOpenChange,
  className = "",
}: SwatchPickerProps) {
  const isPhone = useIsPhone();
  const [open, setOpenState] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  const setOpen = (next: boolean) => {
    const prev = openRef.current;
    openRef.current = next;
    setOpenState(next);
    if (prev !== next) {
      onOpenChangeRef.current?.(next);
    }
  };
  const [hexDraft, setHexDraft] = useState(value ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 12, left: 12 });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const hexInputRef = useRef<HTMLInputElement>(null);
  const prevResetKeyRef = useRef(resetKey);
  const titleId = useId();
  const inputId = useId();
  const errId = useId();

  useEffect(() => {
    if (prevResetKeyRef.current !== resetKey) {
      prevResetKeyRef.current = resetKey;
      setOpenState(false);
      onOpenChangeRef.current?.(false);
    }
  }, [resetKey]);

  useEffect(() => {
    if (open) {
      setHexDraft(value ?? "");
      setError(null);
    }
  }, [open, value]);

  useLayoutEffect(() => {
    if (!open || isPhone || !triggerRef.current || !popoverRef.current) return;
    const anchorRect = triggerRef.current.getBoundingClientRect();
    const popRect = popoverRef.current.getBoundingClientRect();
    const margin = 8;
    const left = Math.min(
      window.innerWidth - popRect.width - margin,
      Math.max(margin, anchorRect.left),
    );
    const fitsBelow = anchorRect.bottom + 6 + popRect.height + margin <= window.innerHeight;
    const top = fitsBelow
      ? anchorRect.bottom + 6
      : Math.max(margin, anchorRect.top - popRect.height - 6);
    setPos({ top, left });
  }, [open, isPhone]);

  useDialogFocus({
    open,
    containerRef: popoverRef,
    initialFocusRef: isPhone ? undefined : hexInputRef,
    skipAutoFocus: isPhone,
    restoreFocusTo: triggerRef.current,
  });

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open]);

  const matchedSwatch = value
    ? swatches.find((s) => s.hex.toLowerCase() === value.toLowerCase())
    : null;
  const triggerText = matchedSwatch ? matchedSwatch.name : value ? value : "None";
  const previewHex = normalizeHexColor(hexDraft);

  const handleHexSubmit = (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const trimmed = hexDraft.trim();
    if (!trimmed) {
      if (allowClear) {
        onChange(null);
        setOpen(false);
        return;
      }
      setError("Enter a hex color like #10b981");
      return;
    }
    const normalized = normalizeHexColor(trimmed);
    if (!normalized) {
      setError("Use #RGB or #RRGGBB hex");
      return;
    }
    onChange(normalized);
    setOpen(false);
  };

  return (
    <span className={["swatch-picker-wrap", className].filter(Boolean).join(" ")}>
      <button
        ref={triggerRef}
        type="button"
        className={showLabel ? "prop-pill" : "swatch-trigger"}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        <span
          className={`sw-dot${value ? "" : " is-none"}`}
          style={value ? ({ "--sw": value } as CSSProperties) : undefined}
          aria-hidden="true"
        />
        {showLabel && <span>{triggerText}</span>}
      </button>

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className={`${isPhone ? "sheet-backdrop" : "popover-layer"}${aboveModal ? " is-above-modal" : ""}`}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setOpen(false);
            }}
          >
            <div
              ref={popoverRef}
              className={isPhone ? "bottom-sheet swatch-sheet" : "popover swatch-pop"}
              role="dialog"
              aria-modal="true"
              aria-labelledby={isPhone ? titleId : undefined}
              aria-label={isPhone ? undefined : ariaLabel}
              tabIndex={-1}
              style={isPhone ? undefined : { top: pos.top, left: pos.left }}
            >
              {isPhone && (
                <>
                  <div className="sheet-grab" aria-hidden="true" />
                  <div className="sheet-head">
                    <span id={titleId} className="sheet-title">
                      {ariaLabel}
                    </span>
                    <button
                      type="button"
                      className="btn btn-icon"
                      aria-label="Close"
                      onClick={() => setOpen(false)}
                    >
                      <CloseIcon size={15} />
                    </button>
                  </div>
                </>
              )}
              <div className="swatch-grid" role="radiogroup" aria-label="Preset colors">
                {swatches.map((s) => {
                  const checked = value?.toLowerCase() === s.hex.toLowerCase();
                  return (
                    <button
                      key={s.hex}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      aria-label={`${s.name} (${s.hex})`}
                      className="swatch"
                      style={{ "--sw": s.hex } as CSSProperties}
                      onClick={() => {
                        onChange(s.hex);
                        setOpen(false);
                      }}
                    />
                  );
                })}
                {allowClear && (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={value === null}
                    aria-label="None (clear color)"
                    className="swatch sw-dot is-none"
                    onClick={() => {
                      onChange(null);
                      setOpen(false);
                    }}
                  />
                )}
              </div>

              <form onSubmit={handleHexSubmit} noValidate>
                <div className="swatch-hex-row">
                  <span
                    className={`swatch-preview${previewHex ? "" : " is-none"}`}
                    style={previewHex ? ({ "--sw": previewHex } as CSSProperties) : undefined}
                    aria-hidden="true"
                  />
                  <label className="swatch-hex-label" htmlFor={inputId}>
                    Hex
                  </label>
                  <input
                    ref={hexInputRef}
                    id={inputId}
                    type="text"
                    className="swatch-hex"
                    placeholder="#10b981"
                    value={hexDraft}
                    spellCheck={false}
                    autoComplete="off"
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? errId : undefined}
                    onChange={(e) => {
                      setHexDraft(e.target.value);
                      if (error) setError(null);
                    }}
                  />
                  <button type="submit" className="btn btn-sm btn-secondary">
                    Apply
                  </button>
                  {allowClear && value !== null && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={() => {
                        onChange(null);
                        setOpen(false);
                      }}
                    >
                      None
                    </button>
                  )}
                </div>
                {error && (
                  <div id={errId} className="swatch-err" role="alert">
                    {error}
                  </div>
                )}
              </form>
            </div>
          </div>,
          document.body,
        )}
    </span>
  );
}
