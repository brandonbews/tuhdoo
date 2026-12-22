import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { createPortal } from "react-dom";
import { REPO_SWATCHES } from "../../lib/appearance";
import { buildRepoDisplayNameMap } from "../../lib/repoName";
import {
  EPIC_STATUSES,
  EPIC_STATUS_LABELS,
  PRIORITIES,
  PRIORITY_LABELS,
  type EpicStatus,
  type EpicView,
  type Priority,
  type RepoView,
} from "../../types";
import { Button } from "../primitives/Button";
import {
  AlertIcon,
  ChevronIcon,
  CloseIcon,
  EpicIcon,
  PriorityIcon,
} from "../primitives/Icons";
import { Kbd } from "../primitives/Kbd";
import { RepoMonogram } from "../primitives/RepoBadge";
import { SwatchPicker } from "../primitives/SwatchPicker";
import { Tooltip } from "../primitives/Tooltip";
import { Picker, useDialogFocus, type PickerOption } from "./Picker";

export interface EpicModalProps {
  open: boolean;
  repos: readonly RepoView[];
  scope: string;
  onCreateEpic: (body: {
    repo: string;
    title: string;
    description?: string;
    status?: EpicStatus;
    priority?: Priority | null;
    color?: string | null;
  }) => Promise<EpicView>;
  onCreated?: (epic: EpicView) => void;
  onClose: () => void;
}

type SubPickerKind = null | "repo" | "status" | "priority";

const DEFAULT_EPIC_COLOR = "#10b981";

export function EpicModal({
  open,
  repos,
  scope,
  onCreateEpic,
  onCreated,
  onClose,
}: EpicModalProps) {
  const [repoId, setRepoId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<EpicStatus>("active");
  const [priority, setPriority] = useState<Priority | null>(null);
  const [color, setColor] = useState<string | null>(DEFAULT_EPIC_COLOR);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [subPicker, setSubPicker] = useState<SubPickerKind>(null);
  const [subAnchor, setSubAnchor] = useState<HTMLElement | null>(null);
  const [swatchOpen, setSwatchOpen] = useState(false);

  const formRef = useRef<HTMLFormElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const prevOpenRef = useRef(false);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open || wasOpen) return;

    const initialRepo =
      scope && scope !== "all" && repos.some((r) => r.id === scope)
        ? scope
        : repos.length === 1
          ? repos[0].id
          : "";

    setRepoId(initialRepo);
    setTitle("");
    setDescription("");
    setStatus("active");
    setPriority(null);
    setColor(DEFAULT_EPIC_COLOR);
    setSubmitting(false);
    setError(null);
    setSubPicker(null);
    setSubAnchor(null);
    setSwatchOpen(false);
  }, [open, repos, scope]);

  const childOverlayOpen = subPicker !== null || swatchOpen;

  useDialogFocus({
    open,
    trapActive: !childOverlayOpen,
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
      setError("Give the epic a title.");
      titleInputRef.current?.focus();
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const created = await onCreateEpic({
        repo: repoId,
        title: trimmedTitle,
        description: description.trim() || undefined,
        status,
        priority,
        color,
      });
      onClose();
      onCreated?.(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const submitFormRef = useRef<() => Promise<void>>(async () => {});
  submitFormRef.current = submitForm;

  useEffect(() => {
    if (!open || childOverlayOpen) return;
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
  }, [open, childOverlayOpen, onClose]);

  const repoDisplayNames = useMemo(() => buildRepoDisplayNameMap(repos), [repos]);

  const currentRepo = useMemo(
    () => repos.find((r) => r.id === repoId) ?? null,
    [repos, repoId],
  );
  const currentRepoDisplayName = currentRepo
    ? (repoDisplayNames.get(currentRepo.id) ?? currentRepo.name)
    : null;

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

  const statusOptions: PickerOption[] = useMemo(
    () =>
      EPIC_STATUSES.map((st, idx) => ({
        value: st,
        label: EPIC_STATUS_LABELS[st],
        icon: <EpicIcon status={st} color={color} size={13} />,
        shortcutDigit: String(idx + 1),
      })),
    [color],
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

  if (!open || typeof document === "undefined") return null;

  const openSubPicker = (kind: SubPickerKind, el: HTMLElement) => {
    setSubAnchor(el);
    setSubPicker(kind);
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
          if (e.target === e.currentTarget && !childOverlayOpen) onClose();
        }}
      >
        <form
          ref={formRef}
          className="modal-card epic-modal"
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
                <EpicIcon status={status} color={color} size={13} />
                <strong id={titleId}>New epic</strong>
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
              aria-label="Epic title"
              placeholder="Epic title…"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (error) setError(null);
              }}
              required
            />

            <textarea
              className="capture-desc"
              aria-label="Specification (Markdown, optional)"
              placeholder="Outline goals, architecture notes, or acceptance milestones (Markdown)…"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />

            <div className="prop-pills">
              <button
                type="button"
                className="prop-pill"
                aria-haspopup="listbox"
                aria-label={`Epic status: ${EPIC_STATUS_LABELS[status]}`}
                onClick={(e) => openSubPicker("status", e.currentTarget)}
              >
                <span
                  className="chip-dot"
                  style={{
                    background: status === "active" ? "var(--accent)" : "var(--fg-subtle)",
                  }}
                  aria-hidden="true"
                />
                <span>{EPIC_STATUS_LABELS[status]}</span>
              </button>

              <button
                type="button"
                className={`prop-pill${priority === null ? " is-unset" : ""}`}
                aria-haspopup="listbox"
                aria-label={`Priority: ${priority === null ? "No priority" : PRIORITY_LABELS[priority]}`}
                onClick={(e) => openSubPicker("priority", e.currentTarget)}
              >
                <PriorityIcon priority={priority} size={13} />
                <span>{priority === null ? "Priority" : PRIORITY_LABELS[priority]}</span>
              </button>

              <SwatchPicker
                value={color}
                swatches={REPO_SWATCHES}
                allowClear
                showLabel
                aboveModal
                ariaLabel="Epic color"
                onOpenChange={setSwatchOpen}
                onChange={setColor}
              />
            </div>
          </div>

          <div className="capture-foot">
            <span className="epic-modal-foot-hint">
              Synced via <code className="mono">refs/tuhdoo/data</code>
            </span>
            <span className="foot-actions">
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button variant="primary" type="submit" loading={submitting}>
                Create epic <Kbd onAccent>⌘↵</Kbd>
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
        onSelect={(val) => {
          setRepoId(val);
          if (error) setError(null);
        }}
        onClose={() => setSubPicker(null)}
      />

      <Picker
        open={subPicker === "status"}
        anchor={subAnchor}
        title="Status"
        placeholder="Set epic status…"
        options={statusOptions}
        selectedValues={[status]}
        enableNumberShortcuts
        aboveModal
        onSelect={(val) => setStatus(val as EpicStatus)}
        onClose={() => setSubPicker(null)}
      />

      <Picker
        open={subPicker === "priority"}
        anchor={subAnchor}
        title="Priority"
        placeholder="Set priority…"
        options={priorityOptions}
        selectedValues={[priority === null ? "none" : String(priority)]}
        enableNumberShortcuts
        aboveModal
        onSelect={(val) => setPriority(val === "none" ? null : (Number(val) as Priority))}
        onClose={() => setSubPicker(null)}
      />
    </>,
    document.body,
  );
}
