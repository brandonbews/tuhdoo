import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type MutableRefObject,
} from "react";
import { renderMarkdown, toggleMarkdownCheckbox } from "../../lib/markdown";
import { formatRepoDisplayName } from "../../lib/repoName";
import { epicRouteFor, formatRoute, type NavigableRoute } from "../../lib/router";
import type { PatchTasksOptions, TaskPatchFields } from "../../lib/store";
import {
  BOARD_STATUS_LABELS,
  buildTaskTimeline,
  createEditableField,
  isEditableFieldDirty,
  reconcileEditableField,
  resolveFieldKeepMine,
  resolveFieldUseTheirs,
  type EditableFieldState,
} from "../../lib/tasks";
import { formatRelativeTime } from "../../lib/time";
import {
  PRIORITY_LABELS,
  defaultLabelColor,
  type LabelView,
  type RepoView,
  type TaskDetail as TaskDetailModel,
  type TaskStatus,
  type TaskView,
} from "../../types";
import { Picker, useIsPhone, type PickerOption } from "../overlays/Picker";
import { Avatar } from "../primitives/Avatar";
import { Button } from "../primitives/Button";
import {
  ChevronIcon,
  CloseIcon,
  EpicIcon,
  ExpandIcon,
  LinkIcon,
  PlusIcon,
  PriorityIcon,
  SearchIcon,
  StatusIcon,
} from "../primitives/Icons";
import { Kbd } from "../primitives/Kbd";
import { LabelChip } from "../primitives/LabelChip";
import { RepoBadge } from "../primitives/RepoBadge";
import { Skeleton } from "../primitives/Skeleton";
import { Tooltip } from "../primitives/Tooltip";
import { ShortcutsTrigger } from "../shell/ShortcutsTrigger";
import { LiveTimer } from "./TaskRow";

export interface FocusComposerRequest {
  taskId: string;
  seq: number;
}

export interface TaskDetailController {
  getPendingTextPatch: () => TaskPatchFields;
  markTextFieldsInFlight: (taskId: string, sentPatch: TaskPatchFields, inFlight: boolean) => void;
  markTextFieldsSaved: (taskId: string, sentPatch: TaskPatchFields) => void;
  flushPendingEdits: () => Promise<boolean>;
  focusComposer: () => void;
}

export interface TaskDetailProps {
  mode: "split" | "full";
  task: TaskDetailModel | null;
  notFound: boolean;
  missingDisplayId: string;
  missingRepoId: string;
  allTasks: readonly TaskView[];
  repos: readonly RepoView[];
  labelsCatalog: readonly LabelView[];
  scope: string;
  visualTaskIds: readonly string[];
  overlayResetKey: number;
  focusComposerRequest?: FocusComposerRequest | null;
  onFocusComposerHandled?: (seq: number) => void;
  controllerRef: MutableRefObject<TaskDetailController | null>;
  onClose: () => void;
  onToggleFull: () => void;
  onStepTask: (delta: 1 | -1) => void;
  onOpenTask: (task: TaskView) => void;
  onOpenPicker: (
    task: TaskView,
    field: "status" | "priority" | "epic" | "labels",
    anchor: HTMLElement,
  ) => void;
  onRequestStatusChange: (task: TaskView, nextStatus: TaskStatus, anchor: HTMLElement | null) => void;
  onReleaseClaim: (task: TaskView) => void;
  onCopyTaskLink: (task: TaskView) => void;
  onSearchMissing: (displayId: string) => void;
  onNavigate: (route: NavigableRoute) => void;
  onPatchTask: (
    taskId: string,
    patch: TaskPatchFields,
    options?: PatchTasksOptions,
  ) => Promise<boolean>;
  onAddTaskNote: (
    taskId: string,
    body: { repo?: string; actor?: string; is_agent?: boolean; body: string },
    options?: { silent?: boolean },
  ) => Promise<unknown>;
  onPostAndMarkReady: (
    task: TaskDetailModel,
    noteBody: string,
    onNotePosted: () => void,
  ) => Promise<boolean>;
  onPushErrorToast: (message: string, subtext?: string) => void;
  shortcutsOpen?: boolean;
  onToggleShortcuts?: () => void;
}

export function TaskDetail({
  mode,
  task,
  notFound,
  missingDisplayId,
  missingRepoId,
  allTasks,
  repos,
  labelsCatalog,
  scope,
  visualTaskIds,
  overlayResetKey,
  focusComposerRequest = null,
  onFocusComposerHandled,
  controllerRef,
  onClose,
  onToggleFull,
  onStepTask,
  onOpenTask,
  onOpenPicker,
  onRequestStatusChange,
  onReleaseClaim,
  onCopyTaskLink,
  onSearchMissing,
  onNavigate,
  onPatchTask,
  onAddTaskNote,
  onPostAndMarkReady,
  onPushErrorToast,
  shortcutsOpen = false,
  onToggleShortcuts,
}: TaskDetailProps) {
  const isPhone = useIsPhone();
  const [titleField, setTitleField] = useState<EditableFieldState>(() =>
    createEditableField(task?.title ?? ""),
  );
  const [descField, setDescField] = useState<EditableFieldState>(() =>
    createEditableField(task?.description ?? ""),
  );
  const [blockedField, setBlockedField] = useState<EditableFieldState>(() =>
    createEditableField(task?.blocked_reason ?? ""),
  );
  const [titleError, setTitleError] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [postingNote, setPostingNote] = useState(false);
  const [blockerPickerAnchor, setBlockerPickerAnchor] = useState<HTMLElement | null>(null);

  const loadedTaskIdRef = useRef<string | null>(task?.id ?? null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const descRef = useRef<HTMLTextAreaElement>(null);
  const blockedInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const lastHandledFocusSeqRef = useRef<number>(0);
  const inFlightSaveRef = useRef<Promise<boolean> | null>(null);
  const carriedInFlightRef = useRef<Set<"title" | "description" | "blocked_reason">>(new Set());

  const titleFieldRef = useRef(titleField);
  titleFieldRef.current = titleField;
  const descFieldRef = useRef(descField);
  descFieldRef.current = descField;
  const blockedFieldRef = useRef(blockedField);
  blockedFieldRef.current = blockedField;
  const taskRef = useRef(task);
  taskRef.current = task;

  useEffect(() => {
    setBlockerPickerAnchor(null);
  }, [overlayResetKey]);

  // Sync incoming server updates without overwriting any field currently being edited.
  useEffect(() => {
    if (!task) {
      loadedTaskIdRef.current = null;
      carriedInFlightRef.current.clear();
      setPostingNote(false);
      return;
    }

    if (loadedTaskIdRef.current !== task.id) {
      loadedTaskIdRef.current = task.id;
      carriedInFlightRef.current.clear();
      setTitleField(createEditableField(task.title));
      setDescField(createEditableField(task.description));
      setBlockedField(createEditableField(task.blocked_reason ?? ""));
      setTitleError(null);
      setNoteDraft("");
      setPostingNote(false);
      setBlockerPickerAnchor(null);
      return;
    }

    if (!carriedInFlightRef.current.has("title")) {
      setTitleField((cur) => reconcileEditableField(cur, task.title));
    }
    if (!carriedInFlightRef.current.has("description")) {
      setDescField((cur) => reconcileEditableField(cur, task.description));
    }
    if (!carriedInFlightRef.current.has("blocked_reason")) {
      setBlockedField((cur) => reconcileEditableField(cur, task.blocked_reason ?? ""));
    }
  }, [task]);

  // Keep title textarea sized to its content so multi-line titles read naturally.
  useLayoutEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [titleField.draft, mode, task?.id]);

  // Autofocus description editor when entering edit mode.
  useEffect(() => {
    if (descField.editing) {
      const el = descRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    }
  }, [descField.editing]);

  // Autofocus inline blocked reason input when entering edit mode.
  useEffect(() => {
    if (blockedField.editing) {
      const el = blockedInputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    }
  }, [blockedField.editing]);

  const getPendingTextPatch = useCallback((): TaskPatchFields => {
    const currentTask = taskRef.current;
    if (!currentTask) return {};
    const patch: TaskPatchFields = {};

    const tf = titleFieldRef.current;
    const trimmedTitle = tf.draft.trim();
    if (
      tf.conflictServerValue === null &&
      isEditableFieldDirty(tf) &&
      trimmedTitle &&
      trimmedTitle !== currentTask.title
    ) {
      patch.title = trimmedTitle;
    }

    const df = descFieldRef.current;
    if (
      df.conflictServerValue === null &&
      isEditableFieldDirty(df) &&
      df.draft !== currentTask.description
    ) {
      patch.description = df.draft;
    }

    const bf = blockedFieldRef.current;
    if (
      currentTask.status === "blocked" &&
      bf.conflictServerValue === null &&
      isEditableFieldDirty(bf)
    ) {
      const nextReason = bf.draft.trim() || null;
      if (nextReason !== (currentTask.blocked_reason ?? null)) {
        patch.blocked_reason = nextReason;
      }
    }

    return patch;
  }, []);

  const markTextFieldsInFlight = useCallback(
    (taskId: string, sentPatch: TaskPatchFields, inFlight: boolean) => {
      if (loadedTaskIdRef.current !== taskId) return;
      const set = carriedInFlightRef.current;
      const update = (field: "title" | "description" | "blocked_reason") => {
        if (inFlight) set.add(field);
        else set.delete(field);
      };
      if (sentPatch.title !== undefined) update("title");
      if (sentPatch.description !== undefined) update("description");
      if (sentPatch.blocked_reason !== undefined) update("blocked_reason");
    },
    [],
  );

  const markTextFieldsSaved = useCallback((taskId: string, sentPatch: TaskPatchFields) => {
    if (loadedTaskIdRef.current !== taskId) return;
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
    if (sentPatch.blocked_reason !== undefined) {
      const saved = sentPatch.blocked_reason ?? "";
      setBlockedField((cur) => ({
        ...cur,
        draft: cur.draft.trim() === saved ? saved : cur.draft,
        baseline: saved,
        conflictServerValue: null,
      }));
    }
  }, []);

  const saveTextFields = useCallback(
    async (fields?: ReadonlyArray<"title" | "description" | "blocked_reason">): Promise<boolean> => {
      const initialTask = taskRef.current;
      if (!initialTask) return true;
      const targetTaskId = initialTask.id;

      if (inFlightSaveRef.current) {
        await inFlightSaveRef.current;
      }

      const currentTask = taskRef.current;
      if (!currentTask || currentTask.id !== targetTaskId) return true;

      const fullPatch = getPendingTextPatch();
      const patch: TaskPatchFields = {};

      const wantTitle = !fields || fields.includes("title");
      const wantDesc = !fields || fields.includes("description");
      const wantBlocked = !fields || fields.includes("blocked_reason");

      if (wantTitle && titleFieldRef.current.conflictServerValue === null) {
        if (!titleFieldRef.current.draft.trim()) {
          setTitleError("Task title cannot be empty.");
          return false;
        }
        setTitleError(null);
        if (fullPatch.title !== undefined) patch.title = fullPatch.title;
      }
      if (
        wantDesc &&
        descFieldRef.current.conflictServerValue === null &&
        fullPatch.description !== undefined
      ) {
        patch.description = fullPatch.description;
      }
      if (
        wantBlocked &&
        blockedFieldRef.current.conflictServerValue === null &&
        fullPatch.blocked_reason !== undefined
      ) {
        patch.blocked_reason = fullPatch.blocked_reason;
      }

      if (Object.keys(patch).length === 0) return true;

      const run = (async (): Promise<boolean> => {
        const ok = await onPatchTask(targetTaskId, patch, {
          undoable: false,
          optimistic: false,
          errorLabel: `Couldn't save ${currentTask.display_id}`,
        });
        if (ok) {
          markTextFieldsSaved(targetTaskId, patch);
        }
        return ok;
      })();

      inFlightSaveRef.current = run;
      try {
        return await run;
      } finally {
        if (inFlightSaveRef.current === run) {
          inFlightSaveRef.current = null;
        }
      }
    },
    [getPendingTextPatch, markTextFieldsSaved, onPatchTask],
  );

  const flushPendingEdits = useCallback(async (): Promise<boolean> => {
    if (inFlightSaveRef.current) {
      const settled = await inFlightSaveRef.current;
      if (!settled) return false;
    }
    if (!taskRef.current) return true;
    // Stay open if any field has an unresolved concurrent-edit conflict.
    if (
      titleFieldRef.current.conflictServerValue !== null ||
      descFieldRef.current.conflictServerValue !== null ||
      (taskRef.current.status === "blocked" && blockedFieldRef.current.conflictServerValue !== null)
    ) {
      return false;
    }
    const hasDirty =
      isEditableFieldDirty(titleFieldRef.current) ||
      isEditableFieldDirty(descFieldRef.current) ||
      (taskRef.current.status === "blocked" && isEditableFieldDirty(blockedFieldRef.current));
    if (!hasDirty) return true;
    return saveTextFields();
  }, [saveTextFields]);

  const focusComposer = useCallback(() => {
    const el = composerRef.current;
    if (!el) return;
    el.focus();
    el.scrollIntoView({ block: "nearest" });
  }, []);

  useEffect(() => {
    if (
      focusComposerRequest &&
      task &&
      task.id === focusComposerRequest.taskId &&
      lastHandledFocusSeqRef.current !== focusComposerRequest.seq
    ) {
      lastHandledFocusSeqRef.current = focusComposerRequest.seq;
      focusComposer();
      onFocusComposerHandled?.(focusComposerRequest.seq);
    }
  }, [focusComposerRequest, task, focusComposer, onFocusComposerHandled]);

  useEffect(() => {
    controllerRef.current = task
      ? {
          getPendingTextPatch,
          markTextFieldsInFlight,
          markTextFieldsSaved,
          flushPendingEdits,
          focusComposer,
        }
      : null;
    return () => {
      controllerRef.current = null;
    };
  }, [
    controllerRef,
    task,
    getPendingTextPatch,
    markTextFieldsInFlight,
    markTextFieldsSaved,
    flushPendingEdits,
    focusComposer,
  ]);

  const repo = useMemo(
    () => (task ? repos.find((r) => r.id === task.repo_id) ?? null : null),
    [task, repos],
  );

  const resolvedBlockers = useMemo(() => {
    if (!task) return [];
    return task.blocked_by
      .map((ulid) => allTasks.find((t) => t.id === ulid))
      .filter((t): t is TaskView => Boolean(t));
  }, [task, allTasks]);

  const blockingTasks = useMemo(() => {
    if (!task) return [];
    return allTasks.filter((t) => t.blocked_by.includes(task.id));
  }, [task, allTasks]);

  const blockerPickerOptions = useMemo<PickerOption[]>(() => {
    if (!task) return [];
    const existing = new Set(task.blocked_by);
    return allTasks
      .filter(
        (t) =>
          t.repo_id === task.repo_id &&
          t.id !== task.id &&
          !existing.has(t.id) &&
          t.status !== "cancelled",
      )
      .map((t) => ({
        value: t.id,
        label: `${t.display_id} · ${t.title}`,
        icon: <StatusIcon status={t.status} size={13} />,
        keywords: `${t.display_id} ${t.title}`,
      }));
  }, [task, allTasks]);

  const timeline = useMemo(() => (task ? buildTaskTimeline(task) : []), [task]);

  const posIdx = task ? visualTaskIds.indexOf(task.id) : -1;

  // Task Not Found state
  if (notFound) {
    return (
      <div className="task-detail-root">
        <div className="detail-header">
          <div className="detail-crumb">
            <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
              <ChevronIcon dir="left" size={12} />
              <span>Back</span>
            </button>
            <span className="mono detail-crumb-id">{missingDisplayId}</span>
          </div>
          {!isPhone && (
            <div className="detail-nav-group">
              {mode === "full" && onToggleShortcuts && (
                <ShortcutsTrigger open={shortcutsOpen} onToggle={onToggleShortcuts} />
              )}
              <Tooltip label="Close" shortcut="Esc" placement="bottom">
                <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
                  <CloseIcon size={14} />
                </button>
              </Tooltip>
            </div>
          )}
        </div>

        <div className="not-found-pane">
          <div className="empty-icon-ring" aria-hidden="true">
            <SearchIcon size={20} />
          </div>
          <h2 className="display empty-title">This task moved or no longer exists</h2>
          <p className="empty-text">
            <span className="mono">{missingDisplayId}</span> wasn&apos;t found in{" "}
            <span className="mono">{missingRepoId}</span>. Display IDs can be reassigned when
            offline branches collide on merge.
          </p>
          <div className="not-found-actions">
            <Button variant="primary" onClick={() => onSearchMissing(missingDisplayId)}>
              <SearchIcon size={13} />
              <span>Search for {missingDisplayId}</span>
            </Button>
            <Button variant="secondary" onClick={onClose}>
              {mode === "full" ? "Back to Active" : "Close"}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // Loading state
  if (!task) {
    return (
      <div className="task-detail-root">
        <div className="detail-header">
          <div className="detail-crumb">
            {(mode === "full" || isPhone) && (
              <button
                type="button"
                className="btn btn-sm btn-ghost detail-back-btn"
                aria-label="Back"
                onClick={onClose}
              >
                <ChevronIcon dir="left" size={14} />
                <span>Back</span>
              </button>
            )}
            <span className="mono detail-crumb-id">{missingDisplayId}</span>
          </div>
          {!isPhone && (
            <div className="detail-nav-group">
              {mode === "full" && onToggleShortcuts && (
                <ShortcutsTrigger open={shortcutsOpen} onToggle={onToggleShortcuts} />
              )}
              <Tooltip label="Close" shortcut="Esc" placement="bottom">
                <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
                  <CloseIcon size={14} />
                </button>
              </Tooltip>
            </div>
          )}
        </div>
        <div className="detail-scroll" aria-busy="true">
          <Skeleton width="78%" height={24} />
          <Skeleton width="45%" height={14} />
          <Skeleton width="100%" height={80} />
          <Skeleton width="90%" height={44} />
        </div>
      </div>
    );
  }

  const handleToggleCheckbox = (checkboxIndex: number) => {
    if (descField.editing || descField.conflictServerValue !== null) return;
    const updated = toggleMarkdownCheckbox(descField.draft, checkboxIndex);
    if (updated === descField.draft) return;
    const targetId = task.id;
    const pending = getPendingTextPatch();
    const patch: TaskPatchFields = { ...pending, description: updated };
    markTextFieldsInFlight(targetId, patch, true);
    void onPatchTask(targetId, patch, {
      undoable: false,
      optimistic: false,
      errorLabel: `Couldn't update checklist on ${task.display_id}`,
    }).then((ok) => {
      markTextFieldsInFlight(targetId, patch, false);
      if (ok && loadedTaskIdRef.current === targetId) {
        markTextFieldsSaved(targetId, patch);
        setDescField((cur) => ({
          ...cur,
          draft: updated,
          baseline: updated,
          conflictServerValue: null,
        }));
      }
    });
  };

  const handleAddBlocker = (blockerUlid: string) => {
    setBlockerPickerAnchor(null);
    if (task.blocked_by.includes(blockerUlid)) return;
    const targetId = task.id;
    const pending = getPendingTextPatch();
    const patch: TaskPatchFields = {
      ...pending,
      blocked_by: [...task.blocked_by, blockerUlid],
    };
    markTextFieldsInFlight(targetId, pending, true);
    void onPatchTask(targetId, patch, {
      toastMessage: `Added blocker to ${task.display_id}`,
      undoable: false,
    }).then((ok) => {
      markTextFieldsInFlight(targetId, pending, false);
      if (ok) markTextFieldsSaved(targetId, pending);
    });
  };

  const handleRemoveBlocker = (blockerUlid: string) => {
    const targetId = task.id;
    const pending = getPendingTextPatch();
    const patch: TaskPatchFields = {
      ...pending,
      blocked_by: task.blocked_by.filter((id) => id !== blockerUlid),
    };
    markTextFieldsInFlight(targetId, pending, true);
    void onPatchTask(targetId, patch, {
      toastMessage: `Removed blocker from ${task.display_id}`,
      undoable: false,
    }).then((ok) => {
      markTextFieldsInFlight(targetId, pending, false);
      if (ok) markTextFieldsSaved(targetId, pending);
    });
  };

  const handleSubmitNote = async (e?: FormEvent) => {
    e?.preventDefault();
    const trimmed = noteDraft.trim();
    if (!trimmed || postingNote) return;
    const targetId = task.id;
    setPostingNote(true);
    try {
      await onAddTaskNote(targetId, { repo: task.repo_id, body: trimmed });
      if (loadedTaskIdRef.current === targetId) {
        setNoteDraft("");
      }
    } catch (err) {
      onPushErrorToast(
        `Couldn't post note on ${task.display_id}`,
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      if (loadedTaskIdRef.current === targetId) {
        setPostingNote(false);
      }
    }
  };

  const handlePostAndMarkReadyClick = async () => {
    const trimmed = noteDraft.trim();
    if (!trimmed || postingNote) return;
    const targetId = task.id;
    setPostingNote(true);
    try {
      await onPostAndMarkReady(task, trimmed, () => {
        if (loadedTaskIdRef.current === targetId) {
          setNoteDraft("");
        }
      });
    } finally {
      if (loadedTaskIdRef.current === targetId) {
        setPostingNote(false);
      }
    }
  };

  const handleComposerKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      void handleSubmitNote();
    }
  };

  const handleDescProseClick = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target;
    if (target instanceof HTMLElement && target.closest("a, input, label, button")) {
      return;
    }
    setDescField((cur) => ({ ...cur, editing: true }));
  };

  const epicTarget = task.epic_id
    ? epicRouteFor({
        repo_id: task.repo_id,
        id: task.epic_id,
        display_id: task.epic_display_id,
      })
    : null;
  const epicHref = epicTarget ? formatRoute(epicTarget) : null;
  const noteCount = task.notes.length;
  const noteCountLabel = noteCount === 1 ? "1 note" : `${noteCount} notes`;

  const repoDisplayName = repo ? formatRepoDisplayName(repo, repos) : task.repo_id;
  const repoFullTitle = repo && repoDisplayName !== repo.name ? repo.name : undefined;

  const showBackBtn = mode === "full" || isPhone;
  const headerEl = (
    <div className="detail-header">
      <div className="detail-crumb">
        {showBackBtn && (
          <button
            type="button"
            className="btn btn-sm btn-ghost detail-back-btn"
            aria-label="Back"
            onClick={onClose}
          >
            <ChevronIcon dir="left" size={14} />
            <span>Back</span>
          </button>
        )}
        {task.epic_title && epicHref && epicTarget ? (
          <>
            <a
              className="truncate detail-crumb-link"
              href={epicHref}
              title={
                task.epic_display_id ? `${task.epic_display_id} · ${task.epic_title}` : task.epic_title
              }
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                  e.preventDefault();
                  onNavigate(epicTarget);
                }
              }}
            >
              {task.epic_title}
            </a>
            <span aria-hidden="true">›</span>
          </>
        ) : (
          <>
            <span className="truncate" title={repoFullTitle}>
              {repoDisplayName}
            </span>
            <span aria-hidden="true">›</span>
          </>
        )}
        <span className="mono detail-crumb-id">{task.display_id}</span>
      </div>

      <div className="detail-nav-group">
        {posIdx >= 0 && !isPhone && (
          <>
            <span className="detail-pos">
              {posIdx + 1} / {visualTaskIds.length}
            </span>
            <Tooltip label="Previous task" shortcut="K" placement="bottom">
              <button
                type="button"
                className="icon-btn"
                aria-label="Previous task"
                disabled={posIdx === 0}
                onClick={() => onStepTask(-1)}
              >
                <ChevronIcon dir="up" size={13} />
              </button>
            </Tooltip>
            <Tooltip label="Next task" shortcut="J" placement="bottom">
              <button
                type="button"
                className="icon-btn"
                aria-label="Next task"
                disabled={posIdx >= visualTaskIds.length - 1}
                onClick={() => onStepTask(1)}
              >
                <ChevronIcon dir="down" size={13} />
              </button>
            </Tooltip>
          </>
        )}
        <Tooltip label="Copy link" placement="bottom">
          <button
            type="button"
            className="icon-btn"
            aria-label="Copy task link"
            onClick={() => onCopyTaskLink(task)}
          >
            <LinkIcon size={14} />
          </button>
        </Tooltip>
        {!isPhone && (
          <>
            <Tooltip
              label={mode === "full" ? "Back to split pane" : "Open full page"}
              shortcut="⌘↵"
              placement="bottom"
            >
              <button
                type="button"
                className="icon-btn"
                aria-label={mode === "full" ? "Back to split pane" : "Open full page"}
                onClick={onToggleFull}
              >
                <ExpandIcon size={14} />
              </button>
            </Tooltip>
            {mode === "full" && onToggleShortcuts && (
              <ShortcutsTrigger open={shortcutsOpen} onToggle={onToggleShortcuts} />
            )}
            <Tooltip label="Close" shortcut="Esc" placement="bottom">
              <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
                <CloseIcon size={14} />
              </button>
            </Tooltip>
          </>
        )}
      </div>
    </div>
  );

  const innerBody = (
    <>
      <div className="detail-title-block">
        {titleField.conflictServerValue !== null && (
          <div className="conflict-banner" role="status" aria-live="polite">
            <div>
              <strong>Updated elsewhere</strong> · This title changed while you were editing. Your
              draft was kept.
            </div>
            <div className="conflict-actions">
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const resolved = resolveFieldKeepMine(titleFieldRef.current);
                  titleFieldRef.current = resolved;
                  setTitleField(resolved);
                  if (document.activeElement !== titleRef.current) {
                    void saveTextFields(["title"]);
                  }
                }}
              >
                Keep mine
              </button>
              <button
                type="button"
                className="btn btn-sm btn-warning"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setTitleError(null);
                  setTitleField((cur) => resolveFieldUseTheirs(cur));
                }}
              >
                Use theirs
              </button>
            </div>
          </div>
        )}

        <textarea
          ref={titleRef}
          className={`detail-title-input${titleError ? " is-error" : ""}`}
          rows={1}
          aria-label="Task title"
          value={titleField.draft}
          onFocus={() => setTitleField((cur) => ({ ...cur, editing: true }))}
          onChange={(e) => {
            setTitleError(null);
            const next = e.target.value.replace(/\r?\n/g, " ");
            setTitleField((cur) => ({ ...cur, draft: next, editing: true }));
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
          onBlur={() => {
            setTitleField((cur) => ({ ...cur, editing: false }));
            void saveTextFields(["title"]);
          }}
        />
        {titleError && (
          <div className="field-error-msg" role="alert">
            {titleError}
          </div>
        )}

        <div className="detail-meta-line">
          {scope === "all" && repo ? (
            <RepoBadge repo={repo} compact showName={false} />
          ) : repo?.color ? (
            <span className="repo-dot" aria-hidden="true" />
          ) : null}
          <span className="mono" title={repoFullTitle}>
            {repoDisplayName}
          </span>
          <span aria-hidden="true">·</span>
          <span>Created {formatRelativeTime(task.created_at)}</span>
          <span aria-hidden="true">·</span>
          <span>Updated {formatRelativeTime(task.updated_at)}</span>
        </div>
      </div>

      <div className="prop-pills">
        <button
          type="button"
          className="prop-pill"
          data-prop-anchor="status"
          aria-haspopup="listbox"
          aria-keyshortcuts="S"
          onClick={(e) => onOpenPicker(task, "status", e.currentTarget)}
        >
          <StatusIcon status={task.status} size={13} />
          <span>{BOARD_STATUS_LABELS[task.status]}</span>
        </button>

        <button
          type="button"
          className="prop-pill"
          data-prop-anchor="priority"
          aria-haspopup="listbox"
          aria-keyshortcuts="P"
          onClick={(e) => onOpenPicker(task, "priority", e.currentTarget)}
        >
          <PriorityIcon priority={task.priority} size={13} />
          <span>{task.priority === null ? "No priority" : PRIORITY_LABELS[task.priority]}</span>
        </button>

        <button
          type="button"
          className="prop-pill"
          data-prop-anchor="epic"
          aria-haspopup="listbox"
          aria-keyshortcuts="E"
          title={
            task.epic_title
              ? task.epic_display_id
                ? `${task.epic_display_id} · ${task.epic_title}`
                : task.epic_title
              : undefined
          }
          onClick={(e) => onOpenPicker(task, "epic", e.currentTarget)}
        >
          {task.epic_color ? (
            <span
              className="chip-dot"
              style={{ background: task.epic_color }}
              aria-hidden="true"
            />
          ) : (
            <EpicIcon status="planned" size={13} />
          )}
          <span className="truncate">{task.epic_title ?? "No epic"}</span>
        </button>

        <button
          type="button"
          className="prop-pill"
          data-prop-anchor="labels"
          aria-haspopup="listbox"
          aria-keyshortcuts="L"
          onClick={(e) => onOpenPicker(task, "labels", e.currentTarget)}
        >
          <PlusIcon size={11} />
          <span>Labels</span>
        </button>

        {task.labels.map((name) => {
          const def = labelsCatalog.find((l) => l.repo_id === task.repo_id && l.name === name);
          return (
            <LabelChip
              key={name}
              name={name}
              color={def?.color ?? defaultLabelColor(name)}
            />
          );
        })}
      </div>

      {task.active_agent && (
        <div className="claim-card">
          <div className="agent-identity">
            <Avatar kind="agent" live />
            <div className="claim-agent-meta">
              <div className="claim-agent-name">
                <strong>{task.active_agent.name}</strong>{" "}
                <span className="claim-agent-verb">working</span>
              </div>
              <div className="mono claim-agent-sub">
                <span>{task.active_agent.machine}</span>
                <span aria-hidden="true"> · </span>
                <LiveTimer
                  startedAt={task.active_agent.started_at}
                  className="claim-agent-timer"
                />
              </div>
            </div>
          </div>
          <Button variant="secondary" size="sm" onClick={() => onReleaseClaim(task)}>
            Release
          </Button>
        </div>
      )}

      {task.status === "blocked" && (
        <div className="blocked-banner">
          {blockedField.conflictServerValue !== null && (
            <div className="conflict-banner" role="status" aria-live="polite">
              <div>
                <strong>Updated elsewhere</strong> · Blocked reason changed while you were editing.
                Your draft was kept.
              </div>
              <div className="conflict-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-secondary"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const resolved = resolveFieldKeepMine(blockedFieldRef.current);
                    blockedFieldRef.current = resolved;
                    setBlockedField(resolved);
                    if (document.activeElement !== blockedInputRef.current) {
                      void saveTextFields(["blocked_reason"]);
                    }
                  }}
                >
                  Keep mine
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-warning"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setBlockedField((cur) => resolveFieldUseTheirs(cur))}
                >
                  Use theirs
                </button>
              </div>
            </div>
          )}

          <div className="blocked-banner-top">
            <span className="blocked-banner-icon" aria-hidden="true">
              <StatusIcon status="blocked" size={15} />
            </span>
            {blockedField.editing ? (
              <input
                ref={blockedInputRef}
                type="text"
                className="blocked-reason-input"
                aria-label="Blocked reason"
                placeholder="Why is this task blocked?"
                value={blockedField.draft}
                onChange={(e) =>
                  setBlockedField((cur) => ({ ...cur, draft: e.target.value, editing: true }))
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    e.currentTarget.blur();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setBlockedField((cur) => ({
                      draft: cur.baseline,
                      baseline: cur.baseline,
                      editing: false,
                      conflictServerValue: null,
                    }));
                  }
                }}
                onBlur={() => {
                  setBlockedField((cur) => ({ ...cur, editing: false }));
                  void saveTextFields(["blocked_reason"]);
                }}
              />
            ) : (
              <>
                <span className="blocked-reason-text">
                  {blockedField.draft.trim() || "No blocked reason set"}
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost blocked-edit-btn"
                  onClick={() => setBlockedField((cur) => ({ ...cur, editing: true }))}
                >
                  Edit
                </button>
              </>
            )}
          </div>

          <div className="blocked-banner-actions">
            <button
              type="button"
              className="btn btn-sm btn-warning"
              onClick={() => composerRef.current?.focus()}
            >
              Answer
            </button>
            <Button
              variant="secondary"
              size="sm"
              onClick={(e) => onRequestStatusChange(task, "ready", e.currentTarget)}
            >
              Mark ready
            </Button>
          </div>
        </div>
      )}

      {(resolvedBlockers.length > 0 || blockingTasks.length > 0 || task.status === "blocked") && (
        <div className="dep-block">
          {(resolvedBlockers.length > 0 || task.status === "blocked") && (
            <>
              <div className="detail-section-head">
                <div className="section-eyebrow">Blocked by</div>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  aria-haspopup="listbox"
                  onClick={(e) => setBlockerPickerAnchor(e.currentTarget)}
                >
                  <PlusIcon size={11} />
                  <span>Add blocker</span>
                </button>
              </div>
              {resolvedBlockers.length > 0 ? (
                resolvedBlockers.map((blocker) => {
                  const href = formatRoute({
                    kind: "task",
                    repo: blocker.repo_id,
                    displayId: blocker.display_id,
                    full: mode === "full",
                  });
                  return (
                    <div key={blocker.id} className="dep-row-wrap">
                      <a
                        className="dep-row"
                        href={href}
                        onClick={(e) => {
                          if (
                            !e.metaKey &&
                            !e.ctrlKey &&
                            !e.shiftKey &&
                            !e.altKey &&
                            e.button === 0
                          ) {
                            e.preventDefault();
                            onOpenTask(blocker);
                          }
                        }}
                      >
                        <StatusIcon status={blocker.status} size={13} />
                        <span className="mono dep-row-id">{blocker.display_id}</span>
                        <span className="truncate dep-row-title">{blocker.title}</span>
                        {blocker.active_agent ? (
                          <span className="agent-chip">
                            <span className="live-dot dep-live-dot" aria-hidden="true" />
                            <span>{blocker.active_agent.name}</span>
                            <LiveTimer
                              startedAt={blocker.active_agent.started_at}
                              className="agent-time"
                            />
                          </span>
                        ) : (
                          <span className="dep-row-status">
                            {BOARD_STATUS_LABELS[blocker.status]}
                          </span>
                        )}
                      </a>
                      <Tooltip label={`Remove ${blocker.display_id}`} placement="top">
                        <button
                          type="button"
                          className="icon-btn dep-remove-btn"
                          aria-label={`Remove blocker ${blocker.display_id}`}
                          onClick={() => handleRemoveBlocker(blocker.id)}
                        >
                          <CloseIcon size={12} />
                        </button>
                      </Tooltip>
                    </div>
                  );
                })
              ) : (
                <div className="dep-empty">No blocking tasks linked.</div>
              )}
            </>
          )}

          {blockingTasks.length > 0 && (
            <>
              <div className="section-eyebrow dep-sub-eyebrow">Blocking</div>
              {blockingTasks.map((blocked) => {
                const href = formatRoute({
                  kind: "task",
                  repo: blocked.repo_id,
                  displayId: blocked.display_id,
                  full: mode === "full",
                });
                return (
                  <a
                    key={blocked.id}
                    className="dep-row"
                    href={href}
                    onClick={(e) => {
                      if (
                        !e.metaKey &&
                        !e.ctrlKey &&
                        !e.shiftKey &&
                        !e.altKey &&
                        e.button === 0
                      ) {
                        e.preventDefault();
                        onOpenTask(blocked);
                      }
                    }}
                  >
                    <StatusIcon status={blocked.status} size={13} />
                    <span className="mono dep-row-id">{blocked.display_id}</span>
                    <span className="truncate dep-row-title">{blocked.title}</span>
                    <span className="dep-row-status">{BOARD_STATUS_LABELS[blocked.status]}</span>
                  </a>
                );
              })}
            </>
          )}
        </div>
      )}

      <section className="detail-section">
        <div className="detail-section-head">
          <div className="section-eyebrow">Description</div>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onMouseDown={(e) => {
              if (descField.editing) {
                e.preventDefault();
              }
            }}
            onClick={() => {
              if (descField.editing) {
                descRef.current?.blur();
              } else {
                setDescField((cur) => ({ ...cur, editing: true }));
              }
            }}
          >
            {descField.editing ? "Done" : "Edit"}
          </button>
        </div>

        {descField.conflictServerValue !== null && (
          <div className="conflict-banner" role="status" aria-live="polite">
            <div>
              <strong>Updated elsewhere</strong> · This description changed while you were editing.
              Your draft was kept.
            </div>
            <div className="conflict-actions">
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const resolved = resolveFieldKeepMine(descFieldRef.current);
                  descFieldRef.current = resolved;
                  setDescField(resolved);
                  if (document.activeElement !== descRef.current) {
                    void saveTextFields(["description"]);
                  }
                }}
              >
                Keep mine
              </button>
              <button
                type="button"
                className="btn btn-sm btn-warning"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setDescField((cur) => resolveFieldUseTheirs(cur))}
              >
                Use theirs
              </button>
            </div>
          </div>
        )}

        {descField.editing ? (
          <textarea
            ref={descRef}
            className="md-editor"
            aria-label="Description (Markdown)"
            placeholder="Write a description in Markdown…"
            value={descField.draft}
            onChange={(e) =>
              setDescField((cur) => ({ ...cur, draft: e.target.value, editing: true }))
            }
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                e.currentTarget.blur();
              }
            }}
            onBlur={() => {
              setDescField((cur) => ({ ...cur, editing: false }));
              void saveTextFields(["description"]);
            }}
          />
        ) : descField.draft.trim() ? (
          <div className="md-body detail-desc-view" onClick={handleDescProseClick}>
            {renderMarkdown(descField.draft, {
              onToggleCheckbox: handleToggleCheckbox,
              checkboxesDisabled: descField.editing || descField.conflictServerValue !== null,
            })}
          </div>
        ) : (
          <button
            type="button"
            className="detail-desc-empty"
            onClick={() => setDescField((cur) => ({ ...cur, editing: true }))}
          >
            Add a description…
          </button>
        )}
      </section>

      <section className="detail-section detail-activity-section">
        <div className="section-eyebrow">
          <span>Activity</span>
          <span className="mono">{noteCountLabel}</span>
        </div>

        <div className="timeline">
          {timeline.map((item) => {
            if (item.kind === "event") {
              return (
                <div key={item.id} className={`tl-event${item.live ? " is-live" : ""}`}>
                  <span className="tl-event-dot" aria-hidden="true" />
                  <span>{item.text}</span>
                  <span className="tl-time">{formatRelativeTime(item.ts)}</span>
                </div>
              );
            }

            const note = item.note;
            return (
              <div key={item.id} className={`tl-note${note.is_agent ? " is-agent" : ""}`}>
                <Avatar kind={note.is_agent ? "agent" : "human"} />
                <div className="tl-note-body">
                  <div className="tl-note-head">
                    <span className="tl-actor">{note.actor}</span>
                    {note.is_agent && <span className="agent-tag">AGENT</span>}
                    <span className="tl-time">{formatRelativeTime(note.created_at)}</span>
                  </div>
                  <div className="md-body">{renderMarkdown(note.body)}</div>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </>
  );

  const composerEl = (
    <form className="composer" onSubmit={(e) => void handleSubmitNote(e)}>
      <textarea
        ref={composerRef}
        data-note-composer
        aria-label={`Note on ${task.display_id}`}
        placeholder={
          task.status === "blocked"
            ? "Reply to unblock agent… (Markdown supported)"
            : "Add a note… (Markdown supported)"
        }
        value={noteDraft}
        onChange={(e) => setNoteDraft(e.target.value)}
        onKeyDown={handleComposerKeyDown}
      />
      <div className="composer-foot">
        <span className="composer-hint">
          <span>Markdown ·</span>
          <Kbd>⌘</Kbd>
          <Kbd>↵</Kbd>
          <span>to post</span>
        </span>
        <div className="composer-actions">
          {task.status === "blocked" && (
            <Button
              variant="secondary"
              size="sm"
              disabled={!noteDraft.trim() || postingNote}
              onClick={() => void handlePostAndMarkReadyClick()}
            >
              Post &amp; mark ready
            </Button>
          )}
          <Button
            type="submit"
            variant="primary"
            size="sm"
            loading={postingNote}
            disabled={!noteDraft.trim() || postingNote}
          >
            Post
          </Button>
        </div>
      </div>
    </form>
  );

  return (
    <div className="task-detail-root">
      {headerEl}
      {mode === "full" ? (
        <div className="view-scroll">
          <div className="full-task-inner">{innerBody}</div>
        </div>
      ) : (
        <div className="detail-scroll">{innerBody}</div>
      )}
      {composerEl}

      <Picker
        open={Boolean(blockerPickerAnchor)}
        anchor={blockerPickerAnchor}
        title="Add blocker"
        placeholder="Search task in this repository…"
        mode="single"
        options={blockerPickerOptions}
        selectedValues={[]}
        emptyText="No eligible tasks found"
        onSelect={handleAddBlocker}
        onClose={() => setBlockerPickerAnchor(null)}
      />
    </div>
  );
}
