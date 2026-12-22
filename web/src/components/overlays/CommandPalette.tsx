import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  DENSITIES,
  FONTS,
  PACKS,
  type AppearanceMode,
  type AppearanceState,
  type PersistedAppearance,
} from "../../lib/appearance";
import { buildRepoDisplayNameMap } from "../../lib/repoName";
import { formatRoute, type NavigableRoute } from "../../lib/router";
import type { EpicView, RepoView, TaskView } from "../../types";
import {
  CheckIcon,
  ChevronIcon,
  EpicIcon,
  ExpandIcon,
  LabelIcon,
  LinkIcon,
  NavActiveIcon,
  NavDoneIcon,
  NavEpicsIcon,
  NavHoldIcon,
  NavInboxIcon,
  NavNowIcon,
  PlusIcon,
  PriorityIcon,
  SearchIcon,
  SettingsIcon,
  StatusIcon,
  BotIcon,
} from "../primitives/Icons";
import { Kbd } from "../primitives/Kbd";
import { RepoMonogram } from "../primitives/RepoBadge";
import { useDialogFocus } from "./Picker";

export type PaletteMode = "command" | "search";
type PaletteStep = null | "pack" | "mode" | "font" | "density";

export interface CommandPaletteProps {
  open: boolean;
  mode: PaletteMode;
  initialQuery?: string;
  contextTask: TaskView | null;
  tasks: readonly TaskView[];
  epics: readonly EpicView[];
  repos: readonly RepoView[];
  scope: string;
  explicitRepo?: string;
  appearance: AppearanceState;
  onUpdateAppearance: (patch: Partial<PersistedAppearance>) => void;
  onNavigate: (route: NavigableRoute) => void;
  onSelectScope: (scope: string) => void;
  onOpenTask: (task: TaskView, full: boolean) => void;
  onOpenTaskPicker: (task: TaskView, field: "status" | "priority" | "epic" | "labels") => void;
  onReleaseClaim: (task: TaskView) => void;
  onCopyTaskLink: (task: TaskView) => void;
  onOpenCapture: () => void;
  onOpenAttachRepo: () => void;
  onOpenShortcuts: () => void;
  onClose: () => void;
}

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  title?: string;
  icon?: ReactNode;
  meta?: ReactNode;
  kbd?: string;
  selected?: boolean;
  run: (metaKey: boolean) => void;
}

const MODE_OPTIONS: ReadonlyArray<{ id: AppearanceMode; label: string }> = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

function taskMatchesQuery(task: TaskView, q: string): boolean {
  if (task.display_id.toLowerCase().includes(q)) return true;
  if (task.title.toLowerCase().includes(q)) return true;
  if (task.labels.some((l) => l.toLowerCase().includes(q))) return true;
  if (task.epic_display_id?.toLowerCase().includes(q)) return true;
  if (task.epic_title?.toLowerCase().includes(q)) return true;
  return false;
}

function epicMatchesQuery(epic: EpicView, q: string): boolean {
  if (epic.display_id.toLowerCase().includes(q)) return true;
  if (epic.title.toLowerCase().includes(q)) return true;
  return false;
}

export interface RepoSwitchPaletteEntry {
  id: string;
  scope: string;
  label: string;
  title?: string;
  prefix: string;
  color: string | null;
  selected: boolean;
  isAll: boolean;
}

export function buildRepoSwitchEntries(
  repos: readonly RepoView[],
  scope: string,
  query: string,
): RepoSwitchPaletteEntry[] {
  if (repos.length === 0) return [];
  const displayNames = buildRepoDisplayNameMap(repos);
  const q = query.trim().toLowerCase();
  const entries: RepoSwitchPaletteEntry[] = [];

  for (const repo of repos) {
    const displayName = displayNames.get(repo.id) ?? repo.name;
    const label = `Switch to ${displayName}`;
    const keywords = `switch repository repo ${displayName} ${repo.name} ${repo.prefix}`.toLowerCase();
    if (!q || label.toLowerCase().includes(q) || keywords.includes(q)) {
      entries.push({
        id: `repo-${repo.id}`,
        scope: repo.id,
        label,
        ...(displayName !== repo.name ? { title: repo.name } : {}),
        prefix: repo.prefix,
        color: repo.color,
        selected: scope === repo.id,
        isAll: false,
      });
    }
  }

  const allLabel = "Switch to All repos";
  const allKeywords = "switch repository repo all repositories";
  if (!q || allLabel.toLowerCase().includes(q) || allKeywords.includes(q)) {
    entries.push({
      id: "repo-all",
      scope: "all",
      label: allLabel,
      prefix: "ALL",
      color: null,
      selected: scope === "all",
      isAll: true,
    });
  }

  return entries;
}

export function CommandPalette({
  open,
  mode,
  initialQuery = "",
  contextTask,
  tasks,
  epics,
  repos,
  scope,
  explicitRepo,
  appearance,
  onUpdateAppearance,
  onNavigate,
  onSelectScope,
  onOpenTask,
  onOpenTaskPicker,
  onReleaseClaim,
  onCopyTaskLink,
  onOpenCapture,
  onOpenAttachRepo,
  onOpenShortcuts,
  onClose,
}: CommandPaletteProps) {
  const hasRepos = repos.length > 0;
  const [query, setQuery] = useState(initialQuery);
  const [step, setStep] = useState<PaletteStep>(null);
  const [activeIdx, setActiveIdx] = useState(0);

  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const prevOpenRef = useRef(false);
  const listId = useId();

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (open && !wasOpen) {
      setQuery(initialQuery);
      setStep(null);
      setActiveIdx(0);
    } else if (!open && wasOpen) {
      setQuery("");
      setStep(null);
      setActiveIdx(0);
    }
  }, [open, initialQuery]);

  useDialogFocus({
    open,
    containerRef: dialogRef,
    initialFocusRef: inputRef,
  });

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (step !== null) {
          setStep(null);
          setQuery("");
          setActiveIdx(0);
        } else {
          onClose();
        }
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, step, onClose]);

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();

    if (step === "pack") {
      return PACKS.filter((pk) => !q || pk.name.toLowerCase().includes(q)).map((pk) => {
        const palette = pk[appearance.resolved];
        const active = appearance.pack === pk.id;
        return {
          id: `pack-${pk.id}`,
          group: "Color pack",
          label: pk.name,
          selected: active,
          icon: (
            <span className="pack-swatch" aria-hidden="true">
              <span className="pack-swatch-half" style={{ background: palette.bg }} />
              <span className="pack-swatch-half" style={{ background: palette.accent }} />
            </span>
          ),
          meta: active ? <CheckIcon size={12} /> : undefined,
          run: () => {
            onUpdateAppearance({ pack: pk.id });
            onClose();
          },
        };
      });
    }

    if (step === "mode") {
      return MODE_OPTIONS.filter((m) => !q || m.label.toLowerCase().includes(q)).map((m) => {
        const active = appearance.mode === m.id;
        return {
          id: `mode-${m.id}`,
          group: "Theme mode",
          label: m.label,
          selected: active,
          icon: <SettingsIcon size={13} />,
          meta: active ? <CheckIcon size={12} /> : undefined,
          run: () => {
            onUpdateAppearance({ mode: m.id });
            onClose();
          },
        };
      });
    }

    if (step === "font") {
      return FONTS.filter((f) => !q || f.name.toLowerCase().includes(q)).map((f) => {
        const active = appearance.font === f.id;
        return {
          id: `font-${f.id}`,
          group: "Font profile",
          label: f.name,
          selected: active,
          icon: <span className="mono palette-font-glyph">Aa</span>,
          meta: active ? <CheckIcon size={12} /> : undefined,
          run: () => {
            onUpdateAppearance({ font: f.id });
            onClose();
          },
        };
      });
    }

    if (step === "density") {
      return DENSITIES.filter((d) => !q || d.name.toLowerCase().includes(q)).map((d) => {
        const active = appearance.density === d.id;
        return {
          id: `density-${d.id}`,
          group: "Density",
          label: d.name,
          selected: active,
          icon: <SettingsIcon size={13} />,
          meta: active ? <CheckIcon size={12} /> : undefined,
          run: () => {
            onUpdateAppearance({ density: d.id });
            onClose();
          },
        };
      });
    }

    const out: PaletteItem[] = [];
    const searchOnly = mode === "search";

    // 1. Focused or open task actions lead
    if (contextTask && !searchOnly) {
      const taskGroup = `${contextTask.display_id} · ${contextTask.title}`;
      const ctxActions: Array<{
        id: string;
        label: string;
        keywords: string;
        icon: ReactNode;
        kbd?: string;
        run: () => void;
      }> = [
        {
          id: "ctx-status",
          label: `Set status on ${contextTask.display_id}…`,
          keywords: "status state move blocked ready done",
          icon: <StatusIcon status={contextTask.status} size={14} />,
          kbd: "S",
          run: () => {
            onClose();
            onOpenTaskPicker(contextTask, "status");
          },
        },
        {
          id: "ctx-priority",
          label: `Set priority on ${contextTask.display_id}…`,
          keywords: "priority urgent high medium low",
          icon: <PriorityIcon priority={contextTask.priority} size={14} />,
          kbd: "P",
          run: () => {
            onClose();
            onOpenTaskPicker(contextTask, "priority");
          },
        },
        {
          id: "ctx-epic",
          label: `Move ${contextTask.display_id} to epic…`,
          keywords: "epic group project",
          icon: <EpicIcon color={contextTask.epic_color} size={14} />,
          kbd: "E",
          run: () => {
            onClose();
            onOpenTaskPicker(contextTask, "epic");
          },
        },
        {
          id: "ctx-labels",
          label: `Edit labels on ${contextTask.display_id}…`,
          keywords: "labels tags",
          icon: <LabelIcon size={13} />,
          kbd: "L",
          run: () => {
            onClose();
            onOpenTaskPicker(contextTask, "labels");
          },
        },
      ];

      if (contextTask.active_agent) {
        ctxActions.push({
          id: "ctx-release",
          label: `Release ${contextTask.active_agent.name}'s claim`,
          keywords: "release agent unclaim",
          icon: <BotIcon size={13} />,
          run: () => {
            onClose();
            onReleaseClaim(contextTask);
          },
        });
      }

      ctxActions.push(
        {
          id: "ctx-full",
          label: `Open ${contextTask.display_id} full page`,
          keywords: "open full expand detail",
          icon: <ExpandIcon size={13} />,
          kbd: "⌘↵",
          run: () => {
            onClose();
            onOpenTask(contextTask, true);
          },
        },
        {
          id: "ctx-copy-link",
          label: `Copy link to ${contextTask.display_id}`,
          keywords: "copy url link share",
          icon: <LinkIcon size={13} />,
          run: () => {
            onCopyTaskLink(contextTask);
            onClose();
          },
        },
      );

      for (const act of ctxActions) {
        if (
          !q ||
          act.label.toLowerCase().includes(q) ||
          act.keywords.includes(q)
        ) {
          out.push({
            id: act.id,
            group: taskGroup,
            label: act.label,
            icon: act.icon,
            kbd: act.kbd,
            run: () => act.run(),
          });
        }
      }
    }

    // 2. Instant client-side task & epic search (exact display_id ranked first)
    const matchedEpics = q
      ? [...epics]
          .filter((e) => epicMatchesQuery(e, q))
          .sort((a, b) => {
            const ae = a.display_id.toLowerCase() === q ? 0 : 1;
            const be = b.display_id.toLowerCase() === q ? 0 : 1;
            if (ae !== be) return ae - be;
            return b.updated_at - a.updated_at;
          })
          .slice(0, searchOnly ? 6 : 5)
      : [];

    const hasExactEpicMatch =
      q.length > 0 && matchedEpics.some((e) => e.display_id.toLowerCase() === q);

    const pushEpicItems = () => {
      for (const ep of matchedEpics) {
        out.push({
          id: `epic-${ep.id}`,
          group: "Epics",
          label: ep.title,
          icon: <EpicIcon status={ep.status} color={ep.color} size={14} />,
          meta: <span className="mono">{ep.display_id}</span>,
          run: () => {
            onClose();
            onNavigate({ kind: "epic", repo: ep.repo_id, displayId: ep.display_id });
          },
        });
      }
    };

    const matchedTasks = [...tasks]
      .filter((t) => (!q ? true : taskMatchesQuery(t, q)))
      .sort((a, b) => {
        if (q) {
          const ae = a.display_id.toLowerCase() === q ? 0 : 1;
          const be = b.display_id.toLowerCase() === q ? 0 : 1;
          if (ae !== be) return ae - be;
        }
        return b.updated_at - a.updated_at;
      })
      .slice(0, searchOnly ? 14 : q ? 8 : 5);

    if (hasExactEpicMatch) {
      pushEpicItems();
    }

    for (const t of matchedTasks) {
      out.push({
        id: `task-${t.id}`,
        group: q ? "Tasks" : "Recent tasks",
        label: t.title,
        icon: <StatusIcon status={t.status} size={14} />,
        meta: <span className="mono">{t.display_id}</span>,
        run: (metaKey) => {
          onClose();
          onOpenTask(t, metaKey);
        },
      });
    }

    if (!hasExactEpicMatch) {
      pushEpicItems();
    }

    if (searchOnly) {
      return out;
    }

    // 3. Repositories (respects custom repo order)
    for (const entry of buildRepoSwitchEntries(repos, scope, q)) {
      out.push({
        id: entry.id,
        group: "Repositories",
        label: entry.label,
        title: entry.title,
        selected: entry.selected,
        icon: <RepoMonogram prefix={entry.prefix} color={entry.color} small />,
        meta: entry.selected ? (
          <CheckIcon size={12} />
        ) : entry.isAll ? (
          <span className="mono">{repos.length}</span>
        ) : (
          <span className="mono">{entry.prefix}</span>
        ),
        run: () => {
          onClose();
          onSelectScope(entry.scope);
        },
      });
    }

    // 4. Appearance commands (nested steps)
    const appearanceCmds: Array<{
      id: string;
      label: string;
      keywords: string;
      meta: string;
      icon: ReactNode;
      run: () => void;
    }> = [
      {
        id: "app-pack",
        label: "Switch color pack…",
        keywords: "appearance theme pack signal slate paper color",
        meta: appearance.pack,
        icon: <span className="swatch-dot" aria-hidden="true" />,
        run: () => {
          setStep("pack");
          setQuery("");
          setActiveIdx(0);
        },
      },
      {
        id: "app-mode",
        label: "Switch theme mode…",
        keywords: "appearance theme mode light dark system",
        meta: appearance.mode,
        icon: <SettingsIcon size={13} />,
        run: () => {
          setStep("mode");
          setQuery("");
          setActiveIdx(0);
        },
      },
      {
        id: "app-font",
        label: "Switch font profile…",
        keywords: "appearance font typography system geometric editorial technical",
        meta: appearance.font,
        icon: <span className="mono palette-font-glyph">Aa</span>,
        run: () => {
          setStep("font");
          setQuery("");
          setActiveIdx(0);
        },
      },
      {
        id: "app-density",
        label: "Switch density…",
        keywords: "appearance density compact default comfortable spacing",
        meta: appearance.density,
        icon: <SettingsIcon size={13} />,
        run: () => {
          setStep("density");
          setQuery("");
          setActiveIdx(0);
        },
      },
      {
        id: "app-tint",
        label: "Toggle match theme to repo",
        keywords: "appearance repo tint identity adaptive match",
        meta: appearance.repoTint === "adaptive" ? "Match repo" : "Identity",
        icon: <span className="repo-dot" aria-hidden="true" />,
        run: () => {
          onUpdateAppearance({
            repoTint: appearance.repoTint === "adaptive" ? "identity" : "adaptive",
          });
          onClose();
        },
      },
    ];

    for (const cmd of appearanceCmds) {
      if (!q || cmd.label.toLowerCase().includes(q) || cmd.keywords.includes(q)) {
        out.push({
          id: cmd.id,
          group: "Appearance",
          label: cmd.label,
          icon: cmd.icon,
          meta: cmd.meta,
          run: () => cmd.run(),
        });
      }
    }

    // 5. Actions & Navigation
    const withRepo = <T extends Exclude<NavigableRoute, { kind: "task" }>>(target: T): T =>
      explicitRepo ? { ...target, repo: explicitRepo } : target;

    const navCmds: Array<{
      id: string;
      label: string;
      keywords: string;
      icon: ReactNode;
      kbd?: string;
      run: () => void;
    }> = [
      {
        id: "act-new-task",
        label: hasRepos ? "New task" : "Attach repository",
        keywords: "create capture add task inbox repo",
        icon: <PlusIcon size={13} />,
        kbd: "C",
        run: () => {
          onClose();
          if (hasRepos) onOpenCapture();
          else onOpenAttachRepo();
        },
      },
      ...(hasRepos
        ? [
            {
              id: "act-attach-repo",
              label: "Attach repository…",
              keywords: "repo add git connect",
              icon: <PlusIcon size={13} />,
              run: () => {
                onClose();
                onOpenAttachRepo();
              },
            },
          ]
        : []),
      {
        id: "act-shortcuts",
        label: "Keyboard shortcuts",
        keywords: "help keys map bindings",
        icon: <SettingsIcon size={13} />,
        kbd: "?",
        run: () => {
          onClose();
          onOpenShortcuts();
        },
      },
      {
        id: "nav-now",
        label: "Go to Now",
        keywords: "home dashboard agents needs you",
        icon: <NavNowIcon size={14} />,
        kbd: "G N",
        run: () => {
          onClose();
          onNavigate(withRepo({ kind: "now" }));
        },
      },
      {
        id: "nav-inbox",
        label: "Go to Inbox",
        keywords: "triage queue",
        icon: <NavInboxIcon size={14} />,
        kbd: "G I",
        run: () => {
          onClose();
          onNavigate(withRepo({ kind: "inbox" }));
        },
      },
      {
        id: "nav-active",
        label: "Go to Active",
        keywords: "board list work tasks",
        icon: <NavActiveIcon size={14} />,
        kbd: "G A",
        run: () => {
          onClose();
          onNavigate(withRepo({ kind: "active" }));
        },
      },
      {
        id: "nav-epics",
        label: "Go to Epics",
        keywords: "projects milestones",
        icon: <NavEpicsIcon size={14} />,
        kbd: "G E",
        run: () => {
          onClose();
          onNavigate(withRepo({ kind: "epics" }));
        },
      },
      {
        id: "nav-hold",
        label: "Go to On hold",
        keywords: "paused deferred",
        icon: <NavHoldIcon size={14} />,
        kbd: "G H",
        run: () => {
          onClose();
          onNavigate(withRepo({ kind: "hold" }));
        },
      },
      {
        id: "nav-done",
        label: "Go to Done",
        keywords: "completed closed cancelled",
        icon: <NavDoneIcon size={14} />,
        kbd: "G D",
        run: () => {
          onClose();
          onNavigate(withRepo({ kind: "done" }));
        },
      },
      {
        id: "nav-settings",
        label: "Go to Settings",
        keywords: "preferences repos labels access",
        icon: <SettingsIcon size={14} />,
        kbd: "G S",
        run: () => {
          onClose();
          onNavigate(withRepo({ kind: "settings" }));
        },
      },
    ];

    for (const cmd of navCmds) {
      if (!q || cmd.label.toLowerCase().includes(q) || cmd.keywords.includes(q)) {
        out.push({
          id: cmd.id,
          group: "Navigation",
          label: cmd.label,
          icon: cmd.icon,
          kbd: cmd.kbd,
          run: () => cmd.run(),
        });
      }
    }

    return out;
  }, [
    query,
    step,
    mode,
    contextTask,
    tasks,
    epics,
    repos,
    scope,
    hasRepos,
    explicitRepo,
    appearance,
    onUpdateAppearance,
    onNavigate,
    onSelectScope,
    onOpenTask,
    onOpenTaskPicker,
    onReleaseClaim,
    onCopyTaskLink,
    onOpenCapture,
    onOpenAttachRepo,
    onOpenShortcuts,
    onClose,
  ]);

  useEffect(() => {
    if (activeIdx >= items.length) {
      setActiveIdx(Math.max(0, items.length - 1));
    }
  }, [activeIdx, items.length]);

  const activeOptionId = items[activeIdx] ? `${listId}-opt-${activeIdx}` : undefined;

  useEffect(() => {
    if (!open || !activeOptionId) return;
    document.getElementById(activeOptionId)?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeOptionId]);

  if (!open || typeof document === "undefined") return null;

  const dialogLabel = mode === "search" ? "Search tasks" : "Command palette";
  const stepLabel =
    step === "pack"
      ? "Color pack"
      : step === "mode"
        ? "Theme mode"
        : step === "font"
          ? "Font profile"
          : step === "density"
            ? "Density"
            : null;

  const placeholder = stepLabel
    ? `Filter ${stepLabel.toLowerCase()}…`
    : mode === "search"
      ? "Search tasks and epics by ID, title, or label…"
      : "Search tasks, epics, and commands…";

  const handleInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (items.length > 0) setActiveIdx((i) => (i + 1) % items.length);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length > 0) setActiveIdx((i) => (i - 1 + items.length) % items.length);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const target = items[activeIdx];
      if (target) target.run(e.metaKey || e.ctrlKey);
      return;
    }
    if (e.key === "Backspace" && query === "" && step !== null) {
      e.preventDefault();
      setStep(null);
      setActiveIdx(0);
    }
  };

  const groups: Array<{ name: string; entries: Array<{ item: PaletteItem; index: number }> }> = [];
  items.forEach((item, index) => {
    const last = groups[groups.length - 1];
    if (last && last.name === item.group) {
      last.entries.push({ item, index });
    } else {
      groups.push({ name: item.group, entries: [{ item, index }] });
    }
  });

  return createPortal(
    <div
      className="overlay-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <CommandPaletteContent
        dialogRef={dialogRef}
        inputRef={inputRef}
        dialogLabel={dialogLabel}
        stepLabel={stepLabel}
        placeholder={placeholder}
        query={query}
        listId={listId}
        activeOptionId={activeOptionId}
        activeIdx={activeIdx}
        mode={mode}
        hasStep={step !== null}
        itemsCount={items.length}
        groups={groups}
        onBackFromStep={() => {
          setStep(null);
          setQuery("");
          setActiveIdx(0);
          inputRef.current?.focus();
        }}
        onQueryChange={(val) => {
          setQuery(val);
          setActiveIdx(0);
        }}
        onInputKeyDown={handleInputKeyDown}
        onHoverIndex={setActiveIdx}
      />
    </div>,
    document.body,
  );
}

export interface CommandPaletteContentProps {
  dialogRef?: RefObject<HTMLDivElement | null>;
  inputRef?: RefObject<HTMLInputElement | null>;
  dialogLabel: string;
  stepLabel: string | null;
  placeholder: string;
  query: string;
  listId: string;
  activeOptionId: string | undefined;
  activeIdx: number;
  mode: PaletteMode;
  hasStep: boolean;
  itemsCount: number;
  groups: ReadonlyArray<{
    name: string;
    entries: ReadonlyArray<{ item: PaletteItem; index: number }>;
  }>;
  onBackFromStep: () => void;
  onQueryChange: (value: string) => void;
  onInputKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
  onHoverIndex: (index: number) => void;
}

export function CommandPaletteContent({
  dialogRef,
  inputRef,
  dialogLabel,
  stepLabel,
  placeholder,
  query,
  listId,
  activeOptionId,
  activeIdx,
  mode,
  hasStep,
  itemsCount,
  groups,
  onBackFromStep,
  onQueryChange,
  onInputKeyDown,
  onHoverIndex,
}: CommandPaletteContentProps) {
  return (
    <div
      ref={dialogRef}
      className="modal-card palette-modal"
      role="dialog"
      aria-modal="true"
      aria-label={dialogLabel}
      tabIndex={-1}
    >
      <div className="palette-head">
        <SearchIcon size={15} />
        {stepLabel && (
          <button
            type="button"
            className="palette-crumb"
            aria-label={`Back from ${stepLabel}`}
            onClick={onBackFromStep}
          >
            <ChevronIcon dir="left" size={10} />
            <span>{stepLabel}</span>
          </button>
        )}
        <input
          ref={inputRef}
          type="text"
          className="palette-input"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={activeOptionId}
          aria-autocomplete="list"
          aria-label={dialogLabel}
          placeholder={placeholder}
          autoComplete="off"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={onInputKeyDown}
        />
        <Kbd>Esc</Kbd>
      </div>

      <div id={listId} className="palette-list" role="listbox" aria-label={dialogLabel}>
        {groups.length > 0 ? (
          groups.map((group) => (
            <div key={group.name} role="group" aria-label={group.name}>
              <div className="palette-group-label" role="presentation">
                {group.name}
              </div>
              {group.entries.map(({ item, index }) => {
                const active = index === activeIdx;
                return (
                  <button
                    key={item.id}
                    id={`${listId}-opt-${index}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={active}
                    aria-current={item.selected ? "true" : undefined}
                    title={item.title}
                    className={`palette-item${active ? " is-active" : ""}`}
                    onMouseEnter={() => onHoverIndex(index)}
                    onClick={(e) => item.run(e.metaKey || e.ctrlKey)}
                  >
                    <span className="palette-item-icon">{item.icon}</span>
                    <span className="truncate palette-item-label">{item.label}</span>
                    <span className="palette-item-right">
                      {item.meta && <span className="palette-item-meta">{item.meta}</span>}
                      {item.kbd && <Kbd>{item.kbd}</Kbd>}
                    </span>
                  </button>
                );
              })}
            </div>
          ))
        ) : (
          <div className="picker-empty" role="presentation">
            <SearchIcon size={16} />
            <strong>
              {mode === "search" ? "No matching tasks" : "No matching tasks or commands"}
            </strong>
            <span>Try another query or press Esc</span>
          </div>
        )}
      </div>

      <div className="palette-foot">
        <span className="foot-hint">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd> navigate · <Kbd>↵</Kbd> select
          {hasStep ? (
            <>
              {" "}
              · <Kbd>⌫</Kbd> back
            </>
          ) : (
            <>
              {" "}
              · <Kbd>⌘↵</Kbd> full page
            </>
          )}
        </span>
        <span className="foot-hint">
          {itemsCount} {itemsCount === 1 ? "result" : "results"}
        </span>
      </div>
    </div>
  );
}

export function buildTaskShareUrl(task: TaskView): string {
  const path = formatRoute({
    kind: "task",
    repo: task.repo_id,
    displayId: task.display_id,
    full: false,
  });
  return typeof window !== "undefined" ? `${window.location.origin}${path}` : path;
}
