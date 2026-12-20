import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { RepoView } from "../../types";
import { CheckIcon, ChevronIcon } from "./icons";

interface RepoSwitcherProps {
  repos: RepoView[];
  scope: string;
  onSelectScope: (scope: string) => void;
}

export function RepoMonogram({ repo, small = false }: { repo: RepoView | null; small?: boolean }) {
  if (!repo) {
    return <span className={`repo-prefix${small ? " sm" : ""}`}>ALL</span>;
  }
  const tinted = Boolean(repo.color);
  const style = tinted ? ({ "--rc": repo.color } as CSSProperties) : undefined;
  return (
    <span className={`repo-prefix${small ? " sm" : ""}${tinted ? " is-tinted" : ""}`} style={style}>
      {repo.prefix}
    </span>
  );
}

export function RepoSwitcher({ repos, scope, onSelectScope }: RepoSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 228,
  });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const currentRepo = scope === "all" ? null : repos.find((r) => r.id === scope) ?? null;
  const scopeFailing =
    scope === "all"
      ? repos.some((r) => Boolean(r.sync.last_error))
      : Boolean(currentRepo?.sync.last_error);

  const options: Array<{ value: string; label: string; repo: RepoView | null; failing: boolean }> = [
    ...repos.map((r) => ({
      value: r.id,
      label: r.name,
      repo: r,
      failing: Boolean(r.sync.last_error),
    })),
    ...(repos.length > 0
      ? [{ value: "all", label: "All repos", repo: null, failing: false }]
      : []),
  ];

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const width = Math.max(228, Math.round(rect.width));
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, rect.left));
    const top = Math.min(window.innerHeight - 240, rect.bottom + 6);
    setPos({ top, left, width });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const idx = Math.max(
      0,
      options.findIndex((opt) => opt.value === scope),
    );
    setHighlightIdx(idx);
    popoverRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setHighlightIdx((i) => (options.length > 0 ? (i + 1) % options.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setHighlightIdx((i) => (options.length > 0 ? (i - 1 + options.length) % options.length : 0));
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        const picked = options[highlightIdx];
        if (picked) {
          onSelectScope(picked.value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, highlightIdx, options, onSelectScope]);

  const labelText = currentRepo ? currentRepo.name : repos.length > 0 ? "All repos" : "No repositories";
  const ariaLabel = `Repository: ${labelText}${scopeFailing ? ", sync failing" : ""}`;

  return (
    <div className="sidebar-repo">
      <button
        ref={triggerRef}
        type="button"
        className="repo-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={repos.length === 0}
        onClick={() => setOpen((v) => !v)}
      >
        <RepoMonogram repo={currentRepo} />
        <span className="repo-trigger-name truncate">{labelText}</span>
        {scopeFailing && <span className="sync-err-dot" aria-hidden="true" />}
        <span className="repo-trigger-chevron">
          <ChevronIcon dir="down" size={12} />
        </span>
      </button>

      {open && (
        <div
          className="popover-layer"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setOpen(false);
            }
          }}
        >
          <div
            ref={popoverRef}
            className="popover"
            tabIndex={-1}
            role="listbox"
            aria-label="Switch repository"
            aria-activedescendant={
              options[highlightIdx] ? `repo-switcher-opt-${highlightIdx}` : undefined
            }
            style={{ top: pos.top, left: pos.left, width: pos.width }}
          >
            <div className="popover-list">
              {options.map((opt, idx) => {
                const selected = opt.value === scope;
                return (
                  <button
                    key={opt.value}
                    id={`repo-switcher-opt-${idx}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={selected}
                    className={`popover-item${idx === highlightIdx ? " highlighted" : ""}${selected ? " selected" : ""}`}
                    onMouseEnter={() => setHighlightIdx(idx)}
                    onClick={() => {
                      onSelectScope(opt.value);
                      setOpen(false);
                      triggerRef.current?.focus();
                    }}
                  >
                    <RepoMonogram repo={opt.repo} small />
                    <span className="popover-item-label truncate">{opt.label}</span>
                    <span className="popover-item-right">
                      {opt.failing && (
                        <span className="sync-err-dot" role="img" aria-label="Sync failing" />
                      )}
                      {opt.value === "all" && <span className="mono">{repos.length}</span>}
                      {selected && (
                        <span className="popover-check">
                          <CheckIcon size={13} />
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
