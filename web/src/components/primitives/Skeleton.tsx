import type { CSSProperties } from "react";

export interface SkeletonProps {
  width?: number | string;
  height?: number | string;
  radius?: string;
  className?: string;
  style?: CSSProperties;
}

export function Skeleton({
  width = "100%",
  height = 12,
  radius,
  className = "",
  style,
}: SkeletonProps) {
  return (
    <div
      className={["skel", className].filter(Boolean).join(" ")}
      aria-hidden="true"
      style={{
        width,
        height,
        borderRadius: radius,
        ...style,
      }}
    />
  );
}

export function SkeletonCard() {
  return (
    <div className="skel-card" aria-hidden="true">
      <div className="skel-card-head">
        <div className="skel-card-id">
          <Skeleton width={30} height={30} radius="var(--radius-md)" />
          <div className="skel-card-lines">
            <Skeleton width={110} height={11} />
            <Skeleton width={76} height={9} />
          </div>
        </div>
        <Skeleton width={52} height={20} radius="var(--radius-pill)" />
      </div>
      <Skeleton width="78%" height={13} />
      <Skeleton width="100%" height={34} radius="var(--radius-sm)" />
    </div>
  );
}

export function SkeletonList({ rows = 3 }: { rows?: number }) {
  const widths = ["54%", "68%", "44%", "62%", "49%"];
  const pillWidths = [56, 42, 64, 48, 52];

  return (
    <div className="skel-list" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skel-row">
          <Skeleton width={14} height={14} radius="50%" />
          <Skeleton width={48} height={11} />
          <Skeleton width={widths[i % widths.length]} height={11} />
          <Skeleton
            width={pillWidths[i % pillWidths.length]}
            height={18}
            radius="var(--radius-pill)"
            style={{ marginLeft: "auto" }}
          />
        </div>
      ))}
    </div>
  );
}
