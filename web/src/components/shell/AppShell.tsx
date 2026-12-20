import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { AppearanceState, PersistedAppearance } from "../../lib/appearance";
import {
  formatRoute,
  parseRoute,
  readBackgroundUrl,
  type AppRoute,
  type NavigableRoute,
} from "../../lib/router";
import {
  isEditableElement,
  resolveShortcut,
  type ShortcutViewKind,
} from "../../lib/shortcuts";
import type { PatchTasksOptions, StoreSnapshot, TaskPatchFields } from "../../lib/store";
import { loadUiPrefs, saveUiPrefs } from "../../lib/uiPrefs";
import {
  PRIORITIES,
  PRIORITY_LABELS,
  STATUS_LABELS,
  defaultLabelColor,
  normalizeLabel,
  type LabelView,
  type Priority,
  type RepoView,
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
import { Picker, type PickerOption } from "../overlays/Picker";
import { QuickCaptureModal } from "../overlays/QuickCaptureModal";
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
import { LabelChip } from "../primitives/LabelChip";
import { ToastStack } from "../primitives/ToastStack";
import { Tooltip } from "../primitives/Tooltip";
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
}

interface AppShellProps {
  route: AppRoute;
  store: StoreSnapshot;
  appearance: AppearanceState;
  onUpdateAppearance: (patch: Partial<PersistedAppearance>) => void;
  onNavigate: (route: NavigableRoute) => void;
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
  onAttachRepo: (path: string) => Promise<RepoView>;
  onPatchRepo: (
    repoId: string,
    body: { color?: string | null; ledger_remote?: string | null },
  ) => Promise<RepoView>;
  onDismissToast: (id: number) => void;
  onPushToast: (message: string) => void;
  onPushErrorToast: (message: string, subtext?: string) => void;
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
        store.activeEpic?.id === route.id
          ? store.activeEpic
          : store.epics.find((e) => e.id === route.id);
      return epic ? epic.title : "Epic";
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

function routeQueryBadges(route: AppRoute): Array<{ key: string; value: string }> {
  const chips: Array<{ key: string; value: string }> = [];
  if (route.kind === "active") {
    if (route.layout) chips.push({ key: "layout", value: route.layout });
    if (route.group) chips.push({ key: "group", value: route.group });
    if (route.order) chips.push({ key: "order", value: route.order });
    if (route.priority?.length) chips.push({ key: "priority", value: route.priority.join(",") });
    if (route.epic?.length) chips.push({ key: "epic", value: route.epic.join(",") });
    if (route.label?.length) chips.push({ key: "label", value: route.label.join(",") });
    if (route.agent) chips.push({ key: "agent", value: "1" });
    if (route.blocked) chips.push({ key: "blocked", value: "1" });
    if (route.q) chips.push({ key: "q", value: route.q });
  } else if (route.kind === "inbox" && route.view) {
    chips.push({ key: "view", value: route.view });
  } else if (route.kind === "epics") {
    if (route.status) chips.push({ key: "status", value: route.status });
    if (route.q) chips.push({ key: "q", value: route.q });
  } else if ((route.kind === "hold" || route.kind === "done") && route.q) {
    chips.push({ key: "q", value: route.q });
  } else if (route.kind === "settings" && route.section) {
    chips.push({ key: "section", value: `#${route.section}` });
  } else if (route.kind === "task") {
    chips.push({ key: "repo", value: route.repo });
    chips.push({ key: "mode", value: route.full ? "full page" : "split pane" });
  }
  return chips;
}

export function AppShell({
  route,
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
  onAttachRepo,
  onPatchRepo,
  onDismissToast,
  onPushToast,
  onPushErrorToast,
}: AppShellProps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(
    () => loadUiPrefs().sidebarCollapsed,
  );
  const [repoSwitcherOpen, setRepoSwitcherOpen] = useState(false);
  const [syncAnchor, setSyncAnchor] = useState<HTMLElement | null>(null);
  const [appearanceAnchor, setAppearanceAnchor] = useState<HTMLElement | null>(null);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteMode, setPaletteMode] = useState<PaletteMode>("command");
  const [captureOpen, setCaptureOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const [taskPicker, setTaskPicker] = useState<TaskPickerState | null>(null);
  const [blockedPrompt, setBlockedPrompt] = useState<BlockedPromptState | null>(null);
  const [confirmPrompt, setConfirmPrompt] = useState<ConfirmPromptState | null>(null);

  const [copiedCli, setCopiedCli] = useState(false);
  const pendingChordRef = useRef<"g" | null>(null);
  const chordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearChord = useCallback(() => {
    pendingChordRef.current = null;
    if (chordTimerRef.current !== null) {
      clearTimeout(chordTimerRef.current);
      chordTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearChord(), [clearChord]);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      saveUiPrefs({ sidebarCollapsed: next });
      return next;
    });
  }, []);

  const hasRepos = store.repos.length > 0;
  const openTask: TaskView | null = store.activeTask;
  const explicitRepo = "repo" in route && route.kind !== "task" ? route.repo : undefined;
  const anyPopoverOpen = Boolean(
    repoSwitcherOpen || syncAnchor || appearanceAnchor || taskPicker || blockedPrompt,
  );
  const anyModalOpen = Boolean(
    store.authRequired || paletteOpen || captureOpen || attachOpen || shortcutsOpen || confirmPrompt,
  );

  useEffect(() => {
    if (!store.authRequired) return;
    setRepoSwitcherOpen(false);
    setSyncAnchor(null);
    setAppearanceAnchor(null);
    setTaskPicker(null);
    setBlockedPrompt(null);
    setConfirmPrompt(null);
    setPaletteOpen(false);
    setCaptureOpen(false);
    setAttachOpen(false);
    setShortcutsOpen(false);
  }, [store.authRequired]);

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

  const applyStatusChange = useCallback(
    (
      taskIds: string[],
      status: TaskStatus,
      anchor: HTMLElement | null = null,
    ) => {
      const targets = findTasks(taskIds);
      if (targets.length === 0) return;

      if (status === "blocked") {
        setBlockedPrompt({ tasks: targets, anchor });
        return;
      }

      if (status === "ready" || status === "on_hold") {
        const claimed = targets.filter((t) => t.active_agent !== null);
        if (claimed.length > 0) {
          const destLabel = STATUS_LABELS[status];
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
            confirmLabel: `Release and move`,
            danger: false,
            onConfirm: async () => {
              setConfirmPrompt(null);
              await onPatchTasks(
                targets.map((t) => t.id),
                () => ({
                  status,
                  blocked_reason: null,
                  active_agent: null,
                }),
                {
                  toastMessage: `Moved ${describeTasks(targets)} to ${destLabel}`,
                  undoMessage: `Restored ${describeTasks(targets)}`,
                },
              );
            },
          });
          return;
        }
      }

      const destLabel = STATUS_LABELS[status];
      void onPatchTasks(
        targets.map((t) => t.id),
        () => ({ status }),
        {
          toastMessage: `Moved ${describeTasks(targets)} to ${destLabel}`,
          undoMessage: `Restored ${describeTasks(targets)}`,
        },
      );
    },
    [findTasks, onPatchTasks],
  );

  const handleReleaseClaim = useCallback(
    (task: TaskView) => {
      if (!task.active_agent) return;
      const agentName = task.active_agent.name;
      void onPatchTask(
        task.id,
        { active_agent: null },
        {
          toastMessage: `Released ${agentName} from ${task.display_id}`,
          undoMessage: `Restored ${agentName}'s claim on ${task.display_id}`,
        },
      );
    },
    [onPatchTask],
  );

  const handleOpenTask = useCallback(
    (task: TaskView, full: boolean) => {
      onNavigate({
        kind: "task",
        repo: task.repo_id,
        displayId: task.display_id,
        full,
      });
    },
    [onNavigate],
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

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (store.authRequired) return;

      const domOverlayOpen = Boolean(
        document.querySelector('[role="dialog"], [role="alertdialog"]'),
      );
      const action = resolveShortcut(
        {
          key: e.key,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          shiftKey: e.shiftKey,
          isComposing: e.isComposing,
          keyCode: e.keyCode,
        },
        {
          view: route.kind as ShortcutViewKind,
          isEditable: isEditableElement(e.target),
          modalOpen: anyModalOpen || (!anyPopoverOpen && domOverlayOpen),
          popoverOpen: anyPopoverOpen,
          splitPaneOpen: route.kind === "task" && !route.full,
          hasRepos,
          openTaskId: openTask?.id ?? null,
          pendingChord: pendingChordRef.current,
        },
      );

      if (!action) return;

      switch (action.type) {
        case "open_palette":
          e.preventDefault();
          clearChord();
          setRepoSwitcherOpen(false);
          setSyncAnchor(null);
          setAppearanceAnchor(null);
          setTaskPicker(null);
          setBlockedPrompt(null);
          setConfirmPrompt(null);
          setCaptureOpen(false);
          setAttachOpen(false);
          setShortcutsOpen(false);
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
        case "close_popover":
          e.preventDefault();
          clearChord();
          setRepoSwitcherOpen(false);
          setBlockedPrompt(null);
          setTaskPicker(null);
          setSyncAnchor(null);
          setAppearanceAnchor(null);
          break;
        case "close_modal":
          e.preventDefault();
          clearChord();
          setConfirmPrompt(null);
          setPaletteOpen(false);
          setCaptureOpen(false);
          setAttachOpen(false);
          setShortcutsOpen(false);
          break;
        case "close_split_pane": {
          e.preventDefault();
          clearChord();
          const bgUrl = readBackgroundUrl(window.history.state);
          const bgRoute = bgUrl ? parseRoute(bgUrl) : null;
          if (bgRoute && bgRoute.kind !== "not_found" && bgRoute.kind !== "task") {
            onNavigate(bgRoute);
          } else {
            onNavigate({ kind: "active" });
          }
          break;
        }
        case "toggle_full_page":
          if (route.kind === "task") {
            e.preventDefault();
            clearChord();
            onNavigate({ ...route, full: !route.full });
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
          onNavigate(explicitRepo ? { kind: action.target, repo: explicitRepo } : { kind: action.target });
          break;
        case "open_picker":
          e.preventDefault();
          clearChord();
          setTaskPicker({ field: action.field, taskIds: action.targetIds, anchor: null });
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    store.authRequired,
    route,
    anyModalOpen,
    anyPopoverOpen,
    hasRepos,
    explicitRepo,
    openTask?.id,
    clearChord,
    toggleSidebar,
    onNavigate,
  ]);

  const closeSync = useCallback(() => {
    setSyncAnchor(null);
  }, []);

  const closeAppearance = useCallback(() => {
    setAppearanceAnchor(null);
  }, []);

  const offline = store.loaded && !store.sseConnected && !store.authRequired;
  const currentRepo =
    store.scope === "all" ? null : store.repos.find((r) => r.id === store.scope) ?? null;

  const liveCount = store.tasks.filter((t) => t.active_agent && t.status !== "blocked").length;
  const blockedCount = store.tasks.filter((t) => t.status === "blocked").length;
  const inboxCount = store.tasks.filter((t) => t.status === "inbox").length;
  const readyCount = store.tasks.filter((t) => t.status === "ready").length;
  const activeCount = store.tasks.filter(
    (t) => t.status === "ready" || t.status === "in_progress" || t.status === "blocked",
  ).length;
  const holdCount = store.tasks.filter((t) => t.status === "on_hold").length;
  const doneCount = store.tasks.filter((t) => t.status === "done" || t.status === "cancelled").length;
  const scopedEpics =
    store.scope === "all"
      ? store.epics
      : store.epics.filter((e) => e.repo_id === store.scope);

  const heading = routeHeading(route, store);
  const queryBadges = routeQueryBadges(route);
  const nowHref = formatRoute({ kind: "now" });
  const settingsReposTarget: NavigableRoute = { kind: "settings", section: "repos" };

  const handleLinkClick = (target: NavigableRoute) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
      e.preventDefault();
      onNavigate(target);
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
    if (!pickerRepoId) return [];
    const fromStore = store.labels.filter((l) => l.repo_id === pickerRepoId);
    if (fromStore.length > 0) return fromStore;
    return store.repos.find((r) => r.id === pickerRepoId)?.labels ?? [];
  }, [pickerRepoId, store.labels, store.repos]);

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

    if (taskPicker.field === "status") {
      return {
        title: "Status",
        placeholder: "Set status…",
        shortcutHint: "S",
        mode: "single",
        enableNumberShortcuts: true,
        options: ALL_STATUSES.map((st, idx) => ({
          value: st,
          label: STATUS_LABELS[st],
          icon: <StatusIcon status={st} size={13} />,
          shortcutDigit: String(idx + 1),
        })),
        selectedValues: [pickerPrimaryTask.status],
        emptyText: "No matching statuses",
      };
    }

    if (taskPicker.field === "priority") {
      return {
        title: "Priority",
        placeholder: "Set priority…",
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
        selectedValues: [
          pickerPrimaryTask.priority === null ? "none" : String(pickerPrimaryTask.priority),
        ],
        emptyText: "No matching priorities",
      };
    }

    if (taskPicker.field === "epic") {
      const eligibleEpics = pickerRepoId
        ? store.epics.filter((e) => e.repo_id === pickerRepoId)
        : [];
      return {
        title: "Epic",
        placeholder: "Move to epic…",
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
            icon: <EpicIcon status={ep.status} color={ep.color} size={13} />,
          })),
        ],
        selectedValues: [pickerPrimaryTask.epic_id ?? ""],
        emptyText: "No matching epics",
      };
    }

    // Labels (multi-select)
    const known = new Map<string, LabelView>();
    for (const l of pickerRepoLabels) known.set(l.name, l);
    for (const name of pickerPrimaryTask.labels) {
      if (!known.has(name)) {
        known.set(name, {
          repo_id: pickerPrimaryTask.repo_id,
          name,
          color: defaultLabelColor(name),
          task_count: 0,
        });
      }
    }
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
      selectedValues: pickerPrimaryTask.labels,
      emptyText: "No matching labels",
    };
  }, [taskPicker, pickerPrimaryTask, pickerRepoId, store.epics, pickerRepoLabels]);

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
      void onPatchTasks(ids, () => ({ priority: nextPri }), {
        toastMessage: `Set priority to ${label} on ${describeTasks(pickerTargets)}`,
        undoMessage: `Restored priority on ${describeTasks(pickerTargets)}`,
      });
      return;
    }

    if (taskPicker.field === "epic") {
      const nextEpicId = val || null;
      const epic = nextEpicId ? store.epics.find((e) => e.id === nextEpicId) : null;
      void onPatchTasks(ids, () => ({ epic_id: nextEpicId }), {
        toastMessage: epic
          ? `Moved ${describeTasks(pickerTargets)} to ${epic.title}`
          : `Removed epic from ${describeTasks(pickerTargets)}`,
        undoMessage: `Restored epic on ${describeTasks(pickerTargets)}`,
      });
      return;
    }

    // Labels toggle (multi-select)
    const primaryHas = pickerTargets[0].labels.includes(val);
    void onPatchTasks(
      ids,
      (t) => ({
        labels: primaryHas
          ? t.labels.filter((l) => l !== val)
          : t.labels.includes(val)
            ? t.labels
            : [...t.labels, val],
      }),
      {
        toastMessage: primaryHas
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
    await onPatchTasks(
      ids,
      (t) => ({ labels: t.labels.includes(name) ? t.labels : [...t.labels, name] }),
      {
        toastMessage: `Added label ${name} to ${describeTasks(pickerTargets)}`,
        undoMessage: `Restored labels on ${describeTasks(pickerTargets)}`,
      },
    );
  };

  const isFirstRunEmpty =
    store.loaded && !store.error && store.repos.length === 0 && route.kind !== "not_found";

  const cliAttachHint = "tuhdoo repo add <path>";

  return (
    <>
      <div className="repo-top-bar" aria-hidden="true" />
      <div className={`app-shell${sidebarCollapsed ? " sidebar-collapsed" : ""}`}>
        <Sidebar
          route={route}
          repos={store.repos}
          epics={store.epics}
          tasks={store.tasks}
          scope={store.scope}
          repoSwitcherOpen={repoSwitcherOpen}
          onRepoSwitcherOpenChange={setRepoSwitcherOpen}
          offline={offline}
          collapsed={sidebarCollapsed}
          appearance={appearance}
          onNavigate={onNavigate}
          onSelectScope={onSelectScope}
          onOpenSync={(anchor) => {
            setAppearanceAnchor(null);
            setSyncAnchor((cur) => (cur ? null : anchor));
          }}
          onOpenAppearance={(anchor) => {
            setSyncAnchor(null);
            setAppearanceAnchor((cur) => (cur ? null : anchor));
          }}
          onOpenAttachRepo={() => setAttachOpen(true)}
          onRetryConnect={onRetryConnect}
          onToggleCollapse={toggleSidebar}
        />

        <div className="workspace">
          <main className="main-col">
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

            <header className="view-header">
              <div className="vh-left">
                <Tooltip label="Expand sidebar" shortcut="[" placement="bottom">
                  <button
                    type="button"
                    className="icon-btn sidebar-open-btn"
                    aria-label="Expand sidebar"
                    onClick={toggleSidebar}
                  >
                    <SidebarIcon size={14} />
                  </button>
                </Tooltip>
                <h1 className="vh-title">{isFirstRunEmpty ? "Welcome to tuhdoo" : heading}</h1>
                {!isFirstRunEmpty && route.kind !== "not_found" && store.repos.length > 0 && (
                  currentRepo ? (
                    <span className="vh-repo">
                      <span className="vh-sep" aria-hidden="true">·</span>
                      {currentRepo.color && <span className="repo-dot" aria-hidden="true" />}
                      <span>{currentRepo.name}</span>
                    </span>
                  ) : (
                    <span className="vh-sub">· All repos</span>
                  )
                )}
                {!isFirstRunEmpty && route.kind === "now" && store.loaded && (
                  <div className="kpi-strip">
                    {liveCount > 0 && (
                      <span className="kpi-pill is-live">
                        <span className="live-dot" aria-hidden="true" />
                        {liveCount} working
                      </span>
                    )}
                    {blockedCount > 0 && (
                      <span className="kpi-pill is-warn">{blockedCount} need you</span>
                    )}
                    {inboxCount > 0 && <span className="kpi-pill">{inboxCount} to triage</span>}
                    <span className="kpi-pill">{readyCount} ready</span>
                  </div>
                )}
              </div>
              <div className="vh-right">
                {!isFirstRunEmpty && (
                  <>
                    <Tooltip label="Command palette" shortcut="⌘K" placement="bottom">
                      <Button
                        variant="icon"
                        aria-label="Command palette"
                        onClick={() => {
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
                        onClick={() => setCaptureOpen(true)}
                      >
                        <PlusIcon size={12} />
                        <span>New</span>
                        <Kbd onAccent>C</Kbd>
                      </Button>
                    )}
                  </>
                )}
              </div>
            </header>

            <div className="view-scroll">
              {route.kind === "not_found" ? (
                <EmptyState
                  icon={<SearchIcon size={20} />}
                  title="Page not found"
                  description={
                    <>
                      No view matches <span className="mono">{route.path}</span>.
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
                        ? route.kind === "task" && store.activeTask
                          ? `${store.activeTask.display_id}: ${store.activeTask.title}`
                          : currentRepo
                            ? `${currentRepo.name} (${currentRepo.prefix})`
                            : store.repos.length > 0
                              ? `All repositories (${store.repos.length})`
                              : "No repositories attached"
                        : "Loading workspace…"}
                    </h2>
                    <p className="placeholder-desc">
                      {route.kind === "task"
                        ? store.activeTaskNotFound
                          ? `Task ${route.displayId} was not found in ${route.repo}.`
                          : store.activeTask
                            ? store.activeTask.blocked_reason
                              ? `Blocked: ${store.activeTask.blocked_reason}`
                              : store.activeTask.active_agent
                                ? `Claimed by ${store.activeTask.active_agent.name} on ${store.activeTask.active_agent.machine}`
                                : `Status: ${STATUS_LABELS[store.activeTask.status]}`
                            : `Loading ${route.displayId} from ${route.repo}…`
                        : route.kind === "epic"
                          ? store.activeEpicNotFound
                            ? `Epic ${route.id} was not found.`
                            : store.activeEpic
                              ? `${store.activeEpic.title} (${store.activeEpic.done_count}/${store.activeEpic.total_count} done)`
                              : `Loading epic ${route.id}…`
                          : store.error
                            ? `Error loading workspace: ${store.error}`
                            : "Workspace shell connected to the live daemon store."}
                    </p>

                    {route.kind === "task" && store.activeTask && (
                      <div className="prop-pills">
                        <button
                          type="button"
                          className="prop-pill"
                          aria-haspopup="listbox"
                          onClick={(e) =>
                            handleOpenTaskPicker(store.activeTask!, "status", e.currentTarget)
                          }
                        >
                          <StatusIcon status={store.activeTask.status} size={13} />
                          <span>{STATUS_LABELS[store.activeTask.status]}</span>
                        </button>
                        <button
                          type="button"
                          className="prop-pill"
                          aria-haspopup="listbox"
                          onClick={(e) =>
                            handleOpenTaskPicker(store.activeTask!, "priority", e.currentTarget)
                          }
                        >
                          <PriorityIcon priority={store.activeTask.priority} size={13} />
                          <span>
                            {store.activeTask.priority === null
                              ? "No priority"
                              : PRIORITY_LABELS[store.activeTask.priority]}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="prop-pill"
                          aria-haspopup="listbox"
                          onClick={(e) =>
                            handleOpenTaskPicker(store.activeTask!, "epic", e.currentTarget)
                          }
                        >
                          <EpicIcon color={store.activeTask.epic_color} size={13} />
                          <span>{store.activeTask.epic_title ?? "No epic"}</span>
                        </button>
                        <button
                          type="button"
                          className="prop-pill"
                          aria-haspopup="listbox"
                          onClick={(e) =>
                            handleOpenTaskPicker(store.activeTask!, "labels", e.currentTarget)
                          }
                        >
                          <PlusIcon size={11} />
                          <span>Labels ({store.activeTask.labels.length})</span>
                        </button>
                        {store.activeTask.labels.map((name) => {
                          const def = store.labels.find(
                            (l) => l.repo_id === store.activeTask!.repo_id && l.name === name,
                          );
                          return (
                            <LabelChip
                              key={name}
                              name={name}
                              color={def?.color ?? defaultLabelColor(name)}
                            />
                          );
                        })}
                      </div>
                    )}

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
          </main>
        </div>
      </div>

      <SyncPopover
        anchor={syncAnchor}
        repos={store.repos}
        syncingRepoIds={store.syncingRepoIds}
        settingsHref={formatRoute(settingsReposTarget)}
        onNavigateSettings={() => onNavigate(settingsReposTarget)}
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
        contextTask={openTask}
        tasks={store.tasks}
        hasRepos={hasRepos}
        explicitRepo={explicitRepo}
        appearance={appearance}
        onUpdateAppearance={onUpdateAppearance}
        onNavigate={onNavigate}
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
        defaultEpicId={route.kind === "epic" ? route.id : null}
        onCreateTask={onCreateTask}
        onCreateLabel={(repo, name, color) => onUpsertLabel({ repo, name, color })}
        onClose={() => setCaptureOpen(false)}
      />

      <AttachRepoModal
        open={attachOpen}
        onAttachRepo={onAttachRepo}
        onSetLedgerRemote={(repoId, ledgerRemote) =>
          onPatchRepo(repoId, { ledger_remote: ledgerRemote })
        }
        onComplete={(repo) => {
          onSelectScope(repo.id);
          onPushToast(`Attached ${repo.name}`);
        }}
        onClose={() => setAttachOpen(false)}
      />

      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      {pickerConfig && (
        <Picker
          open={Boolean(taskPicker)}
          anchor={taskPicker?.anchor ?? null}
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
          void onPatchTasks(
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
        onCancel={() => setConfirmPrompt(null)}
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
