export interface ProgressRingProps {
  done: number;
  total: number;
  color?: string | null;
  size?: number;
  className?: string;
}

export function ProgressRing({
  done,
  total,
  color = null,
  size = 14,
  className,
}: ProgressRingProps) {
  const pct = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  const r = 5.5;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - pct);

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      style={{ flexShrink: 0 }}
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r={r} stroke="var(--border-strong)" strokeWidth="2" />
      <circle
        cx="8"
        cy="8"
        r={r}
        stroke={color || "var(--accent)"}
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={circ.toFixed(2)}
        strokeDashoffset={offset.toFixed(2)}
        transform="rotate(-90 8 8)"
      />
    </svg>
  );
}
