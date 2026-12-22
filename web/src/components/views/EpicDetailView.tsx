import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type MutableRefObject,
} from "react";
import { ApiError } from "../../lib/api";
import { REPO_SWATCHES } from "../../lib/appearance";
import { renderMarkdown, toggleMarkdownCheckbox } from "../../lib/markdown";
import { formatRoute, type EpicDetailRoute, type NavigableRoute } from "../../lib/router";
import type { EpicPatchFields, PatchEpicOptions, StoreSnapshot } from "../../lib/store";
import {
  createEditableField,
  getEpicActiveAgents,
  getListVisualOrderIds,
  groupEpicTasks,
  isEditableFieldDirty,
  reconcileEditableField,
  resolveFieldKeepMine,
  resolveFieldUseTheirs,
  type EditableFieldState,
} from "../../lib/tasks";
import { formatRelativeTime } from "../../lib/time";
import type { VisibleRowProp } from "../../lib/uiPrefs";
import {
  EPIC_STATUSES,
  EPIC_STATUS_LABELS,
  PRIORITIES,
  PRIORITY_LABELS,
  type EpicDetail,
  type EpicStatus,
  type Priority,
  type TaskView,
} from "../../types";
import { Picker, type PickerOption } from "../overlays/Picker";
import { Avatar } from "../primitives/Avatar";
import { Button } from "../primitives/Button";
import { EmptyState } from "../primitives/EmptyState";
import {
  CheckIcon,
  ChevronIcon,
  CopyIcon,
  EpicIcon,
  PlusIcon,
  PriorityIcon,
  SidebarIcon,
} from "../primitives/Icons";
import { Kbd } from "../primitives/Kbd";
import { ProgressRing } from "../primitives/ProgressRing";
import { RepoBadge } from "../primitives/RepoBadge";
import { Skeleton } from "../primitives/Skeleton";
import { SwatchPicker } from "../primitives/SwatchPicker";
import { Tooltip } from "../primitives/Tooltip";
import { ShortcutsTrigger } from "../shell/ShortcutsTrigger";
import { TaskList } from "../tasks/TaskList";
import { LiveTimer } from "../tasks/TaskRow";

export interface EpicDetailController {
  flushPendingEdits: () => Promise<boolean>;
}

export interface EpicDetailViewProps {
  route: EpicDetailRoute;
  store: StoreSnapshot;
  visibleProps: Record<VisibleRowProp, boolean>;
  focusedTaskId: string | null;
  openTaskId: string | null;
  selectedIds: ReadonlySet<string>;
  mobileSelectMode: boolean;
  overlayResetKey: number;
  shortcutsOpen: boolean;
  onToggleShortcuts: () => void;
  controllerRef: MutableRefObject<EpicDetailController | null>;
  onVisualOrderChange: (ids: string[]) => void;
  onActiveTaskIdsChange: (ids: string[]) => void;
  onToggleSidebar: (anchor?: HTMLElement | null) => void;
  onToggleMobileSelectMode: () => void;
  onLongPressSelect?: (taskId: string) => void;
  onOpenCapture: () => void;
  onOpenTask: (task: TaskView) => void;
  onFocusTask: (taskId: string) => void;
  onToggleSelect: (taskId: string, shiftKey: boolean) => void;
  onOpenTaskPicker: (
    task: TaskView,
    field: "status" | "priority" | "epic" | "labels",
    anchor: HTMLElement,
  ) => void;
  onNavigate: (route: NavigableRoute) => void;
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
  onPushToast: (message: string) => void;
  onPushErrorToast: (message: string, subtext?: string) => void;
}

type EpicPickerKind = null | "status" | "priority";

const STATUS_SEGMENTS: ReadonlyArray<{
  key: "done" | "in_progress" | "blocked" | "ready" | "on_hold" | "inbox";
  label: string;
  color: string;
}> = [
  { key: "done", label: "Done", color: "var(--st-done)" },
  { key: "in_progress", label: "In progress", color: "var(--st-progress)" },
  { key: "blocked", label: "Blocked", color: "var(--st-blocked)" },
  { key: "ready", label: "Ready", color: "var(--st-ready)" },
  { key: "on_hold", label: "On hold", color: "var(--st-hold)" },
  { key: "inbox", label: "Inbox", color: "var(--st-inbox)" },
];

export function EpicDetailView({
  route,
  store,
  visibleProps,
  focusedTaskId,
  openTaskId,
  selectedIds,
  mobileSelectMode,
  overlayResetKey,
  shortcutsOpen,
  onToggleShortcuts,
  controllerRef,
  onVisualOrderChange,
  onActiveTaskIdsChange,
  onToggleSidebar,
  onToggleMobileSelectMode,
  onLongPressSelect,
  onOpenCapture,
  onOpenTask,
  onFocusTask,
  onToggleSelect,
  onOpenTaskPicker,
  onNavigate,
  onPatchEpic,
  onAddEpicNote,
  onPushToast,
  onPushErrorToast,
}: EpicDetailViewProps) {
  const epic: EpicDetail | null =
    store.activeEpic &&
    ("displayId" in route
      ? store.activeEpic.repo_id === route.repo &&
        store.activeEpic.display_id.toLowerCase() === route.displayId.toLowerCase()
      : store.activeEpic.id === route.id)
      ? store.activeEpic
      : null;
  const notFound = store.activeEpicNotFound;
  const routeIdentifier = "displayId" in route ? route.displayId : route.id;

  const [copiedId, setCopiedId] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyEpicId = useCallback(async () => {
    const idText = epicRef.current?.display_id;
    if (!idText) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(idText);
      } else {
        const ta = document.createElement("textarea");
        ta.value = idText;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopiedId(true);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedId(false);
      }, 1500);
      onPushToast(`Copied ${idText}`);
    } catch {
      onPushErrorToast("Couldn't copy epic ID");
    }
  }, [onPushToast, onPushErrorToast]);

  const [titleField, setTitleField] = useState<EditableFieldState>(() =>
    createEditableField(epic?.title ?? ""),
  );
  const [descField, setDescField] = useState<EditableFieldState>(() =>
    createEditableField(epic?.description ?? ""),
  );
  const [titleError, setTitleError] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [postingNote, setPostingNote] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [pickerKind, setPickerKind] = useState<EpicPickerKind>(null);
  const [pickerAnchor, setPickerAnchor] = useState<HTMLElement | null>(null);

  const loadedEpicIdRef = useRef<string | null>(epic?.id ?? null);
  const descRef = useRef<HTMLTextAreaElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const inFlightSaveRef = useRef<Promise<boolean> | null>(null);
  const carriedInFlightRef = useRef<Set<"title" | "description">>(new Set());

  const titleFieldRef = useRef(titleField);
  titleFieldRef.current = titleField;
  const descFieldRef = useRef(descField);
  descFieldRef.current = descField;
  const epicRef = useRef(epic);
  epicRef.current = epic;

  useEffect(() => {
    setPickerKind(null);
    setPickerAnchor(null);
  }, [overlayResetKey]);

  // Reconcile incoming SSE / store refreshes without overwriting edited fields.
  useEffect(() => {
    if (!epic) {
      loadedEpicIdRef.current = null;
      carriedInFlightRef.current.clear();
      setPostingNote(false);
      return;
    }

    if (loadedEpicIdRef.current !== epic.id) {
      loadedEpicIdRef.current = epic.id;
      carriedInFlightRef.current.clear();
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      setCopiedId(false);
      setTitleField(createEditableField(epic.title));
      setDescField(createEditableField(epic.description));
      setTitleError(null);
      setNoteDraft("");
      setPostingNote(false);
      setPickerKind(null);
      setPickerAnchor(null);
      setCollapsedGroups(new Set());
      return;
    }

    if (!carriedInFlightRef.current.has("title")) {
      setTitleField((cur) => reconcileEditableField(cur, epic.title));
    }
    if (!carriedInFlightRef.current.has("description")) {
      setDescField((cur) => reconcileEditableField(cur, epic.description));
    }
  }, [epic]);

  // Autofocus spec editor when entering edit mode.
  useEffect(() => {
    if (descField.editing) {
      const el = descRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    }
  }, [descField.editing]);

  const getPendingTextPatch = useCallback((): EpicPatchFields => {
    const current = epicRef.current;
    if (!current) return {};
    const patch: EpicPatchFields = {};

    const tf = titleFieldRef.current;
    const trimmedTitle = tf.draft.trim();
    if (
      tf.conflictServerValue === null &&
      isEditableFieldDirty(tf) &&
      trimmedTitle &&
      trimmedTitle !== current.title
    ) {
      patch.title = trimmedTitle;
    }

    const df = descFieldRef.current;
    if (
      df.conflictServerValue === null &&
      isEditableFieldDirty(df) &&
      df.draft !== current.description
    ) {
      patch.description = df.draft;
    }

    return patch;
  }, []);

  const markFieldsInFlight = useCallback(
    (epicId: string, sentPatch: EpicPatchFields, inFlight: boolean) => {
      if (loadedEpicIdRef.current !== epicId) return;
      const set = carriedInFlightRef.current;
      const update = (field: "title" | "description") => {
        if (inFlight) set.add(field);
        else set.delete(field);
      };
      if (sentPatch.title !== undefined) update("title");
      if (sentPatch.description !== undefined) update("description");
    },
    [],
  );

  const markFieldsSaved = useCallback((epicId: string, sentPatch: EpicPatchFields) => {
    if (loadedEpicIdRef.current !== epicId) return;
    if (sentPatch.title !== undefined) {
      const saved = sentPatch.title;
      setTitleField((cur) => ({
        ...cur,
        draft: cur.draft.trim() === saved ? saved : cur.draft,
        baseline: saved,
        conflictServerValue: null,
      }));
    }
    if (sentPatch.description !== undefined) {
      const saved = sentPatch.description;
      setDescField((cur) => ({
        ...cur,
        baseline: saved,
        conflictServerValue: null,
      }));
    }
  }, []);

  const saveTitle = useCallback(async (): Promise<boolean> => {
    if (inFlightSaveRef.current) {
      await inFlightSaveRef.current;
    }
    const current = epicRef.current;
    if (!current) return true;
    const tf = titleFieldRef.current;
    const trimmed = tf.draft.trim();
    if (!trimmed) {
      setTitleError("Title cannot be empty");
      return false;
    }
    setTitleError(null);
    if (tf.conflictServerValue !== null) return true;
    if (trimmed === current.title && !isEditableFieldDirty(tf)) {
      setTitleField((cur) => ({ ...cur, draft: trimmed, editing: false }));
      return true;
    }

    const patch: EpicPatchFields = { title: trimmed };
    const pendingDesc = descFieldRef.current;
    if (
      pendingDesc.conflictServerValue === null &&
      isEditableFieldDirty(pendingDesc) &&
      pendingDesc.draft !== current.description
    ) {
      patch.description = pendingDesc.draft;
    }

    markFieldsInFlight(current.id, patch, true);
    const p = onPatchEpic(current.id, current.repo_id, patch, {
      errorLabel: "Couldn't save epic title",
      optimistic: false,
    })
      .then((ok) => {
        if (ok) {
          markFieldsSaved(current.id, patch);
          setTitleField((cur) => ({ ...cur, editing: false }));
        }
        return ok;
      })
      .finally(() => {
        markFieldsInFlight(current.id, patch, false);
        if (inFlightSaveRef.current === p) inFlightSaveRef.current = null;
      });
    inFlightSaveRef.current = p;
    return p;
  }, [markFieldsInFlight, markFieldsSaved, onPatchEpic]);

  const saveDescription = useCallback(async (): Promise<boolean> => {
    if (inFlightSaveRef.current) {
      await inFlightSaveRef.current;
    }
    const current = epicRef.current;
    if (!current) return true;
    const df = descFieldRef.current;
    if (df.conflictServerValue !== null) return true;
    if (df.draft === current.description && !isEditableFieldDirty(df)) {
      setDescField((cur) => ({ ...cur, editing: false }));
      return true;
    }

    const patch: EpicPatchFields = { description: df.draft };
    const pendingTitle = titleFieldRef.current;
    const trimmedTitle = pendingTitle.draft.trim();
    if (
      pendingTitle.conflictServerValue === null &&
      isEditableFieldDirty(pendingTitle) &&
      trimmedTitle &&
      trimmedTitle !== current.title
    ) {
      patch.title = trimmedTitle;
    }

    markFieldsInFlight(current.id, patch, true);
    const p = onPatchEpic(current.id, current.repo_id, patch, {
      errorLabel: "Couldn't save epic specification",
      optimistic: false,
    })
      .then((ok) => {
        if (ok) {
          markFieldsSaved(current.id, patch);
          setDescField((cur) => ({ ...cur, editing: false }));
        }
        return ok;
      })
      .finally(() => {
        markFieldsInFlight(current.id, patch, false);
        if (inFlightSaveRef.current === p) inFlightSaveRef.current = null;
      });
    inFlightSaveRef.current = p;
    return p;
  }, [markFieldsInFlight, markFieldsSaved, onPatchEpic]);

  const patchPropertyWithPendingText = useCallback(
    async (propPatch: EpicPatchFields, toastMessage?: string) => {
      const current = epicRef.current;
      if (!current) return;
      const pendingText = getPendingTextPatch();
      const combined: EpicPatchFields = { ...pendingText, ...propPatch };
      const hasPending = Object.keys(pendingText).length > 0;
      if (hasPending) {
        markFieldsInFlight(current.id, pendingText, true);
      }
      try {
        const ok = await onPatchEpic(current.id, current.repo_id, combined, {
          toastMessage,
          errorLabel: "Couldn't update epic",
        });
        if (ok && hasPending) {
          markFieldsSaved(current.id, pendingText);
        }
      } finally {
        if (hasPending) {
          markFieldsInFlight(current.id, pendingText, false);
        }
      }
    },
    [getPendingTextPatch, markFieldsInFlight, markFieldsSaved, onPatchEpic],
  );

  const flushPendingEdits = useCallback(async (): Promise<boolean> => {
    if (inFlightSaveRef.current) {
      const prevOk = await inFlightSaveRef.current;
      if (!prevOk) return false;
    }
    const current = epicRef.current;
    if (!current) return true;
    if (
      titleFieldRef.current.conflictServerValue !== null ||
      descFieldRef.current.conflictServerValue !== null
    ) {
      return false;
    }
    const tf = titleFieldRef.current;
    if (isEditableFieldDirty(tf) && !tf.draft.trim()) {
      setTitleError("Title cannot be empty");
      titleInputRef.current?.focus();
      return false;
    }
    const patch = getPendingTextPatch();
    if (Object.keys(patch).length === 0) return true;

    markFieldsInFlight(current.id, patch, true);
    try {
      const ok = await onPatchEpic(current.id, current.repo_id, patch, {
        errorLabel: "Couldn't save epic changes",
        optimistic: false,
      });
      if (ok) {
        markFieldsSaved(current.id, patch);
        setTitleField((cur) => ({ ...cur, editing: false }));
        setDescField((cur) => ({ ...cur, editing: false }));
      }
      return ok;
    } finally {
      markFieldsInFlight(current.id, patch, false);
    }
  }, [getPendingTextPatch, markFieldsInFlight, markFieldsSaved, onPatchEpic]);

  useEffect(() => {
    controllerRef.current = { flushPendingEdits };
    return () => {
      controllerRef.current = null;
    };
  }, [controllerRef, flushPendingEdits]);

  const handleToggleCheckbox = useCallback(
    async (checkboxIndex: number) => {
      const current = epicRef.current;
      if (
        !current ||
        descFieldRef.current.editing ||
        descFieldRef.current.conflictServerValue !== null
      ) {
        return;
      }
      const rewritten = toggleMarkdownCheckbox(descFieldRef.current.draft, checkboxIndex);
      if (rewritten === descFieldRef.current.draft) return;

      const patch: EpicPatchFields = { ...getPendingTextPatch(), description: rewritten };
      markFieldsInFlight(current.id, patch, true);
      try {
        const ok = await onPatchEpic(current.id, current.repo_id, patch, {
          errorLabel: "Couldn't update checklist item",
          optimistic: false,
        });
        if (ok) {
          markFieldsSaved(current.id, patch);
          setDescField((cur) => ({
            ...cur,
            draft: rewritten,
            baseline: rewritten,
            conflictServerValue: null,
          }));
        }
      } finally {
        markFieldsInFlight(current.id, patch, false);
      }
    },
    [getPendingTextPatch, markFieldsInFlight, markFieldsSaved, onPatchEpic],
  );

  const submitNote = useCallback(async () => {
    const current = epicRef.current;
    const trimmed = noteDraft.trim();
    if (!current || !trimmed || postingNote) return;
    setPostingNote(true);
    try {
      await onAddEpicNote(current.id, { repo: current.repo_id, body: trimmed });
      setNoteDraft("");
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) {
        onPushErrorToast(
          "Couldn't post epic note",
          err instanceof Error ? err.message : String(err),
        );
      }
    } finally {
      setPostingNote(false);
    }
  }, [noteDraft, postingNote, onAddEpicNote, onPushErrorToast]);

  const epicTasks = useMemo(() => epic?.tasks ?? [], [epic?.tasks]);
  const taskGroups = useMemo(() => groupEpicTasks(epicTasks), [epicTasks]);
  const visualOrderIds = useMemo(
    () => getListVisualOrderIds(taskGroups, collapsedGroups),
    [taskGroups, collapsedGroups],
  );
  const allChildIds = useMemo(() => epicTasks.map((t) => t.id), [epicTasks]);

  useEffect(() => {
    onVisualOrderChange(visualOrderIds);
  }, [visualOrderIds, onVisualOrderChange]);

  useEffect(() => {
    onActiveTaskIdsChange(allChildIds);
  }, [allChildIds, onActiveTaskIdsChange]);

  const handleToggleGroup = useCallback((groupKey: string) => {
    setCollapsedGroups((cur) => {
      const next = new Set(cur);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  }, []);

  const statusOptions: PickerOption[] = useMemo(
    () =>
      EPIC_STATUSES.map((st, idx) => ({
        value: st,
        label: EPIC_STATUS_LABELS[st],
        icon: <EpicIcon status={st} color={epic?.color} size={13} />,
        shortcutDigit: String(idx + 1),
      })),
    [epic?.color],
  );

  const priorityOptions: PickerOption[] = useMemo(
    () => [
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
    [],
  );

  const epicsBackRoute: NavigableRoute =
    !("displayId" in route) && route.repo ? { kind: "epics", repo: route.repo } : { kind: "epics" };
  const epicsBackHref = formatRoute(epicsBackRoute);

  const handleBackClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
      e.preventDefault();
      onNavigate(epicsBackRoute);
    }
  };

  if (notFound) {
    return (
      <div className="active-view-root">
        <header className="view-header">
          <div className="vh-left">
            <Tooltip label="Expand sidebar" shortcut="[" placement="bottom">
              <button
                type="button"
                className="icon-btn sidebar-open-btn"
                aria-label="Open navigation"
                onClick={(e) => onToggleSidebar(e.currentTarget)}
              >
                <SidebarIcon size={14} />
              </button>
            </Tooltip>
            <a className="btn btn-sm btn-ghost" href={epicsBackHref} onClick={handleBackClick}>
              <ChevronIcon dir="left" size={12} />
              <span>Epics</span>
            </a>
          </div>
          <div className="vh-right">
            <ShortcutsTrigger open={shortcutsOpen} onToggle={onToggleShortcuts} />
          </div>
        </header>
        <div className="view-scroll">
          <EmptyState
            icon={<EpicIcon status="planned" size={22} />}
            title="Epic not found"
            description={
              <>
                No epic matches <span className="mono">{routeIdentifier}</span>. It may have moved
                or no longer exists.
              </>
            }
            action={
              <a className="btn btn-primary" href={epicsBackHref} onClick={handleBackClick}>
                Back to Epics
              </a>
            }
          />
        </div>
      </div>
    );
  }

  if (!epic) {
    return (
      <div className="active-view-root">
        <header className="view-header">
          <div className="vh-left">
            <Tooltip label="Expand sidebar" shortcut="[" placement="bottom">
              <button
                type="button"
                className="icon-btn sidebar-open-btn"
                aria-label="Open navigation"
                onClick={(e) => onToggleSidebar(e.currentTarget)}
              >
                <SidebarIcon size={14} />
              </button>
            </Tooltip>
            <a className="btn btn-sm btn-ghost" href={epicsBackHref} onClick={handleBackClick}>
              <ChevronIcon dir="left" size={12} />
              <span>Epics</span>
            </a>
          </div>
          <div className="vh-right">
            <ShortcutsTrigger open={shortcutsOpen} onToggle={onToggleShortcuts} />
          </div>
        </header>
        <div className="view-scroll">
          <div className="epic-detail-wrap">
            <Skeleton width="40%" height={28} />
            <div className="epic-detail-top">
              <Skeleton height={220} />
              <Skeleton height={220} />
            </div>
          </div>
        </div>
      </div>
    );
  }

  const pct = epic.total_count > 0 ? Math.round((epic.done_count / epic.total_count) * 100) : 0;
  const repo = store.repos.find((r) => r.id === epic.repo_id) ?? null;
  const epicLabelsCatalog =
    store.scope === "all" || store.scope === epic.repo_id ? store.labels : (repo?.labels ?? []);
  const claimedTasks = getEpicActiveAgents(epic.id, epicTasks);

  const counts = {
    done: epicTasks.filter((t) => t.status === "done").length,
    in_progress: epicTasks.filter((t) => t.status === "in_progress").length,
    blocked: epicTasks.filter((t) => t.status === "blocked").length,
    ready: epicTasks.filter((t) => t.status === "ready").length,
    on_hold: epicTasks.filter((t) => t.status === "on_hold").length,
    inbox: epicTasks.filter((t) => t.status === "inbox").length,
  };
  const breakdownSum = Object.values(counts).reduce((acc, n) => acc + n, 0) || 1;
  const hasBulk = selectedIds.size > 0;

  return (
    <div className="active-view-root">
      <header className="view-header">
        <div className="vh-left epic-detail-vh-left">
          <Tooltip label="Expand sidebar" shortcut="[" placement="bottom">
            <button
              type="button"
              className="icon-btn sidebar-open-btn"
              aria-label="Open navigation"
              onClick={(e) => onToggleSidebar(e.currentTarget)}
            >
              <SidebarIcon size={14} />
            </button>
          </Tooltip>

          <a
            className="btn btn-sm btn-ghost epic-back-btn"
            href={epicsBackHref}
            aria-label="Back to Epics"
            onClick={handleBackClick}
          >
            <ChevronIcon dir="left" size={12} />
            <span className="epic-back-label">Epics</span>
          </a>
          <span className="vh-sep epic-back-sep" aria-hidden="true">
            /
          </span>

          <Tooltip label={copiedId ? "Copied!" : `Copy ${epic.display_id}`} placement="bottom">
            <button
              type="button"
              className="epic-id-copy-btn mono"
              aria-label={`Copy epic ID ${epic.display_id}`}
              onClick={() => void handleCopyEpicId()}
            >
              <span>{epic.display_id}</span>
              {copiedId ? <CheckIcon size={11} /> : <CopyIcon size={11} />}
            </button>
          </Tooltip>
          <span className="vh-sep" aria-hidden="true">
            /
          </span>

          <SwatchPicker
            value={epic.color}
            swatches={REPO_SWATCHES}
            allowClear
            resetKey={overlayResetKey}
            ariaLabel="Epic color"
            onChange={(hex) => {
              void patchPropertyWithPendingText({ color: hex });
            }}
          />

          <input
            ref={titleInputRef}
            type="text"
            className={`epic-title-input${titleError ? " is-invalid" : ""}`}
            aria-label="Epic title"
            value={titleField.draft}
            onFocus={() => setTitleField((cur) => ({ ...cur, editing: true }))}
            onChange={(e) => {
              setTitleField((cur) => ({ ...cur, draft: e.target.value, editing: true }));
              if (titleError) setTitleError(null);
            }}
            onBlur={() => {
              void saveTitle();
            }}
            onKeyDown={(e: ReactKeyboardEvent<HTMLInputElement>) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") {
                e.preventDefault();
                e.currentTarget.blur();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                const serverTitle = epicRef.current?.title ?? titleFieldRef.current.baseline;
                const reverted = createEditableField(serverTitle);
                titleFieldRef.current = reverted;
                setTitleField(reverted);
                setTitleError(null);
                e.currentTarget.blur();
              }
            }}
          />
        </div>

        <div className="vh-right">
          {repo && store.scope !== epic.repo_id && (
            <RepoBadge repo={repo} allRepos={store.repos} compact />
          )}

          <button
            type="button"
            className="prop-pill"
            aria-haspopup="listbox"
            aria-label={`Epic status: ${EPIC_STATUS_LABELS[epic.status]}`}
            onClick={(e) => {
              setPickerAnchor(e.currentTarget);
              setPickerKind("status");
            }}
          >
            <span
              className="chip-dot"
              style={{
                background: epic.status === "active" ? "var(--accent)" : "var(--fg-subtle)",
              }}
              aria-hidden="true"
            />
            <span>{EPIC_STATUS_LABELS[epic.status]}</span>
          </button>

          <button
            type="button"
            className="prop-pill"
            aria-haspopup="listbox"
            aria-label={`Epic priority: ${epic.priority === null ? "No priority" : PRIORITY_LABELS[epic.priority]}`}
            onClick={(e) => {
              setPickerAnchor(e.currentTarget);
              setPickerKind("priority");
            }}
          >
            <PriorityIcon priority={epic.priority} size={13} />
            <span className="btn-label">
              {epic.priority === null ? "No priority" : PRIORITY_LABELS[epic.priority]}
            </span>
          </button>

          <ShortcutsTrigger open={shortcutsOpen} onToggle={onToggleShortcuts} />
        </div>
      </header>

      <div className={`view-scroll${hasBulk ? " has-bulk" : ""}`}>
        <div className="epic-detail-wrap">
          {titleError && (
            <div className="form-alert" role="alert">
              {titleError}
            </div>
          )}

          {titleField.conflictServerValue !== null && (
            <div className="conflict-banner" role="status" aria-live="polite">
              <div>
                <strong>Updated elsewhere</strong> · Title changed remotely to “
                {titleField.conflictServerValue}”. Your draft was kept.
              </div>
              <div className="conflict-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-secondary"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const resolved = resolveFieldUseTheirs(titleFieldRef.current);
                    titleFieldRef.current = resolved;
                    setTitleField(resolved);
                  }}
                >
                  Use theirs
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const resolved = resolveFieldKeepMine(titleFieldRef.current);
                    titleFieldRef.current = resolved;
                    setTitleField(resolved);
                    void saveTitle();
                  }}
                >
                  Keep mine
                </button>
              </div>
            </div>
          )}

          <div className="epic-detail-top">
            <section className="panel-card epic-spec-card">
              <div className="epic-card-section-head">
                <div className="section-eyebrow">Specification</div>
                <Button
                  variant="ghost"
                  size="sm"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (descField.editing) {
                      void saveDescription();
                    } else {
                      setDescField((cur) => ({ ...cur, editing: true }));
                    }
                  }}
                >
                  {descField.editing ? "Done" : "Edit"}
                </Button>
              </div>

              {descField.conflictServerValue !== null && (
                <div className="conflict-banner" role="status" aria-live="polite">
                  <div>
                    <strong>Updated elsewhere</strong> · The specification changed remotely while
                    you were editing. Your draft was kept.
                  </div>
                  <div className="conflict-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-secondary"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        const resolved = {
                          ...resolveFieldUseTheirs(descFieldRef.current),
                          editing: false,
                        };
                        descFieldRef.current = resolved;
                        setDescField(resolved);
                      }}
                    >
                      Use theirs
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        const resolved = resolveFieldKeepMine(descFieldRef.current);
                        descFieldRef.current = resolved;
                        setDescField(resolved);
                        void saveDescription();
                      }}
                    >
                      Keep mine
                    </button>
                  </div>
                </div>
              )}

              {descField.editing ? (
                <textarea
                  ref={descRef}
                  className="md-editor epic-spec-editor"
                  aria-label="Epic specification (Markdown)"
                  placeholder="Outline goals, architecture notes, or acceptance milestones (Markdown)…"
                  value={descField.draft}
                  onChange={(e) =>
                    setDescField((cur) => ({ ...cur, draft: e.target.value, editing: true }))
                  }
                  onBlur={() => {
                    void saveDescription();
                  }}
                  onKeyDown={(e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      e.stopPropagation();
                      e.currentTarget.blur();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      const serverDesc =
                        epicRef.current?.description ?? descFieldRef.current.baseline;
                      const reverted = createEditableField(serverDesc);
                      descFieldRef.current = reverted;
                      setDescField(reverted);
                    }
                  }}
                />
              ) : descField.draft.trim() ? (
                <div
                  className="md-body epic-spec-body"
                  onDoubleClick={() => setDescField((cur) => ({ ...cur, editing: true }))}
                >
                  {renderMarkdown(descField.draft, {
                    onToggleCheckbox: handleToggleCheckbox,
                    checkboxesDisabled: descField.editing,
                  })}
                </div>
              ) : (
                <button
                  type="button"
                  className="desc-empty-trigger"
                  onClick={() => setDescField((cur) => ({ ...cur, editing: true }))}
                >
                  Add a Markdown specification…
                </button>
              )}
            </section>

            <div className="epic-detail-side">
              <section className="panel-card">
                <div className="epic-progress-hero">
                  <ProgressRing
                    done={epic.done_count}
                    total={epic.total_count}
                    color={epic.color}
                    size={44}
                  />
                  <div>
                    <div className="display tabular epic-progress-pct">{pct}% complete</div>
                    <div className="mono epic-progress-sub">
                      {epic.done_count} of {epic.total_count} tasks done
                    </div>
                  </div>
                </div>

                <div className="stacked-bar" aria-label="Task status breakdown">
                  {STATUS_SEGMENTS.filter((s) => counts[s.key] > 0).map((s) => (
                    <div
                      key={s.key}
                      style={{
                        width: `${(counts[s.key] / breakdownSum) * 100}%`,
                        background: s.color,
                      }}
                    />
                  ))}
                </div>

                <div className="epic-breakdown-legend">
                  {STATUS_SEGMENTS.filter((s) => counts[s.key] > 0).map((s) => (
                    <span key={s.key} className="epic-breakdown-item">
                      <span
                        className="chip-dot"
                        style={{ background: s.color }}
                        aria-hidden="true"
                      />
                      <span>{s.label}</span>
                      <strong className="mono">{counts[s.key]}</strong>
                    </span>
                  ))}
                  {epicTasks.length === 0 && (
                    <span className="epic-breakdown-empty">No tasks in this epic yet</span>
                  )}
                </div>

                {claimedTasks.length > 0 && (
                  <div className="epic-agents-section">
                    <div className="section-eyebrow">Active agents</div>
                    <div className="epic-agents-list">
                      {claimedTasks.map((t) => {
                        const taskHref = formatRoute({
                          kind: "task",
                          repo: t.repo_id,
                          displayId: t.display_id,
                          full: false,
                        });
                        return (
                          <a
                            key={t.id}
                            className="dep-row"
                            href={taskHref}
                            onClick={(e) => {
                              if (
                                !e.metaKey &&
                                !e.ctrlKey &&
                                !e.shiftKey &&
                                !e.altKey &&
                                e.button === 0
                              ) {
                                e.preventDefault();
                                onFocusTask(t.id);
                                onOpenTask(t);
                              }
                            }}
                          >
                            <Avatar kind="agent" size="sm" live={t.status !== "blocked"} />
                            <span className="epic-agent-name">{t.active_agent!.name}</span>
                            <span className="mono epic-agent-task">{t.display_id}</span>
                            <LiveTimer
                              startedAt={t.active_agent!.started_at}
                              className="mono epic-agent-timer"
                            />
                          </a>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>

              <section className="panel-card">
                <div className="section-eyebrow">
                  Epic notes <span className="mono">{epic.notes.length}</span>
                </div>

                {epic.notes.length > 0 ? (
                  <div className="timeline">
                    {epic.notes.map((n) => (
                      <div key={n.id} className={`tl-note${n.is_agent ? " is-agent" : ""}`}>
                        <Avatar kind={n.is_agent ? "agent" : "human"} size="md" />
                        <div className="tl-note-body">
                          <div className="tl-note-head">
                            <span className="tl-actor">{n.actor}</span>
                            {n.is_agent && <span className="agent-tag">AGENT</span>}
                            <span className="tl-time">{formatRelativeTime(n.created_at)}</span>
                          </div>
                          <div className="md-body">{renderMarkdown(n.body)}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="epic-notes-empty">No notes yet. Leave context or decisions here.</p>
                )}

                <form
                  className="epic-note-form"
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    void submitNote();
                  }}
                >
                  <textarea
                    className="epic-note-input"
                    data-note-composer
                    aria-label="Add an epic note"
                    placeholder="Add an epic note… (Markdown)"
                    rows={2}
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    onKeyDown={(e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        void submitNote();
                      }
                    }}
                  />
                  <div className="epic-note-foot">
                    <span className="composer-hint">
                      <Kbd>⌘↵</Kbd> to post
                    </span>
                    <Button
                      variant="secondary"
                      size="sm"
                      type="submit"
                      loading={postingNote}
                      disabled={!noteDraft.trim()}
                    >
                      Post
                    </Button>
                  </div>
                </form>
              </section>
            </div>
          </div>

          <section className="epic-tasks-panel" aria-label="Tasks in epic">
            <div className="epic-tasks-head">
              <div className="section-eyebrow">
                Tasks in epic <span className="mono">{epicTasks.length}</span>
              </div>
              <div className="epic-tasks-head-actions">
                {epicTasks.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm btn-secondary mobile-only-select"
                    aria-pressed={mobileSelectMode}
                    onClick={onToggleMobileSelectMode}
                  >
                    {mobileSelectMode ? "Done" : "Select"}
                  </button>
                )}
                <Button variant="secondary" size="sm" onClick={onOpenCapture}>
                  <PlusIcon size={12} />
                  <span>Add task</span>
                </Button>
              </div>
            </div>

            {epicTasks.length === 0 ? (
              <div className="epic-tasks-empty">
                <p>No tasks assigned to this epic yet.</p>
                <Button variant="secondary" size="sm" onClick={onOpenCapture}>
                  <PlusIcon size={12} />
                  <span>Add first task</span>
                </Button>
              </div>
            ) : (
              <TaskList
                groups={taskGroups}
                collapsedGroups={collapsedGroups}
                repos={store.repos}
                labelsCatalog={epicLabelsCatalog}
                visibleProps={visibleProps}
                showRepoMonogram={false}
                focusedTaskId={focusedTaskId}
                openTaskId={openTaskId}
                selectedIds={selectedIds}
                mobileSelectMode={mobileSelectMode}
                embedded
                onToggleGroup={handleToggleGroup}
                onOpenTask={onOpenTask}
                onFocusTask={onFocusTask}
                onToggleSelect={onToggleSelect}
                onLongPressSelect={onLongPressSelect}
                onOpenPicker={onOpenTaskPicker}
                onNavigate={onNavigate}
              />
            )}
          </section>
        </div>
      </div>

      <Picker
        open={pickerKind === "status"}
        anchor={pickerAnchor}
        title="Epic status"
        placeholder="Set status…"
        options={statusOptions}
        selectedValues={[epic.status]}
        enableNumberShortcuts
        onSelect={(val) => {
          const nextStatus = val as EpicStatus;
          if (nextStatus !== epic.status) {
            void patchPropertyWithPendingText(
              { status: nextStatus },
              `Set epic status to ${EPIC_STATUS_LABELS[nextStatus]}`,
            );
          }
        }}
        onClose={() => setPickerKind(null)}
      />

      <Picker
        open={pickerKind === "priority"}
        anchor={pickerAnchor}
        title="Epic priority"
        placeholder="Set priority…"
        options={priorityOptions}
        selectedValues={[epic.priority === null ? "none" : String(epic.priority)]}
        enableNumberShortcuts
        onSelect={(val) => {
          const nextPriority: Priority | null = val === "none" ? null : (Number(val) as Priority);
          if (nextPriority !== epic.priority) {
            void patchPropertyWithPendingText(
              { priority: nextPriority },
              `Set epic priority to ${nextPriority === null ? "None" : PRIORITY_LABELS[nextPriority]}`,
            );
          }
        }}
        onClose={() => setPickerKind(null)}
      />
    </div>
  );
}
