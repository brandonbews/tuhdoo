import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  type MouseEvent,
} from "react";
import { ApiError } from "../../lib/api";
import {
  DENSITIES,
  FONTS,
  PACKS,
  REPO_SWATCHES,
  type AppearanceMode,
  type AppearanceState,
  type FontProfileId,
  type PersistedAppearance,
} from "../../lib/appearance";
import {
  buildRepoDisplayNameMap,
  formatRepoDisplayName,
} from "../../lib/repoName";
import {
  isEffectiveRepoDrop,
  placeRepoRelative,
  resolveDropPosition,
  type DropPosition,
} from "../../lib/repoOrder";
import {
  formatRoute,
  type NavigableRoute,
  type SettingsRoute,
  type SettingsSection,
} from "../../lib/router";
import type { StoreSnapshot } from "../../lib/store";
import { formatRelativeTime, useSecondTick } from "../../lib/time";
import {
  defaultLabelColor,
  normalizeLabel,
  type LabelView,
  type RepoView,
} from "../../types";
import { ConfirmDialog } from "../overlays/ConfirmDialog";
import { Picker, type PickerOption } from "../overlays/Picker";
import { Button } from "../primitives/Button";
import { CheckIcon, ChevronIcon, GripIcon, PlusIcon, SidebarIcon } from "../primitives/Icons";
import { RepoBadge, RepoMonogram } from "../primitives/RepoBadge";
import { SegmentedControl } from "../primitives/SegmentedControl";
import { SwatchPicker, type SwatchOption } from "../primitives/SwatchPicker";
import { Tooltip } from "../primitives/Tooltip";
import { ShortcutsTrigger } from "../shell/ShortcutsTrigger";
import { getRepoSyncState, shortOid } from "../shell/SyncIndicator";

export interface SettingsViewProps {
  route: SettingsRoute;
  store: StoreSnapshot;
  appearance: AppearanceState;
  overlayResetKey: number;
  shortcutsOpen: boolean;
  onToggleShortcuts: () => void;
  onUpdateAppearance: (patch: Partial<PersistedAppearance>) => void;
  onNavigate: (route: NavigableRoute, options?: { replace?: boolean }) => void;
  onToggleSidebar: (anchor?: HTMLElement | null) => void;
  onOpenAttachRepo: () => void;
  onRetrySync: (repoId: string) => void;
  onPatchRepo: (
    repoId: string,
    body: { color?: string | null; ledger_remote?: string | null },
  ) => Promise<RepoView>;
  onMoveRepo: (repoId: string, delta: -1 | 1) => void;
  onReorderRepos: (order: string[]) => void;
  onResetRepoOrder: () => void;
  onUpsertLabel: (body: { repo: string; name: string; color?: string }) => Promise<LabelView>;
  onDeleteLabel: (repoId: string, name: string) => Promise<void>;
  onSignOut: () => void;
  onPushToast: (message: string) => void;
  onPushErrorToast: (message: string, subtext?: string) => void;
}

const SECTIONS: ReadonlyArray<{ id: SettingsSection; label: string }> = [
  { id: "appearance", label: "Appearance" },
  { id: "repos", label: "Repositories" },
  { id: "labels", label: "Labels" },
  { id: "access", label: "Access" },
];

const MODE_OPTIONS: ReadonlyArray<{ value: AppearanceMode; label: string }> = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

const REPO_TINT_OPTIONS = [
  { value: "identity", label: "Identity" },
  { value: "adaptive", label: "Match theme to repo" },
] as const;

const LABEL_SWATCHES: readonly SwatchOption[] = [
  { name: "Violet", hex: "#a855f7" },
  { name: "Emerald", hex: "#10b981" },
  { name: "Blue", hex: "#3b82f6" },
  { name: "Amber", hex: "#f59e0b" },
  { name: "Pink", hex: "#ec4899" },
  { name: "Cyan", hex: "#06b6d4" },
  { name: "Red", hex: "#ef4444" },
  { name: "Indigo", hex: "#8b5cf6" },
];

const FONT_PREVIEW_FAMILY: Record<FontProfileId, CSSProperties> = {
  system: {
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif',
  },
  geometric: {
    fontFamily: '"Plus Jakarta Sans", "Avenir Next", system-ui, sans-serif',
  },
  editorial: {
    fontFamily: '"New York", "Iowan Old Style", Georgia, serif',
  },
  technical: {
    fontFamily: 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, monospace',
  },
};

const REPO_DRAG_MIME = "application/x-tuhdoo-repo-id";

export interface RepoDropTarget {
  repoId: string;
  position: DropPosition;
}

export function resolveMoveFocusDirection(
  delta: -1 | 1,
  nextIndex: number,
  totalRepos: number,
): "up" | "down" {
  if (delta === -1 && nextIndex === 0) return "down";
  if (delta === 1 && nextIndex === totalRepos - 1) return "up";
  return delta === -1 ? "up" : "down";
}

export function resolveRepoCardDragOver(
  draggingRepoId: string | null,
  orderedIds: readonly string[],
  targetRepoId: string,
  clientY: number,
  rect: { top: number; height: number },
): RepoDropTarget | null {
  if (!draggingRepoId) return null;
  const position = resolveDropPosition(clientY, rect);
  if (!isEffectiveRepoDrop(orderedIds, draggingRepoId, targetRepoId, position)) {
    return null;
  }
  return { repoId: targetRepoId, position };
}

export function resolveRepoCardDrop(
  draggingRepoId: string | null,
  orderedIds: readonly string[],
  target: RepoDropTarget | null,
): string[] | null {
  if (!draggingRepoId || !target) return null;
  if (!isEffectiveRepoDrop(orderedIds, draggingRepoId, target.repoId, target.position)) {
    return null;
  }
  return placeRepoRelative(orderedIds, draggingRepoId, target.repoId, target.position);
}

function pluralTasks(count: number): string {
  return count === 1 ? "1 task" : `${count} tasks`;
}

function RelativeTime({ ts }: { ts: number | null }) {
  const now = useSecondTick();
  return <>{formatRelativeTime(ts, now)}</>;
}

export function SettingsView({
  route,
  store,
  appearance,
  overlayResetKey,
  shortcutsOpen,
  onToggleShortcuts,
  onUpdateAppearance,
  onNavigate,
  onToggleSidebar,
  onOpenAttachRepo,
  onRetrySync,
  onPatchRepo,
  onMoveRepo,
  onReorderRepos,
  onResetRepoOrder,
  onUpsertLabel,
  onDeleteLabel,
  onSignOut,
  onPushToast,
  onPushErrorToast,
}: SettingsViewProps) {
  const [activeSection, setActiveSection] = useState<SettingsSection>(
    route.section ?? "appearance",
  );
  const [copiedRepoId, setCopiedRepoId] = useState<string | null>(null);
  const [remoteDrafts, setRemoteDrafts] = useState<Record<string, string>>({});
  const [savingRemoteId, setSavingRemoteId] = useState<string | null>(null);
  const [savingColorId, setSavingColorId] = useState<string | null>(null);
  const [draggingRepoId, setDraggingRepoId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<RepoDropTarget | null>(null);
  const draggingRepoIdRef = useRef<string | null>(null);
  const dropTargetRef = useRef<RepoDropTarget | null>(null);
  const repoCardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const moveBtnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const [labelRepoId, setLabelRepoId] = useState<string>(() =>
    store.scope && store.scope !== "all" ? store.scope : store.repos[0]?.id ?? "",
  );
  const prevScopeRef = useRef(store.scope);
  const [labelRepoPickerAnchor, setLabelRepoPickerAnchor] = useState<HTMLElement | null>(null);
  const [newLabelName, setNewLabelName] = useState("");
  const [newLabelColor, setNewLabelColor] = useState<string | null>(null);
  const [addingLabel, setAddingLabel] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{
    repo: RepoView;
    label: LabelView;
  } | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const newLabelId = useId();

  useEffect(() => {
    setLabelRepoPickerAnchor(null);
    setDeleteTarget(null);
    draggingRepoIdRef.current = null;
    dropTargetRef.current = null;
    setDraggingRepoId(null);
    setDropTarget(null);
  }, [overlayResetKey]);

  useEffect(() => {
    if (
      draggingRepoId &&
      (store.repos.length <= 1 || !store.repos.some((r) => r.id === draggingRepoId))
    ) {
      draggingRepoIdRef.current = null;
      dropTargetRef.current = null;
      setDraggingRepoId(null);
      setDropTarget(null);
    }
  }, [draggingRepoId, store.repos]);

  // Reset label repo only when global scope actually changes or the selected repo disappears.
  useEffect(() => {
    const scopeChanged = prevScopeRef.current !== store.scope;
    prevScopeRef.current = store.scope;

    if (store.repos.length === 0) {
      setLabelRepoId("");
      return;
    }
    if (
      scopeChanged &&
      store.scope &&
      store.scope !== "all" &&
      store.repos.some((r) => r.id === store.scope)
    ) {
      setLabelRepoId(store.scope);
      return;
    }
    setLabelRepoId((cur) => {
      if (cur && store.repos.some((r) => r.id === cur)) return cur;
      if (store.scope && store.scope !== "all" && store.repos.some((r) => r.id === store.scope)) {
        return store.scope;
      }
      return store.repos[0].id;
    });
  }, [store.scope, store.repos]);

  // Prune dirty remote drafts for removed repos or entries that match the latest server value.
  useEffect(() => {
    setRemoteDrafts((cur) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [id, draft] of Object.entries(cur)) {
        const repo = store.repos.find((r) => r.id === id);
        if (!repo || draft.trim() === (repo.ledger_remote ?? "")) {
          changed = true;
          continue;
        }
        next[id] = draft;
      }
      return changed ? next : cur;
    });
  }, [store.repos]);

  // Scroll to target anchor section when route.section changes.
  useEffect(() => {
    const targetSection = route.section ?? "appearance";
    setActiveSection(targetSection);
    if (!route.section) return;
    const el = document.getElementById(route.section);
    if (el) {
      const reduced =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    }
  }, [route.section]);

  const activeRepo =
    store.scope === "all" ? null : store.repos.find((r) => r.id === store.scope) ?? null;
  const adaptiveActiveOnRepo = Boolean(
    appearance.repoTint === "adaptive" && activeRepo && activeRepo.color,
  );
  const failingRepoCount = useMemo(
    () => store.repos.filter((r) => getRepoSyncState(r) === "failing").length,
    [store.repos],
  );

  const repoDisplayNames = useMemo(
    () => buildRepoDisplayNameMap(store.repos),
    [store.repos],
  );
  const getRepoLabel = (repo: RepoView) =>
    repoDisplayNames.get(repo.id) ?? formatRepoDisplayName(repo, store.repos);

  const selectedLabelRepo = useMemo(
    () => store.repos.find((r) => r.id === labelRepoId) ?? store.repos[0] ?? null,
    [store.repos, labelRepoId],
  );
  const selectedLabelRepoDisplayName = selectedLabelRepo ? getRepoLabel(selectedLabelRepo) : null;

  const labelsForSelectedRepo = useMemo(() => {
    if (!selectedLabelRepo) return [];
    const scopeCoversRepo = store.scope === "all" || store.scope === selectedLabelRepo.id;
    const source = scopeCoversRepo
      ? store.labels.filter((l) => l.repo_id === selectedLabelRepo.id)
      : selectedLabelRepo.labels;
    return [...source].sort((a, b) => a.name.localeCompare(b.name));
  }, [selectedLabelRepo, store.scope, store.labels]);

  const repoPickerOptions: PickerOption[] = useMemo(
    () =>
      store.repos.map((r) => {
        const displayName = repoDisplayNames.get(r.id) ?? r.name;
        return {
          value: r.id,
          label: displayName,
          title: displayName !== r.name ? r.name : undefined,
          keywords: `${r.name} ${r.prefix}`,
          icon: <RepoMonogram prefix={r.prefix} color={r.color} small />,
        };
      }),
    [store.repos, repoDisplayNames],
  );

  const handleSectionClick =
    (section: SettingsSection) => (e: MouseEvent<HTMLAnchorElement>) => {
      if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
        e.preventDefault();
        setActiveSection(section);
        onNavigate(
          route.repo
            ? { kind: "settings", repo: route.repo, section }
            : { kind: "settings", section },
          { replace: true },
        );
        const el = document.getElementById(section);
        if (el) {
          const reduced =
            typeof window !== "undefined" &&
            window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
          el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
        }
      }
    };

  const handleSetRepoColor = async (repo: RepoView, hex: string | null) => {
    if (savingColorId === repo.id) return;
    setSavingColorId(repo.id);
    const displayName = getRepoLabel(repo);
    try {
      await onPatchRepo(repo.id, { color: hex });
      onPushToast(
        hex ? `Set ${displayName} color to ${hex}` : `Cleared ${displayName} color`,
      );
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) {
        onPushErrorToast(
          `Couldn't update ${displayName} color`,
          err instanceof Error ? err.message : String(err),
        );
      }
    } finally {
      setSavingColorId(null);
    }
  };

  const handleSaveLedgerRemote = async (repo: RepoView, e: FormEvent) => {
    e.preventDefault();
    if (savingRemoteId === repo.id) return;
    const raw = (remoteDrafts[repo.id] ?? repo.ledger_remote ?? "").trim();
    const nextValue = raw || null;
    const displayName = getRepoLabel(repo);
    setSavingRemoteId(repo.id);
    try {
      const updated = await onPatchRepo(repo.id, { ledger_remote: nextValue });
      setRemoteDrafts((cur) => {
        const next = { ...cur };
        delete next[repo.id];
        return next;
      });
      onPushToast(
        updated.ledger_remote
          ? `Updated ledger remote for ${displayName}`
          : `Cleared ledger remote for ${displayName}`,
      );
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) {
        onPushErrorToast(
          `Couldn't update ledger remote for ${displayName}`,
          err instanceof Error ? err.message : String(err),
        );
      }
    } finally {
      setSavingRemoteId(null);
    }
  };

  const handleCopyError = async (repoId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedRepoId(repoId);
      window.setTimeout(() => {
        setCopiedRepoId((cur) => (cur === repoId ? null : cur));
      }, 1500);
    } catch {
      onPushToast("Couldn't copy error to clipboard");
    }
  };

  const canReorderRepos = store.repos.length > 1;

  const handleMoveRepoClick = (repoId: string, delta: -1 | 1) => {
    const curIdx = store.repos.findIndex((r) => r.id === repoId);
    const nextIdx = curIdx + delta;
    if (curIdx < 0 || nextIdx < 0 || nextIdx >= store.repos.length) return;

    const dirKey = delta === -1 ? "up" : "down";
    const clickedBtn = moveBtnRefs.current.get(`${repoId}:${dirKey}`) ?? null;
    const wasFocused = typeof document !== "undefined" && document.activeElement === clickedBtn;

    onMoveRepo(repoId, delta);

    if (wasFocused && typeof window !== "undefined") {
      const targetDir = resolveMoveFocusDirection(delta, nextIdx, store.repos.length);
      window.requestAnimationFrame(() => {
        moveBtnRefs.current.get(`${repoId}:${targetDir}`)?.focus();
      });
    }
  };

  const handleResetRepoOrder = () => {
    onResetRepoOrder();
    onPushToast("Reset repository order");
  };

  const updateDropTarget = (next: RepoDropTarget | null) => {
    const cur = dropTargetRef.current;
    if (cur?.repoId === next?.repoId && cur?.position === next?.position) return;
    dropTargetRef.current = next;
    setDropTarget(next);
  };

  const clearDragState = () => {
    draggingRepoIdRef.current = null;
    dropTargetRef.current = null;
    setDraggingRepoId(null);
    setDropTarget(null);
  };

  const commitRepoDrop = (target: RepoDropTarget | null) => {
    const activeId = draggingRepoIdRef.current;
    const orderedIds = store.repos.map((r) => r.id);
    clearDragState();
    const nextOrder = resolveRepoCardDrop(activeId, orderedIds, target);
    if (nextOrder) {
      onReorderRepos(nextOrder);
    }
  };

  const handleRepoDragStart = (repoId: string, e: DragEvent<HTMLElement>) => {
    draggingRepoIdRef.current = repoId;
    setDraggingRepoId(repoId);
    updateDropTarget(null);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData(REPO_DRAG_MIME, repoId);
    e.dataTransfer.setData("text/plain", repoId);
    const cardEl = repoCardRefs.current.get(repoId);
    if (cardEl && typeof e.dataTransfer.setDragImage === "function") {
      const cardRect = cardEl.getBoundingClientRect();
      const offsetX = Math.max(0, Math.min(cardRect.width, e.clientX - cardRect.left));
      const offsetY = Math.max(0, Math.min(cardRect.height, e.clientY - cardRect.top));
      e.dataTransfer.setDragImage(cardEl, offsetX, offsetY);
    }
  };

  const handleRepoListDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!draggingRepoIdRef.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  };

  const handleRepoListDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!draggingRepoIdRef.current) return;
    const related = e.relatedTarget as Node | null;
    if (related && e.currentTarget.contains(related)) return;
    updateDropTarget(null);
  };

  const handleRepoListDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!draggingRepoIdRef.current) return;
    e.preventDefault();
    commitRepoDrop(dropTargetRef.current);
  };

  const handleRepoDragOver = (targetRepoId: string, e: DragEvent<HTMLDivElement>) => {
    const activeId = draggingRepoIdRef.current;
    if (!activeId) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    const nextTarget = resolveRepoCardDragOver(
      activeId,
      store.repos.map((r) => r.id),
      targetRepoId,
      e.clientY,
      e.currentTarget.getBoundingClientRect(),
    );
    updateDropTarget(nextTarget);
  };

  const handleRepoDrop = (targetRepoId: string, e: DragEvent<HTMLDivElement>) => {
    if (!draggingRepoIdRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const position = resolveDropPosition(e.clientY, e.currentTarget.getBoundingClientRect());
    commitRepoDrop({ repoId: targetRepoId, position });
  };

  const handleRepoDragEnd = () => {
    clearDragState();
  };

  const handleRecolorLabel = async (repo: RepoView, label: LabelView, hex: string | null) => {
    if (!hex || hex.toLowerCase() === label.color.toLowerCase()) return;
    try {
      await onUpsertLabel({ repo: repo.id, name: label.name, color: hex });
      onPushToast(`Updated color for ${label.name}`);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) {
        onPushErrorToast(
          `Couldn't update label ${label.name}`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  };

  const handleCreateLabel = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedLabelRepo || addingLabel) return;
    const normalized = normalizeLabel(newLabelName);
    if (!normalized) {
      onPushErrorToast("Enter a valid label name");
      return;
    }
    setAddingLabel(true);
    try {
      const chosenColor = newLabelColor ?? defaultLabelColor(normalized);
      await onUpsertLabel({ repo: selectedLabelRepo.id, name: normalized, color: chosenColor });
      setNewLabelName("");
      setNewLabelColor(null);
      onPushToast(`Added label ${normalized}`);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) {
        onPushErrorToast(
          `Couldn't create label ${normalized}`,
          err instanceof Error ? err.message : String(err),
        );
      }
    } finally {
      setAddingLabel(false);
    }
  };

  const daemonAddress =
    typeof window !== "undefined" && window.location.host
      ? window.location.host
      : "127.0.0.1:7420";

  const previewNewLabelColor =
    newLabelColor ?? (newLabelName.trim() ? defaultLabelColor(normalizeLabel(newLabelName)) : LABEL_SWATCHES[0].hex);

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
          <h1 className="vh-title">Settings</h1>
        </div>
        <div className="vh-right">
          <ShortcutsTrigger open={shortcutsOpen} onToggle={onToggleShortcuts} />
        </div>
      </header>

      <div ref={scrollRef} className="view-scroll" id="settings-scroll">
        <div className="settings-layout">
          <nav className="settings-nav" aria-label="Settings sections">
            {SECTIONS.map((sec) => {
              const isActive = activeSection === sec.id;
              const href = formatRoute(
                route.repo
                  ? { kind: "settings", repo: route.repo, section: sec.id }
                  : { kind: "settings", section: sec.id },
              );
              return (
                <a
                  key={sec.id}
                  href={href}
                  className={isActive ? "active" : undefined}
                  aria-current={isActive ? "true" : undefined}
                  onClick={handleSectionClick(sec.id)}
                >
                  <span>{sec.label}</span>
                  {sec.id === "repos" && failingRepoCount > 0 && (
                    <span
                      className="sync-err-dot settings-nav-dot"
                      aria-label={`${failingRepoCount} ${failingRepoCount === 1 ? "repo" : "repos"} failing`}
                    />
                  )}
                </a>
              );
            })}
          </nav>

          <div className="settings-sections">
            {/* 1. APPEARANCE */}
            <section className="settings-section" id="appearance" aria-labelledby="sec-appearance-h">
              <div className="settings-sec-head">
                <div>
                  <h2 className="settings-sec-title" id="sec-appearance-h">
                    Appearance
                  </h2>
                  <div className="settings-sec-sub">
                    Color packs, repo theme tinting, mode, typography, and density update live across
                    every surface.
                  </div>
                </div>
              </div>

              <div className="setting-row-card">
                <div className="settings-split-row">
                  <div className="settings-row-copy">
                    <div className="section-eyebrow settings-eyebrow-row">
                      {activeRepo?.color && <span className="repo-dot" aria-hidden="true" />}
                      <span>Repo theme</span>
                    </div>
                    <div className="settings-row-sub">
                      {appearance.repoTint === "adaptive"
                        ? "Tint surfaces and accent to the active repository's color via OKLCH."
                        : "Identity bar only — keeps your chosen Color Pack intact."}
                    </div>
                  </div>
                  <SegmentedControl
                    ariaLabel="Repo theme"
                    value={appearance.repoTint}
                    options={REPO_TINT_OPTIONS}
                    onChange={(repoTint) => onUpdateAppearance({ repoTint })}
                  />
                </div>
              </div>

              <div className="settings-field-group">
                <div className="settings-field-head">
                  <div className="section-eyebrow">Color pack</div>
                  {adaptiveActiveOnRepo && (
                    <span className="quiet-badge">Fallback for All repos</span>
                  )}
                </div>
                <div className="pack-grid" role="group" aria-label="Color pack">
                  {PACKS.map((pk) => {
                    const palette = pk[appearance.resolved];
                    const active = appearance.pack === pk.id;
                    return (
                      <button
                        key={pk.id}
                        type="button"
                        className={`pack-card${active ? " active" : ""}`}
                        aria-pressed={active}
                        onClick={() => onUpdateAppearance({ pack: pk.id })}
                      >
                        <div
                          className="pack-preview"
                          style={{ background: palette.bg }}
                          aria-hidden="true"
                        >
                          <div className="pack-prev-side" style={{ background: palette.surface }}>
                            <div
                              className="pack-prev-bar"
                              style={{ background: palette.fg, width: "70%", opacity: 0.45 }}
                            />
                            <div
                              className="pack-prev-bar"
                              style={{ background: palette.accent, width: "85%", opacity: 0.9 }}
                            />
                            <div
                              className="pack-prev-bar"
                              style={{ background: palette.fg, width: "55%", opacity: 0.28 }}
                            />
                          </div>
                          <div className="pack-prev-main">
                            <div
                              className="pack-prev-accent"
                              style={{ background: palette.accent }}
                            />
                            <div
                              className="pack-prev-card"
                              style={{ background: palette.surface }}
                            >
                              <div
                                className="pack-prev-bar"
                                style={{ background: palette.fg, width: "80%", opacity: 0.6 }}
                              />
                              <div
                                className="pack-prev-bar"
                                style={{ background: palette.fg, width: "52%", opacity: 0.3 }}
                              />
                            </div>
                          </div>
                        </div>
                        <div className="pack-meta">
                          <span className="pack-name">{pk.name}</span>
                          {active && (
                            <span className="pack-check">
                              <CheckIcon size={13} />
                            </span>
                          )}
                        </div>
                        <div className="pack-tag">{pk.tagline}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="settings-two-col">
                <div className="setting-row-card">
                  <div className="section-eyebrow">Theme mode</div>
                  <SegmentedControl
                    ariaLabel="Theme mode"
                    fill
                    value={appearance.mode}
                    options={MODE_OPTIONS}
                    onChange={(mode) => onUpdateAppearance({ mode })}
                  />
                </div>

                <div className="setting-row-card">
                  <div className="section-eyebrow">Density</div>
                  <SegmentedControl
                    ariaLabel="Density"
                    fill
                    value={appearance.density}
                    options={DENSITIES.map((d) => ({
                      value: d.id,
                      label: (
                        <span>
                          {d.name}{" "}
                          <span className="mono density-px">{d.row}</span>
                        </span>
                      ),
                    }))}
                    onChange={(density) => onUpdateAppearance({ density })}
                  />
                </div>
              </div>

              <div className="settings-field-group">
                <div className="section-eyebrow">Typography profile</div>
                <div className="font-grid" role="group" aria-label="Typography profile">
                  {FONTS.map((f) => {
                    const active = appearance.font === f.id;
                    const sampleStyle = FONT_PREVIEW_FAMILY[f.id];
                    return (
                      <button
                        key={f.id}
                        type="button"
                        className={`font-card${active ? " active" : ""}`}
                        aria-pressed={active}
                        onClick={() => onUpdateAppearance({ font: f.id })}
                      >
                        <div className="font-card-head">
                          <span className="font-specimen" style={sampleStyle}>
                            Aa
                          </span>
                          {active && (
                            <span className="pack-check">
                              <CheckIcon size={13} />
                            </span>
                          )}
                        </div>
                        <div className="font-card-name" style={sampleStyle}>
                          {f.name}
                        </div>
                        <div className="font-card-tag">{f.tagline}</div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* 2. REPOSITORIES */}
            <section className="settings-section" id="repos" aria-labelledby="sec-repos-h">
              <div className="settings-sec-head">
                <div>
                  <h2 className="settings-sec-title" id="sec-repos-h">
                    Repositories
                  </h2>
                  <div className="settings-sec-sub">
                    Attached local repositories and their Git ledger sync status.
                  </div>
                </div>
                <div className="settings-sec-actions">
                  {store.hasCustomRepoOrder && (
                    <Button variant="ghost" size="sm" onClick={handleResetRepoOrder}>
                      Reset order
                    </Button>
                  )}
                  <Button variant="secondary" size="sm" onClick={onOpenAttachRepo}>
                    <PlusIcon size={12} />
                    <span>Attach repo…</span>
                  </Button>
                </div>
              </div>

              {store.repos.length === 0 ? (
                <div className="setting-row-card settings-empty-card">
                  No repositories attached yet. Attach a local Git working tree or remote URL to get
                  started.
                </div>
              ) : (
                <div
                  className="repo-cards-list"
                  onDragOver={canReorderRepos ? handleRepoListDragOver : undefined}
                  onDragLeave={canReorderRepos ? handleRepoListDragLeave : undefined}
                  onDrop={canReorderRepos ? handleRepoListDrop : undefined}
                >
                  {store.repos.map((r, idx) => {
                  const syncState = getRepoSyncState(r);
                  const syncing = Boolean(store.syncingRepoIds[r.id]);
                  const remoteDraft = remoteDrafts[r.id] ?? r.ledger_remote ?? "";
                  const remoteDirty = remoteDraft.trim() !== (r.ledger_remote ?? "");
                  const isDragging = draggingRepoId === r.id;
                  const dropPos = dropTarget?.repoId === r.id ? dropTarget.position : null;
                  const displayName = getRepoLabel(r);
                  const isShortened = displayName !== r.name;

                  return (
                    <div
                      key={r.id}
                      ref={(el) => {
                        if (el) repoCardRefs.current.set(r.id, el);
                        else repoCardRefs.current.delete(r.id);
                      }}
                      className={`setting-row-card repo-setting-card${isDragging ? " is-dragging" : ""}${dropPos === "before" ? " is-drop-before" : ""}${dropPos === "after" ? " is-drop-after" : ""}`}
                      data-repo-card={r.id}
                      onDragOver={canReorderRepos ? (e) => handleRepoDragOver(r.id, e) : undefined}
                      onDrop={canReorderRepos ? (e) => handleRepoDrop(r.id, e) : undefined}
                    >
                      <div className="repo-card-head">
                        <div className="repo-card-id">
                          {canReorderRepos && (
                            <span
                              className="repo-drag-handle"
                              draggable
                              aria-hidden="true"
                              title="Drag to reorder"
                              data-repo-drag-handle={r.id}
                              onDragStart={(e) => handleRepoDragStart(r.id, e)}
                              onDragEnd={handleRepoDragEnd}
                            >
                              <GripIcon size={14} />
                            </span>
                          )}
                          <RepoBadge repo={r} showName={false} />
                          <div className="repo-card-text">
                            <strong
                              className="repo-card-name"
                              title={isShortened ? r.name : undefined}
                            >
                              {displayName}
                            </strong>
                            {isShortened ? (
                              <div className="repo-card-meta">
                                <span className="mono repo-card-full-name truncate" title={r.name}>
                                  {r.name}
                                </span>
                                {r.local_path && (
                                  <span
                                    className="mono repo-card-path truncate"
                                    title={r.local_path}
                                  >
                                    {r.local_path}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="mono repo-card-path truncate" title={r.local_path}>
                                {r.local_path}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="repo-card-sync">
                          {syncState === "failing" ? (
                            <span className="repo-sync-status is-failing">Sync failing</span>
                          ) : syncState === "synced" ? (
                            <span className="repo-sync-status is-synced">
                              <span className="sync-ok-dot" aria-hidden="true" />
                              <span>
                                Synced <RelativeTime ts={r.sync.last_synced_at} />
                                {r.sync.head_oid ? (
                                  <>
                                    {" · "}
                                    <span className="mono">{shortOid(r.sync.head_oid)}</span>
                                  </>
                                ) : null}
                              </span>
                            </span>
                          ) : (
                            <span className="repo-sync-status is-never">Never synced</span>
                          )}
                          <Button
                            variant="secondary"
                            size="sm"
                            loading={syncing}
                            onClick={() => onRetrySync(r.id)}
                          >
                            Sync now
                          </Button>
                          {canReorderRepos && (
                            <div
                              className="repo-reorder-btns"
                              role="group"
                              aria-label={`Reorder ${displayName}`}
                            >
                              <Tooltip label="Move up" placement="top">
                                <button
                                  ref={(el) => {
                                    if (el) moveBtnRefs.current.set(`${r.id}:up`, el);
                                    else moveBtnRefs.current.delete(`${r.id}:up`);
                                  }}
                                  type="button"
                                  className="icon-btn repo-move-btn"
                                  aria-label={`Move ${displayName} up`}
                                  disabled={idx === 0}
                                  onClick={() => handleMoveRepoClick(r.id, -1)}
                                >
                                  <ChevronIcon dir="up" size={12} />
                                </button>
                              </Tooltip>
                              <Tooltip label="Move down" placement="top">
                                <button
                                  ref={(el) => {
                                    if (el) moveBtnRefs.current.set(`${r.id}:down`, el);
                                    else moveBtnRefs.current.delete(`${r.id}:down`);
                                  }}
                                  type="button"
                                  className="icon-btn repo-move-btn"
                                  aria-label={`Move ${displayName} down`}
                                  disabled={idx === store.repos.length - 1}
                                  onClick={() => handleMoveRepoClick(r.id, 1)}
                                >
                                  <ChevronIcon dir="down" size={12} />
                                </button>
                              </Tooltip>
                            </div>
                          )}
                        </div>
                      </div>

                      {r.sync.last_error && (
                        <div className="error-box" role="alert">
                          <div className="error-box-head">
                            <strong>
                              Sync failing
                              {r.sync.last_synced_at ? (
                                <>
                                  {" · last synced "}
                                  <RelativeTime ts={r.sync.last_synced_at} />
                                </>
                              ) : (
                                ""
                              )}
                              {r.sync.head_oid ? ` · HEAD ${shortOid(r.sync.head_oid)}` : ""}
                            </strong>
                            <div className="error-box-actions">
                              <Button
                                variant="danger"
                                size="sm"
                                loading={syncing}
                                onClick={() => onRetrySync(r.id)}
                              >
                                Retry
                              </Button>
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => void handleCopyError(r.id, r.sync.last_error!)}
                              >
                                {copiedRepoId === r.id ? "Copied" : "Copy error"}
                              </Button>
                            </div>
                          </div>
                          <div className="error-code">{r.sync.last_error}</div>
                        </div>
                      )}

                      <div className="repo-color-row">
                        <span className="repo-field-label">Repo color</span>
                        <SwatchPicker
                          value={r.color}
                          swatches={REPO_SWATCHES}
                          allowClear
                          showLabel
                          resetKey={overlayResetKey}
                          disabled={savingColorId === r.id}
                          ariaLabel={`Repo color for ${displayName}`}
                          onChange={(hex) => void handleSetRepoColor(r, hex)}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={!r.color || savingColorId === r.id}
                          onClick={() => void handleSetRepoColor(r, null)}
                        >
                          None
                        </Button>
                      </div>

                      <form
                        className="repo-remote-form"
                        onSubmit={(e) => void handleSaveLedgerRemote(r, e)}
                      >
                        <label
                          className="repo-field-label"
                          htmlFor={`ledger-remote-${r.id}`}
                        >
                          Ledger remote
                        </label>
                        <input
                          id={`ledger-remote-${r.id}`}
                          type="text"
                          className="setting-inline-input mono"
                          placeholder="Leave blank to sync with origin"
                          value={remoteDraft}
                          onChange={(e) => {
                            const val = e.target.value;
                            setRemoteDrafts((cur) => {
                              if (val.trim() === (r.ledger_remote ?? "")) {
                                const next = { ...cur };
                                delete next[r.id];
                                return next;
                              }
                              return { ...cur, [r.id]: val };
                            });
                          }}
                        />
                        <Button
                          variant="secondary"
                          size="sm"
                          type="submit"
                          loading={savingRemoteId === r.id}
                          disabled={!remoteDirty}
                        >
                          Save
                        </Button>
                      </form>
                    </div>
                  );
                })}
                </div>
              )}
            </section>

            {/* 3. LABELS */}
            <section className="settings-section" id="labels" aria-labelledby="sec-labels-h">
              <div className="settings-sec-head">
                <div>
                  <h2 className="settings-sec-title" id="sec-labels-h">
                    Labels
                  </h2>
                  <div className="settings-sec-sub">
                    Repo-scoped labels synced with the repository ledger.
                  </div>
                </div>
                {selectedLabelRepo && store.repos.length > 1 && (
                  <button
                    type="button"
                    className="prop-pill"
                    aria-haspopup="listbox"
                    aria-label={`Manage labels for repository: ${selectedLabelRepoDisplayName}`}
                    title={
                      selectedLabelRepoDisplayName !== selectedLabelRepo.name
                        ? selectedLabelRepo.name
                        : undefined
                    }
                    onClick={(e) => setLabelRepoPickerAnchor(e.currentTarget)}
                  >
                    <RepoMonogram
                      prefix={selectedLabelRepo.prefix}
                      color={selectedLabelRepo.color}
                      small
                    />
                    <span className="truncate">{selectedLabelRepoDisplayName}</span>
                    <ChevronIcon dir="down" size={10} />
                  </button>
                )}
              </div>

              <div className="setting-row-card settings-labels-card">
                {selectedLabelRepo ? (
                  <>
                    {labelsForSelectedRepo.length === 0 ? (
                      <div className="settings-labels-empty">
                        No labels defined for{" "}
                        <span
                          className="mono"
                          title={
                            selectedLabelRepoDisplayName !== selectedLabelRepo.name
                              ? selectedLabelRepo.name
                              : undefined
                          }
                        >
                          {selectedLabelRepoDisplayName}
                        </span>{" "}
                        yet.
                      </div>
                    ) : (
                      labelsForSelectedRepo.map((label) => (
                        <div key={label.name} className="label-row" data-label-row={label.name}>
                          <SwatchPicker
                            value={label.color}
                            swatches={LABEL_SWATCHES}
                            allowClear={false}
                            resetKey={overlayResetKey}
                            ariaLabel={`Change color of ${label.name}`}
                            onChange={(hex) => void handleRecolorLabel(selectedLabelRepo, label, hex)}
                          />
                          <span className="label-row-name">{label.name}</span>
                          <span className="mono label-row-count">
                            {pluralTasks(label.task_count)}
                          </span>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="label-delete-btn"
                            onClick={() => setDeleteTarget({ repo: selectedLabelRepo, label })}
                          >
                            Delete
                          </Button>
                        </div>
                      ))
                    )}

                    <form className="label-add-form" onSubmit={(e) => void handleCreateLabel(e)}>
                      <SwatchPicker
                        value={previewNewLabelColor}
                        swatches={LABEL_SWATCHES}
                        allowClear={false}
                        resetKey={overlayResetKey}
                        ariaLabel="New label color"
                        onChange={setNewLabelColor}
                      />
                      <label htmlFor={newLabelId} className="sr-only">
                        New label name
                      </label>
                      <input
                        id={newLabelId}
                        type="text"
                        className="setting-inline-input"
                        placeholder={`New label in ${selectedLabelRepoDisplayName}…`}
                        value={newLabelName}
                        onChange={(e) => setNewLabelName(e.target.value)}
                      />
                      <Button
                        variant="primary"
                        size="sm"
                        type="submit"
                        loading={addingLabel}
                        disabled={!newLabelName.trim()}
                      >
                        Add label
                      </Button>
                    </form>
                  </>
                ) : (
                  <div className="settings-labels-empty">
                    Attach a repository to manage its labels.
                  </div>
                )}
              </div>
            </section>

            {/* 4. ACCESS */}
            <section className="settings-section" id="access" aria-labelledby="sec-access-h">
              <div className="settings-sec-head">
                <div>
                  <h2 className="settings-sec-title" id="sec-access-h">
                    Access
                  </h2>
                  <div className="settings-sec-sub">
                    Bearer token authentication for remote Web App access.
                  </div>
                </div>
              </div>

              <div className="setting-row-card" data-settings-access>
                <div className="settings-split-row">
                  <div className="settings-row-copy">
                    <div className="access-status-title">
                      {store.hasAuthToken
                        ? "Bearer token stored in this browser"
                        : "No bearer token stored in this browser"}
                    </div>
                    <div className="settings-row-sub">
                      Daemon address: <span className="mono">{daemonAddress}</span>
                    </div>
                  </div>
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={!store.hasAuthToken}
                    onClick={onSignOut}
                  >
                    Sign out
                  </Button>
                </div>

                <div className="settings-row-sub">
                  When authentication is enabled on the daemon, the bearer token is configured via{" "}
                  <code className="mono">--token</code>,{" "}
                  <code className="mono">TUHDOO_AUTH_TOKEN</code>, or{" "}
                  <code className="mono">auth_token</code> in{" "}
                  <code className="mono">config.toml</code>.
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>

      <Picker
        open={Boolean(labelRepoPickerAnchor)}
        anchor={labelRepoPickerAnchor}
        title="Repository"
        placeholder="Choose repository…"
        options={repoPickerOptions}
        selectedValues={selectedLabelRepo ? [selectedLabelRepo.id] : []}
        enableNumberShortcuts
        onSelect={(val) => setLabelRepoId(val)}
        onClose={() => setLabelRepoPickerAnchor(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={deleteTarget ? `Delete label “${deleteTarget.label.name}”?` : ""}
        body={
          deleteTarget
            ? `${pluralTasks(deleteTarget.label.task_count)} in ${getRepoLabel(deleteTarget.repo)} will lose this label. This cannot be undone.`
            : ""
        }
        confirmLabel="Delete label"
        danger
        onConfirm={async () => {
          if (!deleteTarget) return;
          const target = deleteTarget;
          setDeleteTarget(null);
          try {
            await onDeleteLabel(target.repo.id, target.label.name);
          } catch (err) {
            if (!(err instanceof ApiError && err.status === 401)) {
              onPushErrorToast(
                `Couldn't delete label ${target.label.name}`,
                err instanceof Error ? err.message : String(err),
              );
            }
          }
        }}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
