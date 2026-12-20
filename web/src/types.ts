export type TaskStatus =
  | "inbox"
  | "on_hold"
  | "ready"
  | "in_progress"
  | "blocked"
  | "done"
  | "cancelled";

export type EpicStatus = "planned" | "active" | "paused" | "completed";

export type Priority = 0 | 1 | 2 | 3;

export interface ActiveAgent {
  name: string;
  machine: string;
  started_at: number;
}

export interface SyncStatusView {
  head_oid: string | null;
  last_synced_at: number | null;
  last_error: string | null;
}

export interface LabelView {
  repo_id: string;
  name: string;
  color: string;
  task_count: number;
}

export interface RepoView {
  id: string;
  name: string;
  local_path: string;
  prefix: string;
  color: string | null;
  ledger_remote: string | null;
  labels: LabelView[];
  sync: SyncStatusView;
}

export interface EpicView {
  repo_id: string;
  id: string;
  title: string;
  description: string;
  status: EpicStatus;
  priority: Priority | null;
  color: string | null;
  created_at: number;
  updated_at: number;
  done_count: number;
  total_count: number;
  active_count: number;
}

export interface TaskView {
  repo_id: string;
  id: string;
  seq: number;
  display_id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: Priority | null;
  epic_id: string | null;
  epic_title: string | null;
  epic_color: string | null;
  blocked_reason: string | null;
  blocked_by: string[];
  labels: string[];
  active_agent: ActiveAgent | null;
  created_at: number;
  updated_at: number;
  closed_at: number | null;
  note_count: number;
  latest_note: Note | null;
}

export interface Note {
  id: string;
  entity_id: string;
  actor: string;
  is_agent: boolean;
  body: string;
  created_at: number;
}

export interface EpicDetail extends EpicView {
  notes: Note[];
  tasks: TaskView[];
}

export interface TaskDetail extends TaskView {
  notes: Note[];
}

export type NavTarget =
  | { kind: "inbox" }
  | { kind: "active" }
  | { kind: "epics" }
  | { kind: "hold" }
  | { kind: "done" }
  | { kind: "epic"; epicId: string };

export const STATUS_LABELS: Record<TaskStatus, string> = {
  inbox: "Inbox",
  on_hold: "On Hold",
  ready: "Ready",
  in_progress: "In Progress",
  blocked: "Blocked / Waiting",
  done: "Done",
  cancelled: "Cancelled",
};

export const EPIC_STATUSES: EpicStatus[] = ["planned", "active", "paused", "completed"];

export const EPIC_STATUS_LABELS: Record<EpicStatus, string> = {
  planned: "Planned",
  active: "Active",
  paused: "Paused",
  completed: "Completed",
};

export const PRIORITIES: Priority[] = [0, 1, 2, 3];

export const PRIORITY_LABELS: Record<Priority, string> = {
  0: "Urgent",
  1: "High",
  2: "Medium",
  3: "Low",
};

export const EPIC_COLORS = [
  "#a855f7",
  "#10b981",
  "#3b82f6",
  "#f59e0b",
  "#ec4899",
  "#06b6d4",
];

export const LABEL_COLORS = [
  "#a855f7",
  "#10b981",
  "#3b82f6",
  "#f59e0b",
  "#ec4899",
  "#06b6d4",
  "#ef4444",
  "#8b5cf6",
];

export function normalizeLabel(raw: string): string {
  let out = "";
  let prevDash = false;
  for (const ch of raw.trim()) {
    const lower = ch.toLowerCase();
    if (/^[a-z0-9_:/\.]$/.test(lower)) {
      out += lower;
      prevDash = false;
    } else if ((/\s/.test(lower) || lower === "-") && out.length > 0 && !prevDash) {
      out += "-";
      prevDash = true;
    }
    if (out.length >= 48) break;
  }
  return out.replace(/^-+|-+$/g, "");
}

export function defaultLabelColor(name: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return LABEL_COLORS[hash % LABEL_COLORS.length];
}

export function formatRelativeTime(ms: number | null): string {
  if (!ms) return "never";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 10) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
