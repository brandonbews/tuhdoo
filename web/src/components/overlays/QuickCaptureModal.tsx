import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { createPortal } from "react-dom";
import { buildRepoDisplayNameMap } from "../../lib/repoName";
import {
  PRIORITIES,
  PRIORITY_LABELS,
  defaultLabelColor,
  normalizeLabel,
  type EpicView,
  type LabelView,
  type Priority,
  type RepoView,
} from "../../types";
import { Button } from "../primitives/Button";
import {
  AlertIcon,
  ChevronIcon,
  CloseIcon,
  EpicIcon,
  PlusIcon,
  PriorityIcon,
  StatusIcon,
} from "../primitives/Icons";
import { Checkbox } from "../primitives/Input";
import { Kbd } from "../primitives/Kbd";
import { LabelChip } from "../primitives/LabelChip";
import { RepoMonogram } from "../primitives/RepoBadge";
import { Tooltip } from "../primitives/Tooltip";
import { Picker, useDialogFocus, type PickerOption } from "./Picker";

export interface QuickCaptureModalProps {
  open: boolean;
  repos: readonly RepoView[];
  epics: readonly EpicView[];
  labels: readonly LabelView[];
  scope: string;
  defaultEpicId?: string | null;
  onCreateTask: (body: {
    repo: string;
    title: string;
    description?: string;
    status: "inbox";
    priority: Priority | null;
    epic_id: string | null;
    labels: string[];
  }) => Promise<unknown>;
  onCreateLabel: (repoId: string, name: string, color: string) => Promise<unknown>;
  onClose: () => void;
}

type SubPickerKind = null | "repo" | "priority" | "epic" | "labels";

export function QuickCaptureModal({
  open,
  repos,
  epics,
  labels,
  scope,
  defaultEpicId = null,
  onCreateTask,
  onCreateLabel,
  onClose,
}: QuickCaptureModalProps) {
  const [repoId, setRepoId] = useState<string>("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<Priority | null>(null);
  const [epicId, setEpicId] = useState<string | null>(null);
  const [selectedLabels, setSelectedLabels] = useState<string[]>([]);
  const [createAnother, setCreateAnother] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [subPicker, setSubPicker] = useState<SubPickerKind>(null);
  const [subAnchor, setSubAnchor] = useState<HTMLElement | null>(null);

  const formRef = useRef<HTMLFormElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const prevOpenRef = useRef(false);
  const submittingRef = useRef(false);
  const sessionRef = useRef(0);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (open !== wasOpen) {
      sessionRef.current += 1;
      submittingRef.current = false;
    }
    if (!open || wasOpen) return;

    const epicMatch = defaultEpicId ? epics.find((e) => e.id === defaultEpicId) ?? null : null;
    const initialRepo = epicMatch
      ? epicMatch.repo_id
      : scope && scope !== "all" && repos.some((r) => r.id === scope)
        ? scope
        : repos.length === 1
          ? repos[0].id
          : "";

    setRepoId(initialRepo);
    setEpicId(epicMatch ? epicMatch.id : null);
    setTitle("");
    setDescription("");
    setPriority(null);
    setSelectedLabels([]);
    setCreateAnother(false);
    setSubmitting(false);
    setError(null);
    setSubPicker(null);
    setSubAnchor(null);
  }, [open, repos, epics, scope, defaultEpicId]);

  useDialogFocus({
    open,
    trapActive: subPicker === null,
    containerRef: formRef,
    initialFocusRef: titleInputRef,
  });

  const submitForm = async () => {
    const trimmedTitle = title.trim();
    if (!repoId) {
      setError("Choose a repository first.");
      return;
    }
    if (!trimmedTitle) {
      setError("Give the task a title.");
      titleInputRef.current?.focus();
      return;
    }
    if (submitting || submittingRef.current) return;
    const session = sessionRef.current;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await onCreateTask({
        repo: repoId,
        title: trimmedTitle,
        description: description.trim() || undefined,
        status: "inbox",
        priority,
        epic_id: epicId,
        labels: selectedLabels,
      });
      if (session !== sessionRef.current) return;
      if (createAnother) {
        setTitle("");
        setDescription("");
        setPriority(null);
        setSelectedLabels([]);
        setError(null);
        window.requestAnimationFrame(() => titleInputRef.current?.focus());
      } else {
        onClose();
      }
    } catch (err) {
      if (session !== sessionRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (session === sessionRef.current) {
        submittingRef.current = false;
        setSubmitting(false);
      }
    }
  };

  const submitFormRef = useRef<() => Promise<void>>(async () => {});
  submitFormRef.current = submitForm;

  useEffect(() => {
    if (!open || subPicker !== null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        void submitFormRef.current();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, subPicker, onClose]);

  const repoDisplayNames = useMemo(() => buildRepoDisplayNameMap(repos), [repos]);

  const currentRepo = useMemo(
    () => repos.find((r) => r.id === repoId) ?? null,
    [repos, repoId],
  );
  const currentRepoDisplayName = currentRepo
    ? (repoDisplayNames.get(currentRepo.id) ?? currentRepo.name)
    : null;

  const repoEpics = useMemo(
    () => (repoId ? epics.filter((e) => e.repo_id === repoId) : []),
    [epics, repoId],
  );

  const repoLabels = useMemo(() => {
    if (!repoId) return [];
    const fromStore = labels.filter((l) => l.repo_id === repoId);
    if (fromStore.length > 0) return fromStore;
    return currentRepo?.labels ?? [];
  }, [labels, repoId, currentRepo]);

  const currentEpic = useMemo(
    () => (epicId ? repoEpics.find((e) => e.id === epicId) ?? null : null),
    [repoEpics, epicId],
  );

  const repoOptions: PickerOption[] = useMemo(
    () =>
      repos.map((r) => {
        const displayName = repoDisplayNames.get(r.id) ?? r.name;
        return {
          value: r.id,
          label: displayName,
          title: displayName !== r.name ? r.name : undefined,
          keywords: `${r.name} ${r.prefix}`,
          icon: <RepoMonogram prefix={r.prefix} color={r.color} small />,
        };
      }),
    [repos, repoDisplayNames],
  );

  const priorityOptions: PickerOption[] = useMemo(
    () => [
      ...PRIORITIES.map((p) => ({
        value: String(p),
        label: PRIORITY_LABELS[p],
        icon: <PriorityIcon priority={p} size={13} />,
      })),
      {
        value: "none",
        label: "No priority",
        icon: <PriorityIcon priority={null} size={13} />,
      },
    ],
    [],
  );

  const epicOptions: PickerOption[] = useMemo(
    () => [
      {
        value: "",
        label: "No epic",
        icon: <EpicIcon status="planned" size={13} />,
      },
      ...repoEpics.map((ep) => ({
        value: ep.id,
        label: ep.title,
        keywords: `${ep.display_id} ${ep.title}`,
        icon: <EpicIcon status={ep.status} color={ep.color} size={13} />,
        meta: <span className="mono">{ep.display_id}</span>,
      })),
    ],
    [repoEpics],
  );

  const labelOptions: PickerOption[] = useMemo(() => {
    const known = new Map<string, LabelView>();
    for (const l of repoLabels) known.set(l.name, l);
    for (const name of selectedLabels) {
      if (!known.has(name)) {
        known.set(name, {
          repo_id: repoId,
          name,
          color: defaultLabelColor(name),
          task_count: 0,
        });
      }
    }
    return Array.from(known.values()).map((l) => ({
      value: l.name,
      label: l.name,
      icon: <span className="label-dot" style={{ background: l.color }} aria-hidden="true" />,
      meta: l.task_count > 0 ? <span className="mono">{l.task_count}</span> : undefined,
    }));
  }, [repoLabels, selectedLabels, repoId]);

  if (!open || typeof document === "undefined") return null;

  const openSubPicker = (kind: SubPickerKind, el: HTMLElement) => {
    setSubAnchor(el);
    setSubPicker(kind);
  };

  const handleSelectRepo = (nextRepoId: string) => {
    if (nextRepoId !== repoId) {
      setRepoId(nextRepoId);
      setEpicId(null);
      setSelectedLabels([]);
      if (error) setError(null);
    }
  };

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitForm();
  };

  return createPortal(
    <>
      <div
        className="overlay-backdrop"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && subPicker === null) onClose();
        }}
      >
        <form
          ref={formRef}
          className="modal-card capture-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          noValidate
          onSubmit={handleFormSubmit}
        >
          <div className="capture-head">
            <div className="capture-crumb">
              <button
                type="button"
                className={`prop-pill sm${currentRepo ? "" : " is-required"}`}
                aria-haspopup="listbox"
                aria-label={
                  currentRepoDisplayName
                    ? `Repository: ${currentRepoDisplayName}`
                    : "Repository: choose one"
                }
                title={
                  currentRepo && currentRepoDisplayName !== currentRepo.name
                    ? currentRepo.name
                    : undefined
                }
                onClick={(e) => openSubPicker("repo", e.currentTarget)}
              >
                {currentRepo ? (
                  <>
                    <RepoMonogram prefix={currentRepo.prefix} color={currentRepo.color} small />
                    <span>{currentRepoDisplayName}</span>
                  </>
                ) : (
                  <>
                    <span>Choose repo</span>
                    <ChevronIcon dir="down" size={10} />
                  </>
                )}
              </button>
              <span aria-hidden="true">›</span>
              <span className="capture-inbox-badge">
                <StatusIcon status="inbox" size={12} />
                <strong id={titleId}>New task</strong>
                <span>in Inbox</span>
              </span>
            </div>

            <Tooltip label="Close" shortcut="Esc" placement="bottom">
              <Button variant="icon" aria-label="Close" onClick={onClose}>
                <CloseIcon size={14} />
              </Button>
            </Tooltip>
          </div>

          <div className="capture-body">
            {error && (
              <div className="form-alert" role="alert">
                <AlertIcon size={13} />
                <span>{error}</span>
              </div>
            )}

            <input
              ref={titleInputRef}
              type="text"
              className="capture-title"
              aria-label="Task title"
              placeholder="Task title…"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (error) setError(null);
              }}
              required
            />

            <textarea
              className="capture-desc"
              aria-label="Description (Markdown, optional)"
              placeholder="Add a description… (Markdown, optional)"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />

            <div className="prop-pills">
              <button
                type="button"
                className={`prop-pill${priority === null ? " is-unset" : ""}`}
                aria-haspopup="listbox"
                onClick={(e) => openSubPicker("priority", e.currentTarget)}
              >
                <PriorityIcon priority={priority} size={13} />
                <span>{priority === null ? "Priority" : PRIORITY_LABELS[priority]}</span>
              </button>

              <button
                type="button"
                className={`prop-pill${currentEpic ? "" : " is-unset"}`}
                aria-haspopup="listbox"
                disabled={!currentRepo}
                onClick={(e) => openSubPicker("epic", e.currentTarget)}
              >
                <EpicIcon
                  status={currentEpic?.status ?? "planned"}
                  color={currentEpic?.color}
                  size={13}
                />
                <span className="truncate">{currentEpic ? currentEpic.title : "Epic"}</span>
              </button>

              <button
                type="button"
                className={`prop-pill${selectedLabels.length === 0 ? " is-unset" : ""}`}
                aria-haspopup="listbox"
                disabled={!currentRepo}
                onClick={(e) => openSubPicker("labels", e.currentTarget)}
              >
                <PlusIcon size={11} />
                <span>
                  Labels{selectedLabels.length > 0 ? ` (${selectedLabels.length})` : ""}
                </span>
              </button>

              {selectedLabels.map((name) => {
                const def = repoLabels.find((l) => l.name === name);
                return (
                  <LabelChip
                    key={name}
                    name={name}
                    color={def?.color ?? defaultLabelColor(name)}
                    onRemove={() =>
                      setSelectedLabels((prev) => prev.filter((item) => item !== name))
                    }
                  />
                );
              })}
            </div>
          </div>

          <div className="capture-foot">
            <Checkbox
              label="Create another"
              checked={createAnother}
              onChange={(e) => setCreateAnother(e.target.checked)}
            />
            <span className="foot-actions">
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button variant="primary" type="submit" loading={submitting}>
                Create task <Kbd onAccent>⌘↵</Kbd>
              </Button>
            </span>
          </div>
        </form>
      </div>

      <Picker
        open={subPicker === "repo"}
        anchor={subAnchor}
        title="Repository"
        placeholder="Choose repository…"
        options={repoOptions}
        selectedValues={repoId ? [repoId] : []}
        enableNumberShortcuts
        aboveModal
        onSelect={handleSelectRepo}
        onClose={() => setSubPicker(null)}
      />

      <Picker
        open={subPicker === "priority"}
        anchor={subAnchor}
        title="Priority"
        placeholder="Set priority…"
        shortcutHint="P"
        options={priorityOptions}
        selectedValues={[priority === null ? "none" : String(priority)]}
        enableNumberShortcuts
        aboveModal
        onSelect={(val) => setPriority(val === "none" ? null : (Number(val) as Priority))}
        onClose={() => setSubPicker(null)}
      />

      <Picker
        open={subPicker === "epic"}
        anchor={subAnchor}
        title="Epic"
        placeholder="Move to epic…"
        shortcutHint="E"
        options={epicOptions}
        selectedValues={[epicId ?? ""]}
        emptyText="No matching epics"
        aboveModal
        onSelect={(val) => setEpicId(val || null)}
        onClose={() => setSubPicker(null)}
      />

      <Picker
        open={subPicker === "labels"}
        anchor={subAnchor}
        title="Labels"
        placeholder="Filter or create label…"
        shortcutHint="L"
        mode="multi"
        options={labelOptions}
        selectedValues={selectedLabels}
        normalizeCreateValue={normalizeLabel}
        createLabel={(name) => `Create label “${name}”`}
        aboveModal
        onCreate={async (name) => {
          if (!repoId || !name) return;
          try {
            await onCreateLabel(repoId, name, defaultLabelColor(name));
            setSelectedLabels((prev) => (prev.includes(name) ? prev : [...prev, name]));
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          }
        }}
        onSelect={(name) =>
          setSelectedLabels((prev) =>
            prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name],
          )
        }
        onClose={() => setSubPicker(null)}
      />
    </>,
    document.body,
  );
}
