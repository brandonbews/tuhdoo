import type { CSSProperties } from "react";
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
  repo: Pick<RepoView, "name" | "prefix" | "color"> | null;
  compact?: boolean;
  showDot?: boolean;
  showName?: boolean;
  className?: string;
}

export function RepoBadge({
  repo,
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

  return (
    <span className={["repo-badge", compact ? "compact" : "", className].filter(Boolean).join(" ")}>
      {showDot && repo.color && (
        <span className="repo-badge-dot" style={{ background: repo.color }} aria-hidden="true" />
      )}
      <RepoMonogram prefix={repo.prefix} color={repo.color} small={compact} />
      <span className="truncate">{repo.name}</span>
    </span>
  );
}
