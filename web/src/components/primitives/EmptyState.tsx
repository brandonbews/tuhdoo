import type { ReactNode } from "react";

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  compact = false,
  className = "",
}: EmptyStateProps) {
  return (
    <div
      className={[compact ? "empty-box" : "empty-state", className].filter(Boolean).join(" ")}
    >
      {icon && (
        <div className={compact ? "empty-emblem" : "empty-icon-ring"} aria-hidden="true">
          {icon}
        </div>
      )}
      <h2 className={compact ? "empty-box-title" : "display empty-title"}>{title}</h2>
      {description && <p className={compact ? "empty-desc" : "empty-text"}>{description}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}
