import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { formatRelativeTime, type RepoView } from "../../types";
import { getRepoSyncState, shortOid } from "../shell/SyncIndicator";

interface SyncPopoverProps {
  anchor: HTMLElement | null;
  repos: RepoView[];
  syncingRepoIds: Record<string, boolean>;
  settingsHref: string;
  onNavigateSettings: () => void;
  onRetrySync: (repoId: string) => void;
  onClose: () => void;
}

export function SyncPopover({
  anchor,
  repos,
  syncingRepoIds,
  settingsHref,
  onNavigateSettings,
  onRetrySync,
  onClose,
}: SyncPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [copiedRepoId, setCopiedRepoId] = useState<string | null>(null);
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
  }, [anchor, repos]);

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

  const handleCopy = async (repoId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedRepoId(repoId);
      window.setTimeout(() => {
        setCopiedRepoId((cur) => (cur === repoId ? null : cur));
      }, 1500);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <div
      className="popover-layer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={popoverRef}
        className="popover sync-popover"
        tabIndex={-1}
        role="dialog"
        aria-label="Git ledger sync"
        style={{ top: pos.top, left: pos.left }}
      >
        <div className="popover-section">
          <div className="popover-head">
            <span className="section-eyebrow">Git ledger sync</span>
            <a
              className="btn btn-sm btn-ghost"
              href={settingsHref}
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                  e.preventDefault();
                  onClose();
                  onNavigateSettings();
                }
              }}
            >
              Settings →
            </a>
          </div>

          <div className="sync-repo-list">
            {repos.map((repo) => {
              const state = getRepoSyncState(repo);
              const syncing = Boolean(syncingRepoIds[repo.id]);
              const dotClass =
                state === "failing"
                  ? "sync-err-dot"
                  : state === "synced"
                    ? "sync-ok-dot"
                    : "sync-idle-dot";
              return (
                <div
                  key={repo.id}
                  className={`sync-repo-card${state === "failing" ? " is-error" : ""}`}
                >
                  <div className="sync-repo-head">
                    <span className={dotClass} aria-hidden="true" />
                    <strong className="sync-repo-name truncate">{repo.name}</strong>
                    {repo.sync.head_oid && (
                      <span className="sync-repo-oid">{shortOid(repo.sync.head_oid)}</span>
                    )}
                  </div>

                  {state === "failing" && repo.sync.last_error ? (
                    <>
                      <div className="error-code">{repo.sync.last_error}</div>
                      <div className="sync-repo-actions">
                        <button
                          type="button"
                          className="btn btn-sm btn-danger sync-retry-btn"
                          disabled={syncing}
                          onClick={() => onRetrySync(repo.id)}
                        >
                          {syncing ? "Syncing…" : "Retry sync"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-secondary"
                          onClick={() => void handleCopy(repo.id, repo.sync.last_error ?? "")}
                        >
                          {copiedRepoId === repo.id ? "Copied" : "Copy error"}
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="sync-repo-row">
                      <span>
                        {state === "synced"
                          ? `Synced ${formatRelativeTime(repo.sync.last_synced_at)}`
                          : "Never synced"}
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        disabled={syncing}
                        onClick={() => onRetrySync(repo.id)}
                      >
                        {syncing ? "Syncing…" : "Sync now"}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
