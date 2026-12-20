import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { formatRelativeTime, useSecondTick } from "../../lib/time";
import type { RepoView } from "../../types";
import { Button } from "../primitives/Button";
import { getRepoSyncState, shortOid } from "../shell/SyncIndicator";
import { useDialogFocus } from "./Picker";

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
  const now = useSecondTick();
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
        : Math.max(
            margin,
            Math.min(window.innerHeight - popRect.height - margin, anchorRect.bottom + 6),
          );
    setPos({ top, left });
  }, [anchor, repos]);

  useDialogFocus({
    open: Boolean(anchor),
    containerRef: popoverRef,
    restoreFocusTo: anchor,
  });

  useEffect(() => {
    if (!anchor) return;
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

  const sortedRepos = [...repos].sort((a, b) => {
    const aFail = getRepoSyncState(a) === "failing" ? 0 : 1;
    const bFail = getRepoSyncState(b) === "failing" ? 0 : 1;
    return aFail - bFail;
  });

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
        aria-modal="true"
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
            {sortedRepos.map((repo) => {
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
                        <Button
                          variant="danger"
                          size="sm"
                          className="sync-retry-btn"
                          loading={syncing}
                          onClick={() => onRetrySync(repo.id)}
                        >
                          {syncing ? "Syncing…" : "Retry sync"}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void handleCopy(repo.id, repo.sync.last_error ?? "")}
                        >
                          {copiedRepoId === repo.id ? "Copied" : "Copy error"}
                        </Button>
                      </div>
                    </>
                  ) : (
                    <div className="sync-repo-row">
                      <span>
                        {state === "synced"
                          ? `Synced ${formatRelativeTime(repo.sync.last_synced_at, now)}`
                          : "Never synced"}
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        loading={syncing}
                        onClick={() => onRetrySync(repo.id)}
                      >
                        {syncing ? "Syncing…" : "Sync now"}
                      </Button>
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
