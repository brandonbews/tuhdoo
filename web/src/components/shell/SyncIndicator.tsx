import { formatRepoDisplayName } from "../../lib/repoName";
import { formatRelativeTime, useSecondTick } from "../../lib/time";
import type { RepoView } from "../../types";
import { ChevronIcon } from "../primitives/Icons";

export type RepoSyncState = "failing" | "synced" | "never";

export function getRepoSyncState(repo: RepoView): RepoSyncState {
  if (repo.sync.last_error) return "failing";
  if (repo.sync.last_synced_at) return "synced";
  return "never";
}

export function shortOid(oid: string | null): string {
  if (!oid) return "";
  return oid.slice(0, 7);
}

interface SyncIndicatorProps {
  repos: RepoView[];
  scope: string;
  offline: boolean;
  onOpenSync: (anchor: HTMLElement) => void;
  onRetryConnect: () => void;
  onOpenAttachRepo: () => void;
}

function pluralRepo(count: number): string {
  return `${count} ${count === 1 ? "repo" : "repos"}`;
}

export function SyncIndicator({
  repos,
  scope,
  offline,
  onOpenSync,
  onRetryConnect,
  onOpenAttachRepo,
}: SyncIndicatorProps) {
  const now = useSecondTick();

  if (offline) {
    return (
      <div className="sync-trigger is-reconnecting" role="status" aria-live="polite">
        <span className="sync-warn-dot" aria-hidden="true" />
        <span className="sync-meta truncate">Reconnecting…</span>
        <button type="button" className="sync-retry-pill" onClick={onRetryConnect}>
          Retry
        </button>
      </div>
    );
  }

  if (repos.length === 0) {
    return (
      <button type="button" className="sync-trigger" onClick={onOpenAttachRepo}>
        <span className="sync-idle-dot" aria-hidden="true" />
        <span className="sync-meta truncate">No repositories</span>
      </button>
    );
  }

  const scopeRepos = scope === "all" ? repos : repos.filter((r) => r.id === scope);
  const singleRepo = scope !== "all" && scopeRepos.length === 1 ? scopeRepos[0] : null;
  const singleRepoDisplayName = singleRepo ? formatRepoDisplayName(singleRepo, repos) : null;
  const scopeIds = new Set(scopeRepos.map((r) => r.id));

  const failingHere = scopeRepos.filter((r) => getRepoSyncState(r) === "failing");
  const failingElsewhere = repos.filter(
    (r) => !scopeIds.has(r.id) && getRepoSyncState(r) === "failing",
  );
  const syncedHere = scopeRepos.filter((r) => getRepoSyncState(r) === "synced");

  let statusContent;
  if (failingHere.length > 0) {
    statusContent = (
      <>
        <span className="sync-err-dot" aria-hidden="true" />
        <span className="sync-meta truncate">
          {singleRepo
            ? `Sync failing · ${singleRepoDisplayName}`
            : `${failingHere.length} of ${scopeRepos.length} repos failing`}
        </span>
      </>
    );
  } else if (singleRepo) {
    const state = getRepoSyncState(singleRepo);
    if (state === "never") {
      statusContent = (
        <>
          <span className="sync-idle-dot" aria-hidden="true" />
          <span className="sync-meta truncate">Never synced</span>
        </>
      );
    } else {
      const sha = shortOid(singleRepo.sync.head_oid);
      statusContent = (
        <>
          <span className="sync-ok-dot" aria-hidden="true" />
          <span className="sync-meta truncate">
            <span className="truncate">
              Synced {formatRelativeTime(singleRepo.sync.last_synced_at, now)}
            </span>
            {sha && <span className="sync-sha">· {sha}</span>}
          </span>
        </>
      );
    }
  } else if (syncedHere.length === 0) {
    statusContent = (
      <>
        <span className="sync-idle-dot" aria-hidden="true" />
        <span className="sync-meta truncate">Never synced</span>
      </>
    );
  } else if (syncedHere.length === scopeRepos.length) {
    statusContent = (
      <>
        <span className="sync-ok-dot" aria-hidden="true" />
        <span className="sync-meta truncate">All {scopeRepos.length} repos synced</span>
      </>
    );
  } else {
    statusContent = (
      <>
        <span className="sync-ok-dot" aria-hidden="true" />
        <span className="sync-meta truncate">
          {syncedHere.length} of {scopeRepos.length} repos synced
        </span>
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        className={`sync-trigger${failingHere.length > 0 ? " is-error" : ""}`}
        aria-haspopup="dialog"
        title={
          failingHere.length > 0 && singleRepo && singleRepoDisplayName !== singleRepo.name
            ? `Sync failing · ${singleRepo.name}`
            : undefined
        }
        onClick={(e) => onOpenSync(e.currentTarget)}
      >
        {statusContent}
      </button>
      {failingElsewhere.length > 0 && (
        <button
          type="button"
          className="sync-elsewhere"
          aria-haspopup="dialog"
          onClick={(e) => onOpenSync(e.currentTarget)}
        >
          <span className="sync-err-dot" aria-hidden="true" />
          <span>{pluralRepo(failingElsewhere.length)} failing</span>
          <span className="go">
            <ChevronIcon dir="right" size={10} />
          </span>
        </button>
      )}
    </>
  );
}
