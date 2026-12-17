import type { Priority, TaskStatus } from "./types";

export function StatusGlyph({ status, size = 15 }: { status: TaskStatus; size?: number }) {
  switch (status) {
    case "in_progress":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6" stroke="var(--info)" strokeWidth="1.5" />
          <path d="M8 2a6 6 0 0 1 6 6H8V2Z" fill="var(--info)" />
        </svg>
      );
    case "blocked":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6" stroke="var(--warning)" strokeWidth="1.5" />
          <path d="M8 4.8v3.6" stroke="var(--warning)" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="8" cy="11" r="0.9" fill="var(--warning)" />
        </svg>
      );
    case "ready":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6" stroke="var(--muted-fg)" strokeWidth="1.5" />
        </svg>
      );
    case "inbox":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle
            cx="8"
            cy="8"
            r="6"
            stroke="var(--muted-fg)"
            strokeWidth="1.5"
            strokeDasharray="2.5 2.5"
          />
        </svg>
      );
    case "on_hold":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6" stroke="var(--muted-fg)" strokeWidth="1.5" opacity="0.65" />
          <path
            d="M6.4 5.8v4.4M9.6 5.8v4.4"
            stroke="var(--muted-fg)"
            strokeWidth="1.4"
            strokeLinecap="round"
            opacity="0.75"
          />
        </svg>
      );
    case "done":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6" fill="var(--success)" />
          <path
            d="M5.4 8.2 7.2 10l3.5-3.8"
            stroke="var(--bg)"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "cancelled":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6" stroke="var(--muted-fg)" strokeWidth="1.5" opacity="0.45" />
          <path
            d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4"
            stroke="var(--muted-fg)"
            strokeWidth="1.4"
            strokeLinecap="round"
            opacity="0.6"
          />
        </svg>
      );
  }
}

export function PriorityGlyph({ priority }: { priority: Priority | null }) {
  if (priority === null) {
    return (
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true" opacity="0.28">
        <path d="M3 8h2M7 8h2M11 8h2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  if (priority === 0) {
    return (
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="12" height="12" rx="3" fill="var(--danger-surface)" />
        <path d="M8 4.8v3.6" stroke="var(--danger)" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="8" cy="11" r="0.9" fill="var(--danger)" />
      </svg>
    );
  }
  const c1 = priority <= 3 ? "var(--fg)" : "var(--border)";
  const c2 = priority <= 2 ? "var(--fg)" : "var(--border)";
  const c3 = priority <= 1 ? "var(--fg)" : "var(--border)";
  const opacity = priority === 1 ? 0.9 : priority === 2 ? 0.65 : 0.42;

  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ opacity }}>
      <rect x="2.5" y="10" width="2.4" height="3.5" rx="0.8" fill={c1} />
      <rect x="6.8" y="7" width="2.4" height="6.5" rx="0.8" fill={c2} />
      <rect x="11.1" y="3.5" width="2.4" height="10" rx="0.8" fill={c3} />
    </svg>
  );
}

export function ProgressRing({
  done,
  total,
  color,
  size = 14,
}: {
  done: number;
  total: number;
  color: string;
  size?: number;
}) {
  const r = (size - 3) / 2;
  const c = 2 * Math.PI * r;
  const pct = total > 0 ? done / total : 0;
  const offset = c * (1 - pct);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="var(--border)"
        strokeWidth="2"
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeDasharray={c.toFixed(1)}
        strokeDashoffset={offset.toFixed(1)}
        strokeLinecap="round"
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  );
}
