import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { AppearanceState, PersistedAppearance } from "../../lib/appearance";
import { formatRepoDisplayName } from "../../lib/repoName";
import { buildDockScopes, loadRepoMru } from "../../lib/repoOrder";
import {
  currentBrowserUrl,
  formatRoute,
  parseRoute,
  readBackgroundUrl,
  resolveEpicRouteRepo,
  type AppRoute,
  type InboxRoute,
  type NavigableRoute,
} from "../../lib/router";
import {
  isEditableElement,
  resolveShortcut,
  type ShortcutTargetSource,
  type ShortcutViewKind,
} from "../../lib/shortcuts";
import type {
  EpicPatchFields,
  PatchEpicOptions,
  PatchTasksOptions,
  StoreSnapshot,
  TaskPatchFields,
} from "../../lib/store";
import {
  BOARD_STATUS_LABELS,
  getInboxTasks,
  nextBoardColumnStatus,
  selectVisualRange,
  sortNeedsYouTasks,
  stepVisualFocus,
} from "../../lib/tasks";
import {
  SPLIT_MAX_WIDTH,
  SPLIT_MIN_WIDTH,
  loadUiPrefs,
  saveUiPrefs,
  type UiPrefs,
} from "../../lib/uiPrefs";
import {
  PRIORITIES,
  PRIORITY_LABELS,
  defaultLabelColor,
  normalizeLabel,
  type EpicStatus,
  type EpicView,
  type LabelView,
  type Priority,
  type RepoView,
  type TaskDetail as TaskDetailModel,
  type TaskStatus,
  type TaskView,
} from "../../types";
import { AppearancePopover } from "../overlays/AppearancePopover";
import { AttachRepoModal } from "../overlays/AttachRepoModal";
import { AuthModal } from "../overlays/AuthModal";
import { BlockedReasonPopover } from "../overlays/BlockedReasonPopover";
import {
  CommandPalette,
  buildTaskShareUrl,
  type PaletteMode,
} from "../overlays/CommandPalette";
import { ConfirmDialog } from "../overlays/ConfirmDialog";
import { EpicModal } from "../overlays/EpicModal";
import {
  Picker,
  useDialogFocus,
  useIsPhone,
  useIsTablet,
  type PickerOption,
} from "../overlays/Picker";
import { QuickCaptureModal } from "../overlays/QuickCaptureModal";
import {
  CLOSED_REPO_DOCK,
  REPO_DOCK_PEEK_MS,
  RepoDock,
  openRepoDockPeek,
  reconcileRepoDockState,
  reduceRepoDockKeyDown,
  reduceRepoDockKeyUp,
  type RepoDockState,
} from "../overlays/RepoDock";
import { ShortcutsModal } from "../overlays/ShortcutsModal";
import { SyncPopover } from "../overlays/SyncPopover";
import { Button } from "../primitives/Button";
import { EmptyState } from "../primitives/EmptyState";
import {
  BrandMark,
  EpicIcon,
  PlusIcon,
  PriorityIcon,
  SearchIcon,
  SidebarIcon,
  StatusIcon,
} from "../primitives/Icons";
import { Kbd } from "../primitives/Kbd";
import { ToastStack } from "../primitives/ToastStack";
import { Tooltip } from "../primitives/Tooltip";
import { BulkActionBar } from "../tasks/BulkActionBar";
import {
  TaskDetail,
  type FocusComposerRequest,
  type TaskDetailController,
} from "../tasks/TaskDetail";
import { ActiveView } from "../views/ActiveView";
import { DoneView } from "../views/DoneView";
import { EpicDetailView, type EpicDetailController } from "../views/EpicDetailView";
import { EpicsView } from "../views/EpicsView";
import { HoldView } from "../views/HoldView";
import { InboxView } from "../views/InboxView";
import { NowView } from "../views/NowView";
import { SettingsView } from "../views/SettingsView";
import { MobileHeader } from "./MobileHeader";
import { MobileTabBar } from "./MobileTabBar";
import { ShortcutsTrigger } from "./ShortcutsTrigger";
import { Sidebar } from "./Sidebar";

const ALL_STATUSES: readonly TaskStatus[] = [
  "inbox",
  "ready",
  "in_progress",
  "blocked",
  "on_hold",
  "done",
  "cancelled",
];

interface TaskPickerState {
  field: "status" | "priority" | "epic" | "labels";
  taskIds: string[];
  anchor: HTMLElement | null;
  fromKeyboard?: boolean;
}

interface BlockedPromptState {
  tasks: TaskView[];
  anchor: HTMLElement | null;
}

interface ConfirmPromptState {
  title: string;
  body: string;
  confirmLabel: string;
  danger: boolean;
  onConfirm: () => Promise<void> | void;
  onCancel?: () => void;
}

interface AppShellProps {
  route: AppRoute;
  bgHistoryVersion: number;
  store: StoreSnapshot;
  appearance: AppearanceState;
  onUpdateAppearance: (patch: Partial<PersistedAppearance>) => void;
  onNavigate: (route: NavigableRoute, options?: { replace?: boolean }) => void;
  onSelectScope: (scope: string) => void;
  onRetrySync: (repoId: string) => void;
  onRetryConnect: () => void;
  onSignIn: (token: string) => Promise<void>;
  onPatchTask: (
    taskId: string,
    patch: TaskPatchFields,
    options?: PatchTasksOptions,
  ) => Promise<boolean>;
  onPatchTasks: (
    taskIds: string[],
    patchFor: (task: TaskView) => TaskPatchFields,
    options?: PatchTasksOptions,
  ) => Promise<boolean>;
  onCreateTask: (body: {
    repo: string;
    title: string;
    description?: string;
    status?: TaskStatus;
    priority?: Priority | null;
    epic_id?: string | null;
    labels?: string[];
  }) => Promise<unknown>;
  onUpsertLabel: (body: { repo: string; name: string; color?: string }) => Promise<LabelView>;
  onDeleteLabel: (repoId: string, name: string) => Promise<void>;
  onCreateEpic: (body: {
    repo: string;
    title: string;
    description?: string;
    status?: EpicStatus;
    priority?: Priority | null;
    color?: string | null;
  }) => Promise<EpicView>;
  onPatchEpic: (
    epicId: string,
    repoId: string,
    patch: EpicPatchFields,
    options?: PatchEpicOptions,
  ) => Promise<boolean>;
  onAddEpicNote: (
    epicId: string,
    body: { repo?: string; actor?: string; is_agent?: boolean; body: string },
  ) => Promise<unknown>;
  onAttachRepo: (path: string) => Promise<RepoView>;
  onPatchRepo: (
    repoId: string,
    body: { color?: string | null; ledger_remote?: string | null },
  ) => Promise<RepoView>;
  onMoveRepo: (repoId: string, delta: -1 | 1) => void;
  onReorderRepos: (order: string[]) => void;
  onResetRepoOrder: () => void;
  onAddTaskNote: (
    taskId: string,
    body: { repo?: string; actor?: string; is_agent?: boolean; body: string },
    options?: { silent?: boolean },
  ) => Promise<unknown>;
  onSignOut: () => void;
  onDismissToast: (id: number) => void;
  onPushToast: (message: string) => void;
  onPushErrorToast: (message: string, subtext?: string) => void;
}

function clampSplitWidth(px: number): number {
  return Math.round(Math.min(SPLIT_MAX_WIDTH, Math.max(SPLIT_MIN_WIDTH, px)));
}

function isVisibleAnchor(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function resolvePickerAnchor(
  source: ShortcutTargetSource,
  taskIds: readonly string[],
  field: "status" | "priority" | "epic" | "labels",
): HTMLElement | null {
  if (source === "selection") {
    const bulkBtn = document.querySelector<HTMLElement>(`.bulk-bar [data-bulk-action="${field}"]`);
    if (isVisibleAnchor(bulkBtn)) return bulkBtn;
    const bulkBar = document.querySelector<HTMLElement>(".bulk-bar");
    if (isVisibleAnchor(bulkBar)) return bulkBar;
  }

  const primaryId = taskIds[0];
  if (primaryId && source === "focused") {
    const selectorBase = `[data-task-ulid="${CSS.escape(primaryId)}"]`;
    const propEl = document.querySelector<HTMLElement>(
      `${selectorBase} [data-prop-anchor="${field}"]`,
    );
    if (isVisibleAnchor(propEl)) return propEl;
    const statusEl = document.querySelector<HTMLElement>(
      `${selectorBase} [data-prop-anchor="status"]`,
    );
    if (isVisibleAnchor(statusEl)) return statusEl;
    const rowEl = document.querySelector<HTMLElement>(selectorBase);
    if (isVisibleAnchor(rowEl)) return rowEl;
  }

  const detailProp = document.querySelector<HTMLElement>(
    `.task-detail-root [data-prop-anchor="${field}"]`,
  );
  if (isVisibleAnchor(detailProp)) return detailProp;

  if (primaryId) {
    const rowEl = document.querySelector<HTMLElement>(`[data-task-ulid="${CSS.escape(primaryId)}"]`);
    if (isVisibleAnchor(rowEl)) return rowEl;
  }

  return null;
}

function resolveBackgroundFromHistory(): NavigableRoute {
  if (typeof window === "undefined") return { kind: "active" };
  const bgUrl = readBackgroundUrl(window.history.state);
  const parsed = bgUrl ? parseRoute(bgUrl) : null;
  if (parsed && parsed.kind !== "not_found" && parsed.kind !== "task") {
    return parsed;
  }
  return { kind: "active" };
}

function routeHeading(route: AppRoute, store: StoreSnapshot): string {
  switch (route.kind) {
    case "now":
      return "Now";
    case "inbox":
      return "Inbox";
    case "active":
      return "Active";
    case "epics":
      return "Epics";
    case "epic": {
      const epic =
        "displayId" in route
          ? store.activeEpic?.repo_id === route.repo &&
            store.activeEpic.display_id.toLowerCase() === route.displayId.toLowerCase()
            ? store.activeEpic
            : store.epics.find(
                (e) =>
                  e.repo_id === route.repo &&
                  e.display_id.toLowerCase() === route.displayId.toLowerCase(),
              )
          : store.activeEpic?.id === route.id
            ? store.activeEpic
            : store.epics.find((e) => e.id === route.id);
      return epic ? epic.title : "displayId" in route ? route.displayId : "Epic";
    }
    case "hold":
      return "On hold";
    case "done":
      return "Done";
    case "settings":
      return "Settings";
    case "task":
      return route.displayId;
    case "not_found":
      return "Not found";
  }
}

function routeQueryBadges(_route: AppRoute): Array<{ key: string; value: string }> {
  return [];
}

export function AppShell({
  route,
  bgHistoryVersion,
  store,
  appearance,
  onUpdateAppearance,
  onNavigate,
  onSelectScope,
  onRetrySync,
  onRetryConnect,
  onSignIn,
  onPatchTask,
  onPatchTasks,
  onCreateTask,
  onUpsertLabel,
  onDeleteLabel,
  onCreateEpic,
  onPatchEpic,
  onAddEpicNote,
  onAttachRepo,
  onPatchRepo,
  onMoveRepo,
  onReorderRepos,
  onResetRepoOrder,
  onAddTaskNote,
  onSignOut,
  onDismissToast,
  onPushToast,
  onPushErrorToast,
}: AppShellProps) {
  const isPhone = useIsPhone();
  const isTablet = useIsTablet();
  const [uiPrefs, setUiPrefs] = useState<UiPrefs>(() => loadUiPrefs());
  const [tabletDrawerOpen, setTabletDrawerOpen] = useState(false);
  const [tabletDrawerTrigger, setTabletDrawerTrigger] = useState<HTMLElement | null>(null);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [mobileSelectMode, setMobileSelectMode] = useState(false);
  const [repoSwitcherOpen, setRepoSwitcherOpen] = useState(false);
  const [syncAnchor, setSyncAnchor] = useState<HTMLElement | null>(null);
  const [appearanceAnchor, setAppearanceAnchor] = useState<HTMLElement | null>(null);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteMode, setPaletteMode] = useState<PaletteMode>("command");
  const [paletteInitialQuery, setPaletteInitialQuery] = useState("");
  const [captureOpen, setCaptureOpen] = useState(false);
  const [epicModalOpen, setEpicModalOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [repoDock, setRepoDock] = useState<RepoDockState>(CLOSED_REPO_DOCK);
  const repoDockRef = useRef<RepoDockState>(CLOSED_REPO_DOCK);
  const repoDockPeekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [taskPicker, setTaskPicker] = useState<TaskPickerState | null>(null);
  const [blockedPrompt, setBlockedPrompt] = useState<BlockedPromptState | null>(null);
  const [confirmPrompt, setConfirmPrompt] = useState<ConfirmPromptState | null>(null);

  const [focusedTaskId, setFocusedTaskId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [visualTaskIds, setVisualTaskIds] = useState<string[]>([]);
  const [activeTaskIds, setActiveTaskIds] = useState<string[]>([]);
  const [bgRouteTick, setBgRouteTick] = useState(0);
  const [overlayResetKey, setOverlayResetKey] = useState(0);
  const [focusComposerRequest, setFocusComposerRequest] = useState<FocusComposerRequest | null>(
    null,
  );
  const focusComposerSeqRef = useRef(0);

  const [draggingSplit, setDraggingSplit] = useState(false);
  const [dragSplitWidth, setDragSplitWidth] = useState<number | null>(null);
  const [measuredSplitWidth, setMeasuredSplitWidth] = useState<number>(
    () => loadUiPrefs().splitWidth ?? 480,
  );

  const [copiedCli, setCopiedCli] = useState(false);

  const selectionAnchorRef = useRef<string | null>(null);
  const pendingChordRef = useRef<"g" | null>(null);
  const chordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const taskDetailControllerRef = useRef<TaskDetailController | null>(null);
  const epicDetailControllerRef = useRef<EpicDetailController | null>(null);
  const splitPaneRef = useRef<HTMLElement | null>(null);
  const splitDragRef = useRef<{ startX: number; startWidth: number; latestWidth: number } | null>(null);
  const splitDragCleanupRef = useRef<(() => void) | null>(null);
  const confirmPromptRef = useRef<ConfirmPromptState | null>(confirmPrompt);
  confirmPromptRef.current = confirmPrompt;

  const updateUiPrefs = useCallback((patch: Partial<UiPrefs>) => {
    const next = saveUiPrefs(patch);
    setUiPrefs(next);
  }, []);

  const clearChord = useCallback(() => {
    pendingChordRef.current = null;
    if (chordTimerRef.current !== null) {
      clearTimeout(chordTimerRef.current);
      chordTimerRef.current = null;
    }
  }, []);

  const clearRepoDockPeek = useCallback(() => {
    if (repoDockPeekTimerRef.current !== null) {
      clearTimeout(repoDockPeekTimerRef.current);
      repoDockPeekTimerRef.current = null;
    }
  }, []);

  const setRepoDockSync = useCallback((next: RepoDockState) => {
    repoDockRef.current = next;
    setRepoDock(next);
  }, []);

  const closeRepoDock = useCallback(() => {
    clearRepoDockPeek();
    if (repoDockRef.current.open) {
      setRepoDockSync(CLOSED_REPO_DOCK);
    }
  }, [clearRepoDockPeek, setRepoDockSync]);

  useEffect(() => {
    return () => {
      clearChord();
      clearRepoDockPeek();
      splitDragCleanupRef.current?.();
    };
  }, [clearChord, clearRepoDockPeek]);

  const toggleSidebar = useCallback(
    (anchor?: HTMLElement | null) => {
      if (isTablet) {
        setTabletDrawerOpen((cur) => {
          const next = !cur;
          if (next) {
            setTabletDrawerTrigger(
              anchor ??
                (document.activeElement instanceof HTMLElement ? document.activeElement : null),
            );
          }
          return next;
        });
        return;
      }
      updateUiPrefs({ sidebarCollapsed: !uiPrefs.sidebarCollapsed });
    },
    [isTablet, uiPrefs.sidebarCollapsed, updateUiPrefs],
  );

  useEffect(() => {
    if (!isTablet && tabletDrawerOpen) {
      setTabletDrawerOpen(false);
    }
  }, [isTablet, tabletDrawerOpen]);

  useEffect(() => {
    if (!isPhone) {
      if (mobileMoreOpen) setMobileMoreOpen(false);
      if (mobileSelectMode) setMobileSelectMode(false);
    }
  }, [isPhone, mobileMoreOpen, mobileSelectMode]);

  const hasRepos = store.repos.length > 0;
  const openTask: TaskDetailModel | null = store.activeTask;
  const isFirstRunEmpty =
    store.loaded && !store.error && store.repos.length === 0 && route.kind !== "not_found";
  const isTaskRoute = route.kind === "task";
  const isFullTask = isTaskRoute && route.full && !isFirstRunEmpty;
  const isSplitTask = isTaskRoute && !route.full && !isFirstRunEmpty;

  const backgroundRoute = useMemo<AppRoute>(() => {
    void bgRouteTick;
    void bgHistoryVersion;
    if (route.kind === "task") {
      return resolveBackgroundFromHistory();
    }
    return route;
  }, [route, bgRouteTick, bgHistoryVersion]);

  const mainViewRoute = isFullTask ? route : backgroundRoute;
  const effectiveActiveLayout =
    mainViewRoute.kind === "active"
      ? (mainViewRoute.layout ?? uiPrefs.activeLayout)
      : uiPrefs.activeLayout;
  const effectiveInboxLayout =
    mainViewRoute.kind === "inbox"
      ? (mainViewRoute.view ?? uiPrefs.inboxLayout)
      : uiPrefs.inboxLayout;
  const supportsVisualList =
    mainViewRoute.kind === "active" ||
    mainViewRoute.kind === "now" ||
    mainViewRoute.kind === "inbox" ||
    mainViewRoute.kind === "epic" ||
    mainViewRoute.kind === "hold" ||
    mainViewRoute.kind === "done";
  const supportsSelection =
    mainViewRoute.kind === "active" ||
    mainViewRoute.kind === "epic" ||
    mainViewRoute.kind === "hold" ||
    mainViewRoute.kind === "done" ||
    (mainViewRoute.kind === "inbox" && effectiveInboxLayout === "list");

  const explicitRepo =
    "repo" in mainViewRoute &&
    mainViewRoute.kind !== "task" &&
    !(mainViewRoute.kind === "epic" && "displayId" in mainViewRoute)
      ? mainViewRoute.repo
      : undefined;

  const anyPopoverOpen = Boolean(
    repoSwitcherOpen ||
      syncAnchor ||
      appearanceAnchor ||
      taskPicker ||
      blockedPrompt ||
      mobileMoreOpen,
  );
  const otherModalOpen = Boolean(
    store.authRequired ||
      paletteOpen ||
      captureOpen ||
      epicModalOpen ||
      attachOpen ||
      confirmPrompt ||
      repoDock.open,
  );
  const anyModalOpen = otherModalOpen || shortcutsOpen;

  const activeEpicRouteKey =
    mainViewRoute.kind === "epic"
      ? "displayId" in mainViewRoute
        ? `${mainViewRoute.repo}/${mainViewRoute.displayId}`
        : mainViewRoute.id
      : "";

  // Clear selection and focus when scope, primary view kind, or active epic changes.
  useEffect(() => {
    setSelectedIds(new Set());
    selectionAnchorRef.current = null;
    setFocusedTaskId(null);
    setMobileSelectMode(false);
  }, [store.scope, mainViewRoute.kind, activeEpicRouteKey]);

  // Clear visual/active task lists when leaving views that report them.
  useEffect(() => {
    if (!supportsVisualList) {
      setVisualTaskIds([]);
      setActiveTaskIds([]);
    }
  }, [supportsVisualList]);

  // Clear selection when entering a mode that does not support bulk selection.
  useEffect(() => {
    if (!supportsSelection) {
      setSelectedIds(new Set());
      selectionAnchorRef.current = null;
      setMobileSelectMode(false);
    }
  }, [supportsSelection]);

  // Prune selected IDs against tasks still visible in the current selectable view.
  useEffect(() => {
    if (selectedIds.size === 0 || !supportsSelection) return;
    const valid = new Set(activeTaskIds);
    let changed = false;
    const next = new Set<string>();
    for (const id of selectedIds) {
      if (valid.has(id)) next.add(id);
      else changed = true;
    }
    if (changed) {
      setSelectedIds(next);
      if (next.size === 0) {
        selectionAnchorRef.current = null;
      }
    }
  }, [supportsSelection, activeTaskIds, selectedIds]);

  // Prune focusedTaskId when it is no longer in visualTaskIds (unless open).
  // InboxView synchronizes focus directly against live inbox items to preserve Undo refocus.
  const shouldPruneFocus = supportsVisualList && mainViewRoute.kind !== "inbox";
  useEffect(() => {
    if (!shouldPruneFocus || !focusedTaskId) return;
    if (openTask?.id === focusedTaskId) return;
    if (!visualTaskIds.includes(focusedTaskId)) {
      setFocusedTaskId(null);
    }
  }, [shouldPruneFocus, focusedTaskId, visualTaskIds, openTask?.id]);

  // Clear pending composer focus request once no task route is open.
  useEffect(() => {
    if (route.kind !== "task") {
      setFocusComposerRequest(null);
    }
  }, [route.kind]);

  // Keep focusedTaskId synced when opening a task directly.
  useEffect(() => {
    if (openTask?.id) {
      setFocusedTaskId(openTask.id);
    }
  }, [openTask?.id]);

  const isOverlayTaskPane = (isTablet || isPhone) && isSplitTask && route.kind === "task";
  const hasAnyNestedDomDialog = Boolean(anyPopoverOpen || anyModalOpen || tabletDrawerOpen);

  useDialogFocus({
    open: isOverlayTaskPane,
    trapActive: isOverlayTaskPane && !hasAnyNestedDomDialog,
    containerRef: splitPaneRef,
    skipAutoFocus: isPhone,
  });

  // Observe split-pane width so aria-valuenow always reflects the live rendered width.
  useEffect(() => {
    if (!isSplitTask || !splitPaneRef.current) return;
    const el = splitPaneRef.current;
    const updateWidth = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setMeasuredSplitWidth(clampSplitWidth(w));
    };
    updateWidth();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isSplitTask, uiPrefs.splitWidth]);

  useEffect(() => {
    if (!store.authRequired) return;
    setOverlayResetKey((k) => k + 1);
    setTabletDrawerOpen(false);
    setMobileMoreOpen(false);
    setMobileSelectMode(false);
    setRepoSwitcherOpen(false);
    setSyncAnchor(null);
    setAppearanceAnchor(null);
    setTaskPicker(null);
    setBlockedPrompt(null);
    confirmPromptRef.current?.onCancel?.();
    setConfirmPrompt(null);
    setPaletteOpen(false);
    setCaptureOpen(false);
    setEpicModalOpen(false);
    setAttachOpen(false);
    setShortcutsOpen(false);
    closeRepoDock();
  }, [store.authRequired, closeRepoDock]);

  const findTasks = useCallback(
    (ids: readonly string[]): TaskView[] => {
      const out: TaskView[] = [];
      for (const id of ids) {
        const match =
          store.tasks.find((t) => t.id === id) ??
          (store.activeTask?.id === id ? store.activeTask : null) ??
          store.activeEpic?.tasks.find((t) => t.id === id) ??
          null;
        if (match) out.push(match);
      }
      return out;
    },
    [store.tasks, store.activeTask, store.activeEpic],
  );

  const describeTasks = (tasks: readonly TaskView[]) =>
    tasks.length === 1 ? tasks[0].display_id : `${tasks.length} tasks`;

  // Carry any unsaved title, description, or blocked-reason text in the same PATCH.
  const patchTasksWithPendingText = useCallback(
    async (
      taskIds: string[],
      patchFor: (task: TaskView) => TaskPatchFields,
      options?: PatchTasksOptions,
    ): Promise<boolean> => {
      const activeId = store.activeTask?.id ?? null;
      const pendingText =
        activeId && taskIds.includes(activeId)
          ? (taskDetailControllerRef.current?.getPendingTextPatch() ?? {})
          : {};
      const hasPending = Boolean(activeId && Object.keys(pendingText).length > 0);

      if (hasPending && activeId) {
        taskDetailControllerRef.current?.markTextFieldsInFlight(activeId, pendingText, true);
      }
      try {
        const ok = await onPatchTasks(
          taskIds,
          (task) => {
            const propPatch = patchFor(task);
            if (hasPending && task.id === activeId) {
              return { ...pendingText, ...propPatch };
            }
            return propPatch;
          },
          options,
        );

        if (ok && hasPending && activeId) {
          taskDetailControllerRef.current?.markTextFieldsSaved(activeId, pendingText);
        }
        return ok;
      } finally {
        if (hasPending && activeId) {
          taskDetailControllerRef.current?.markTextFieldsInFlight(activeId, pendingText, false);
        }
      }
    },
    [store.activeTask?.id, onPatchTasks],
  );

  const flushBeforeLeaveTask = useCallback(async (): Promise<boolean> => {
    const ctrl = taskDetailControllerRef.current;
    if (!ctrl) return true;
    return ctrl.flushPendingEdits();
  }, []);

  const flushBeforeLeaveEpic = useCallback(async (): Promise<boolean> => {
    const ctrl = epicDetailControllerRef.current;
    if (!ctrl) return true;
    return ctrl.flushPendingEdits();
  }, []);

  const navigateGuarded = useCallback(
    async (target: NavigableRoute, options?: { replace?: boolean }): Promise<boolean> => {
      const leavingCurrentTask =
        route.kind === "task" &&
        (target.kind !== "task" ||
          target.repo !== route.repo ||
          target.displayId !== route.displayId);
      if (leavingCurrentTask) {
        const ok = await flushBeforeLeaveTask();
        if (!ok) return false;
      }
      const leavingCurrentEpic =
        mainViewRoute.kind === "epic" &&
        target.kind !== "task" &&
        (target.kind !== "epic" || formatRoute(target) !== formatRoute(mainViewRoute));
      if (leavingCurrentEpic) {
        const ok = await flushBeforeLeaveEpic();
        if (!ok) return false;
      }
      onNavigate(target, options);
      return true;
    },
    [route, mainViewRoute, flushBeforeLeaveTask, flushBeforeLeaveEpic, onNavigate],
  );

  const handleSelectScopeGuarded = useCallback(
    (nextScope: string) => {
      if (route.kind === "task" && nextScope !== "all" && nextScope !== route.repo) {
        void (async () => {
          const taskOk = await flushBeforeLeaveTask();
          if (!taskOk) return;
          if (!route.full && mainViewRoute.kind === "epic") {
            const epicOk = await flushBeforeLeaveEpic();
            if (!epicOk) return;
          }
          onSelectScope(nextScope);
        })();
        return;
      }
      if (route.kind === "epic") {
        const epicRepo = resolveEpicRouteRepo(route, store.activeEpic?.repo_id);
        if (nextScope !== "all" && epicRepo && nextScope !== epicRepo) {
          void flushBeforeLeaveEpic().then((ok) => {
            if (ok) onSelectScope(nextScope);
          });
          return;
        }
      }
      onSelectScope(nextScope);
    },
    [
      route,
      mainViewRoute.kind,
      store.activeEpic?.repo_id,
      flushBeforeLeaveTask,
      flushBeforeLeaveEpic,
      onSelectScope,
    ],
  );

  useEffect(() => {
    const next = reconcileRepoDockState(repoDockRef.current, store.repos);
    if (next !== repoDockRef.current) {
      if (!next.open) clearRepoDockPeek();
      setRepoDockSync(next);
    }
  }, [store.repos, clearRepoDockPeek, setRepoDockSync]);

  const commitRepoDockScope = useCallback(
    (targetScope: string) => {
      closeRepoDock();
      if (store.repos.length === 0) return;
      const valid =
        targetScope === "all" || store.repos.some((repo) => repo.id === targetScope);
      if (!valid) return;
      if (targetScope !== store.scope) {
        handleSelectScopeGuarded(targetScope);
      }
    },
    [closeRepoDock, store.repos, store.scope, handleSelectScopeGuarded],
  );

  const repoDockGuardRef = useRef({
    authRequired: store.authRequired,
    overlayOpen: false,
    currentScope: store.scope,
    repos: store.repos,
    repoMru: store.repoMru,
    commitScope: commitRepoDockScope,
    clearChord,
  });
  repoDockGuardRef.current = {
    authRequired: store.authRequired,
    overlayOpen: Boolean(anyModalOpen || anyPopoverOpen || tabletDrawerOpen),
    currentScope: store.scope,
    repos: store.repos,
    repoMru: store.repoMru,
    commitScope: commitRepoDockScope,
    clearChord,
  };

  useEffect(() => {
    const computeCanOpen = (target: EventTarget | null): boolean => {
      const guard = repoDockGuardRef.current;
      if (guard.authRequired || guard.overlayOpen) return false;
      if (typeof document !== "undefined" && document.hidden) return false;
      if (isEditableElement(target)) return false;
      const domOverlayOpen = Boolean(
        document.querySelector(
          '[role="dialog"]:not(.split-pane):not(.sidebar):not(.repo-dock), [role="alertdialog"]',
        ),
      );
      return !domOverlayOpen;
    };

    const buildScopes = (): string[] => {
      const guard = repoDockGuardRef.current;
      const storedMru = loadRepoMru();
      const mru = storedMru.length > 0 ? storedMru : guard.repoMru;
      return buildDockScopes(guard.repos, guard.currentScope, mru);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const guard = repoDockGuardRef.current;
      const prev = repoDockRef.current;
      const transition = reduceRepoDockKeyDown(
        prev,
        {
          key: e.key,
          altKey: e.altKey,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          shiftKey: e.shiftKey,
          repeat: e.repeat,
          isComposing: e.isComposing,
          keyCode: e.keyCode,
        },
        {
          canOpen: computeCanOpen(e.target),
          currentScope: guard.currentScope,
          buildScopes,
        },
      );

      if (transition.peekAction === "cancel") {
        clearRepoDockPeek();
      } else if (transition.peekAction === "start") {
        clearRepoDockPeek();
        repoDockPeekTimerRef.current = setTimeout(() => {
          repoDockPeekTimerRef.current = null;
          const liveGuard = repoDockGuardRef.current;
          const next = openRepoDockPeek(repoDockRef.current, {
            canOpen: computeCanOpen(document.activeElement),
            currentScope: liveGuard.currentScope,
            buildScopes,
          });
          if (next !== repoDockRef.current) {
            liveGuard.clearChord();
            setRepoDockSync(next);
          }
        }, REPO_DOCK_PEEK_MS);
      }

      if (transition.consumed) {
        e.preventDefault();
        e.stopPropagation();
      }

      if (transition.state !== prev) {
        if (transition.state.open) {
          guard.clearChord();
        }
        setRepoDockSync(transition.state);
      }

      if (transition.commitScope) {
        guard.commitScope(transition.commitScope);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const prev = repoDockRef.current;
      const transition = reduceRepoDockKeyUp(prev, { key: e.key });

      if (transition.peekAction === "cancel") {
        clearRepoDockPeek();
      }

      if (transition.consumed) {
        e.preventDefault();
        e.stopPropagation();
      }

      if (transition.state !== prev) {
        setRepoDockSync(transition.state);
      }

      if (transition.commitScope) {
        repoDockGuardRef.current.commitScope(transition.commitScope);
      }
    };

    const onWindowBlur = () => {
      closeRepoDock();
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        closeRepoDock();
      }
    };

    const onPointerDown = () => {
      clearRepoDockPeek();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [clearRepoDockPeek, closeRepoDock, setRepoDockSync]);

  const closeTaskPane = useCallback(async () => {
    const ok = await flushBeforeLeaveTask();
    if (!ok) return;
    const bg = resolveBackgroundFromHistory();
    onNavigate(bg);
  }, [flushBeforeLeaveTask, onNavigate]);

  const toggleFullPage = useCallback(async () => {
    if (route.kind !== "task") return;
    const ok = await flushBeforeLeaveTask();
    if (!ok) return;
    if (!route.full && mainViewRoute.kind === "epic") {
      const epicOk = await flushBeforeLeaveEpic();
      if (!epicOk) return;
    }
    onNavigate({ ...route, full: !route.full }, { replace: true });
  }, [route, mainViewRoute.kind, flushBeforeLeaveTask, flushBeforeLeaveEpic, onNavigate]);

  const handleOpenTask = useCallback(
    (task: TaskView, full: boolean) => {
      setFocusComposerRequest(null);
      void navigateGuarded({
        kind: "task",
        repo: task.repo_id,
        displayId: task.display_id,
        full,
      });
    },
    [navigateGuarded],
  );

  const handleUpdateViewRoute = useCallback(
    (nextView: NavigableRoute, options?: { replace?: boolean }) => {
      if (route.kind === "task" && !route.full) {
        const nextBgUrl = formatRoute(nextView);
        window.history.replaceState({ backgroundUrl: nextBgUrl }, "", currentBrowserUrl());
        setBgRouteTick((n) => n + 1);
        return;
      }
      onNavigate(nextView, options);
    },
    [route, onNavigate],
  );

  const handleUpdateInboxRoute = useCallback(
    (nextInbox: InboxRoute, options?: { replace?: boolean }) => {
      if (route.kind === "task" && !route.full) {
        const nextBgUrl = formatRoute(nextInbox);
        window.history.replaceState({ backgroundUrl: nextBgUrl }, "", currentBrowserUrl());
        setBgRouteTick((n) => n + 1);
        return;
      }
      onNavigate(nextInbox, options);
    },
    [route, onNavigate],
  );

  const handleFocusComposerHandled = useCallback((seq: number) => {
    setFocusComposerRequest((cur) => (cur?.seq === seq ? null : cur));
  }, []);

  const handleAnswerTask = useCallback(
    (task: TaskView) => {
      focusComposerSeqRef.current += 1;
      const seq = focusComposerSeqRef.current;
      setFocusComposerRequest({ taskId: task.id, seq });
      setFocusedTaskId(task.id);
      if (route.kind === "task" && openTask?.id === task.id) {
        taskDetailControllerRef.current?.focusComposer();
        return;
      }
      void navigateGuarded({
        kind: "task",
        repo: task.repo_id,
        displayId: task.display_id,
        full: false,
      }).then((moved) => {
        if (!moved) {
          setFocusComposerRequest((cur) => (cur?.seq === seq ? null : cur));
        }
      });
    },
    [route.kind, openTask?.id, navigateGuarded],
  );

  const handleToggleSelect = useCallback(
    (taskId: string, shiftKey: boolean) => {
      setSelectedIds((cur) => {
        const next = new Set(cur);
        if (shiftKey && selectionAnchorRef.current) {
          const range = selectVisualRange(visualTaskIds, selectionAnchorRef.current, taskId);
          for (const id of range) next.add(id);
        } else {
          if (next.has(taskId)) next.delete(taskId);
          else next.add(taskId);
          selectionAnchorRef.current = next.size > 0 ? taskId : null;
        }
        return next;
      });
    },
    [visualTaskIds],
  );

  const handleToggleMobileSelectMode = useCallback(() => {
    setMobileSelectMode((cur) => {
      if (cur) {
        setSelectedIds(new Set());
        selectionAnchorRef.current = null;
      }
      return !cur;
    });
  }, []);

  const handleLongPressSelect = useCallback((taskId: string) => {
    setMobileSelectMode(true);
    setFocusedTaskId(taskId);
    setSelectedIds((cur) => {
      const next = new Set(cur);
      next.add(taskId);
      selectionAnchorRef.current = taskId;
      return next;
    });
  }, []);

  const applyStatusChange = useCallback(
    (
      taskIds: string[],
      status: TaskStatus,
      anchor: HTMLElement | null = null,
      options?: { nextFocusId?: string | null; onUndoFocusId?: string },
    ) => {
      const targets = findTasks(taskIds);
      if (targets.length === 0) return;

      const onUndo = options?.onUndoFocusId
        ? () => setFocusedTaskId(options.onUndoFocusId!)
        : undefined;

      if (status === "blocked") {
        setBlockedPrompt({ tasks: targets, anchor });
        return;
      }

      if (status === "ready" || status === "on_hold") {
        const claimed = targets.filter((t) => t.active_agent !== null);
        if (claimed.length > 0) {
          const destLabel = BOARD_STATUS_LABELS[status];
          const singleClaimed = claimed.length === 1 ? claimed[0] : null;
          const title = singleClaimed
            ? `Release ${singleClaimed.active_agent!.name}'s claim and move?`
            : `Release ${claimed.length} agents' claims and move?`;
          const body = singleClaimed
            ? `${singleClaimed.display_id} is currently claimed by ${singleClaimed.active_agent!.name} on ${singleClaimed.active_agent!.machine}. Moving it to ${destLabel} releases the claim so another agent can pick it up.`
            : `Moving ${targets.length} tasks to ${destLabel} will release ${claimed.length} active agent claims.`;
          setConfirmPrompt({
            title,
            body,
            confirmLabel: "Release and move",
            danger: false,
            onConfirm: async () => {
              setConfirmPrompt(null);
              if (options?.nextFocusId !== undefined) {
                setFocusedTaskId(options.nextFocusId);
              }
              const ok = await patchTasksWithPendingText(
                targets.map((t) => t.id),
                () => ({
                  status,
                  blocked_reason: null,
                  active_agent: null,
                }),
                {
                  toastMessage: `Moved ${describeTasks(targets)} to ${destLabel}`,
                  undoMessage: `Restored ${describeTasks(targets)}`,
                  onUndo,
                },
              );
              if (!ok && options?.onUndoFocusId) {
                setFocusedTaskId(options.onUndoFocusId);
              }
            },
          });
          return;
        }
      }

      if (options?.nextFocusId !== undefined) {
        setFocusedTaskId(options.nextFocusId);
      }

      const destLabel = BOARD_STATUS_LABELS[status];
      void patchTasksWithPendingText(
        targets.map((t) => t.id),
        () => ({ status }),
        {
          toastMessage: `Moved ${describeTasks(targets)} to ${destLabel}`,
          undoMessage: `Restored ${describeTasks(targets)}`,
          onUndo,
        },
      ).then((ok) => {
        if (!ok && options?.onUndoFocusId) {
          setFocusedTaskId(options.onUndoFocusId);
        }
      });
    },
    [findTasks, patchTasksWithPendingText],
  );

  const handleTriageAccept = useCallback(
    (task: TaskView, nextFocusId: string | null, anchor: HTMLElement | null) => {
      applyStatusChange([task.id], "ready", anchor, {
        nextFocusId,
        onUndoFocusId: task.id,
      });
    },
    [applyStatusChange],
  );

  const handleTriageHold = useCallback(
    (task: TaskView, nextFocusId: string | null, anchor: HTMLElement | null) => {
      applyStatusChange([task.id], "on_hold", anchor, {
        nextFocusId,
        onUndoFocusId: task.id,
      });
    },
    [applyStatusChange],
  );

  const handleTriageSetPriority = useCallback(
    (task: TaskView, priority: Priority) => {
      void patchTasksWithPendingText([task.id], () => ({ priority }), {
        toastMessage: `Set priority to ${PRIORITY_LABELS[priority]} on ${task.display_id}`,
        undoMessage: `Restored priority on ${task.display_id}`,
      });
    },
    [patchTasksWithPendingText],
  );

  const handleReleaseClaim = useCallback(
    (task: TaskView) => {
      if (!task.active_agent) return;
      const agentName = task.active_agent.name;
      void patchTasksWithPendingText(
        [task.id],
        () => ({ active_agent: null }),
        {
          toastMessage: `Released ${agentName} from ${task.display_id}`,
          undoMessage: `Restored ${agentName}'s claim on ${task.display_id}`,
        },
      );
    },
    [patchTasksWithPendingText],
  );

  const handlePostAndMarkReady = useCallback(
    async (
      task: TaskDetailModel,
      noteBody: string,
      onNotePosted: () => void,
    ): Promise<boolean> => {
      const execute = async (releaseClaim: boolean): Promise<boolean> => {
        try {
          await onAddTaskNote(task.id, { repo: task.repo_id, body: noteBody }, { silent: true });
          onNotePosted();
        } catch (err) {
          onPushErrorToast(
            `Couldn't post note on ${task.display_id}`,
            err instanceof Error ? err.message : String(err),
          );
          return false;
        }

        const ok = await patchTasksWithPendingText(
          [task.id],
          () => ({
            status: "ready",
            blocked_reason: null,
            ...(releaseClaim ? { active_agent: null } : {}),
          }),
          {
            toastMessage: `Posted note and marked ${task.display_id} ready`,
            undoMessage: `Restored ${task.display_id} status`,
          },
        );
        return ok;
      };

      if (task.active_agent) {
        return new Promise<boolean>((resolve) => {
          setConfirmPrompt({
            title: `Release ${task.active_agent!.name}'s claim and move?`,
            body: `${task.display_id} is currently claimed by ${task.active_agent!.name} on ${task.active_agent!.machine}. Marking it Ready releases the claim so any agent can pick it up.`,
            confirmLabel: "Post, release, and mark ready",
            danger: false,
            onConfirm: async () => {
              setConfirmPrompt(null);
              const done = await execute(true);
              resolve(done);
            },
            onCancel: () => {
              setConfirmPrompt(null);
              resolve(false);
            },
          });
        });
      }

      return execute(false);
    },
    [onAddTaskNote, onPushErrorToast, patchTasksWithPendingText],
  );

  const handleOpenTaskPicker = useCallback(
    (
      task: TaskView,
      field: "status" | "priority" | "epic" | "labels",
      anchor: HTMLElement | null = null,
    ) => {
      setTaskPicker({ field, taskIds: [task.id], anchor });
    },
    [],
  );

  const handleCopyTaskLink = useCallback(
    (task: TaskView) => {
      const url = buildTaskShareUrl(task);
      void navigator.clipboard
        ?.writeText(url)
        .then(() => onPushToast(`Copied link to ${task.display_id}`))
        .catch(() => onPushToast(`Link: ${url}`));
    },
    [onPushToast],
  );

  const handleStepTask = useCallback(
    (delta: 1 | -1) => {
      if (visualTaskIds.length === 0) return;
      const anchorId = focusedTaskId ?? openTask?.id ?? null;
      const nextId = stepVisualFocus(visualTaskIds, anchorId, delta);
      if (!nextId) return;

      const applyFocus = () => {
        setFocusedTaskId(nextId);
        const targetEl = document.querySelector<HTMLElement>(
          `[data-task-ulid="${CSS.escape(nextId)}"]`,
        );
        targetEl?.scrollIntoView({ block: "nearest" });
      };

      if (isSplitTask) {
        const nextTask = findTasks([nextId])[0];
        if (!nextTask) return;
        void navigateGuarded(
          {
            kind: "task",
            repo: nextTask.repo_id,
            displayId: nextTask.display_id,
            full: false,
          },
          { replace: true },
        ).then((moved) => {
          if (moved) applyFocus();
        });
        return;
      }

      applyFocus();
    },
    [visualTaskIds, focusedTaskId, openTask?.id, isSplitTask, findTasks, navigateGuarded],
  );

  const handleSearchMissing = useCallback((displayId: string) => {
    setPaletteInitialQuery(displayId);
    setPaletteMode("search");
    setPaletteOpen(true);
  }, []);

  // Split pane pointer drag & keyboard resize handlers
  const handleResizerPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !splitPaneRef.current) return;
    e.preventDefault();
    splitDragCleanupRef.current?.();
    const target = e.currentTarget;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // ignore synthetic pointer capture errors
    }
    const startX = e.clientX;
    const startWidth = splitPaneRef.current.getBoundingClientRect().width;
    const initialClamped = clampSplitWidth(startWidth);
    splitDragRef.current = { startX, startWidth, latestWidth: initialClamped };
    setDraggingSplit(true);
    setDragSplitWidth(initialClamped);

    const onMove = (ev: PointerEvent) => {
      if (!splitDragRef.current) return;
      const nextWidth = clampSplitWidth(
        splitDragRef.current.startWidth + (splitDragRef.current.startX - ev.clientX),
      );
      splitDragRef.current.latestWidth = nextWidth;
      setMeasuredSplitWidth(nextWidth);
      setDragSplitWidth(nextWidth);
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      splitDragCleanupRef.current = null;
    };

    const onEnd = () => {
      const finalWidth = splitDragRef.current?.latestWidth ?? null;
      splitDragRef.current = null;
      setDraggingSplit(false);
      setDragSplitWidth(null);
      cleanup();
      if (finalWidth !== null) {
        updateUiPrefs({ splitWidth: finalWidth });
      }
    };

    splitDragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };

  const handleResizerKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 60 : 20;
    const current = uiPrefs.splitWidth ?? measuredSplitWidth;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopPropagation();
      const next = clampSplitWidth(current + step);
      setMeasuredSplitWidth(next);
      updateUiPrefs({ splitWidth: next });
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      const next = clampSplitWidth(current - step);
      setMeasuredSplitWidth(next);
      updateUiPrefs({ splitWidth: next });
    } else if (e.key === "Home") {
      e.preventDefault();
      e.stopPropagation();
      setMeasuredSplitWidth(SPLIT_MAX_WIDTH);
      updateUiPrefs({ splitWidth: SPLIT_MAX_WIDTH });
    } else if (e.key === "End") {
      e.preventDefault();
      e.stopPropagation();
      setMeasuredSplitWidth(SPLIT_MIN_WIDTH);
      updateUiPrefs({ splitWidth: SPLIT_MIN_WIDTH });
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (store.authRequired) return;

      const domOverlayOpen = Boolean(
        document.querySelector('[role="dialog"]:not(.split-pane):not(.sidebar), [role="alertdialog"]'),
      );
      if (
        tabletDrawerOpen &&
        !anyPopoverOpen &&
        !anyModalOpen &&
        !domOverlayOpen &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        e.key === "[" &&
        !isEditableElement(e.target)
      ) {
        e.preventDefault();
        clearChord();
        setTabletDrawerOpen(false);
        return;
      }
      const activeEl = document.activeElement;
      const composerFocused =
        activeEl instanceof HTMLElement && activeEl.hasAttribute("data-note-composer");
      const effectiveView: ShortcutViewKind = (
        isSplitTask ? backgroundRoute.kind : route.kind
      ) as ShortcutViewKind;

      const action = resolveShortcut(
        {
          key: e.key,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          shiftKey: e.shiftKey,
          repeat: e.repeat,
          isComposing: e.isComposing,
          keyCode: e.keyCode,
        },
        {
          view: effectiveView,
          isBoard:
            !isFullTask &&
            mainViewRoute.kind === "active" &&
            effectiveActiveLayout === "board",
          isInboxStack:
            !isFullTask &&
            mainViewRoute.kind === "inbox" &&
            effectiveInboxLayout === "stack",
          isEditable: isEditableElement(e.target),
          modalOpen: anyModalOpen || tabletDrawerOpen || (!anyPopoverOpen && domOverlayOpen),
          shortcutsOpen: shortcutsOpen && !otherModalOpen && !tabletDrawerOpen,
          popoverOpen: anyPopoverOpen,
          splitPaneOpen: isSplitTask,
          composerOpen: composerFocused,
          hasRepos,
          selectedIds: Array.from(selectedIds),
          focusedId: focusedTaskId,
          openTaskId: openTask?.id ?? null,
          pendingChord: pendingChordRef.current,
        },
      );

      if (!action) return;

      switch (action.type) {
        case "open_palette":
          e.preventDefault();
          clearChord();
          setOverlayResetKey((k) => k + 1);
          setTabletDrawerOpen(false);
          setMobileMoreOpen(false);
          setRepoSwitcherOpen(false);
          setSyncAnchor(null);
          setAppearanceAnchor(null);
          setTaskPicker(null);
          setBlockedPrompt(null);
          confirmPromptRef.current?.onCancel?.();
          setConfirmPrompt(null);
          setCaptureOpen(false);
          setEpicModalOpen(false);
          setAttachOpen(false);
          setShortcutsOpen(false);
          closeRepoDock();
          setPaletteInitialQuery("");
          setPaletteMode(action.mode);
          setPaletteOpen(true);
          break;
        case "open_capture":
          e.preventDefault();
          clearChord();
          setCaptureOpen(true);
          break;
        case "open_attach_repo":
          e.preventDefault();
          clearChord();
          setAttachOpen(true);
          break;
        case "toggle_sidebar":
          e.preventDefault();
          clearChord();
          toggleSidebar();
          break;
        case "focus_inline_filter":
          e.preventDefault();
          clearChord();
          {
            const filterEl = document.querySelector<HTMLInputElement>("[data-inline-filter]");
            if (filterEl) {
              filterEl.focus();
            } else {
              setPaletteInitialQuery("");
              setPaletteMode("search");
              setPaletteOpen(true);
            }
          }
          break;
        case "open_shortcuts":
          e.preventDefault();
          clearChord();
          setShortcutsOpen(true);
          break;
        case "close_shortcuts":
          e.preventDefault();
          clearChord();
          setShortcutsOpen(false);
          break;
        case "close_popover":
          e.preventDefault();
          clearChord();
          setMobileMoreOpen(false);
          setRepoSwitcherOpen(false);
          setBlockedPrompt(null);
          setTaskPicker(null);
          setSyncAnchor(null);
          setAppearanceAnchor(null);
          break;
        case "close_modal":
          e.preventDefault();
          clearChord();
          setTabletDrawerOpen(false);
          confirmPrompt?.onCancel?.();
          setConfirmPrompt(null);
          setPaletteOpen(false);
          setCaptureOpen(false);
          setEpicModalOpen(false);
          setAttachOpen(false);
          setShortcutsOpen(false);
          break;
        case "close_split_pane":
          e.preventDefault();
          clearChord();
          void closeTaskPane();
          break;
        case "clear_selection":
          e.preventDefault();
          clearChord();
          setSelectedIds(new Set());
          selectionAnchorRef.current = null;
          break;
        case "toggle_full_page":
          if (route.kind === "task") {
            e.preventDefault();
            clearChord();
            void toggleFullPage();
          }
          break;
        case "start_chord":
          e.preventDefault();
          clearChord();
          pendingChordRef.current = action.chord;
          chordTimerRef.current = setTimeout(() => {
            pendingChordRef.current = null;
            chordTimerRef.current = null;
          }, 900);
          break;
        case "cancel_chord":
          clearChord();
          break;
        case "navigate":
          e.preventDefault();
          clearChord();
          void navigateGuarded(
            explicitRepo ? { kind: action.target, repo: explicitRepo } : { kind: action.target },
          );
          break;
        case "move_focus":
          if (visualTaskIds.length > 0) {
            e.preventDefault();
            clearChord();
            handleStepTask(action.delta);
          }
          break;
        case "open_focused": {
          if (
            e.key === "Enter" &&
            e.target instanceof HTMLElement &&
            e.target.closest("button, a, [role='button'], [role='separator']")
          ) {
            return;
          }
          const targetTask = focusedTaskId ? findTasks([focusedTaskId])[0] : null;
          if (targetTask) {
            e.preventDefault();
            clearChord();
            handleOpenTask(targetTask, false);
          }
          break;
        }
        case "toggle_select_focused":
          if (supportsSelection) {
            e.preventDefault();
            clearChord();
            handleToggleSelect(action.taskId, false);
          }
          break;
        case "move_board_column": {
          const task = findTasks([action.taskId])[0];
          if (!task) return;
          const nextStatus = nextBoardColumnStatus(task.status, action.delta, uiPrefs.showHoldCol);
          if (!nextStatus) return;
          e.preventDefault();
          clearChord();
          const anchor = resolvePickerAnchor("focused", [task.id], "status");
          applyStatusChange([task.id], nextStatus, anchor);
          break;
        }
        case "open_picker": {
          e.preventDefault();
          clearChord();
          const anchor = resolvePickerAnchor(action.source, action.targetIds, action.field);
          setTaskPicker({
            field: action.field,
            taskIds: action.targetIds,
            anchor,
            fromKeyboard: true,
          });
          break;
        }
        case "answer_needs_you": {
          const primary = sortNeedsYouTasks(store.tasks)[0];
          if (primary) {
            e.preventDefault();
            clearChord();
            handleAnswerTask(primary);
          }
          break;
        }
        case "inbox_accept":
        case "inbox_hold": {
          const items = getInboxTasks(store.tasks);
          if (items.length === 0) break;
          const foundIdx = focusedTaskId ? items.findIndex((t) => t.id === focusedTaskId) : -1;
          const curIdx = foundIdx >= 0 ? foundIdx : 0;
          const target = items[curIdx];
          if (!target) break;
          e.preventDefault();
          clearChord();
          const nextId = items[curIdx + 1]?.id ?? items[curIdx - 1]?.id ?? null;
          if (action.type === "inbox_accept") {
            handleTriageAccept(target, nextId, null);
          } else {
            handleTriageHold(target, nextId, null);
          }
          break;
        }
        case "inbox_set_priority": {
          const items = getInboxTasks(store.tasks);
          if (items.length === 0) break;
          const foundIdx = focusedTaskId ? items.findIndex((t) => t.id === focusedTaskId) : -1;
          const target = items[foundIdx >= 0 ? foundIdx : 0];
          if (!target) break;
          e.preventDefault();
          clearChord();
          handleTriageSetPriority(target, action.priority);
          break;
        }
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    store.authRequired,
    store.tasks,
    route,
    backgroundRoute.kind,
    mainViewRoute.kind,
    isSplitTask,
    isFullTask,
    effectiveActiveLayout,
    effectiveInboxLayout,
    supportsSelection,
    anyModalOpen,
    otherModalOpen,
    shortcutsOpen,
    tabletDrawerOpen,
    anyPopoverOpen,
    hasRepos,
    explicitRepo,
    selectedIds,
    focusedTaskId,
    openTask?.id,
    visualTaskIds.length,
    uiPrefs.showHoldCol,
    confirmPrompt,
    clearChord,
    closeRepoDock,
    toggleSidebar,
    closeTaskPane,
    toggleFullPage,
    navigateGuarded,
    handleStepTask,
    findTasks,
    handleOpenTask,
    handleAnswerTask,
    handleTriageAccept,
    handleTriageHold,
    handleTriageSetPriority,
    handleToggleSelect,
    applyStatusChange,
  ]);

  const closeSync = useCallback(() => {
    setSyncAnchor(null);
  }, []);

  const closeAppearance = useCallback(() => {
    setAppearanceAnchor(null);
  }, []);

  const closeShortcuts = useCallback(() => {
    setShortcutsOpen(false);
  }, []);

  const toggleShortcuts = useCallback(() => {
    clearChord();
    setShortcutsOpen((cur) => !cur);
  }, [clearChord]);

  const offline = store.sseStatus === "disconnected" && !store.authRequired;
  const currentRepo =
    store.scope === "all" ? null : store.repos.find((r) => r.id === store.scope) ?? null;
  const currentRepoDisplayName = currentRepo
    ? formatRepoDisplayName(currentRepo, store.repos)
    : null;

  const inboxCount = store.tasks.filter((t) => t.status === "inbox").length;
  const activeCount = store.tasks.filter(
    (t) => t.status === "ready" || t.status === "in_progress" || t.status === "blocked",
  ).length;
  const holdCount = store.tasks.filter((t) => t.status === "on_hold").length;
  const doneCount = store.tasks.filter((t) => t.status === "done" || t.status === "cancelled").length;
  const scopedEpics =
    store.scope === "all"
      ? store.epics
      : store.epics.filter((e) => e.repo_id === store.scope);

  const heading = routeHeading(mainViewRoute, store);
  const queryBadges = routeQueryBadges(mainViewRoute);
  const nowHref = formatRoute({ kind: "now" });
  const settingsReposTarget: NavigableRoute = { kind: "settings", section: "repos" };

  const handleLinkClick = (target: NavigableRoute) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
      e.preventDefault();
      void navigateGuarded(target);
    }
  };

  // Resolve options for the shared task-property Picker
  const pickerTargets = useMemo(
    () => (taskPicker ? findTasks(taskPicker.taskIds) : []),
    [taskPicker, findTasks],
  );
  const pickerPrimaryTask = pickerTargets[0] ?? null;

  const pickerRepoId = useMemo(() => {
    if (pickerTargets.length === 0) return null;
    const first = pickerTargets[0].repo_id;
    return pickerTargets.every((t) => t.repo_id === first) ? first : null;
  }, [pickerTargets]);

  const pickerRepoLabels = useMemo(() => {
    const repoIds = new Set(pickerTargets.map((t) => t.repo_id));
    const map = new Map<string, LabelView>();
    for (const l of store.labels) {
      if (repoIds.has(l.repo_id) && !map.has(l.name)) {
        map.set(l.name, l);
      }
    }
    for (const repoId of repoIds) {
      const repo = store.repos.find((r) => r.id === repoId);
      for (const l of repo?.labels ?? []) {
        if (!map.has(l.name)) map.set(l.name, l);
      }
    }
    return Array.from(map.values());
  }, [pickerTargets, store.labels, store.repos]);

  const pickerConfig = useMemo<{
    title: string;
    placeholder: string;
    shortcutHint: string;
    mode: "single" | "multi";
    enableNumberShortcuts: boolean;
    options: PickerOption[];
    selectedValues: string[];
    emptyText: string;
  } | null>(() => {
    if (!taskPicker || !pickerPrimaryTask) return null;
    const many = pickerTargets.length > 1;

    if (taskPicker.field === "status") {
      return {
        title: "Status",
        placeholder: many ? `Set status of ${pickerTargets.length} tasks…` : "Set status…",
        shortcutHint: "S",
        mode: "single",
        enableNumberShortcuts: true,
        options: ALL_STATUSES.map((st, idx) => ({
          value: st,
          label: BOARD_STATUS_LABELS[st],
          icon: <StatusIcon status={st} size={13} />,
          shortcutDigit: String(idx + 1),
        })),
        selectedValues: pickerTargets.every((t) => t.status === pickerPrimaryTask.status)
          ? [pickerPrimaryTask.status]
          : [],
        emptyText: "No matching statuses",
      };
    }

    if (taskPicker.field === "priority") {
      const samePriority = pickerTargets.every((t) => t.priority === pickerPrimaryTask.priority);
      return {
        title: "Priority",
        placeholder: many ? `Set priority of ${pickerTargets.length} tasks…` : "Set priority…",
        shortcutHint: "P",
        mode: "single",
        enableNumberShortcuts: true,
        options: [
          ...PRIORITIES.map((p, idx) => ({
            value: String(p),
            label: PRIORITY_LABELS[p],
            icon: <PriorityIcon priority={p} size={13} />,
            shortcutDigit: String(idx + 1),
          })),
          {
            value: "none",
            label: "No priority",
            icon: <PriorityIcon priority={null} size={13} />,
            shortcutDigit: "5",
          },
        ],
        selectedValues: samePriority
          ? [pickerPrimaryTask.priority === null ? "none" : String(pickerPrimaryTask.priority)]
          : [],
        emptyText: "No matching priorities",
      };
    }

    if (taskPicker.field === "epic") {
      const eligibleEpics = pickerRepoId
        ? store.epics.filter((e) => e.repo_id === pickerRepoId)
        : [];
      const sameEpic = pickerTargets.every((t) => t.epic_id === pickerPrimaryTask.epic_id);
      return {
        title: "Epic",
        placeholder: many ? `Move ${pickerTargets.length} tasks to epic…` : "Move to epic…",
        shortcutHint: "E",
        mode: "single",
        enableNumberShortcuts: false,
        options: [
          {
            value: "",
            label: "No epic",
            icon: <EpicIcon status="planned" size={13} />,
          },
          ...eligibleEpics.map((ep) => ({
            value: ep.id,
            label: ep.title,
            keywords: `${ep.display_id} ${ep.title}`,
            icon: <EpicIcon status={ep.status} color={ep.color} size={13} />,
            meta: <span className="mono">{ep.display_id}</span>,
          })),
        ],
        selectedValues: sameEpic ? [pickerPrimaryTask.epic_id ?? ""] : [],
        emptyText: pickerRepoId ? "No matching epics" : "Select tasks from one repository",
      };
    }

    // Labels (multi-select)
    const known = new Map<string, LabelView>();
    for (const l of pickerRepoLabels) known.set(l.name, l);
    for (const task of pickerTargets) {
      for (const name of task.labels) {
        if (!known.has(name)) {
          known.set(name, {
            repo_id: task.repo_id,
            name,
            color: defaultLabelColor(name),
            task_count: 0,
          });
        }
      }
    }
    const commonLabels = Array.from(known.keys()).filter((name) =>
      pickerTargets.every((t) => t.labels.includes(name)),
    );
    return {
      title: "Labels",
      placeholder: "Filter or create label…",
      shortcutHint: "L",
      mode: "multi",
      enableNumberShortcuts: false,
      options: Array.from(known.values()).map((l) => ({
        value: l.name,
        label: l.name,
        icon: <span className="label-dot" style={{ background: l.color }} aria-hidden="true" />,
        meta: l.task_count > 0 ? <span className="mono">{l.task_count}</span> : undefined,
      })),
      selectedValues: commonLabels,
      emptyText: "No matching labels",
    };
  }, [taskPicker, pickerTargets, pickerPrimaryTask, pickerRepoId, store.epics, pickerRepoLabels]);

  const handleTaskPickerSelect = (val: string) => {
    if (!taskPicker || pickerTargets.length === 0) return;
    const ids = pickerTargets.map((t) => t.id);

    if (taskPicker.field === "status") {
      applyStatusChange(ids, val as TaskStatus, taskPicker.anchor);
      return;
    }

    if (taskPicker.field === "priority") {
      const nextPri: Priority | null = val === "none" ? null : (Number(val) as Priority);
      const label = nextPri === null ? "None" : PRIORITY_LABELS[nextPri];
      void patchTasksWithPendingText(ids, () => ({ priority: nextPri }), {
        toastMessage: `Set priority to ${label} on ${describeTasks(pickerTargets)}`,
        undoMessage: `Restored priority on ${describeTasks(pickerTargets)}`,
      });
      return;
    }

    if (taskPicker.field === "epic") {
      const nextEpicId = val || null;
      const epic = nextEpicId ? store.epics.find((e) => e.id === nextEpicId) : null;
      void patchTasksWithPendingText(ids, () => ({ epic_id: nextEpicId }), {
        toastMessage: epic
          ? `Moved ${describeTasks(pickerTargets)} to ${epic.title}`
          : `Removed epic from ${describeTasks(pickerTargets)}`,
        undoMessage: `Restored epic on ${describeTasks(pickerTargets)}`,
      });
      return;
    }

    // Labels toggle (multi-select): remove if all targets have it, else add to missing targets.
    const allHave = pickerTargets.every((t) => t.labels.includes(val));
    void patchTasksWithPendingText(
      ids,
      (t) => ({
        labels: allHave
          ? t.labels.filter((l) => l !== val)
          : t.labels.includes(val)
            ? t.labels
            : [...t.labels, val],
      }),
      {
        toastMessage: allHave
          ? `Removed label ${val} from ${describeTasks(pickerTargets)}`
          : `Added label ${val} to ${describeTasks(pickerTargets)}`,
        undoMessage: `Restored labels on ${describeTasks(pickerTargets)}`,
      },
    );
  };

  const handleCreateLabelInPicker = async (name: string) => {
    if (!pickerRepoId || pickerTargets.length === 0 || !name) return;
    try {
      await onUpsertLabel({ repo: pickerRepoId, name, color: defaultLabelColor(name) });
    } catch (err) {
      onPushErrorToast(
        `Couldn't create label “${name}”`,
        err instanceof Error ? err.message : String(err),
      );
      return;
    }
    const ids = pickerTargets.map((t) => t.id);
    await patchTasksWithPendingText(
      ids,
      (t) => ({ labels: t.labels.includes(name) ? t.labels : [...t.labels, name] }),
      {
        toastMessage: `Added label ${name} to ${describeTasks(pickerTargets)}`,
        undoMessage: `Restored labels on ${describeTasks(pickerTargets)}`,
      },
    );
  };

  const selectedTasksList = useMemo(
    () => findTasks(Array.from(selectedIds)),
    [selectedIds, findTasks],
  );
  const canBulkEditEpic = useMemo(() => {
    if (selectedTasksList.length === 0) return false;
    const firstRepo = selectedTasksList[0].repo_id;
    return selectedTasksList.every((t) => t.repo_id === firstRepo);
  }, [selectedTasksList]);

  const paletteContextTask = useMemo(() => {
    if (focusedTaskId) {
      const focused = findTasks([focusedTaskId])[0];
      if (focused) return focused;
    }
    return openTask;
  }, [focusedTaskId, findTasks, openTask]);

  const effectiveSplitWidth = dragSplitWidth ?? uiPrefs.splitWidth;
  const splitPaneStyle: CSSProperties | undefined =
    effectiveSplitWidth !== null
      ? ({ "--split-user-w": `${effectiveSplitWidth}px` } as CSSProperties)
      : undefined;

  const cliAttachHint = "tuhdoo repo add <path>";
  const phoneTaskOverlayOpen = isPhone && isSplitTask && route.kind === "task";
  const tabletBackdropOpen = isTablet && (tabletDrawerOpen || isSplitTask);

  const shellClasses = [
    "app-shell",
    uiPrefs.sidebarCollapsed ? "sidebar-collapsed" : "",
    isTablet && tabletDrawerOpen ? "drawer-sidebar-open" : "",
    isPhone && mobileSelectMode ? "mobile-select-mode" : "",
    selectedIds.size > 0 ? "has-bulk" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <>
      <div className="repo-top-bar" aria-hidden="true" />
      <div className={shellClasses}>
        {isPhone ? (
          !isFullTask && !phoneTaskOverlayOpen ? (
            <MobileHeader
              repos={store.repos}
              scope={store.scope}
              explicitRepo={explicitRepo}
              offline={offline}
              repoSwitcherOpen={repoSwitcherOpen}
              onRepoSwitcherOpenChange={setRepoSwitcherOpen}
              onSelectScope={handleSelectScopeGuarded}
              onNavigate={(target) => void navigateGuarded(target)}
              onOpenSearch={() => {
                setPaletteInitialQuery("");
                setPaletteMode("search");
                setPaletteOpen(true);
              }}
              onOpenSync={(anchor) => {
                setAppearanceAnchor(null);
                setSyncAnchor((cur) => (cur ? null : anchor));
              }}
              onOpenCapture={() => setCaptureOpen(true)}
              onOpenAttachRepo={() => setAttachOpen(true)}
            />
          ) : null
        ) : (
          <Sidebar
            route={mainViewRoute}
            repos={store.repos}
            epics={store.epics}
            tasks={store.tasks}
            scope={store.scope}
            repoSwitcherOpen={repoSwitcherOpen}
            onRepoSwitcherOpenChange={setRepoSwitcherOpen}
            offline={offline}
            collapsed={uiPrefs.sidebarCollapsed}
            isTablet={isTablet}
            drawerOpen={tabletDrawerOpen}
            drawerTrigger={tabletDrawerTrigger}
            subOverlayOpen={Boolean(
              repoSwitcherOpen || syncAnchor || appearanceAnchor || anyModalOpen,
            )}
            onCloseDrawer={() => setTabletDrawerOpen(false)}
            appearance={appearance}
            onNavigate={(target) => void navigateGuarded(target)}
            onSelectScope={(nextScope) => {
              if (isTablet) setTabletDrawerOpen(false);
              handleSelectScopeGuarded(nextScope);
            }}
            onOpenSync={(anchor) => {
              setAppearanceAnchor(null);
              setSyncAnchor((cur) => (cur ? null : anchor));
            }}
            onOpenAppearance={(anchor) => {
              setSyncAnchor(null);
              setAppearanceAnchor((cur) => (cur ? null : anchor));
            }}
            onOpenAttachRepo={() => {
              if (isTablet) setTabletDrawerOpen(false);
              setAttachOpen(true);
            }}
            onRetryConnect={onRetryConnect}
            onToggleCollapse={() => toggleSidebar()}
          />
        )}

        <div className="workspace">
          <main
            className="main-col"
            inert={phoneTaskOverlayOpen || tabletBackdropOpen || undefined}
          >
            {offline && (
              <div className="offline-banner" role="status" aria-live="polite">
                <div className="offline-banner-left">
                  <span className="sync-warn-dot" aria-hidden="true" />
                  <span className="truncate">
                    Reconnecting to daemon… Live updates paused; showing cached state.
                  </span>
                </div>
                <button type="button" className="sync-retry-pill" onClick={onRetryConnect}>
                  Retry
                </button>
              </div>
            )}

            {isFullTask && route.kind === "task" ? (
              <TaskDetail
                mode="full"
                task={store.activeTask}
                notFound={store.activeTaskNotFound}
                missingDisplayId={route.displayId}
                missingRepoId={route.repo}
                allTasks={store.tasks}
                repos={store.repos}
                labelsCatalog={store.labels}
                scope={store.scope}
                visualTaskIds={visualTaskIds}
                overlayResetKey={overlayResetKey}
                focusComposerRequest={focusComposerRequest}
                onFocusComposerHandled={handleFocusComposerHandled}
                controllerRef={taskDetailControllerRef}
                onClose={() => void closeTaskPane()}
                onToggleFull={() => void toggleFullPage()}
                onStepTask={handleStepTask}
                onOpenTask={(t) => handleOpenTask(t, true)}
                onOpenPicker={handleOpenTaskPicker}
                onRequestStatusChange={(t, nextStatus, anchor) =>
                  applyStatusChange([t.id], nextStatus, anchor)
                }
                onReleaseClaim={handleReleaseClaim}
                onCopyTaskLink={handleCopyTaskLink}
                onSearchMissing={handleSearchMissing}
                onNavigate={(target) => void navigateGuarded(target)}
                onPatchTask={onPatchTask}
                onAddTaskNote={onAddTaskNote}
                onPostAndMarkReady={handlePostAndMarkReady}
                onPushErrorToast={onPushErrorToast}
                shortcutsOpen={shortcutsOpen}
                onToggleShortcuts={toggleShortcuts}
              />
            ) : !isFirstRunEmpty && mainViewRoute.kind === "now" ? (
              <NowView
                route={mainViewRoute}
                store={store}
                focusedTaskId={focusedTaskId}
                openTaskId={isSplitTask ? (openTask?.id ?? null) : null}
                shortcutsOpen={shortcutsOpen}
                onToggleShortcuts={toggleShortcuts}
                onVisualOrderChange={setVisualTaskIds}
                onToggleSidebar={toggleSidebar}
                onOpenCapture={() => setCaptureOpen(true)}
                onOpenTask={(t) => handleOpenTask(t, false)}
                onFocusTask={setFocusedTaskId}
                onAnswerTask={handleAnswerTask}
                onMoveStatus={(taskId, nextStatus, anchor) =>
                  applyStatusChange([taskId], nextStatus, anchor)
                }
                onNavigate={(target) => void navigateGuarded(target)}
              />
            ) : !isFirstRunEmpty && mainViewRoute.kind === "inbox" ? (
              <InboxView
                route={mainViewRoute}
                store={store}
                uiPrefs={uiPrefs}
                focusedTaskId={focusedTaskId}
                openTaskId={isSplitTask ? (openTask?.id ?? null) : null}
                selectedIds={selectedIds}
                mobileSelectMode={mobileSelectMode}
                shortcutsOpen={shortcutsOpen}
                onToggleShortcuts={toggleShortcuts}
                onUpdateRoute={handleUpdateInboxRoute}
                onUpdateUiPrefs={updateUiPrefs}
                onVisualOrderChange={setVisualTaskIds}
                onActiveTaskIdsChange={setActiveTaskIds}
                onToggleSidebar={toggleSidebar}
                onToggleMobileSelectMode={handleToggleMobileSelectMode}
                onLongPressSelect={isPhone ? handleLongPressSelect : undefined}
                onOpenCapture={() => setCaptureOpen(true)}
                onOpenTask={(t) => handleOpenTask(t, false)}
                onFocusTask={setFocusedTaskId}
                onStepStack={handleStepTask}
                onToggleSelect={handleToggleSelect}
                onTriageAccept={handleTriageAccept}
                onTriageHold={handleTriageHold}
                onTriageSetPriority={handleTriageSetPriority}
                onOpenPicker={handleOpenTaskPicker}
                onNavigate={(target) => void navigateGuarded(target)}
              />
            ) : !isFirstRunEmpty && mainViewRoute.kind === "active" ? (
              <ActiveView
                route={mainViewRoute}
                store={store}
                uiPrefs={uiPrefs}
                focusedTaskId={focusedTaskId}
                openTaskId={isSplitTask ? (openTask?.id ?? null) : null}
                selectedIds={selectedIds}
                mobileSelectMode={mobileSelectMode}
                overlayResetKey={overlayResetKey}
                shortcutsOpen={shortcutsOpen}
                onToggleShortcuts={toggleShortcuts}
                onUpdateRoute={handleUpdateViewRoute}
                onUpdateUiPrefs={updateUiPrefs}
                onVisualOrderChange={setVisualTaskIds}
                onActiveTaskIdsChange={setActiveTaskIds}
                onToggleSidebar={toggleSidebar}
                onToggleMobileSelectMode={handleToggleMobileSelectMode}
                onLongPressSelect={isPhone ? handleLongPressSelect : undefined}
                onOpenCapture={() => setCaptureOpen(true)}
                onOpenTask={(t) => handleOpenTask(t, false)}
                onFocusTask={setFocusedTaskId}
                onToggleSelect={handleToggleSelect}
                onMoveStatus={(taskId, nextStatus, anchor) =>
                  applyStatusChange([taskId], nextStatus, anchor)
                }
                onOpenPicker={handleOpenTaskPicker}
                onNavigate={(target) => void navigateGuarded(target)}
                onPushErrorToast={onPushErrorToast}
              />
            ) : !isFirstRunEmpty && mainViewRoute.kind === "epics" ? (
              <EpicsView
                route={mainViewRoute}
                store={store}
                shortcutsOpen={shortcutsOpen}
                onToggleShortcuts={toggleShortcuts}
                onUpdateRoute={handleUpdateViewRoute}
                onNavigate={(target) => void navigateGuarded(target)}
                onToggleSidebar={toggleSidebar}
                onOpenNewEpic={() => setEpicModalOpen(true)}
              />
            ) : !isFirstRunEmpty && mainViewRoute.kind === "epic" ? (
              <EpicDetailView
                route={mainViewRoute}
                store={store}
                visibleProps={uiPrefs.visibleProps}
                focusedTaskId={focusedTaskId}
                openTaskId={isSplitTask ? (openTask?.id ?? null) : null}
                selectedIds={selectedIds}
                mobileSelectMode={mobileSelectMode}
                overlayResetKey={overlayResetKey}
                shortcutsOpen={shortcutsOpen}
                onToggleShortcuts={toggleShortcuts}
                controllerRef={epicDetailControllerRef}
                onVisualOrderChange={setVisualTaskIds}
                onActiveTaskIdsChange={setActiveTaskIds}
                onToggleSidebar={toggleSidebar}
                onToggleMobileSelectMode={handleToggleMobileSelectMode}
                onLongPressSelect={isPhone ? handleLongPressSelect : undefined}
                onOpenCapture={() => setCaptureOpen(true)}
                onOpenTask={(t) => handleOpenTask(t, false)}
                onFocusTask={setFocusedTaskId}
                onToggleSelect={handleToggleSelect}
                onOpenTaskPicker={handleOpenTaskPicker}
                onNavigate={(target) => void navigateGuarded(target)}
                onPatchEpic={onPatchEpic}
                onAddEpicNote={onAddEpicNote}
                onPushToast={onPushToast}
                onPushErrorToast={onPushErrorToast}
              />
            ) : !isFirstRunEmpty && mainViewRoute.kind === "hold" ? (
              <HoldView
                route={mainViewRoute}
                store={store}
                visibleProps={uiPrefs.visibleProps}
                focusedTaskId={focusedTaskId}
                openTaskId={isSplitTask ? (openTask?.id ?? null) : null}
                selectedIds={selectedIds}
                mobileSelectMode={mobileSelectMode}
                shortcutsOpen={shortcutsOpen}
                onToggleShortcuts={toggleShortcuts}
                onUpdateRoute={handleUpdateViewRoute}
                onVisualOrderChange={setVisualTaskIds}
                onActiveTaskIdsChange={setActiveTaskIds}
                onToggleSidebar={toggleSidebar}
                onToggleMobileSelectMode={handleToggleMobileSelectMode}
                onLongPressSelect={isPhone ? handleLongPressSelect : undefined}
                onOpenCapture={() => setCaptureOpen(true)}
                onOpenTask={(t) => handleOpenTask(t, false)}
                onFocusTask={setFocusedTaskId}
                onToggleSelect={handleToggleSelect}
                onMoveStatus={(taskId, nextStatus, anchor) =>
                  applyStatusChange([taskId], nextStatus, anchor)
                }
                onOpenPicker={handleOpenTaskPicker}
                onNavigate={(target) => void navigateGuarded(target)}
                onPushErrorToast={onPushErrorToast}
              />
            ) : !isFirstRunEmpty && mainViewRoute.kind === "done" ? (
              <DoneView
                route={mainViewRoute}
                store={store}
                visibleProps={uiPrefs.visibleProps}
                focusedTaskId={focusedTaskId}
                openTaskId={isSplitTask ? (openTask?.id ?? null) : null}
                selectedIds={selectedIds}
                mobileSelectMode={mobileSelectMode}
                shortcutsOpen={shortcutsOpen}
                onToggleShortcuts={toggleShortcuts}
                onUpdateRoute={handleUpdateViewRoute}
                onVisualOrderChange={setVisualTaskIds}
                onActiveTaskIdsChange={setActiveTaskIds}
                onToggleSidebar={toggleSidebar}
                onToggleMobileSelectMode={handleToggleMobileSelectMode}
                onLongPressSelect={isPhone ? handleLongPressSelect : undefined}
                onOpenTask={(t) => handleOpenTask(t, false)}
                onFocusTask={setFocusedTaskId}
                onToggleSelect={handleToggleSelect}
                onOpenPicker={handleOpenTaskPicker}
                onNavigate={(target) => void navigateGuarded(target)}
                onPushErrorToast={onPushErrorToast}
              />
            ) : mainViewRoute.kind === "settings" ? (
              <SettingsView
                route={mainViewRoute}
                store={store}
                appearance={appearance}
                overlayResetKey={overlayResetKey}
                shortcutsOpen={shortcutsOpen}
                onToggleShortcuts={toggleShortcuts}
                onUpdateAppearance={onUpdateAppearance}
                onNavigate={(target, opts) => void navigateGuarded(target, opts)}
                onToggleSidebar={toggleSidebar}
                onOpenAttachRepo={() => setAttachOpen(true)}
                onRetrySync={onRetrySync}
                onPatchRepo={onPatchRepo}
                onMoveRepo={onMoveRepo}
                onReorderRepos={onReorderRepos}
                onResetRepoOrder={onResetRepoOrder}
                onUpsertLabel={onUpsertLabel}
                onDeleteLabel={onDeleteLabel}
                onSignOut={onSignOut}
                onPushToast={onPushToast}
                onPushErrorToast={onPushErrorToast}
              />
            ) : (
              <>
                <header className="view-header">
                  <div className="vh-left">
                    <Tooltip label="Expand sidebar" shortcut="[" placement="bottom">
                      <button
                        type="button"
                        className="icon-btn sidebar-open-btn"
                        aria-label="Open navigation"
                        onClick={(e) => toggleSidebar(e.currentTarget)}
                      >
                        <SidebarIcon size={14} />
                      </button>
                    </Tooltip>
                    <h1 className="vh-title">{isFirstRunEmpty ? "Welcome to tuhdoo" : heading}</h1>
                    {!isFirstRunEmpty &&
                      mainViewRoute.kind !== "not_found" &&
                      store.repos.length > 0 &&
                      (currentRepo ? (
                        <span className="vh-repo">
                          <span className="vh-sep" aria-hidden="true">
                            ·
                          </span>
                          {currentRepo.color && <span className="repo-dot" aria-hidden="true" />}
                          <span
                            title={
                              currentRepoDisplayName !== currentRepo.name
                                ? currentRepo.name
                                : undefined
                            }
                          >
                            {currentRepoDisplayName}
                          </span>
                        </span>
                      ) : (
                        <span className="vh-sub">· All repos</span>
                      ))}
                  </div>
                  <div className="vh-right">
                    {!isFirstRunEmpty && (
                      <>
                        <Tooltip label="Command palette" shortcut="⌘K" placement="bottom">
                          <Button
                            variant="icon"
                            aria-label="Command palette"
                            onClick={() => {
                              setPaletteInitialQuery("");
                              setPaletteMode("command");
                              setPaletteOpen(true);
                            }}
                          >
                            <SearchIcon size={14} />
                          </Button>
                        </Tooltip>
                        {hasRepos && (
                          <Button
                            variant="primary"
                            size="sm"
                            className="hide-mobile"
                            onClick={() => setCaptureOpen(true)}
                          >
                            <PlusIcon size={12} />
                            <span className="btn-label-keep">New</span>
                            <Kbd onAccent>C</Kbd>
                          </Button>
                        )}
                      </>
                    )}
                    <ShortcutsTrigger open={shortcutsOpen} onToggle={toggleShortcuts} />
                  </div>
                </header>

                <div className="view-scroll">
                  {mainViewRoute.kind === "not_found" ? (
                    <EmptyState
                      icon={<SearchIcon size={20} />}
                      title="Page not found"
                      description={
                        <>
                          No view matches <span className="mono">{mainViewRoute.path}</span>.
                        </>
                      }
                      action={
                        <a
                          className="btn btn-primary"
                          href={nowHref}
                          onClick={handleLinkClick({ kind: "now" })}
                        >
                          Back to Now
                        </a>
                      }
                    />
                  ) : isFirstRunEmpty ? (
                    <div className="welcome-state">
                      <div className="auth-brand-badge welcome-brand-badge">
                        <BrandMark size={28} />
                      </div>
                      <h2 className="display welcome-title">Attach your first repository</h2>
                      <p className="welcome-desc">
                        Tasks, epics, and agent notes live in a hidden Git ref (
                        <code className="mono">refs/tuhdoo/data</code>) with zero files committed to
                        your working tree.
                      </p>
                      <Button variant="primary" onClick={() => setAttachOpen(true)}>
                        <PlusIcon size={14} />
                        <span>Attach repository</span>
                      </Button>
                      <div className="welcome-cli">
                        <span className="section-eyebrow">Or attach from your terminal</span>
                        <div className="cli-snippet">
                          <code className="mono">{cliAttachHint}</code>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              void navigator.clipboard?.writeText(cliAttachHint);
                              setCopiedCli(true);
                              window.setTimeout(() => setCopiedCli(false), 1500);
                            }}
                          >
                            {copiedCli ? "Copied" : "Copy"}
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="placeholder-wrap">
                      <section className="panel-card" aria-label={`${heading} workspace summary`}>
                        <div className="section-eyebrow">{heading}</div>
                        <h2 className="placeholder-heading">
                          {store.loaded
                            ? currentRepo
                              ? `${currentRepoDisplayName} (${currentRepo.prefix})`
                              : store.repos.length > 0
                                ? `All repositories (${store.repos.length})`
                                : "No repositories attached"
                            : "Loading workspace…"}
                        </h2>
                        <p className="placeholder-desc">
                          {store.error
                            ? `Error loading workspace: ${store.error}`
                            : "Workspace shell connected to the live daemon store."}
                        </p>

                        {queryBadges.length > 0 && (
                          <div className="route-meta-list">
                            {queryBadges.map((b) => (
                              <span key={b.key} className="route-meta-chip mono">
                                {b.key}={b.value}
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="placeholder-grid">
                          <div className="stat-tile">
                            <span className="stat-tile-label">Active</span>
                            <span className="stat-tile-value">{activeCount}</span>
                          </div>
                          <div className="stat-tile">
                            <span className="stat-tile-label">Inbox</span>
                            <span className="stat-tile-value">{inboxCount}</span>
                          </div>
                          <div className="stat-tile">
                            <span className="stat-tile-label">Epics</span>
                            <span className="stat-tile-value">{scopedEpics.length}</span>
                          </div>
                          <div className="stat-tile">
                            <span className="stat-tile-label">On hold</span>
                            <span className="stat-tile-value">{holdCount}</span>
                          </div>
                          <div className="stat-tile">
                            <span className="stat-tile-label">Done</span>
                            <span className="stat-tile-value">{doneCount}</span>
                          </div>
                        </div>
                      </section>
                    </div>
                  )}
                </div>
              </>
            )}
          </main>

          {isSplitTask && route.kind === "task" && (
            <>
              <div
                className={`split-resizer${draggingSplit ? " dragging" : ""}`}
                role="separator"
                tabIndex={0}
                aria-orientation="vertical"
                aria-label="Resize task detail pane"
                aria-valuemin={SPLIT_MIN_WIDTH}
                aria-valuemax={SPLIT_MAX_WIDTH}
                aria-valuenow={measuredSplitWidth}
                onPointerDown={handleResizerPointerDown}
                onKeyDown={handleResizerKeyDown}
                onDoubleClick={() => updateUiPrefs({ splitWidth: null })}
              />
              <aside
                ref={splitPaneRef}
                className={`split-pane${isPhone ? " is-phone-screen" : ""}`}
                role={isTablet || isPhone ? "dialog" : undefined}
                aria-modal={isTablet || isPhone ? true : undefined}
                aria-label="Task detail"
                tabIndex={isOverlayTaskPane ? -1 : undefined}
                style={isPhone ? undefined : splitPaneStyle}
              >
                {offline && isPhone && (
                  <div className="offline-banner" role="status" aria-live="polite">
                    <div className="offline-banner-left">
                      <span className="sync-warn-dot" aria-hidden="true" />
                      <span className="truncate">
                        Reconnecting to daemon… Live updates paused; showing cached state.
                      </span>
                    </div>
                    <button type="button" className="sync-retry-pill" onClick={onRetryConnect}>
                      Retry
                    </button>
                  </div>
                )}
                <TaskDetail
                  mode="split"
                  task={store.activeTask}
                  notFound={store.activeTaskNotFound}
                  missingDisplayId={route.displayId}
                  missingRepoId={route.repo}
                  allTasks={store.tasks}
                  repos={store.repos}
                  labelsCatalog={store.labels}
                  scope={store.scope}
                  visualTaskIds={visualTaskIds}
                  overlayResetKey={overlayResetKey}
                  focusComposerRequest={focusComposerRequest}
                  onFocusComposerHandled={handleFocusComposerHandled}
                  controllerRef={taskDetailControllerRef}
                  onClose={() => void closeTaskPane()}
                  onToggleFull={() => void toggleFullPage()}
                  onStepTask={handleStepTask}
                  onOpenTask={(t) => handleOpenTask(t, false)}
                  onOpenPicker={handleOpenTaskPicker}
                  onRequestStatusChange={(t, nextStatus, anchor) =>
                    applyStatusChange([t.id], nextStatus, anchor)
                  }
                  onReleaseClaim={handleReleaseClaim}
                  onCopyTaskLink={handleCopyTaskLink}
                  onSearchMissing={handleSearchMissing}
                  onNavigate={(target) => void navigateGuarded(target)}
                  onPatchTask={onPatchTask}
                  onAddTaskNote={onAddTaskNote}
                  onPostAndMarkReady={handlePostAndMarkReady}
                  onPushErrorToast={onPushErrorToast}
                />
              </aside>
            </>
          )}
        </div>

        {isPhone && !isFullTask && !phoneTaskOverlayOpen && (
          <MobileTabBar
            route={mainViewRoute}
            repos={store.repos}
            tasks={store.tasks}
            appearance={appearance}
            offline={offline}
            moreOpen={mobileMoreOpen}
            onMoreOpenChange={setMobileMoreOpen}
            onNavigate={(target) => void navigateGuarded(target)}
            onOpenAppearance={(anchor) => {
              setSyncAnchor(null);
              setAppearanceAnchor(anchor);
            }}
            onOpenSync={(anchor) => {
              setAppearanceAnchor(null);
              setSyncAnchor(anchor);
            }}
            onOpenShortcuts={() => setShortcutsOpen(true)}
          />
        )}
      </div>

      {tabletBackdropOpen && (
        <div
          className="drawer-backdrop open"
          aria-hidden="true"
          onClick={() => {
            if (tabletDrawerOpen) {
              setTabletDrawerOpen(false);
            } else if (isSplitTask) {
              void closeTaskPane();
            }
          }}
        />
      )}

      {!isFullTask && !phoneTaskOverlayOpen && supportsSelection && (
        <BulkActionBar
          selectedCount={selectedIds.size}
          canEditEpic={canBulkEditEpic}
          onOpenPicker={(field, anchor) =>
            setTaskPicker({ field, taskIds: Array.from(selectedIds), anchor })
          }
          onClear={() => {
            setSelectedIds(new Set());
            selectionAnchorRef.current = null;
            setMobileSelectMode(false);
          }}
        />
      )}

      <SyncPopover
        anchor={syncAnchor}
        repos={store.repos}
        syncingRepoIds={store.syncingRepoIds}
        settingsHref={formatRoute(settingsReposTarget)}
        onNavigateSettings={() => void navigateGuarded(settingsReposTarget)}
        onRetrySync={onRetrySync}
        onClose={closeSync}
      />

      <AppearancePopover
        anchor={appearanceAnchor}
        appearance={appearance}
        onUpdate={onUpdateAppearance}
        onClose={closeAppearance}
      />

      <CommandPalette
        open={paletteOpen}
        mode={paletteMode}
        initialQuery={paletteInitialQuery}
        contextTask={paletteContextTask}
        tasks={store.tasks}
        epics={
          store.scope === "all"
            ? store.epics
            : store.epics.filter((e) => e.repo_id === store.scope)
        }
        repos={store.repos}
        scope={store.scope}
        explicitRepo={explicitRepo}
        appearance={appearance}
        onUpdateAppearance={onUpdateAppearance}
        onNavigate={(target) => void navigateGuarded(target)}
        onSelectScope={handleSelectScopeGuarded}
        onOpenTask={handleOpenTask}
        onOpenTaskPicker={(task, field) => handleOpenTaskPicker(task, field, null)}
        onReleaseClaim={handleReleaseClaim}
        onCopyTaskLink={handleCopyTaskLink}
        onOpenCapture={() => setCaptureOpen(true)}
        onOpenAttachRepo={() => setAttachOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onClose={() => setPaletteOpen(false)}
      />

      <QuickCaptureModal
        open={captureOpen}
        repos={store.repos}
        epics={store.epics}
        labels={store.labels}
        scope={store.scope}
        defaultEpicId={
          mainViewRoute.kind === "epic"
            ? (store.activeEpic?.id ?? ("id" in mainViewRoute ? mainViewRoute.id : null))
            : null
        }
        onCreateTask={onCreateTask}
        onCreateLabel={(repo, name, color) => onUpsertLabel({ repo, name, color })}
        onClose={() => setCaptureOpen(false)}
      />

      <EpicModal
        open={epicModalOpen}
        repos={store.repos}
        scope={store.scope}
        onCreateEpic={onCreateEpic}
        onClose={() => setEpicModalOpen(false)}
      />

      <AttachRepoModal
        open={attachOpen}
        onAttachRepo={onAttachRepo}
        onSetLedgerRemote={(repoId, ledgerRemote) =>
          onPatchRepo(repoId, { ledger_remote: ledgerRemote })
        }
        onComplete={(repo) => {
          handleSelectScopeGuarded(repo.id);
          onPushToast(`Attached ${formatRepoDisplayName(repo, store.repos)}`);
        }}
        onClose={() => setAttachOpen(false)}
      />

      <ShortcutsModal
        open={shortcutsOpen}
        context={{
          view: mainViewRoute.kind,
          activeLayout: effectiveActiveLayout,
          inboxLayout: effectiveInboxLayout,
          splitPaneOpen: isSplitTask,
          hasRepos,
          isWelcome: isFirstRunEmpty && mainViewRoute.kind !== "settings",
        }}
        onClose={closeShortcuts}
      />

      <RepoDock
        state={repoDock}
        repos={store.repos}
        repoActivity={store.repoActivity}
        currentScope={store.scope}
        onCommit={commitRepoDockScope}
        onCancel={closeRepoDock}
      />

      {pickerConfig && (
        <Picker
          open={Boolean(taskPicker)}
          anchor={taskPicker?.anchor ?? null}
          restoreFocusTo={taskPicker?.fromKeyboard ? null : undefined}
          title={pickerConfig.title}
          placeholder={pickerConfig.placeholder}
          shortcutHint={pickerConfig.shortcutHint}
          mode={pickerConfig.mode}
          options={pickerConfig.options}
          selectedValues={pickerConfig.selectedValues}
          enableNumberShortcuts={pickerConfig.enableNumberShortcuts}
          emptyText={pickerConfig.emptyText}
          normalizeCreateValue={taskPicker?.field === "labels" ? normalizeLabel : undefined}
          createLabel={
            taskPicker?.field === "labels" ? (name) => `Create label “${name}”` : undefined
          }
          onCreate={
            taskPicker?.field === "labels" && pickerRepoId ? handleCreateLabelInPicker : undefined
          }
          onSelect={handleTaskPickerSelect}
          onClose={() => setTaskPicker(null)}
        />
      )}

      <BlockedReasonPopover
        open={Boolean(blockedPrompt)}
        anchor={blockedPrompt?.anchor ?? null}
        tasks={blockedPrompt?.tasks ?? []}
        allTasks={store.tasks}
        onConfirm={({ blockedReason, blockedBy }) => {
          const targets = blockedPrompt?.tasks ?? [];
          setBlockedPrompt(null);
          if (targets.length === 0) return;
          void patchTasksWithPendingText(
            targets.map((t) => t.id),
            () => ({
              status: "blocked",
              blocked_reason: blockedReason,
              ...(blockedBy !== undefined ? { blocked_by: blockedBy } : {}),
            }),
            {
              toastMessage: `Marked ${describeTasks(targets)} blocked`,
              undoMessage: `Restored ${describeTasks(targets)}`,
            },
          );
        }}
        onCancel={() => setBlockedPrompt(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmPrompt)}
        title={confirmPrompt?.title ?? ""}
        body={confirmPrompt?.body ?? ""}
        confirmLabel={confirmPrompt?.confirmLabel ?? "Confirm"}
        danger={confirmPrompt?.danger ?? false}
        onConfirm={async () => {
          await confirmPrompt?.onConfirm();
        }}
        onCancel={() => {
          confirmPrompt?.onCancel?.();
          setConfirmPrompt(null);
        }}
      />

      <AuthModal
        open={store.authRequired}
        reason={store.authReason}
        onSubmit={onSignIn}
      />

      <ToastStack toasts={store.toasts} onDismiss={onDismissToast} />
    </>
  );
}
