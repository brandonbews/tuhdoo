import type { CSSProperties } from "react";
import {
  formatRepoDisplayName,
  getBareRepoName,
  type RepoNameLike,
} from "../../lib/repoName";
import type { RepoView } from "../../types";

export interface RepoMonogramProps {
  prefix: string;
  color?: string | null;
  small?: boolean;
  className?: string;
}

export function RepoMonogram({
  prefix,
  color = null,
  small = false,
  className = "",
}: RepoMonogramProps) {
  const tinted = Boolean(color);
  const style = tinted ? ({ "--rc": color } as CSSProperties) : undefined;
  return (
    <span
      className={["repo-prefix", small ? "sm" : "", tinted ? "is-tinted" : "", className]
        .filter(Boolean)
        .join(" ")}
      style={style}
    >
      {prefix}
    </span>
  );
}

export interface RepoBadgeProps {
  repo: (Pick<RepoView, "name" | "prefix" | "color"> & { id?: string }) | null;
  allRepos?: readonly RepoNameLike[];
  displayName?: string;
  compact?: boolean;
  showDot?: boolean;
  showName?: boolean;
  className?: string;
}

export function RepoBadge({
  repo,
  allRepos,
  displayName,
  compact = false,
  showDot = false,
  showName = true,
  className = "",
}: RepoBadgeProps) {
  if (!repo) {
    if (!showName) {
      return <RepoMonogram prefix="ALL" small={compact} className={className} />;
    }
    return (
      <span className={["repo-badge", compact ? "compact" : "", className].filter(Boolean).join(" ")}>
        <RepoMonogram prefix="ALL" small={compact} />
        <span>All repos</span>
      </span>
    );
  }

  if (!showName) {
    return (
      <span className={["repo-badge-inline", className].filter(Boolean).join(" ")}>
        {showDot && repo.color && (
          <span className="repo-badge-dot" style={{ background: repo.color }} aria-hidden="true" />
        )}
        <RepoMonogram prefix={repo.prefix} color={repo.color} small={compact} />
      </span>
    );
  }

  const resolvedName =
    displayName ??
    (allRepos && repo.id
      ? formatRepoDisplayName({ id: repo.id, name: repo.name }, allRepos)
      : getBareRepoName(repo.name) || repo.name);
  const title = resolvedName !== repo.name ? repo.name : undefined;

  return (
    <span
      className={["repo-badge", compact ? "compact" : "", className].filter(Boolean).join(" ")}
      title={title}
    >
      {showDot && repo.color && (
        <span className="repo-badge-dot" style={{ background: repo.color }} aria-hidden="true" />
      )}
      <RepoMonogram prefix={repo.prefix} color={repo.color} small={compact} />
      <span className="truncate">{resolvedName}</span>
    </span>
  );
}
