export type ActiveLayout = "board" | "list";
export type ActiveGroup = "status" | "epic" | "priority" | "none";
export type ActiveOrder = "priority" | "updated" | "created";
export type InboxLayout = "stack" | "list";
export type VisibleRowProp = "priority" | "epic" | "labels" | "agent" | "age";

export interface UiPrefs {
  sidebarCollapsed: boolean;
  splitWidth: number | null;
  lastRepo: string | null;
  activeLayout: ActiveLayout;
  inboxLayout: InboxLayout;
  activeGroup: ActiveGroup;
  activeOrder: ActiveOrder;
  showHoldCol: boolean;
  visibleProps: Record<VisibleRowProp, boolean>;
}

export const UI_STORAGE_KEY = "tuhdoo.ui.v1";
export const SPLIT_MIN_WIDTH = 400;
export const SPLIT_MAX_WIDTH = 620;

export const DEFAULT_UI_PREFS: UiPrefs = {
  sidebarCollapsed: false,
  splitWidth: null,
  lastRepo: null,
  activeLayout: "board",
  inboxLayout: "stack",
  activeGroup: "status",
  activeOrder: "priority",
  showHoldCol: false,
  visibleProps: {
    priority: true,
    epic: true,
    labels: true,
    agent: true,
    age: true,
  },
};

const VALID_ACTIVE_LAYOUTS = new Set<string>(["board", "list"]);
const VALID_INBOX_LAYOUTS = new Set<string>(["stack", "list"]);
const VALID_GROUPS = new Set<string>(["status", "epic", "priority", "none"]);
const VALID_ORDERS = new Set<string>(["priority", "updated", "created"]);
const VISIBLE_PROP_KEYS: readonly VisibleRowProp[] = ["priority", "epic", "labels", "agent", "age"];

function clampSplitWidth(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.round(Math.min(SPLIT_MAX_WIDTH, Math.max(SPLIT_MIN_WIDTH, value)));
}

export function parseUiPrefs(raw: string | null): UiPrefs {
  if (!raw) return { ...DEFAULT_UI_PREFS, visibleProps: { ...DEFAULT_UI_PREFS.visibleProps } };
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_UI_PREFS, visibleProps: { ...DEFAULT_UI_PREFS.visibleProps } };
    }
    const rawProps =
      parsed.visibleProps && typeof parsed.visibleProps === "object"
        ? (parsed.visibleProps as Record<string, unknown>)
        : {};
    const visibleProps: Record<VisibleRowProp, boolean> = { ...DEFAULT_UI_PREFS.visibleProps };
    for (const key of VISIBLE_PROP_KEYS) {
      if (typeof rawProps[key] === "boolean") {
        visibleProps[key] = rawProps[key];
      }
    }
    return {
      sidebarCollapsed:
        typeof parsed.sidebarCollapsed === "boolean"
          ? parsed.sidebarCollapsed
          : DEFAULT_UI_PREFS.sidebarCollapsed,
      splitWidth: clampSplitWidth(parsed.splitWidth),
      lastRepo:
        typeof parsed.lastRepo === "string" && parsed.lastRepo.trim().length > 0
          ? parsed.lastRepo.trim()
          : null,
      activeLayout:
        typeof parsed.activeLayout === "string" && VALID_ACTIVE_LAYOUTS.has(parsed.activeLayout)
          ? (parsed.activeLayout as ActiveLayout)
          : DEFAULT_UI_PREFS.activeLayout,
      inboxLayout:
        typeof parsed.inboxLayout === "string" && VALID_INBOX_LAYOUTS.has(parsed.inboxLayout)
          ? (parsed.inboxLayout as InboxLayout)
          : DEFAULT_UI_PREFS.inboxLayout,
      activeGroup:
        typeof parsed.activeGroup === "string" && VALID_GROUPS.has(parsed.activeGroup)
          ? (parsed.activeGroup as ActiveGroup)
          : DEFAULT_UI_PREFS.activeGroup,
      activeOrder:
        typeof parsed.activeOrder === "string" && VALID_ORDERS.has(parsed.activeOrder)
          ? (parsed.activeOrder as ActiveOrder)
          : DEFAULT_UI_PREFS.activeOrder,
      showHoldCol:
        typeof parsed.showHoldCol === "boolean"
          ? parsed.showHoldCol
          : DEFAULT_UI_PREFS.showHoldCol,
      visibleProps,
    };
  } catch {
    return { ...DEFAULT_UI_PREFS, visibleProps: { ...DEFAULT_UI_PREFS.visibleProps } };
  }
}

export function loadUiPrefs(): UiPrefs {
  if (typeof localStorage === "undefined") {
    return { ...DEFAULT_UI_PREFS, visibleProps: { ...DEFAULT_UI_PREFS.visibleProps } };
  }
  try {
    return parseUiPrefs(localStorage.getItem(UI_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_UI_PREFS, visibleProps: { ...DEFAULT_UI_PREFS.visibleProps } };
  }
}

export function saveUiPrefs(patch: Partial<UiPrefs>): UiPrefs {
  const current = loadUiPrefs();
  const next: UiPrefs = {
    ...current,
    ...patch,
    splitWidth: patch.splitWidth !== undefined ? clampSplitWidth(patch.splitWidth) : current.splitWidth,
    visibleProps: patch.visibleProps
      ? { ...current.visibleProps, ...patch.visibleProps }
      : current.visibleProps,
  };
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(UI_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }
  return next;
}
