import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent } from "react";
import { renderMarkdown } from "../../lib/markdown";
import { formatRepoDisplayName } from "../../lib/repoName";
import {
  formatRoute,
  type EpicsRoute,
  type EpicsStatusFilter,
  type NavigableRoute,
} from "../../lib/router";
import type { StoreSnapshot } from "../../lib/store";
import { getEpicActiveAgents } from "../../lib/tasks";
import { formatRelativeTime } from "../../lib/time";
import { EPIC_STATUS_LABELS, type EpicView } from "../../types";
import { Avatar } from "../primitives/Avatar";
import { Button } from "../primitives/Button";
import { EmptyState } from "../primitives/EmptyState";
import {
  CloseIcon,
  EpicIcon,
  PlusIcon,
  PriorityIcon,
  SearchIcon,
  SidebarIcon,
} from "../primitives/Icons";
import { ProgressRing } from "../primitives/ProgressRing";
import { RepoBadge } from "../primitives/RepoBadge";
import { SegmentedControl } from "../primitives/SegmentedControl";
import { EpicsGridSkeleton } from "../primitives/Skeleton";
import { Tooltip } from "../primitives/Tooltip";
import { ShortcutsTrigger } from "../shell/ShortcutsTrigger";

export interface EpicsViewProps {
  route: EpicsRoute;
  store: StoreSnapshot;
  shortcutsOpen: boolean;
  onToggleShortcuts: () => void;
  onUpdateRoute: (next: EpicsRoute, options?: { replace?: boolean }) => void;
  onNavigate: (route: NavigableRoute) => void;
  onToggleSidebar: (anchor?: HTMLElement | null) => void;
  onOpenNewEpic: () => void;
}

const STATUS_OPTIONS: ReadonlyArray<{ value: EpicsStatusFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "planned", label: "Planned" },
  { value: "paused", label: "Paused" },
  { value: "completed", label: "Completed" },
];

function epicExcerptSource(description: string): string {
  const blocks = description
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (blocks.length === 0) return "";
  const firstHeading = blocks[0].match(/^#{1,6}\s+(.+)$/);
  if (firstHeading && blocks.length > 1) {
    const secondLine = blocks[1].replace(/^#{1,6}\s+/, "").replace(/\n+/g, " ").trim();
    return `${firstHeading[1].trim()} — ${secondLine}`;
  }
  return blocks[0].replace(/^#{1,6}\s+/, "").replace(/\n+/g, " ");
}

export function EpicsView({
  route,
  store,
  shortcutsOpen,
  onToggleShortcuts,
  onUpdateRoute,
  onNavigate,
  onToggleSidebar,
  onOpenNewEpic,
}: EpicsViewProps) {
  const statusFilter: EpicsStatusFilter = route.status ?? "all";
  const [queryInput, setQueryInput] = useState(route.q ?? "");
  const routeRef = useRef<EpicsRoute>(route);
  routeRef.current = route;
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const filterInputId = useId();

  useEffect(() => {
    setQueryInput(route.q ?? "");
  }, [route.q]);

  useEffect(() => {
    return () => {
      if (debounceRef.current !== null) {
        clearTimeout(debounceRef.current);
      }
    };
  }, []);

  const handleQueryChange = useCallback(
    (nextVal: string) => {
      setQueryInput(nextVal);
      if (debounceRef.current !== null) {
        clearTimeout(debounceRef.current);
      }
      debounceRef.current = setTimeout(() => {
        debounceRef.current = null;
        const trimmed = nextVal.trim();
        const nextRoute: EpicsRoute = { ...routeRef.current };
        if (trimmed) nextRoute.q = trimmed;
        else delete nextRoute.q;
        onUpdateRoute(nextRoute, { replace: true });
      }, 150);
    },
    [onUpdateRoute],
  );

  const handleStatusChange = useCallback(
    (nextStatus: EpicsStatusFilter) => {
      const nextRoute: EpicsRoute = { ...routeRef.current };
      if (nextStatus === "all") delete nextRoute.status;
      else nextRoute.status = nextStatus;
      onUpdateRoute(nextRoute);
    },
    [onUpdateRoute],
  );

  const handleClearFilters = useCallback(() => {
    if (debounceRef.current !== null) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    setQueryInput("");
    const nextRoute: EpicsRoute = { kind: "epics" };
    if (routeRef.current.repo) nextRoute.repo = routeRef.current.repo;
    onUpdateRoute(nextRoute);
  }, [onUpdateRoute]);

  const scopedEpics = useMemo(
    () =>
      store.scope === "all"
        ? store.epics
        : store.epics.filter((e) => e.repo_id === store.scope),
    [store.epics, store.scope],
  );

  const activeQuery = (route.q ?? "").trim().toLowerCase();
  const filteredEpics = useMemo(() => {
    return scopedEpics.filter((ep) => {
      if (statusFilter !== "all" && ep.status !== statusFilter) return false;
      if (activeQuery) {
        const hay = `${ep.display_id} ${ep.title} ${ep.description}`.toLowerCase();
        if (!hay.includes(activeQuery)) return false;
      }
      return true;
    });
  }, [scopedEpics, statusFilter, activeQuery]);

  const currentRepo =
    store.scope === "all" ? null : store.repos.find((r) => r.id === store.scope) ?? null;
  const currentRepoDisplayName = currentRepo
    ? formatRepoDisplayName(currentRepo, store.repos)
    : null;
  const hasFilters = statusFilter !== "all" || activeQuery.length > 0;

  const handleOpenEpic = (ep: EpicView) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
      e.preventDefault();
      onNavigate({ kind: "epic", repo: ep.repo_id, displayId: ep.display_id });
    }
  };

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

          <h1 className="vh-title">Epics</h1>
          <span className="vh-count">{filteredEpics.length}</span>

          {store.repos.length > 0 &&
            (currentRepo ? (
              <span className="vh-repo">
                <span className="vh-sep" aria-hidden="true">
                  ·
                </span>
                {currentRepo.color && <span className="repo-dot" aria-hidden="true" />}
                <span
                  className="truncate"
                  title={
                    currentRepoDisplayName !== currentRepo.name ? currentRepo.name : undefined
                  }
                >
                  {currentRepoDisplayName}
                </span>
              </span>
            ) : (
              <span className="vh-sub">· All repos</span>
            ))}

          <div
            className={`search-inline${queryInput.trim() ? " has-value" : ""}`}
            onClick={() => filterInputRef.current?.focus()}
          >
            <label htmlFor={filterInputId} className="sr-only">
              Filter epics
            </label>
            <SearchIcon size={12} />
            <input
              ref={filterInputRef}
              id={filterInputId}
              type="text"
              data-inline-filter
              autoComplete="off"
              placeholder="Filter… (/)"
              value={queryInput}
              onChange={(e) => handleQueryChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  e.currentTarget.blur();
                }
              }}
            />
            {queryInput && (
              <button
                type="button"
                className="clear-x"
                aria-label="Clear filter"
                onClick={(e) => {
                  e.stopPropagation();
                  handleQueryChange("");
                  filterInputRef.current?.focus();
                }}
              >
                <CloseIcon size={9} />
              </button>
            )}
          </div>
        </div>

        <div className="vh-right epics-vh-right">
          <div className="epics-status-scroll">
            <SegmentedControl
              ariaLabel="Epic status"
              value={statusFilter}
              options={STATUS_OPTIONS}
              onChange={handleStatusChange}
            />
          </div>

          {store.repos.length > 0 && (
            <Button variant="primary" size="sm" onClick={onOpenNewEpic}>
              <PlusIcon size={12} />
              <span className="btn-label-keep">New epic</span>
            </Button>
          )}
          <ShortcutsTrigger open={shortcutsOpen} onToggle={onToggleShortcuts} />
        </div>
      </header>

      <div className="view-scroll">
        {!store.loaded && store.epics.length === 0 ? (
          <EpicsGridSkeleton />
        ) : filteredEpics.length === 0 ? (
          <EmptyState
            icon={<EpicIcon status="planned" size={22} />}
            title={hasFilters ? "No matching epics" : "No epics yet"}
            description={
              hasFilters
                ? "Nothing here matches the status and filter you chose."
                : "Group related tasks under an epic with a shared specification and progress ring."
            }
            action={
              <div className="empty-actions-row">
                {hasFilters && (
                  <Button variant="secondary" onClick={handleClearFilters}>
                    Reset filters
                  </Button>
                )}
                {store.repos.length > 0 && (
                  <Button variant="primary" onClick={onOpenNewEpic}>
                    New epic
                  </Button>
                )}
              </div>
            }
          />
        ) : (
          <div className="epics-grid">
            {filteredEpics.map((ep) => {
              const pct = ep.total_count > 0 ? Math.round((ep.done_count / ep.total_count) * 100) : 0;
              const repo = store.repos.find((r) => r.id === ep.repo_id) ?? null;
              const claimedTasks = getEpicActiveAgents(ep.id, store.tasks);
              const href = formatRoute({
                kind: "epic",
                repo: ep.repo_id,
                displayId: ep.display_id,
              });
              return (
                <a
                  key={ep.id}
                  className="epic-card"
                  href={href}
                  aria-label={`${ep.display_id} ${ep.title}, ${EPIC_STATUS_LABELS[ep.status]}, ${ep.done_count} of ${ep.total_count} done`}
                  onClick={handleOpenEpic(ep)}
                >
                  <div
                    className="epic-card-accent-bar"
                    style={{ background: ep.color || "var(--accent)" }}
                    aria-hidden="true"
                  />
                  <div className="epic-card-head">
                    <ProgressRing
                      done={ep.done_count}
                      total={ep.total_count}
                      color={ep.color}
                      size={18}
                    />
                    <span className="mono epic-card-id">{ep.display_id}</span>
                    <span
                      className={`epic-status-badge${ep.status === "active" ? " active" : ""}`}
                    >
                      {EPIC_STATUS_LABELS[ep.status]}
                    </span>
                    {store.scope === "all" && repo && <RepoBadge repo={repo} compact showName={false} />}
                    <span className="epic-card-priority">
                      <PriorityIcon priority={ep.priority} size={13} />
                    </span>
                  </div>

                  <div className="epic-card-title display">{ep.title}</div>

                  <div className="epic-card-excerpt clamp-2">
                    {ep.description.trim()
                      ? renderMarkdown(epicExcerptSource(ep.description), {
                          inline: true,
                          disableLinks: true,
                        })
                      : "No specification yet"}
                  </div>

                  <div className="epic-card-progress">
                    <div className="epic-card-progress-meta">
                      <span className="mono">
                        {ep.done_count}/{ep.total_count} tasks
                      </span>
                      <span className="mono">{pct}%</span>
                    </div>
                    <div className="progress-track">
                      <div
                        className="progress-fill"
                        style={{
                          width: `${pct}%`,
                          background: ep.color || "var(--accent)",
                        }}
                      />
                    </div>
                  </div>

                  <div className="epic-card-foot">
                    <span className="epic-card-updated">
                      Updated {formatRelativeTime(ep.updated_at)}
                    </span>
                    {claimedTasks.length > 0 && (
                      <div className="epic-card-agents" aria-label="Active agents">
                        {claimedTasks.map((t) => (
                          <Tooltip
                            key={t.id}
                            label={`${t.active_agent!.name} on ${t.display_id}`}
                            placement="top"
                          >
                            <span>
                              <Avatar kind="agent" size="sm" live={t.status !== "blocked"} />
                            </span>
                          </Tooltip>
                        ))}
                      </div>
                    )}
                  </div>
                </a>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
