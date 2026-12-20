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
    return { type: "open_shortcuts" };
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
