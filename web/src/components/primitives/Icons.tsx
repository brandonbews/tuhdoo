import brandMarkUrl from "../../assets/icon.svg";
import type { EpicStatus, Priority, TaskStatus } from "../../types";

export function BrandMark({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <img
      src={brandMarkUrl}
      alt=""
      width={size}
      height={size}
      className={className}
      style={{ display: "block", flexShrink: 0 }}
    />
  );
}

export function StatusIcon({ status, size = 14 }: { status: TaskStatus; size?: number }) {
  switch (status) {
    case "inbox":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle
            cx="8"
            cy="8"
            r="5.5"
            stroke="var(--st-inbox)"
            strokeWidth="1.4"
            strokeDasharray="2.4 2.2"
          />
          <circle cx="8" cy="8" r="1.6" fill="var(--st-inbox)" />
        </svg>
      );
    case "on_hold":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.7" stroke="var(--st-hold)" strokeWidth="1.4" />
          <path
            d="M6.4 5.6v4.8M9.6 5.6v4.8"
            stroke="var(--st-hold)"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      );
    case "ready":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.7" stroke="var(--st-ready)" strokeWidth="1.5" />
        </svg>
      );
    case "in_progress":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.7" stroke="var(--st-progress)" strokeWidth="1.4" />
          <path d="M8 8V4.2A3.8 3.8 0 1 1 4.2 8H8Z" fill="var(--st-progress)" />
        </svg>
      );
    case "blocked":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <polygon
            points="5.4,2.2 10.6,2.2 13.8,5.4 13.8,10.6 10.6,13.8 5.4,13.8 2.2,10.6 2.2,5.4"
            stroke="var(--st-blocked)"
            strokeWidth="1.4"
            fill="var(--warning-soft)"
          />
          <path
            d="M8 5.2v3.3"
            stroke="var(--st-blocked)"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <circle cx="8" cy="10.9" r="0.9" fill="var(--st-blocked)" />
        </svg>
      );
    case "done":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6" fill="var(--st-done)" />
          <path
            d="M5.3 8.2l1.8 1.8 3.6-3.8"
            stroke="var(--bg-app)"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "cancelled":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.7" stroke="var(--st-cancelled)" strokeWidth="1.4" />
          <path
            d="M5.7 5.7l4.6 4.6M10.3 5.7l-4.6 4.6"
            stroke="var(--st-cancelled)"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      );
  }
}

export function PriorityIcon({
  priority,
  size = 14,
}: {
  priority: Priority | null;
  size?: number;
}) {
  if (priority === 0) {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="12" height="12" rx="3" fill="var(--pri-urgent)" />
        <path
          d="M8 4.8v4"
          stroke="var(--bg-app)"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
        <circle cx="8" cy="11.1" r="1" fill="var(--bg-app)" />
      </svg>
    );
  }
  if (priority === 1 || priority === 2 || priority === 3) {
    const activeColor =
      priority === 1
        ? "var(--pri-high)"
        : priority === 2
          ? "var(--pri-medium)"
          : "var(--pri-low)";
    const dimColor = "var(--border-strong)";
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="2.5" y="9.5" width="2.4" height="4" rx="0.8" fill={activeColor} />
        <rect
          x="6.8"
          y="6.2"
          width="2.4"
          height="7.3"
          rx="0.8"
          fill={priority <= 2 ? activeColor : dimColor}
        />
        <rect
          x="11.1"
          y="2.8"
          width="2.4"
          height="10.7"
          rx="0.8"
          fill={priority <= 1 ? activeColor : dimColor}
        />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3 8h2.2M6.9 8h2.2M10.8 8H13"
        stroke="var(--pri-none)"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function EpicIcon({
  status = "active",
  color,
  size = 14,
}: {
  status?: EpicStatus;
  color?: string | null;
  size?: number;
}) {
  const strokeColor =
    color ??
    (status === "completed"
      ? "var(--st-done)"
      : status === "paused"
        ? "var(--st-hold)"
        : status === "planned"
          ? "var(--fg-muted)"
          : "var(--accent)");
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 2.2l5.2 3v5.6L8 13.8l-5.2-3V5.2L8 2.2z"
        stroke={strokeColor}
        strokeWidth="1.4"
        strokeLinejoin="round"
        strokeDasharray={status === "planned" ? "2.4 1.8" : undefined}
        fill={status === "completed" ? strokeColor : "none"}
      />
      {status === "active" && <circle cx="8" cy="8" r="2" fill={strokeColor} />}
      {status === "paused" && (
        <path
          d="M6.8 6.2v3.6M9.2 6.2v3.6"
          stroke={strokeColor}
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      )}
      {status === "completed" && (
        <path
          d="M5.6 8.2l1.6 1.6 3.2-3.4"
          stroke="var(--bg-app)"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

export function NavNowIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="8" cy="8" r="2" fill="currentColor" />
    </svg>
  );
}

export function NavInboxIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 9.2l1.6-5.2h7.8l1.6 5.2v3.3a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V9.2z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path
        d="M2.5 9.2h3.2l1 1.6h2.6l1-1.6h3.2"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function NavActiveIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect
        x="2.3"
        y="2.8"
        width="11.4"
        height="10.4"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.4"
      />
      <path d="M6.2 2.8v10.4M10 2.8v10.4" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

export function NavEpicsIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 2.2l5.2 3v5.6L8 13.8l-5.2-3V5.2L8 2.2z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function NavHoldIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M6.5 5.8v4.4M9.5 5.8v4.4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function NavDoneIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M5.5 8.1l1.7 1.7 3.4-3.6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ChevronIcon({
  dir = "down",
  size = 12,
}: {
  dir?: "up" | "down" | "left" | "right";
  size?: number;
}) {
  const d =
    dir === "left"
      ? "M10 3.5L5.5 8l4.5 4.5"
      : dir === "right"
        ? "M6 3.5L10.5 8 6 12.5"
        : dir === "up"
          ? "M3.5 10L8 5.5l4.5 4.5"
          : "M3.5 6L8 10.5 12.5 6";
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d={d}
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function CheckIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3.5 8.5l3 3 6-6.5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function CloseIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function PlusIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 3.2v9.6M3.2 8h9.6"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function SearchIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="7.2" cy="7.2" r="4.7" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M10.8 10.8L14 14"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function SettingsIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M8 2v1.6M8 12.4V14M2 8h1.6M12.4 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function SidebarIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.4" />
      <path d="M6 2.5v11" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

export function ExpandIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9 7M2.5 13.5L7 9"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function LinkIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M6.8 9.2l2.4-2.4M5.4 10.6a2.5 2.5 0 0 1 0-3.5l1.5-1.5a2.5 2.5 0 0 1 3.5 0M10.6 5.4a2.5 2.5 0 0 1 0 3.5l-1.5 1.5a2.5 2.5 0 0 1-3.5 0"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function FilterIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 3.5h11l-4.2 5v4l-2.6-1.3V8.5l-4.2-5z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function SlidersIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3 4.5h10M3 8h10M3 11.5h10"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <circle cx="6" cy="4.5" r="1.5" fill="var(--bg-app)" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="10.5" cy="8" r="1.5" fill="var(--bg-app)" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="7" cy="11.5" r="1.5" fill="var(--bg-app)" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

export function BoardIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="2.5" width="3.4" height="11" rx="1" stroke="currentColor" strokeWidth="1.3" />
      <rect x="6.3" y="2.5" width="3.4" height="8" rx="1" stroke="currentColor" strokeWidth="1.3" />
      <rect
        x="10.6"
        y="2.5"
        width="3.4"
        height="10"
        rx="1"
        stroke="currentColor"
        strokeWidth="1.3"
      />
    </svg>
  );
}

export function ListIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3 4.2h10M3 8h10M3 11.8h10"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function BotIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="3" y="4.5" width="10" height="8" rx="2.2" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M8 2v2.5M6 8.3h.01M10 8.3h.01M6.3 10.6h3.4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function PersonIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="5.6" r="2.5" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M3.4 13.2c.5-2.3 2.3-3.7 4.6-3.7s4.1 1.4 4.6 3.7"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function AlertIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8 5v3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="8" cy="11" r="0.9" fill="currentColor" />
    </svg>
  );
}

export function QuestionIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M6.3 6.3a1.75 1.75 0 0 1 3.35.7c0 1.05-1.65 1.35-1.65 2.2"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="11.4" r="0.8" fill="currentColor" />
    </svg>
  );
}

export function MoreIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.3" fill="currentColor" />
      <circle cx="8" cy="8" r="1.3" fill="currentColor" />
      <circle cx="12.5" cy="8" r="1.3" fill="currentColor" />
    </svg>
  );
}

export function LabelIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 8.3V3.5a1 1 0 0 1 1-1h4.8l5.2 5.2a1 1 0 0 1 0 1.4l-4.4 4.4a1 1 0 0 1-1.4 0L2.5 8.3z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <circle cx="5.8" cy="5.8" r="1" fill="currentColor" />
    </svg>
  );
}

export function CopyIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect
        x="5.5"
        y="5.5"
        width="8"
        height="8"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.4"
      />
      <path
        d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"
        stroke="currentColor"
        strokeWidth="1.4"
      />
    </svg>
  );
}

export function GripIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="5.75" cy="4.25" r="1.15" fill="currentColor" />
      <circle cx="10.25" cy="4.25" r="1.15" fill="currentColor" />
      <circle cx="5.75" cy="8" r="1.15" fill="currentColor" />
      <circle cx="10.25" cy="8" r="1.15" fill="currentColor" />
      <circle cx="5.75" cy="11.75" r="1.15" fill="currentColor" />
      <circle cx="10.25" cy="11.75" r="1.15" fill="currentColor" />
    </svg>
  );
}
