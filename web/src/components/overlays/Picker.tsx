import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { CheckIcon, CloseIcon, PlusIcon, SearchIcon } from "../primitives/Icons";
import { Kbd } from "../primitives/Kbd";

export const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

export function useIsPhone(): boolean {
  const [isPhone, setIsPhone] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 640px)").matches : false,
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 640px)");
    const update = () => setIsPhone(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  return isPhone;
}

export function useIsTablet(): boolean {
  const [isTablet, setIsTablet] = useState<boolean>(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 641px) and (max-width: 1024px)").matches
      : false,
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(min-width: 641px) and (max-width: 1024px)");
    const update = () => setIsTablet(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  return isTablet;
}

export function useDialogFocus(options: {
  open: boolean;
  trapActive?: boolean;
  containerRef: RefObject<HTMLElement | null>;
  initialFocusRef?: RefObject<HTMLElement | null>;
  skipAutoFocus?: boolean;
  restoreFocusTo?: HTMLElement | null;
}): void {
  const {
    open,
    trapActive = true,
    containerRef,
    initialFocusRef,
    skipAutoFocus = false,
    restoreFocusTo,
  } = options;
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    openerRef.current =
      restoreFocusTo ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null);

    if (!skipAutoFocus) {
      const target = initialFocusRef?.current ?? containerRef.current;
      target?.focus();
    } else if (containerRef.current) {
      containerRef.current.focus();
    }

    const containerEl = containerRef.current;
    return () => {
      const returnTo = restoreFocusTo ?? openerRef.current;
      const active = document.activeElement;
      const shouldRestore =
        !active ||
        active === document.body ||
        Boolean(containerEl && containerEl.contains(active));
      if (shouldRestore && returnTo && returnTo.isConnected) {
        returnTo.focus();
      }
    };
  }, [open, containerRef, initialFocusRef, skipAutoFocus, restoreFocusTo]);

  useEffect(() => {
    if (!open || !trapActive) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !containerRef.current) return;
      const focusables = Array.from(
        containerRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (focusables.length === 0) {
        e.preventDefault();
        containerRef.current.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!containerRef.current.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, trapActive, containerRef]);
}

export interface PickerOption {
  value: string;
  label: string;
  title?: string;
  keywords?: string;
  icon?: ReactNode;
  meta?: ReactNode;
  shortcutDigit?: string;
  disabled?: boolean;
}

export interface PickerProps {
  open: boolean;
  anchor: HTMLElement | null;
  title: string;
  placeholder?: string;
  shortcutHint?: string;
  mode?: "single" | "multi";
  options: readonly PickerOption[];
  selectedValues: readonly string[];
  enableNumberShortcuts?: boolean;
  emptyText?: string;
  onSelect: (value: string) => void;
  onCreate?: (query: string) => void | Promise<void>;
  createLabel?: (query: string) => string;
  normalizeCreateValue?: (query: string) => string;
  footer?: ReactNode;
  onClose: () => void;
  width?: number;
  aboveModal?: boolean;
  restoreFocusTo?: HTMLElement | null;
}

export function Picker({
  open,
  anchor,
  title,
  placeholder = "Filter…",
  shortcutHint,
  mode = "single",
  options,
  selectedValues,
  enableNumberShortcuts = false,
  emptyText = "No matches",
  onSelect,
  onCreate,
  createLabel,
  normalizeCreateValue,
  footer,
  onClose,
  width = 256,
  aboveModal = false,
  restoreFocusTo,
}: PickerProps) {
  const isPhone = useIsPhone();
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({
    top: 12,
    left: 12,
    width,
  });

  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const titleId = useId();

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActiveIdx(0);
    }
  }, [open]);

  const selectedSet = useMemo(() => new Set(selectedValues), [selectedValues]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [...options];
    return options.filter((opt) => {
      if (opt.label.toLowerCase().includes(q)) return true;
      if (opt.value.toLowerCase().includes(q)) return true;
      if (opt.keywords?.toLowerCase().includes(q)) return true;
      return false;
    });
  }, [options, query]);

  const trimmedQuery = query.trim();
  const normalizedCreate = normalizeCreateValue ? normalizeCreateValue(trimmedQuery) : trimmedQuery;
  const canCreate =
    Boolean(onCreate) &&
    normalizedCreate.length > 0 &&
    !options.some(
      (opt) =>
        opt.value.toLowerCase() === normalizedCreate.toLowerCase() ||
        opt.label.toLowerCase() === normalizedCreate.toLowerCase(),
    );

  const totalCount = filtered.length + (canCreate ? 1 : 0);

  useEffect(() => {
    if (activeIdx >= totalCount) {
      setActiveIdx(Math.max(0, totalCount - 1));
    }
  }, [activeIdx, totalCount]);

  useLayoutEffect(() => {
    if (!open || isPhone || !dialogRef.current) return;
    const popRect = dialogRef.current.getBoundingClientRect();
    const margin = 8;
    const w = anchor ? Math.max(width, Math.round(anchor.getBoundingClientRect().width)) : width;
    if (!anchor) {
      setPos({
        top: Math.max(margin, Math.round((window.innerHeight - popRect.height) / 3)),
        left: Math.max(margin, Math.round((window.innerWidth - w) / 2)),
        width: w,
      });
      return;
    }
    const anchorRect = anchor.getBoundingClientRect();
    const left = Math.min(window.innerWidth - w - margin, Math.max(margin, anchorRect.left));
    const spaceBelow = window.innerHeight - anchorRect.bottom - margin;
    const popHeight = Math.min(popRect.height || 280, 380);
    const top =
      spaceBelow >= popHeight + 6 || spaceBelow >= anchorRect.top
        ? Math.min(window.innerHeight - popHeight - margin, anchorRect.bottom + 6)
        : Math.max(margin, anchorRect.top - popHeight - 6);
    setPos({ top: Math.max(margin, top), left, width: w });
  }, [open, isPhone, anchor, width, totalCount]);

  useDialogFocus({
    open,
    containerRef: dialogRef,
    initialFocusRef: isPhone ? undefined : inputRef,
    skipAutoFocus: isPhone,
    restoreFocusTo: restoreFocusTo === undefined ? anchor : restoreFocusTo,
  });

  useEffect(() => {
    if (!open) return;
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
  }, [open, onClose]);

  const activeOptionId =
    totalCount > 0
      ? activeIdx < filtered.length
        ? `${listId}-opt-${activeIdx}`
        : `${listId}-create`
      : undefined;

  useEffect(() => {
    if (!open || !activeOptionId) return;
    document.getElementById(activeOptionId)?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeOptionId]);

  if (!open || typeof document === "undefined") return null;

  const pickOption = (opt: PickerOption) => {
    if (opt.disabled) return;
    onSelect(opt.value);
    if (mode === "single") {
      onClose();
    }
  };

  const triggerCreate = () => {
    if (!canCreate || !onCreate) return;
    void onCreate(normalizedCreate);
    setQuery("");
    if (mode === "single") {
      onClose();
    }
  };

  const handleInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (totalCount > 0) setActiveIdx((i) => (i + 1) % totalCount);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (totalCount > 0) setActiveIdx((i) => (i - 1 + totalCount) % totalCount);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (activeIdx < filtered.length) {
        pickOption(filtered[activeIdx]);
      } else if (canCreate) {
        triggerCreate();
      }
      return;
    }
    if (
      enableNumberShortcuts &&
      query === "" &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      /^[1-7]$/.test(e.key)
    ) {
      const idx = Number(e.key) - 1;
      const target = filtered[idx];
      if (target && !target.disabled) {
        e.preventDefault();
        pickOption(target);
      }
    }
  };

  const listContent = (
    <div
      id={listId}
      className={isPhone ? "sheet-list" : "picker-list"}
      role="listbox"
      aria-label={title}
      aria-multiselectable={mode === "multi" ? true : undefined}
    >
      {filtered.map((opt, idx) => {
        const selected = selectedSet.has(opt.value);
        const active = idx === activeIdx;
        const digit =
          enableNumberShortcuts && query === "" && !isPhone
            ? opt.shortcutDigit ?? (idx < 7 ? String(idx + 1) : undefined)
            : undefined;
        return (
          <button
            key={opt.value}
            id={`${listId}-opt-${idx}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={selected}
            disabled={opt.disabled}
            title={opt.title}
            className={[
              isPhone ? "sheet-row" : "picker-item",
              active ? "is-active" : "",
              selected ? "is-selected" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            onMouseEnter={() => setActiveIdx(idx)}
            onClick={() => pickOption(opt)}
          >
            {mode === "multi" && (
              <span className={`check-box${selected ? " checked" : ""}`} aria-hidden="true">
                {selected && <CheckIcon size={9} />}
              </span>
            )}
            {opt.icon && <span className="picker-item-icon">{opt.icon}</span>}
            <span className="picker-item-label truncate">{opt.label}</span>
            {opt.meta && <span className="picker-item-meta">{opt.meta}</span>}
            {mode === "single" && selected && (
              <span className="picker-check" aria-hidden="true">
                <CheckIcon size={12} />
              </span>
            )}
            {digit && <span className="picker-key">{digit}</span>}
          </button>
        );
      })}

      {canCreate && (
        <button
          id={`${listId}-create`}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={false}
          className={[
            isPhone ? "sheet-row" : "picker-item",
            "is-create",
            activeIdx === filtered.length ? "is-active" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          onMouseEnter={() => setActiveIdx(filtered.length)}
          onClick={triggerCreate}
        >
          <PlusIcon size={12} />
          <span className="truncate">
            {createLabel ? createLabel(normalizedCreate) : `Create “${normalizedCreate}”`}
          </span>
        </button>
      )}

      {totalCount === 0 && (
        <div className="picker-empty" role="presentation">
          <SearchIcon size={16} />
          <strong>{emptyText}</strong>
          <span>Try another query or press Esc</span>
        </div>
      )}
    </div>
  );

  const searchBar = (
    <div className="picker-search">
      <SearchIcon size={12} />
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={activeOptionId}
        aria-autocomplete="list"
        aria-label={title}
        placeholder={placeholder}
        autoComplete="off"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActiveIdx(0);
        }}
        onKeyDown={handleInputKeyDown}
      />
      {shortcutHint && !isPhone && <Kbd>{shortcutHint}</Kbd>}
    </div>
  );

  if (isPhone) {
    return createPortal(
      <div
        className={`sheet-backdrop${aboveModal ? " is-above-modal" : ""}`}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          ref={dialogRef}
          className="bottom-sheet"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
        >
          <div className="sheet-grab" aria-hidden="true" />
          <div className="sheet-head">
            <span id={titleId} className="sheet-title">
              {title}
            </span>
            <button
              type="button"
              className="btn btn-icon"
              aria-label="Close"
              onClick={onClose}
            >
              <CloseIcon size={14} />
            </button>
          </div>
          {searchBar}
          {listContent}
          {footer && <div className="picker-footer">{footer}</div>}
          {mode === "multi" && (
            <div className="sheet-done-row">
              <button type="button" className="btn btn-primary sheet-done-btn" onClick={onClose}>
                Done
              </button>
            </div>
          )}
        </div>
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div
      className={`popover-layer${aboveModal ? " is-above-modal" : ""}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="popover picker-pop"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        style={{ top: pos.top, left: pos.left, width: pos.width }}
      >
        {searchBar}
        {listContent}
        {footer && <div className="picker-footer">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
