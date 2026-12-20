import { useCallback, useEffect, useState, type MouseEvent } from "react";
import type { AppearanceState, PersistedAppearance } from "../../lib/appearance";
import { formatRoute, type AppRoute, type NavigableRoute } from "../../lib/router";
import type { StoreSnapshot } from "../../lib/store";
import { loadUiPrefs, saveUiPrefs } from "../../lib/uiPrefs";
import { AppearancePopover } from "../overlays/AppearancePopover";
import { AuthModal } from "../overlays/AuthModal";
import { SyncPopover } from "../overlays/SyncPopover";
import { Sidebar } from "./Sidebar";
import { SearchIcon, SidebarIcon } from "./icons";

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
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable || target.closest('[contenteditable="true"]') !== null;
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
}: AppShellProps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(
    () => loadUiPrefs().sidebarCollapsed,
  );
  const [syncAnchor, setSyncAnchor] = useState<HTMLElement | null>(null);
  const [appearanceAnchor, setAppearanceAnchor] = useState<HTMLElement | null>(null);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      saveUiPrefs({ sidebarCollapsed: next });
      return next;
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (store.authRequired || syncAnchor || appearanceAnchor) return;
      if (document.querySelector('[role="dialog"], [role="listbox"]')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;
      if (e.key === "[") {
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [store.authRequired, syncAnchor, appearanceAnchor, toggleSidebar]);

  const closeSync = useCallback(() => {
    const anchor = syncAnchor;
    setSyncAnchor(null);
    anchor?.focus();
  }, [syncAnchor]);

  const closeAppearance = useCallback(() => {
    const anchor = appearanceAnchor;
    setAppearanceAnchor(null);
    anchor?.focus();
  }, [appearanceAnchor]);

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
                <button
                  type="button"
                  className="icon-btn sidebar-open-btn"
                  aria-label="Expand sidebar"
                  title="Expand sidebar ([)"
                  onClick={toggleSidebar}
                >
                  <SidebarIcon size={14} />
                </button>
                <h1 className="vh-title">{heading}</h1>
                {route.kind !== "not_found" && store.repos.length > 0 && (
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
                {route.kind === "now" && store.loaded && (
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
              <div className="vh-right" />
            </header>

            <div className="view-scroll">
              {route.kind === "not_found" ? (
                <div className="empty-state">
                  <div className="empty-icon-ring">
                    <SearchIcon size={20} />
                  </div>
                  <h2 className="display empty-title">Page not found</h2>
                  <p className="empty-text">
                    No view matches <span className="mono">{route.path}</span>.
                  </p>
                  <a
                    className="btn btn-primary"
                    href={nowHref}
                    onClick={handleLinkClick({ kind: "now" })}
                  >
                    Back to Now
                  </a>
                </div>
              ) : (
                <div className="placeholder-wrap">
                  <section className="panel-card" aria-label={`${heading} workspace summary`}>
                    <div className="section-eyebrow">{heading}</div>
                    <h2 className="placeholder-heading">
                      {store.loaded
                        ? currentRepo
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
                            ? `${store.activeTask.display_id}: ${store.activeTask.title}`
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

      <AuthModal
        open={store.authRequired}
        reason={store.authReason}
        onSubmit={onSignIn}
      />
    </>
  );
}
