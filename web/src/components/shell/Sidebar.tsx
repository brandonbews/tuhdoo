import { useEffect, useRef, type MouseEvent } from "react";
import { PACKS, type AppearanceState } from "../../lib/appearance";
import { formatRepoDisplayName } from "../../lib/repoName";
import { formatRoute, type AppRoute, type NavigableRoute } from "../../lib/router";
import type { EpicView, RepoView, TaskView } from "../../types";
import { useDialogFocus } from "../overlays/Picker";
import {
  BrandMark,
  ChevronIcon,
  CloseIcon,
  NavActiveIcon,
  NavDoneIcon,
  NavEpicsIcon,
  NavHoldIcon,
  NavInboxIcon,
  NavNowIcon,
  QuestionIcon,
  SettingsIcon,
  SidebarIcon,
} from "../primitives/Icons";
import { ProgressRing } from "../primitives/ProgressRing";
import { Tooltip } from "../primitives/Tooltip";
import { RepoSwitcher } from "./RepoSwitcher";
import { SyncIndicator } from "./SyncIndicator";

interface SidebarProps {
  route: AppRoute;
  repos: RepoView[];
  epics: EpicView[];
  tasks: TaskView[];
  scope: string;
  repoSwitcherOpen: boolean;
  onRepoSwitcherOpenChange: (open: boolean) => void;
  offline: boolean;
  collapsed: boolean;
  isTablet: boolean;
  drawerOpen: boolean;
  drawerTrigger: HTMLElement | null;
  subOverlayOpen?: boolean;
  onCloseDrawer: () => void;
  appearance: AppearanceState;
  onNavigate: (route: NavigableRoute) => void;
  onSelectScope: (scope: string) => void;
  onOpenSync: (anchor: HTMLElement) => void;
  onOpenAppearance: (anchor: HTMLElement) => void;
  onOpenShortcuts: () => void;
  shortcutsOpen: boolean;
  onOpenAttachRepo: () => void;
  onRetryConnect: () => void;
  onToggleCollapse: () => void;
}

function isPlainClick(e: MouseEvent<HTMLAnchorElement>): boolean {
  return !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0;
}

export function Sidebar({
  route,
  repos,
  epics,
  tasks,
  scope,
  repoSwitcherOpen,
  onRepoSwitcherOpenChange,
  offline,
  collapsed,
  isTablet,
  drawerOpen,
  drawerTrigger,
  subOverlayOpen = false,
  onCloseDrawer,
  appearance,
  onNavigate,
  onSelectScope,
  onOpenSync,
  onOpenAppearance,
  onOpenShortcuts,
  shortcutsOpen,
  onOpenAttachRepo,
  onRetryConnect,
  onToggleCollapse,
}: SidebarProps) {
  const asideRef = useRef<HTMLElement>(null);
  const isTabletDrawerActive = isTablet && drawerOpen;

  useDialogFocus({
    open: isTabletDrawerActive,
    trapActive: isTabletDrawerActive && !subOverlayOpen,
    containerRef: asideRef,
    skipAutoFocus: true,
    restoreFocusTo: drawerTrigger,
  });

  useEffect(() => {
    if (!isTabletDrawerActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        // Let popovers opened from inside the drawer (RepoSwitcher, Sync, Appearance) close first.
        if (document.querySelector(".popover-layer, .sheet-backdrop, .overlay-backdrop")) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onCloseDrawer();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [isTabletDrawerActive, onCloseDrawer]);
  const liveCount = tasks.filter((t) => t.active_agent && t.status !== "blocked").length;
  const blockedCount = tasks.filter((t) => t.status === "blocked").length;
  const inboxCount = tasks.filter((t) => t.status === "inbox").length;
  const activeCount = tasks.filter(
    (t) => t.status === "ready" || t.status === "in_progress" || t.status === "blocked",
  ).length;
  const holdCount = tasks.filter((t) => t.status === "on_hold").length;

  const currentRepo = scope === "all" ? null : repos.find((r) => r.id === scope) ?? null;
  const scopedEpics = scope === "all" ? epics : epics.filter((e) => e.repo_id === scope);
  const activeEpics = scopedEpics.filter((e) => e.status === "active");

  const packSpec = PACKS.find((p) => p.id === appearance.pack) ?? PACKS[0];
  const currentRepoDisplayName = currentRepo ? formatRepoDisplayName(currentRepo, repos) : null;
  const isAdaptiveRepoLabel = appearance.repoTint === "adaptive" && Boolean(currentRepo?.color);
  const appearanceLabel = isAdaptiveRepoLabel
    ? (currentRepoDisplayName ?? currentRepo!.name)
    : packSpec.name;
  const appearanceTitle =
    isAdaptiveRepoLabel && currentRepo && currentRepoDisplayName !== currentRepo.name
      ? currentRepo.name
      : undefined;

  const explicitRepo =
    "repo" in route &&
    route.kind !== "task" &&
    !(route.kind === "epic" && "displayId" in route)
      ? route.repo
      : undefined;
  const withRepo = <T extends Exclude<NavigableRoute, { kind: "task" }>>(target: T): T =>
    explicitRepo && !target.repo ? { ...target, repo: explicitRepo } : target;

  const handleLink = (target: NavigableRoute) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (isPlainClick(e)) {
      e.preventDefault();
      if (isTablet) onCloseDrawer();
      onNavigate(target);
    }
  };

  const navItems: Array<{
    key: string;
    target: Exclude<NavigableRoute, { kind: "task" }>;
    label: string;
    active: boolean;
    icon: React.ReactNode;
    badges?: React.ReactNode;
  }> = [
    {
      key: "now",
      target: withRepo({ kind: "now" }),
      label: "Now",
      active: route.kind === "now",
      icon: <NavNowIcon />,
      badges:
        liveCount > 0 ? (
          <span
            className="nav-pill-live"
            aria-label={`${liveCount} ${liveCount === 1 ? "agent" : "agents"} working`}
          >
            <span className="live-dot" aria-hidden="true" />
            {liveCount}
          </span>
        ) : null,
    },
    {
      key: "inbox",
      target: withRepo({ kind: "inbox" }),
      label: "Inbox",
      active: route.kind === "inbox",
      icon: <NavInboxIcon />,
      badges: inboxCount > 0 ? <span>{inboxCount}</span> : null,
    },
    {
      key: "active",
      target: withRepo({ kind: "active" }),
      label: "Active",
      active: route.kind === "active",
      icon: <NavActiveIcon />,
      badges: (
        <>
          {blockedCount > 0 && (
            <span className="nav-blocked-dot" aria-label={`${blockedCount} blocked`}>
              {blockedCount}
            </span>
          )}
          <span>{activeCount}</span>
        </>
      ),
    },
    {
      key: "epics",
      target: withRepo({ kind: "epics" }),
      label: "Epics",
      active: route.kind === "epics" || route.kind === "epic",
      icon: <NavEpicsIcon />,
    },
    {
      key: "hold",
      target: withRepo({ kind: "hold" }),
      label: "On hold",
      active: route.kind === "hold",
      icon: <NavHoldIcon />,
      badges: holdCount > 0 ? <span>{holdCount}</span> : null,
    },
    {
      key: "done",
      target: withRepo({ kind: "done" }),
      label: "Done",
      active: route.kind === "done",
      icon: <NavDoneIcon />,
    },
  ];

  const nowTarget = withRepo({ kind: "now" });
  const epicsTarget = withRepo({ kind: "epics" });
  const settingsTarget = withRepo({ kind: "settings" });

  const isInert = isTablet ? !drawerOpen : collapsed;

  return (
    <aside
      ref={asideRef}
      className="sidebar"
      role={isTabletDrawerActive ? "dialog" : undefined}
      aria-modal={isTabletDrawerActive ? true : undefined}
      aria-label="Workspace navigation"
      tabIndex={isTabletDrawerActive ? -1 : undefined}
      inert={isInert || undefined}
    >
      <div className="brand-bar">
        <a
          href={formatRoute(nowTarget)}
          className="brand-link"
          onClick={handleLink(nowTarget)}
        >
          <BrandMark size={20} />
          <span>tuhdoo</span>
        </a>
        {isTablet && (
          <button
            type="button"
            className="icon-btn"
            aria-label="Close navigation"
            onClick={onCloseDrawer}
          >
            <CloseIcon size={14} />
          </button>
        )}
      </div>

      <RepoSwitcher
        repos={repos}
        scope={scope}
        open={repoSwitcherOpen}
        onOpenChange={onRepoSwitcherOpenChange}
        onSelectScope={onSelectScope}
        onOpenAttachRepo={onOpenAttachRepo}
      />

      <div className="sidebar-scroll">
        <nav className="nav-list" aria-label="Views">
          {navItems.map((item) => (
            <a
              key={item.key}
              className={`nav-item${item.active ? " active" : ""}`}
              href={formatRoute(item.target)}
              aria-current={item.active ? "page" : undefined}
              onClick={handleLink(item.target)}
            >
              <span className="nav-icon">{item.icon}</span>
              <span className="nav-label truncate">{item.label}</span>
              {item.badges !== undefined && item.badges !== null && (
                <span className="nav-badges">{item.badges}</span>
              )}
            </a>
          ))}
        </nav>

        <div>
          <div className="sidebar-section-head">
            <span>Epics</span>
            <Tooltip label="All epics" shortcut="G E" placement="top">
              <a
                className="icon-btn sidebar-section-more"
                href={formatRoute(epicsTarget)}
                aria-label="All epics"
                onClick={handleLink(epicsTarget)}
              >
                <ChevronIcon dir="right" size={11} />
              </a>
            </Tooltip>
          </div>
          <div className="nav-list">
            {activeEpics.length > 0 ? (
              activeEpics.map((ep) => {
                const target: NavigableRoute = {
                  kind: "epic",
                  repo: ep.repo_id,
                  displayId: ep.display_id,
                };
                const isActive =
                  route.kind === "epic" &&
                  ("displayId" in route
                    ? route.repo === ep.repo_id &&
                      route.displayId.toLowerCase() === ep.display_id.toLowerCase()
                    : route.id === ep.id);
                return (
                  <a
                    key={ep.id}
                    className={`epic-nav-item${isActive ? " active" : ""}`}
                    href={formatRoute(target)}
                    title={`${ep.display_id} · ${ep.title}`}
                    aria-current={isActive ? "page" : undefined}
                    onClick={handleLink(target)}
                  >
                    <ProgressRing
                      done={ep.done_count}
                      total={ep.total_count}
                      color={ep.color}
                      size={14}
                    />
                    <span className="truncate">{ep.title}</span>
                    <span className="epic-nav-count">
                      {ep.done_count}/{ep.total_count}
                    </span>
                  </a>
                );
              })
            ) : (
              <div className="sidebar-empty-hint">No active epics</div>
            )}
          </div>
        </div>
      </div>

      <div className="sidebar-footer">
        <SyncIndicator
          repos={repos}
          scope={scope}
          offline={offline}
          onOpenSync={onOpenSync}
          onRetryConnect={onRetryConnect}
          onOpenAttachRepo={onOpenAttachRepo}
        />

        <div className="utility-bar">
          <button
            type="button"
            className="appearance-trigger"
            aria-haspopup="dialog"
            aria-label="Appearance"
            title={appearanceTitle}
            onClick={(e) => onOpenAppearance(e.currentTarget)}
          >
            <span className="swatch-dot" aria-hidden="true" />
            <span className="appearance-trigger-label truncate">{appearanceLabel}</span>
            <span className="appearance-trigger-mode">
              {appearance.resolved === "dark" ? "Dark" : "Light"}
            </span>
          </button>

          <Tooltip label="Keyboard shortcuts" shortcut="?" placement="top">
            <button
              type="button"
              className={`icon-btn${shortcutsOpen ? " active" : ""}`}
              aria-label="Keyboard shortcuts"
              aria-haspopup="dialog"
              aria-expanded={shortcutsOpen}
              onClick={onOpenShortcuts}
            >
              <QuestionIcon size={14} />
            </button>
          </Tooltip>

          <Tooltip label="Settings" shortcut="G S" placement="top">
            <a
              className={`icon-btn${route.kind === "settings" ? " active" : ""}`}
              href={formatRoute(settingsTarget)}
              aria-label="Settings"
              onClick={handleLink(settingsTarget)}
            >
              <SettingsIcon size={14} />
            </a>
          </Tooltip>

          <Tooltip label="Collapse sidebar" shortcut="[" placement="top">
            <button
              type="button"
              className="icon-btn"
              aria-label="Collapse sidebar"
              onClick={onToggleCollapse}
            >
              <SidebarIcon size={14} />
            </button>
          </Tooltip>
        </div>
      </div>
    </aside>
  );
}
