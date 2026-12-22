import type { Priority } from "../types";

export type ShortcutViewKind =
  | "now"
  | "inbox"
  | "active"
  | "epics"
  | "epic"
  | "hold"
  | "done"
  | "settings"
  | "task"
  | "not_found";

export interface ShortcutKeyEvent {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

export type ShortcutTargetSource = "selection" | "focused" | "open";

export interface ShortcutContext {
  view: ShortcutViewKind;
  isBoard?: boolean;
  isInboxStack?: boolean;
  isEditable?: boolean;
  modalOpen?: boolean;
  shortcutsOpen?: boolean;
  popoverOpen?: boolean;
  splitPaneOpen?: boolean;
  composerOpen?: boolean;
  hasRepos?: boolean;
  selectedIds?: readonly string[];
  focusedId?: string | null;
  openTaskId?: string | null;
  pendingChord?: "g" | null;
}

export type ShortcutAction =
  | { type: "open_palette"; mode: "command" | "search" }
  | { type: "open_capture" }
  | { type: "open_attach_repo" }
  | { type: "toggle_sidebar" }
  | { type: "focus_inline_filter" }
  | { type: "open_shortcuts" }
  | { type: "close_shortcuts" }
  | { type: "close_popover" }
  | { type: "close_modal" }
  | { type: "close_split_pane" }
  | { type: "clear_selection" }
  | { type: "start_chord"; chord: "g" }
  | { type: "cancel_chord" }
  | { type: "navigate"; target: "now" | "inbox" | "active" | "epics" | "hold" | "done" | "settings" }
  | { type: "move_focus"; delta: 1 | -1 }
  | { type: "open_focused" }
  | { type: "toggle_full_page" }
  | { type: "submit_active" }
  | { type: "open_picker"; field: "status" | "priority" | "epic" | "labels"; targetIds: string[]; source: ShortcutTargetSource }
  | { type: "toggle_select_focused"; taskId: string }
  | { type: "move_board_column"; delta: 1 | -1; taskId: string }
  | { type: "answer_needs_you" }
  | { type: "inbox_accept" }
  | { type: "inbox_hold" }
  | { type: "inbox_set_priority"; priority: Priority };

const VIEWS_WITH_INLINE_FILTER = new Set<ShortcutViewKind>(["active", "hold", "done", "epics"]);

const G_CHORD_TARGETS: Record<string, "now" | "inbox" | "active" | "epics" | "hold" | "done" | "settings"> = {
  n: "now",
  i: "inbox",
  a: "active",
  e: "epics",
  h: "hold",
  d: "done",
  s: "settings",
};

export function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (target.isContentEditable) return true;
  return target.closest("[contenteditable]") !== null;
}

export function resolveTaskTargets(
  ctx: Pick<ShortcutContext, "selectedIds" | "focusedId" | "openTaskId">,
): { targetIds: string[]; source: ShortcutTargetSource } | null {
  if (ctx.selectedIds && ctx.selectedIds.length > 0) {
    return { targetIds: [...ctx.selectedIds], source: "selection" };
  }
  if (ctx.focusedId) {
    return { targetIds: [ctx.focusedId], source: "focused" };
  }
  if (ctx.openTaskId) {
    return { targetIds: [ctx.openTaskId], source: "open" };
  }
  return null;
}

export function resolveShortcut(
  event: ShortcutKeyEvent,
  context: ShortcutContext,
): ShortcutAction | null {
  // Never fire during IME composition.
  if (event.isComposing || event.keyCode === 229) {
    return null;
  }

  const key = event.key;
  const lower = key.toLowerCase();
  const cmdOrCtrl = Boolean(event.metaKey || event.ctrlKey);
  const alt = Boolean(event.altKey);

  // ⌘K / Ctrl+K works even when typing or a modal is open.
  if (cmdOrCtrl && !alt && lower === "k") {
    return { type: "open_palette", mode: "command" };
  }

  // ⌘↵ / Ctrl+↵ submits an open modal/composer, or toggles split pane <-> full page.
  if (cmdOrCtrl && !alt && key === "Enter") {
    if (context.modalOpen || context.composerOpen) {
      return { type: "submit_active" };
    }
    if (context.splitPaneOpen || context.view === "task") {
      return { type: "toggle_full_page" };
    }
    return null;
  }

  // Esc works everywhere with strict precedence: popover -> modal -> split pane -> selection.
  if (key === "Escape") {
    if (context.pendingChord) return { type: "cancel_chord" };
    if (context.popoverOpen) return { type: "close_popover" };
    if (context.modalOpen) return { type: "close_modal" };
    if (context.splitPaneOpen) return { type: "close_split_pane" };
    if (context.selectedIds && context.selectedIds.length > 0) {
      return { type: "clear_selection" };
    }
    return null;
  }

  // Pressing ? while ShortcutsModal is open toggles it closed (never while typing, holding, or with modifiers).
  if (
    key === "?" &&
    context.shortcutsOpen &&
    !event.repeat &&
    !context.isEditable &&
    !context.popoverOpen &&
    !cmdOrCtrl &&
    !alt
  ) {
    return { type: "close_shortcuts" };
  }

  // All remaining shortcuts are inactive in editable fields, while a modal/popover is open,
  // or when Cmd / Ctrl / Alt is held.
  if (context.isEditable || context.modalOpen || context.popoverOpen) {
    return null;
  }
  if (cmdOrCtrl || alt) {
    return null;
  }

  // Pending G chord
  if (context.pendingChord === "g") {
    const dest = G_CHORD_TARGETS[lower];
    if (dest) {
      return { type: "navigate", target: dest };
    }
    return { type: "cancel_chord" };
  }

  // Start G chord
  if (lower === "g" && !event.shiftKey) {
    return { type: "start_chord", chord: "g" };
  }

  // Global single-key shortcuts
  if (key === "?") {
    return event.repeat ? null : { type: "open_shortcuts" };
  }
  if (key === "[") {
    return { type: "toggle_sidebar" };
  }
  if (key === "/") {
    if (VIEWS_WITH_INLINE_FILTER.has(context.view)) {
      return { type: "focus_inline_filter" };
    }
    return { type: "open_palette", mode: "search" };
  }
  if (lower === "c" && !event.shiftKey) {
    return context.hasRepos === false ? { type: "open_attach_repo" } : { type: "open_capture" };
  }

  // Now-only shortcut
  if (lower === "r" && !event.shiftKey) {
    if (context.view === "now") {
      return { type: "answer_needs_you" };
    }
    return null;
  }

  // Inbox triage stack shortcuts
  if (context.view === "inbox" && context.isInboxStack) {
    if (key === "1") return { type: "inbox_accept" };
    if (key === "2") return { type: "inbox_hold" };
    if (key === "3") return { type: "inbox_set_priority", priority: 0 };
    if (key === "4") return { type: "inbox_set_priority", priority: 1 };
    if (key === "5") return { type: "inbox_set_priority", priority: 2 };
    if (key === "6") return { type: "inbox_set_priority", priority: 3 };
    if (lower === "e" && !event.shiftKey) {
      const target = resolveTaskTargets(context);
      return target ? { type: "open_picker", field: "epic", ...target } : null;
    }
    if (lower === "l" && !event.shiftKey) {
      const target = resolveTaskTargets(context);
      return target ? { type: "open_picker", field: "labels", ...target } : null;
    }
    if (key === "Enter") {
      return context.focusedId ? { type: "open_focused" } : null;
    }
    if (lower === "j" || key === "ArrowDown") {
      return { type: "move_focus", delta: 1 };
    }
    if (lower === "k" || key === "ArrowUp") {
      return { type: "move_focus", delta: -1 };
    }
    return null;
  }

  // List, board, and split-pane navigation & actions
  if (lower === "j" || key === "ArrowDown") {
    return { type: "move_focus", delta: 1 };
  }
  if (lower === "k" || key === "ArrowUp") {
    return { type: "move_focus", delta: -1 };
  }
  if (key === "Enter" || (lower === "o" && !event.shiftKey)) {
    return context.focusedId ? { type: "open_focused" } : null;
  }
  if (lower === "x" && !event.shiftKey) {
    return context.focusedId ? { type: "toggle_select_focused", taskId: context.focusedId } : null;
  }
  if (context.isBoard && context.focusedId) {
    if (key === "ArrowLeft") {
      return { type: "move_board_column", delta: -1, taskId: context.focusedId };
    }
    if (key === "ArrowRight") {
      return { type: "move_board_column", delta: 1, taskId: context.focusedId };
    }
  }

  if (!event.shiftKey && (lower === "s" || lower === "p" || lower === "e" || lower === "l")) {
    const target = resolveTaskTargets(context);
    if (!target) return null;
    const field =
      lower === "s" ? "status" : lower === "p" ? "priority" : lower === "e" ? "epic" : "labels";
    return { type: "open_picker", field, ...target };
  }

  return null;
}

export interface ShortcutEntry {
  readonly label: string;
  readonly keys: string;
}

export interface ShortcutGroup {
  readonly id: string;
  readonly title: string;
  readonly rows: readonly ShortcutEntry[];
  readonly note?: string;
}

export interface ShortcutModalContext {
  view: ShortcutViewKind;
  activeLayout?: "board" | "list";
  inboxLayout?: "stack" | "list";
  splitPaneOpen?: boolean;
  hasRepos?: boolean;
  isWelcome?: boolean;
}

export interface ShortcutModalSections {
  readonly currentViewLabel: string;
  readonly inThisView: ShortcutGroup;
  readonly anywhere: ShortcutGroup;
  readonly otherViews: readonly ShortcutGroup[];
}

const VIEWS_WITH_VISUAL_LIST = new Set<ShortcutViewKind>([
  "now",
  "inbox",
  "active",
  "epic",
  "hold",
  "done",
]);

const LIST_TASK_ROWS: readonly ShortcutEntry[] = [
  { label: "Next / previous task", keys: "J / K or ↓ / ↑" },
  { label: "Open in split pane", keys: "↵ / O" },
  { label: "Set status / priority", keys: "S / P" },
  { label: "Set epic / labels", keys: "E / L" },
  { label: "Select task; select a range", keys: "X; Shift+click" },
];

const INBOX_STACK_ROWS: readonly ShortcutEntry[] = [
  { label: "Accept to Ready", keys: "1" },
  { label: "Put on hold", keys: "2" },
  { label: "Urgent / High / Medium / Low", keys: "3–6" },
  { label: "Set epic / labels", keys: "E / L" },
  { label: "Open in split pane", keys: "↵" },
  { label: "Next / previous card", keys: "J / K or ↓ / ↑" },
];

const NOW_ROWS: readonly ShortcutEntry[] = [
  { label: "Answer the first task that needs you", keys: "R" },
  { label: "Next / previous task", keys: "J / K or ↓ / ↑" },
  { label: "Open in split pane", keys: "↵ / O" },
  { label: "Set status / priority", keys: "S / P" },
  { label: "Set epic / labels", keys: "E / L" },
];

const REFERENCE_GROUPS: readonly ShortcutGroup[] = [
  {
    id: "now",
    title: "Now",
    rows: NOW_ROWS,
  },
  {
    id: "inbox-stack",
    title: "Inbox stack",
    rows: INBOX_STACK_ROWS,
  },
  {
    id: "list-board",
    title: "Lists & board",
    rows: [
      ...LIST_TASK_ROWS,
      { label: "Move card one column (Board)", keys: "← / →" },
      { label: "Filter view (Active, On hold, Done, Epics)", keys: "/" },
    ],
  },
  {
    id: "task-detail",
    title: "Split pane & task detail",
    rows: [
      { label: "Split pane ↔ full page", keys: "⌘↵" },
      { label: "Close split pane", keys: "Esc" },
      { label: "Set status / priority", keys: "S / P" },
      { label: "Set epic / labels", keys: "E / L" },
      { label: "Post note from composer", keys: "⌘↵" },
    ],
  },
  {
    id: "pickers",
    title: "Pickers",
    rows: [
      { label: "Filter options", keys: "type" },
      { label: "Move highlight", keys: "↑ / ↓" },
      { label: "Pick by number (filter empty)", keys: "1–7" },
      { label: "Confirm / cancel", keys: "↵ / Esc" },
    ],
  },
];

function buildInThisView(context: ShortcutModalContext): {
  currentViewLabel: string;
  rows: readonly ShortcutEntry[];
  note?: string;
  omitReferenceId: string | null;
} {
  if (context.isWelcome) {
    return {
      currentViewLabel: "Welcome",
      rows: [
        { label: "Attach repository", keys: "C" },
        { label: "Command palette", keys: "⌘K" },
        { label: "Search tasks and epics", keys: "/" },
      ],
      note: "Task and view shortcuts become active once you attach a repository.",
      omitReferenceId: null,
    };
  }

  if (context.splitPaneOpen) {
    const isInboxStack = context.view === "inbox" && context.inboxLayout !== "list";
    const isBoard = context.view === "active" && context.activeLayout !== "list";
    const rows: ShortcutEntry[] = [
      { label: "Expand to full page", keys: "⌘↵" },
      { label: "Close split pane", keys: "Esc" },
      { label: "Post note from composer", keys: "⌘↵" },
    ];
    if (isInboxStack) {
      rows.push(
        { label: "Accept to Ready / Put on hold", keys: "1 / 2" },
        { label: "Urgent / High / Medium / Low", keys: "3–6" },
        { label: "Set epic / labels", keys: "E / L" },
      );
    } else {
      rows.push(
        { label: "Set status / priority", keys: "S / P" },
        { label: "Set epic / labels", keys: "E / L" },
      );
    }
    if (VIEWS_WITH_VISUAL_LIST.has(context.view)) {
      rows.push({ label: "Next / previous task", keys: "J / K or ↓ / ↑" });
    }
    if (isBoard) {
      rows.push({ label: "Move card one column", keys: "← / →" });
    }
    if (context.view === "now") {
      rows.push({ label: "Answer the first task that needs you", keys: "R" });
    }
    return {
      currentViewLabel: "Task split pane",
      rows,
      omitReferenceId: "task-detail",
    };
  }

  switch (context.view) {
    case "task":
      return {
        currentViewLabel: "Task detail",
        rows: [
          { label: "Back to split pane", keys: "⌘↵" },
          { label: "Set status / priority", keys: "S / P" },
          { label: "Set epic / labels", keys: "E / L" },
          { label: "Post note from composer", keys: "⌘↵" },
          { label: "Search tasks and epics", keys: "/" },
        ],
        omitReferenceId: "task-detail",
      };
    case "now":
      return {
        currentViewLabel: "Now",
        rows: [...NOW_ROWS, { label: "Search tasks and epics", keys: "/" }],
        omitReferenceId: "now",
      };
    case "inbox":
      if (context.inboxLayout === "list") {
        return {
          currentViewLabel: "Inbox list",
          rows: [...LIST_TASK_ROWS, { label: "Search tasks and epics", keys: "/" }],
          omitReferenceId: "list-board",
        };
      }
      return {
        currentViewLabel: "Inbox stack",
        rows: INBOX_STACK_ROWS,
        omitReferenceId: "inbox-stack",
      };
    case "active":
      if (context.activeLayout === "list") {
        return {
          currentViewLabel: "Active list",
          rows: [{ label: "Filter tasks in this view", keys: "/" }, ...LIST_TASK_ROWS],
          omitReferenceId: "list-board",
        };
      }
      return {
        currentViewLabel: "Active board",
        rows: [
          { label: "Filter tasks in this view", keys: "/" },
          { label: "Next / previous card", keys: "J / K or ↓ / ↑" },
          { label: "Move focused card one column", keys: "← / →" },
          { label: "Open in split pane", keys: "↵ / O" },
          { label: "Set status / priority", keys: "S / P" },
          { label: "Set epic / labels", keys: "E / L" },
          { label: "Select task; select a range", keys: "X; Shift+click" },
        ],
        omitReferenceId: "list-board",
      };
    case "epics":
      return {
        currentViewLabel: "Epics",
        rows: [
          { label: "Filter epics in this view", keys: "/" },
          { label: "Leave filter input", keys: "Esc" },
        ],
        note: "Open an epic to use task navigation and editing shortcuts.",
        omitReferenceId: null,
      };
    case "epic":
      return {
        currentViewLabel: "Epic",
        rows: [
          ...LIST_TASK_ROWS,
          { label: "Post epic note from composer", keys: "⌘↵" },
        ],
        omitReferenceId: "list-board",
      };
    case "hold":
      return {
        currentViewLabel: "On hold",
        rows: [{ label: "Filter tasks in this view", keys: "/" }, ...LIST_TASK_ROWS],
        omitReferenceId: "list-board",
      };
    case "done":
      return {
        currentViewLabel: "Done",
        rows: [{ label: "Filter tasks in this view", keys: "/" }, ...LIST_TASK_ROWS],
        omitReferenceId: "list-board",
      };
    case "settings":
      return {
        currentViewLabel: "Settings",
        rows: [{ label: "Search tasks and epics", keys: "/" }],
        note: "Global navigation and command shortcuts in Anywhere apply here.",
        omitReferenceId: null,
      };
    case "not_found":
      return {
        currentViewLabel: "This page",
        rows: [{ label: "Search tasks and epics", keys: "/" }],
        note: "Global navigation and command shortcuts in Anywhere apply here.",
        omitReferenceId: null,
      };
  }
}

export function getShortcutModalSections(context: ShortcutModalContext): ShortcutModalSections {
  const { currentViewLabel, rows, note, omitReferenceId } = buildInThisView(context);

  const anywhere: ShortcutGroup = {
    id: "anywhere",
    title: "Anywhere",
    rows: [
      { label: "Command palette", keys: "⌘K" },
      context.hasRepos === false
        ? { label: "Attach repository", keys: "C" }
        : { label: "New task (lands in Inbox)", keys: "C" },
      { label: "Filter this view, or search", keys: "/" },
      { label: "Go to Now / Inbox / Active", keys: "G N / G I / G A" },
      { label: "Go to Epics / On hold / Done", keys: "G E / G H / G D" },
      { label: "Go to Settings", keys: "G S" },
      { label: "Switch repository", keys: "⌥← / ⌥→ or \\" },
      { label: "Toggle sidebar", keys: "[" },
      { label: "Close popover, dialog, pane; clear selection", keys: "Esc" },
      { label: "Show or close shortcuts", keys: "?" },
    ],
  };

  return {
    currentViewLabel,
    inThisView: {
      id: "in-this-view",
      title: `In this view — ${currentViewLabel}`,
      rows,
      ...(note ? { note } : {}),
    },
    anywhere,
    otherViews: REFERENCE_GROUPS.filter((g) => g.id !== omitReferenceId),
  };
}
