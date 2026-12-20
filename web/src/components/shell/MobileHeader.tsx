import type { MouseEvent } from "react";
import { formatRoute, type NavigableRoute } from "../../lib/router";
import type { RepoView } from "../../types";
import { BrandMark, PlusIcon, SearchIcon } from "../primitives/Icons";
import { RepoSwitcher } from "./RepoSwitcher";
import { getRepoSyncState } from "./SyncIndicator";

export interface MobileHeaderProps {
  repos: RepoView[];
  scope: string;
  explicitRepo?: string;
  offline: boolean;
  repoSwitcherOpen: boolean;
  onRepoSwitcherOpenChange: (open: boolean) => void;
  onSelectScope: (scope: string) => void;
  onNavigate: (route: NavigableRoute) => void;
  onOpenSearch: () => void;
  onOpenSync: (anchor: HTMLElement) => void;
  onOpenCapture: () => void;
  onOpenAttachRepo: () => void;
}

function isPlainClick(e: MouseEvent<HTMLAnchorElement>): boolean {
  return !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0;
}

export function MobileHeader({
  repos,
  scope,
  explicitRepo,
  offline,
  repoSwitcherOpen,
  onRepoSwitcherOpenChange,
  onSelectScope,
  onNavigate,
  onOpenSearch,
  onOpenSync,
  onOpenCapture,
  onOpenAttachRepo,
}: MobileHeaderProps) {
  const nowTarget: NavigableRoute = explicitRepo ? { kind: "now", repo: explicitRepo } : { kind: "now" };
  const failingCount = repos.filter((r) => getRepoSyncState(r) === "failing").length;
  const anySynced = repos.some((r) => getRepoSyncState(r) === "synced");

  const syncDotClass = offline
    ? "sync-warn-dot"
    : failingCount > 0
      ? "sync-err-dot"
      : anySynced
        ? "sync-ok-dot"
        : "sync-idle-dot";

  const syncAriaLabel = offline
    ? "Sync status: offline, reconnecting"
    : failingCount > 0
      ? `Sync status: ${failingCount} ${failingCount === 1 ? "repo" : "repos"} failing`
      : anySynced
        ? "Sync status: healthy"
        : "Sync status: never synced";

  return (
    <header className="mobile-header">
      <div className="mobile-header-left">
        <a
          className="mobile-brand-btn"
          href={formatRoute(nowTarget)}
          aria-label="tuhdoo Now"
          onClick={(e) => {
            if (isPlainClick(e)) {
              e.preventDefault();
              onNavigate(nowTarget);
            }
          }}
        >
          <BrandMark size={22} />
        </a>

        <RepoSwitcher
          variant="mobile"
          repos={repos}
          scope={scope}
          open={repoSwitcherOpen}
          onOpenChange={onRepoSwitcherOpenChange}
          onSelectScope={onSelectScope}
          onOpenAttachRepo={onOpenAttachRepo}
        />
      </div>

      <div className="mobile-header-right">
        <button
          type="button"
          className="icon-btn mobile-header-btn"
          aria-label="Search"
          onClick={onOpenSearch}
        >
          <SearchIcon size={17} />
        </button>

        <button
          type="button"
          className="icon-btn mobile-header-btn"
          aria-haspopup="dialog"
          aria-label={syncAriaLabel}
          onClick={(e) => onOpenSync(e.currentTarget)}
        >
          <span className={`${syncDotClass} mobile-sync-dot`} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="mobile-capture-btn"
          aria-label={repos.length > 0 ? "New task" : "Attach repository"}
          onClick={() => {
            if (repos.length > 0) onOpenCapture();
            else onOpenAttachRepo();
          }}
        >
          <span className="mobile-capture-pill" aria-hidden="true">
            <PlusIcon size={16} />
          </span>
        </button>
      </div>
    </header>
  );
}
