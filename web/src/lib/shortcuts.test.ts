import { describe, expect, it } from "vitest";
import {
  resolveShortcut,
  type ShortcutAction,
  type ShortcutContext,
  type ShortcutKeyEvent,
} from "./shortcuts";

describe("resolveShortcut", () => {
  const baseCtx: ShortcutContext = {
    view: "active",
    hasRepos: true,
    focusedId: "t-focused",
    openTaskId: "t-open",
  };

  it.each<[string, ShortcutKeyEvent, Partial<ShortcutContext>, ShortcutAction | null]>([
    // Global commands
    ["⌘K opens palette", { key: "k", metaKey: true }, {}, { type: "open_palette", mode: "command" }],
    ["Ctrl+K opens palette", { key: "k", ctrlKey: true }, {}, { type: "open_palette", mode: "command" }],
    ["⌘K works inside input", { key: "k", metaKey: true }, { isEditable: true }, { type: "open_palette", mode: "command" }],
    ["⌘K works when modal open", { key: "k", metaKey: true }, { modalOpen: true }, { type: "open_palette", mode: "command" }],
    ["C opens quick capture when repos exist", { key: "c" }, { hasRepos: true }, { type: "open_capture" }],
    ["C opens attach repo when 0 repos", { key: "c" }, { hasRepos: false }, { type: "open_attach_repo" }],
    ["[ toggles sidebar", { key: "[" }, {}, { type: "toggle_sidebar" }],
    ["? opens shortcuts", { key: "?", shiftKey: true }, {}, { type: "open_shortcuts" }],

    // / per view
    ["/ focuses inline filter on Active", { key: "/" }, { view: "active" }, { type: "focus_inline_filter" }],
    ["/ focuses inline filter on On hold", { key: "/" }, { view: "hold" }, { type: "focus_inline_filter" }],
    ["/ focuses inline filter on Done", { key: "/" }, { view: "done" }, { type: "focus_inline_filter" }],
    ["/ focuses inline filter on Epics", { key: "/" }, { view: "epics" }, { type: "focus_inline_filter" }],
    ["/ opens palette search on Now", { key: "/" }, { view: "now" }, { type: "open_palette", mode: "search" }],
    ["/ opens palette search on Inbox", { key: "/" }, { view: "inbox" }, { type: "open_palette", mode: "search" }],
    ["/ opens palette search on Settings", { key: "/" }, { view: "settings" }, { type: "open_palette", mode: "search" }],

    // Esc precedence: popover -> modal -> split pane -> selection
    ["Esc closes popover first", { key: "Escape" }, { popoverOpen: true, modalOpen: true, splitPaneOpen: true, selectedIds: ["a"] }, { type: "close_popover" }],
    ["Esc closes modal second", { key: "Escape" }, { modalOpen: true, splitPaneOpen: true, selectedIds: ["a"] }, { type: "close_modal" }],
    ["Esc closes split pane third", { key: "Escape" }, { splitPaneOpen: true, selectedIds: ["a"] }, { type: "close_split_pane" }],
    ["Esc clears selection fourth", { key: "Escape" }, { selectedIds: ["a", "b"] }, { type: "clear_selection" }],
    ["Esc cancels pending G chord", { key: "Escape" }, { pendingChord: "g" }, { type: "cancel_chord" }],

    // G chords
    ["G starts chord", { key: "g" }, {}, { type: "start_chord", chord: "g" }],
    ["G N -> Now", { key: "n" }, { pendingChord: "g" }, { type: "navigate", target: "now" }],
    ["G I -> Inbox", { key: "i" }, { pendingChord: "g" }, { type: "navigate", target: "inbox" }],
    ["G A -> Active", { key: "a" }, { pendingChord: "g" }, { type: "navigate", target: "active" }],
    ["G E -> Epics", { key: "e" }, { pendingChord: "g" }, { type: "navigate", target: "epics" }],
    ["G H -> Hold", { key: "h" }, { pendingChord: "g" }, { type: "navigate", target: "hold" }],
    ["G D -> Done", { key: "d" }, { pendingChord: "g" }, { type: "navigate", target: "done" }],
    ["G S -> Settings", { key: "s" }, { pendingChord: "g" }, { type: "navigate", target: "settings" }],
    ["G unknown cancels chord", { key: "z" }, { pendingChord: "g" }, { type: "cancel_chord" }],

    // Target priority order: selection -> focused -> open
    [
      "S targets selection over focused and open",
      { key: "s" },
      { selectedIds: ["t1", "t2"], focusedId: "t-focused", openTaskId: "t-open" },
      { type: "open_picker", field: "status", targetIds: ["t1", "t2"], source: "selection" },
    ],
    [
      "P targets focused over open when no selection",
      { key: "p" },
      { selectedIds: [], focusedId: "t-focused", openTaskId: "t-open" },
      { type: "open_picker", field: "priority", targetIds: ["t-focused"], source: "focused" },
    ],
    [
      "E targets open when neither selection nor focused",
      { key: "e" },
      { selectedIds: [], focusedId: null, openTaskId: "t-open" },
      { type: "open_picker", field: "epic", targetIds: ["t-open"], source: "open" },
    ],
    [
      "L returns null when no task target exists",
      { key: "l" },
      { selectedIds: [], focusedId: null, openTaskId: null },
      null,
    ],

    // Navigation & board
    ["J moves focus down", { key: "j" }, {}, { type: "move_focus", delta: 1 }],
    ["ArrowDown moves focus down", { key: "ArrowDown" }, {}, { type: "move_focus", delta: 1 }],
    ["K moves focus up", { key: "k" }, {}, { type: "move_focus", delta: -1 }],
    ["ArrowUp moves focus up", { key: "ArrowUp" }, {}, { type: "move_focus", delta: -1 }],
    ["Enter opens focused task", { key: "Enter" }, { focusedId: "t1" }, { type: "open_focused" }],
    ["O opens focused task", { key: "o" }, { focusedId: "t1" }, { type: "open_focused" }],
    ["X toggles selection on focused", { key: "x" }, { focusedId: "t1" }, { type: "toggle_select_focused", taskId: "t1" }],
    ["ArrowRight moves board column", { key: "ArrowRight" }, { isBoard: true, focusedId: "t1" }, { type: "move_board_column", delta: 1, taskId: "t1" }],
    ["ArrowLeft moves board column", { key: "ArrowLeft" }, { isBoard: true, focusedId: "t1" }, { type: "move_board_column", delta: -1, taskId: "t1" }],
    ["ArrowRight ignored when not on board", { key: "ArrowRight" }, { isBoard: false, focusedId: "t1" }, null],

    // ⌘↵
    ["⌘↵ submits open modal", { key: "Enter", metaKey: true }, { modalOpen: true }, { type: "submit_active" }],
    ["⌘↵ submits open composer", { key: "Enter", metaKey: true }, { composerOpen: true, isEditable: true }, { type: "submit_active" }],
    ["⌘↵ toggles full page on split pane", { key: "Enter", metaKey: true }, { splitPaneOpen: true }, { type: "toggle_full_page" }],

    // R only on Now
    ["R answers primary Needs-you on Now", { key: "r" }, { view: "now" }, { type: "answer_needs_you" }],
    ["R does nothing on Active", { key: "r" }, { view: "active" }, null],
    ["R does nothing on Inbox", { key: "r" }, { view: "inbox", isInboxStack: true }, null],

    // Inbox triage stack
    ["Inbox stack 1 accepts", { key: "1" }, { view: "inbox", isInboxStack: true }, { type: "inbox_accept" }],
    ["Inbox stack 2 puts on hold", { key: "2" }, { view: "inbox", isInboxStack: true }, { type: "inbox_hold" }],
    ["Inbox stack 3 sets Urgent", { key: "3" }, { view: "inbox", isInboxStack: true }, { type: "inbox_set_priority", priority: 0 }],
    ["Inbox stack 4 sets High", { key: "4" }, { view: "inbox", isInboxStack: true }, { type: "inbox_set_priority", priority: 1 }],
    ["Inbox stack 5 sets Medium", { key: "5" }, { view: "inbox", isInboxStack: true }, { type: "inbox_set_priority", priority: 2 }],
    ["Inbox stack 6 sets Low", { key: "6" }, { view: "inbox", isInboxStack: true }, { type: "inbox_set_priority", priority: 3 }],
    ["Inbox stack E opens epic picker", { key: "e" }, { view: "inbox", isInboxStack: true, focusedId: "t1" }, { type: "open_picker", field: "epic", targetIds: ["t1"], source: "focused" }],
    ["Inbox stack L opens labels picker", { key: "l" }, { view: "inbox", isInboxStack: true, focusedId: "t1" }, { type: "open_picker", field: "labels", targetIds: ["t1"], source: "focused" }],

    // Guards: editable, IME, modifiers, modal open
    ["Ignored while typing in input", { key: "c" }, { isEditable: true }, null],
    ["Ignored during IME isComposing", { key: "c", isComposing: true }, {}, null],
    ["Ignored during IME keyCode 229", { key: "c", keyCode: 229 }, {}, null],
    ["Single-key ignored with Cmd", { key: "c", metaKey: true }, {}, null],
    ["Single-key ignored with Ctrl", { key: "c", ctrlKey: true }, {}, null],
    ["Single-key ignored with Alt", { key: "c", altKey: true }, {}, null],
    ["Single-key ignored while modal open", { key: "c" }, { modalOpen: true }, null],
    ["Single-key ignored while popover open", { key: "s" }, { popoverOpen: true }, null],
  ])("%s", (_name, event, ctxPatch, expected) => {
    expect(resolveShortcut(event, { ...baseCtx, ...ctxPatch })).toEqual(expected);
  });
});
