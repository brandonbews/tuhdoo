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

export function NowViewSkeleton() {
  return (
    <div className="now-wrap" aria-busy="true" aria-label="Loading workspace">
      <div className="skel-card">
        <div className="skel-card-head">
          <Skeleton width={108} height={14} />
          <Skeleton width={72} height={11} />
        </div>
        <Skeleton width="64%" height={18} />
        <Skeleton width="100%" height={52} radius="var(--radius-md)" />
      </div>

      <div className="now-section">
        <Skeleton width={112} height={12} />
        <div className="agents-grid">
          <SkeletonCard />
          <SkeletonCard />
        </div>
      </div>

      <div className="now-pair">
        <div className="skel-card">
          <Skeleton width={96} height={12} />
          <SkeletonList rows={3} />
        </div>
        <div className="skel-card">
          <Skeleton width={72} height={12} />
          <Skeleton width={54} height={30} />
          <SkeletonList rows={2} />
        </div>
      </div>

      <div className="now-section">
        <Skeleton width={96} height={12} />
        <SkeletonList rows={2} />
      </div>
    </div>
  );
}

export function BoardSkeleton({ columns = 3 }: { columns?: number }) {
  return (
    <div className="kanban-wrap" aria-busy="true" aria-label="Loading board">
      {Array.from({ length: columns }, (_, c) => (
        <div key={c} className="kanban-col">
          <div className="kanban-col-head">
            <Skeleton width={14} height={14} radius="50%" />
            <Skeleton width={82} height={12} />
            <Skeleton width={22} height={16} radius="var(--radius-pill)" />
          </div>
          <div className="kanban-col-body">
            {Array.from({ length: 3 }, (_, i) => (
              <div key={i} className="skel-card">
                <div className="skel-card-head">
                  <Skeleton width={68} height={11} />
                  <Skeleton width={28} height={10} />
                </div>
                <Skeleton width={i % 2 === 0 ? "88%" : "72%"} height={14} />
                <div className="skel-card-id">
                  <Skeleton width={64} height={18} radius="var(--radius-pill)" />
                  <Skeleton width={48} height={18} radius="var(--radius-pill)" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function InboxStackSkeleton() {
  return (
    <div className="triage-shell" aria-busy="true" aria-label="Loading inbox">
      <div className="triage-progress-bar">
        <Skeleton width={54} height={12} />
        <Skeleton width="100%" height={5} radius="var(--radius-pill)" />
      </div>
      <div className="triage-grid">
        <div className="triage-card">
          <Skeleton width={140} height={12} />
          <Skeleton width="76%" height={24} />
          <Skeleton width="100%" height={68} radius="var(--radius-md)" />
          <div className="skel-card-id">
            <Skeleton width={96} height={28} radius="var(--radius-sm)" />
            <Skeleton width={88} height={28} radius="var(--radius-sm)" />
            <Skeleton width={80} height={28} radius="var(--radius-sm)" />
          </div>
        </div>
        <div className="triage-queue">
          <div className="triage-queue-head">
            <Skeleton width={74} height={12} />
            <Skeleton width={20} height={12} />
          </div>
          <div className="skel-queue-body">
            <Skeleton width="100%" height={44} />
            <Skeleton width="100%" height={44} />
            <Skeleton width="100%" height={44} />
          </div>
        </div>
      </div>
    </div>
  );
}

export function EpicsGridSkeleton() {
  return (
    <div className="epics-grid" aria-busy="true" aria-label="Loading epics">
      {Array.from({ length: 3 }, (_, i) => (
        <div key={i} className="skel-card">
          <div className="skel-card-head">
            <div className="skel-card-id">
              <Skeleton width={18} height={18} radius="50%" />
              <Skeleton width={60} height={18} radius="var(--radius-pill)" />
            </div>
            <Skeleton width={14} height={14} />
          </div>
          <Skeleton width="72%" height={18} />
          <Skeleton width="100%" height={32} />
          <Skeleton width="100%" height={6} radius="var(--radius-pill)" />
        </div>
      ))}
    </div>
  );
}
