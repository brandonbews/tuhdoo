import type { Note, Priority, TaskDetail, TaskStatus, TaskView } from "../types";
import type { PriorityParam } from "./router";
import type { ActiveGroup, ActiveLayout, ActiveOrder } from "./uiPrefs";

export const BOARD_BASE_COLUMNS: readonly TaskStatus[] = ["ready", "in_progress", "blocked"];
export const UP_NEXT_SHOWN = 5;
export const INBOX_PREVIEW_SHOWN = 3;

export const BOARD_STATUS_LABELS: Record<TaskStatus, string> = {
  inbox: "Inbox",
  on_hold: "On hold",
  ready: "Ready",
  in_progress: "In progress",
  blocked: "Blocked",
  done: "Done",
  cancelled: "Cancelled",
};

const LIST_STATUS_GROUP_ORDER: readonly TaskStatus[] = [
  "in_progress",
  "blocked",
  "ready",
  "on_hold",
  "inbox",
  "done",
  "cancelled",
];

const PRIORITY_TO_PARAM: Record<Priority, PriorityParam> = {
  0: "urgent",
  1: "high",
  2: "medium",
  3: "low",
};

export function priorityToParam(priority: Priority | null): PriorityParam {
  return priority === null ? "none" : PRIORITY_TO_PARAM[priority];
}

export function paramToPriority(param: PriorityParam): Priority | null {
  switch (param) {
    case "urgent":
      return 0;
    case "high":
      return 1;
    case "medium":
      return 2;
    case "low":
      return 3;
    case "none":
      return null;
  }
}

export interface ActiveFilterSpec {
  layout: ActiveLayout;
  showHoldCol: boolean;
  priority?: readonly PriorityParam[];
  epic?: readonly string[];
  label?: readonly string[];
  agent?: boolean;
  blocked?: boolean;
  /**
   * When `?q=` is active, the set of task ULIDs returned by the server full-text
   * search (`GET /api/v1/tasks?repo=&q=`). When `null` / `undefined`, no search
   * intersection is applied.
   */
  searchMatchedIds?: ReadonlySet<string> | null;
}

export function getBoardColumnStatuses(showHoldCol: boolean): TaskStatus[] {
  return showHoldCol ? ["ready", "in_progress", "blocked", "on_hold"] : ["ready", "in_progress", "blocked"];
}

export function getActiveStatuses(layout: ActiveLayout, showHoldCol: boolean): readonly TaskStatus[] {
  return layout === "board" ? getBoardColumnStatuses(showHoldCol) : BOARD_BASE_COLUMNS;
}

export function filterActiveTasks(
  tasks: readonly TaskView[],
  spec: ActiveFilterSpec,
): TaskView[] {
  const allowedStatuses = new Set(getActiveStatuses(spec.layout, spec.showHoldCol));
  const prioritySet = spec.priority && spec.priority.length > 0 ? new Set(spec.priority) : null;
  const epicSet = spec.epic && spec.epic.length > 0 ? new Set(spec.epic) : null;
  const requiredLabels = spec.label && spec.label.length > 0 ? spec.label : null;
  const matchedIds = spec.searchMatchedIds ?? null;

  return tasks.filter((task) => {
    if (!allowedStatuses.has(task.status)) return false;
    if (prioritySet && !prioritySet.has(priorityToParam(task.priority))) return false;
    if (epicSet) {
      const epicKey = task.epic_id ?? "none";
      if (!epicSet.has(epicKey)) return false;
    }
    if (requiredLabels && !requiredLabels.every((lbl) => task.labels.includes(lbl))) {
      return false;
    }
    if (spec.agent && task.active_agent === null) return false;
    if (spec.blocked && task.status !== "blocked") return false;
    if (matchedIds !== null && !matchedIds.has(task.id)) return false;
    return true;
  });
}

function priorityRank(priority: Priority | null): number {
  return priority === null ? 9 : priority;
}

export function sortTasks(tasks: readonly TaskView[], order: ActiveOrder = "priority"): TaskView[] {
  return [...tasks].sort((a, b) => {
    if (order === "created") {
      if (b.created_at !== a.created_at) return b.created_at - a.created_at;
      if (priorityRank(a.priority) !== priorityRank(b.priority)) {
        return priorityRank(a.priority) - priorityRank(b.priority);
      }
      return b.id.localeCompare(a.id);
    }
    if (order === "priority" && priorityRank(a.priority) !== priorityRank(b.priority)) {
      return priorityRank(a.priority) - priorityRank(b.priority);
    }
    if (b.updated_at !== a.updated_at) return b.updated_at - a.updated_at;
    if (priorityRank(a.priority) !== priorityRank(b.priority)) {
      return priorityRank(a.priority) - priorityRank(b.priority);
    }
    return b.id.localeCompare(a.id);
  });
}

export interface TaskGroup {
  key: string;
  label: string;
  status?: TaskStatus;
  priority?: Priority | null;
  epicId?: string | null;
  epicDisplayId?: string | null;
  epicColor?: string | null;
  items: TaskView[];
}

export function groupTasks(tasks: readonly TaskView[], groupBy: ActiveGroup): TaskGroup[] {
  if (groupBy === "none") {
    return tasks.length > 0 ? [{ key: "none:all", label: "", items: [...tasks] }] : [];
  }

  if (groupBy === "status") {
    const out: TaskGroup[] = [];
    for (const status of LIST_STATUS_GROUP_ORDER) {
      const items = tasks.filter((t) => t.status === status);
      if (items.length > 0) {
        out.push({
          key: `status:${status}`,
          label: BOARD_STATUS_LABELS[status],
          status,
          items,
        });
      }
    }
    return out;
  }

  if (groupBy === "priority") {
    const levels: ReadonlyArray<{ value: Priority | null; label: string }> = [
      { value: 0, label: "Urgent" },
      { value: 1, label: "High" },
      { value: 2, label: "Medium" },
      { value: 3, label: "Low" },
      { value: null, label: "No priority" },
    ];
    const out: TaskGroup[] = [];
    for (const level of levels) {
      const items = tasks.filter((t) => t.priority === level.value);
      if (items.length > 0) {
        out.push({
          key: `priority:${level.value === null ? "none" : level.value}`,
          label: level.label,
          priority: level.value,
          items,
        });
      }
    }
    return out;
  }

  // Group by epic: preserve order of appearance, placing "No epic" last.
  const epicGroups = new Map<string, TaskGroup>();
  let noneGroup: TaskGroup | null = null;
  for (const task of tasks) {
    if (!task.epic_id) {
      if (!noneGroup) {
        noneGroup = {
          key: "epic:__none__",
          label: "No epic",
          epicId: null,
          epicDisplayId: null,
          epicColor: null,
          items: [],
        };
      }
      noneGroup.items.push(task);
    } else {
      let group = epicGroups.get(task.epic_id);
      if (!group) {
        group = {
          key: `epic:${task.epic_id}`,
          label: task.epic_title ?? "Untitled epic",
          epicId: task.epic_id,
          epicDisplayId: task.epic_display_id,
          epicColor: task.epic_color,
          items: [],
        };
        epicGroups.set(task.epic_id, group);
      }
      group.items.push(task);
    }
  }

  const result = Array.from(epicGroups.values());
  if (noneGroup) result.push(noneGroup);
  return result;
}

export interface BoardColumn {
  status: TaskStatus;
  label: string;
  items: TaskView[];
}

export function buildBoardColumns(tasks: readonly TaskView[], showHoldCol: boolean): BoardColumn[] {
  return getBoardColumnStatuses(showHoldCol).map((status) => ({
    status,
    label: BOARD_STATUS_LABELS[status],
    items: tasks.filter((t) => t.status === status),
  }));
}

export function nextBoardColumnStatus(
  current: TaskStatus,
  delta: 1 | -1,
  showHoldCol: boolean,
): TaskStatus | null {
  const cols = getBoardColumnStatuses(showHoldCol);
  const idx = cols.indexOf(current);
  if (idx === -1) return null;
  const nextIdx = idx + delta;
  if (nextIdx < 0 || nextIdx >= cols.length) return null;
  return cols[nextIdx];
}

export function getBoardVisualOrderIds(columns: readonly BoardColumn[]): string[] {
  const ids: string[] = [];
  for (const col of columns) {
    for (const item of col.items) {
      ids.push(item.id);
    }
  }
  return ids;
}

export function getListVisualOrderIds(
  groups: readonly TaskGroup[],
  collapsedGroups: ReadonlySet<string>,
): string[] {
  const ids: string[] = [];
  for (const group of groups) {
    if (group.label && collapsedGroups.has(group.key)) continue;
    for (const item of group.items) {
      ids.push(item.id);
    }
  }
  return ids;
}

export function stepVisualFocus(
  visualIds: readonly string[],
  currentId: string | null,
  delta: 1 | -1,
): string | null {
  if (visualIds.length === 0) return null;
  if (!currentId) {
    return delta > 0 ? visualIds[0] : visualIds[visualIds.length - 1];
  }
  const idx = visualIds.indexOf(currentId);
  if (idx === -1) {
    return delta > 0 ? visualIds[0] : visualIds[visualIds.length - 1];
  }
  const nextIdx = Math.min(visualIds.length - 1, Math.max(0, idx + delta));
  return visualIds[nextIdx];
}

export function selectVisualRange(
  visualIds: readonly string[],
  anchorId: string | null,
  targetId: string,
): string[] {
  const targetIdx = visualIds.indexOf(targetId);
  if (targetIdx === -1) return [targetId];
  const anchorIdx = anchorId ? visualIds.indexOf(anchorId) : -1;
  if (anchorIdx === -1) return [targetId];
  const start = Math.min(anchorIdx, targetIdx);
  const end = Math.max(anchorIdx, targetIdx);
  return visualIds.slice(start, end + 1);
}

export type TimelineItem =
  | {
      kind: "event";
      id: string;
      ts: number;
      order: number;
      text: string;
      live?: boolean;
    }
  | {
      kind: "note";
      id: string;
      ts: number;
      order: number;
      note: Note;
    };

/**
 * Builds the task detail timeline containing only provable lifecycle timestamps
 * (`created_at`, `active_agent.started_at`, `closed_at`) plus chronological notes.
 */
export function buildTaskTimeline(task: TaskDetail): TimelineItem[] {
  const items: TimelineItem[] = [
    {
      kind: "event",
      id: `created:${task.id}`,
      ts: task.created_at,
      order: 0,
      text: `Created ${task.display_id}`,
    },
  ];

  if (task.active_agent) {
    items.push({
      kind: "event",
      id: `claimed:${task.id}:${task.active_agent.started_at}`,
      ts: task.active_agent.started_at,
      order: 1,
      text: `Claimed by ${task.active_agent.name} on ${task.active_agent.machine}`,
      live: true,
    });
  }

  for (const note of task.notes) {
    items.push({
      kind: "note",
      id: `note:${note.id}`,
      ts: note.created_at,
      order: 2,
      note,
    });
  }

  if (task.closed_at !== null) {
    items.push({
      kind: "event",
      id: `closed:${task.id}:${task.closed_at}`,
      ts: task.closed_at,
      order: 3,
      text: task.status === "cancelled" ? `Cancelled ${task.display_id}` : `Closed ${task.display_id}`,
    });
  }

  items.sort((a, b) => {
    if (a.ts !== b.ts) return a.ts - b.ts;
    if (a.order !== b.order) return a.order - b.order;
    return a.id.localeCompare(b.id);
  });

  return items;
}

export interface EditableFieldState {
  draft: string;
  baseline: string;
  editing: boolean;
  conflictServerValue: string | null;
}

export function createEditableField(initialValue: string): EditableFieldState {
  return {
    draft: initialValue,
    baseline: initialValue,
    editing: false,
    conflictServerValue: null,
  };
}

export function isEditableFieldDirty(state: EditableFieldState): boolean {
  return state.draft !== state.baseline;
}

/**
 * Reconciles an incoming server value with local edit state:
 * - Untouched fields update immediately without disturbing the user.
 * - Active edits or unsaved local drafts are never overwritten; if the server
 *   value diverges from the edit baseline, record a conflict so the UI can
 *   prompt "Updated elsewhere" with "Use theirs" / "Keep mine".
 */
export function reconcileEditableField(
  state: EditableFieldState,
  serverValue: string,
): EditableFieldState {
  const dirty = state.draft !== state.baseline;

  if (!state.editing && !dirty) {
    if (state.draft === serverValue && state.baseline === serverValue && state.conflictServerValue === null) {
      return state;
    }
    return {
      draft: serverValue,
      baseline: serverValue,
      editing: false,
      conflictServerValue: null,
    };
  }

  // Server converged with the user's draft: clear any conflict and advance baseline.
  if (serverValue === state.draft) {
    return {
      ...state,
      baseline: serverValue,
      conflictServerValue: null,
    };
  }

  // Server changed away from baseline while user is editing or has an unsaved draft.
  if (serverValue !== state.baseline) {
    return {
      ...state,
      conflictServerValue: serverValue,
    };
  }

  return state;
}

export function resolveFieldUseTheirs(state: EditableFieldState): EditableFieldState {
  if (state.conflictServerValue === null) return state;
  return {
    ...state,
    draft: state.conflictServerValue,
    baseline: state.conflictServerValue,
    conflictServerValue: null,
  };
}

export function resolveFieldKeepMine(state: EditableFieldState): EditableFieldState {
  if (state.conflictServerValue === null) return state;
  return {
    ...state,
    baseline: state.conflictServerValue,
    conflictServerValue: null,
  };
}

export function isSameLocalCalendarDay(ts: number | null, now: number = Date.now()): boolean {
  if (ts === null || !Number.isFinite(ts)) return false;
  const a = new Date(ts);
  const b = new Date(now);
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * Blocked tasks ordered by priority (0..3, null last), then oldest `updated_at` first.
 */
export function sortNeedsYouTasks(tasks: readonly TaskView[]): TaskView[] {
  return tasks
    .filter((t) => t.status === "blocked")
    .sort((a, b) => {
      if (priorityRank(a.priority) !== priorityRank(b.priority)) {
        return priorityRank(a.priority) - priorityRank(b.priority);
      }
      if (a.updated_at !== b.updated_at) {
        return a.updated_at - b.updated_at;
      }
      return a.id.localeCompare(b.id);
    });
}

/**
 * Tasks with an active agent claim that are not blocked, longest-running first.
 */
export function getAgentsLiveTasks(tasks: readonly TaskView[]): TaskView[] {
  return tasks
    .filter((t) => t.active_agent !== null && t.status !== "blocked")
    .sort((a, b) => {
      const aStart = a.active_agent!.started_at;
      const bStart = b.active_agent!.started_at;
      if (aStart !== bStart) return aStart - bStart;
      return a.id.localeCompare(b.id);
    });
}

/**
 * Inbox tasks ordered newest capture first.
 */
export function getInboxTasks(tasks: readonly TaskView[]): TaskView[] {
  return tasks
    .filter((t) => t.status === "inbox")
    .sort((a, b) => {
      if (b.created_at !== a.created_at) return b.created_at - a.created_at;
      return b.id.localeCompare(a.id);
    });
}

/**
 * Closed (`done` or `cancelled`) tasks whose `closed_at` falls on today's local calendar day.
 */
export function getDoneTodayTasks(tasks: readonly TaskView[], now: number = Date.now()): TaskView[] {
  return tasks
    .filter(
      (t) =>
        (t.status === "done" || t.status === "cancelled") &&
        isSameLocalCalendarDay(t.closed_at, now),
    )
    .sort((a, b) => {
      const diff = (b.closed_at ?? 0) - (a.closed_at ?? 0);
      if (diff !== 0) return diff;
      return b.id.localeCompare(a.id);
    });
}

export interface NowViewModel {
  needs: TaskView[];
  live: TaskView[];
  ready: TaskView[];
  upNext: TaskView[];
  inbox: TaskView[];
  inboxPreview: TaskView[];
  doneToday: TaskView[];
}

export function deriveNowViewModel(tasks: readonly TaskView[], now: number = Date.now()): NowViewModel {
  const needs = sortNeedsYouTasks(tasks);
  const live = getAgentsLiveTasks(tasks);
  const ready = sortTasks(
    tasks.filter((t) => t.status === "ready"),
    "priority",
  );
  const inbox = getInboxTasks(tasks);
  const doneToday = getDoneTodayTasks(tasks, now);
  return {
    needs,
    live,
    ready,
    upNext: ready.slice(0, UP_NEXT_SHOWN),
    inbox,
    inboxPreview: inbox.slice(0, INBOX_PREVIEW_SHOWN),
    doneToday,
  };
}

export function getNowVisualOrderIds(model: NowViewModel): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const list of [
    model.needs,
    model.live,
    model.upNext,
    model.inboxPreview,
    model.doneToday,
  ]) {
    for (const task of list) {
      if (!seen.has(task.id)) {
        seen.add(task.id);
        ids.push(task.id);
      }
    }
  }
  return ids;
}

export type DoneBucketKey = "today" | "week" | "earlier";

export function classifyDoneBucket(closedAt: number | null, now: number = Date.now()): DoneBucketKey {
  if (closedAt === null || !Number.isFinite(closedAt)) {
    return "earlier";
  }
  const nowDate = new Date(now);
  const startOfToday = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate(),
  ).getTime();
  const startOfTomorrow = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate() + 1,
  ).getTime();
  if (closedAt >= startOfToday && closedAt < startOfTomorrow) {
    return "today";
  }
  const startOfWeek = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate() - 7,
  ).getTime();
  if (closedAt >= startOfWeek && closedAt < startOfToday) {
    return "week";
  }
  return "earlier";
}

export function groupDoneTasks(
  tasks: readonly TaskView[],
  now: number = Date.now(),
): TaskGroup[] {
  const closed = tasks
    .filter((t) => t.status === "done" || t.status === "cancelled")
    .sort((a, b) => {
      const aClosed = a.closed_at ?? 0;
      const bClosed = b.closed_at ?? 0;
      if (bClosed !== aClosed) return bClosed - aClosed;
      if (b.updated_at !== a.updated_at) return b.updated_at - a.updated_at;
      return b.id.localeCompare(a.id);
    });

  const buckets: Record<DoneBucketKey, TaskView[]> = {
    today: [],
    week: [],
    earlier: [],
  };
  for (const task of closed) {
    buckets[classifyDoneBucket(task.closed_at, now)].push(task);
  }

  const order: ReadonlyArray<{ key: DoneBucketKey; label: string }> = [
    { key: "today", label: "Today" },
    { key: "week", label: "This week" },
    { key: "earlier", label: "Earlier" },
  ];

  const out: TaskGroup[] = [];
  for (const spec of order) {
    if (buckets[spec.key].length > 0) {
      out.push({
        key: `done:${spec.key}`,
        label: spec.label,
        items: buckets[spec.key],
      });
    }
  }
  return out;
}

export function getEpicActiveAgents(
  epicId: string,
  tasks: readonly TaskView[],
): TaskView[] {
  return tasks
    .filter((t) => t.epic_id === epicId && t.active_agent !== null)
    .sort((a, b) => {
      const aStart = a.active_agent?.started_at ?? 0;
      const bStart = b.active_agent?.started_at ?? 0;
      if (aStart !== bStart) return aStart - bStart;
      return a.id.localeCompare(b.id);
    });
}

export function groupEpicTasks(tasks: readonly TaskView[]): TaskGroup[] {
  return groupTasks(sortTasks(tasks, "priority"), "status");
}
