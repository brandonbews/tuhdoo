import { useEffect, useMemo, useRef, useState } from "react";
import type { LabelView } from "../types";
import { defaultLabelColor, normalizeLabel } from "../types";

interface LabelPickerProps {
  selected: string[];
  available: LabelView[];
  onChange: (next: string[]) => void;
}

export function LabelPicker({ selected, available, onChange }: LabelPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const colorMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const lbl of available) {
      map[lbl.name] = lbl.color;
    }
    return map;
  }, [available]);

  useEffect(() => {
    if (!open) return;
    setTimeout(() => inputRef.current?.focus(), 0);
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  const normalizedQuery = normalizeLabel(query);

  const filtered = useMemo(() => {
    if (!query.trim()) return available;
    const q = query.trim().toLowerCase();
    return available.filter(
      (l) => l.name.includes(q) || (normalizedQuery.length > 0 && l.name.includes(normalizedQuery)),
    );
  }, [available, query, normalizedQuery]);

  const exactExists =
    normalizedQuery.length > 0 &&
    (available.some((l) => l.name === normalizedQuery) || selected.includes(normalizedQuery));

  const toggle = (name: string) => {
    if (selected.includes(name)) {
      onChange(selected.filter((s) => s !== name));
    } else {
      onChange([...selected, name].sort());
    }
  };

  const createAndAdd = () => {
    if (!normalizedQuery) return;
    if (!selected.includes(normalizedQuery)) {
      onChange([...selected, normalizedQuery].sort());
    }
    setQuery("");
  };

  return (
    <div className="label-picker" ref={wrapRef}>
      <div className="label-picker-chips">
        {selected.map((name) => (
          <span key={name} className="label-chip">
            <span
              className="label-dot"
              style={{ backgroundColor: colorMap[name] ?? defaultLabelColor(name) }}
            />
            <span>{name}</span>
            <button
              type="button"
              className="label-remove"
              aria-label={`Remove label ${name}`}
              onClick={() => toggle(name)}
            >
              ×
            </button>
          </span>
        ))}

        <button
          type="button"
          className="label-add-btn"
          onClick={() => setOpen((v) => !v)}
        >
          + Label
        </button>
      </div>

      {open && (
        <div className="label-popover" onClick={(e) => e.stopPropagation()}>
          <input
            ref={inputRef}
            className="label-search-input"
            placeholder="Filter or create label…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setOpen(false);
                setQuery("");
              } else if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                if (filtered.length > 0) {
                  toggle(filtered[0].name);
                  setQuery("");
                } else if (normalizedQuery && !exactExists) {
                  createAndAdd();
                }
              }
            }}
          />

          <div className="label-options">
            {filtered.map((lbl) => {
              const active = selected.includes(lbl.name);
              return (
                <button
                  key={lbl.name}
                  type="button"
                  className={`label-option ${active ? "selected" : ""}`}
                  onClick={() => toggle(lbl.name)}
                >
                  <span className="label-check">{active ? "✓" : ""}</span>
                  <span className="label-dot" style={{ backgroundColor: lbl.color }} />
                  <span className="label-option-name">{lbl.name}</span>
                  <span className="label-option-count">{lbl.task_count}</span>
                </button>
              );
            })}

            {normalizedQuery && !exactExists && (
              <button
                type="button"
                className="label-option label-option-create"
                onClick={createAndAdd}
              >
                <span className="label-check">+</span>
                <span
                  className="label-dot"
                  style={{ backgroundColor: defaultLabelColor(normalizedQuery) }}
                />
                <span className="label-option-name">Create "{normalizedQuery}"</span>
              </button>
            )}

            {filtered.length === 0 && !normalizedQuery && (
              <div className="label-empty">Type a name to create the first label</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
