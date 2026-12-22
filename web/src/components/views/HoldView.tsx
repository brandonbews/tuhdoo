import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ApiError, api, isAbortError } from "../../lib/api";
import { formatRepoDisplayName } from "../../lib/repoName";
import type { HoldRoute, NavigableRoute } from "../../lib/router";
import type { StoreSnapshot } from "../../lib/store";
import { sortTasks, type TaskGroup } from "../../lib/tasks";
import type { VisibleRowProp } from "../../lib/uiPrefs";
import type { TaskStatus, TaskView } from "../../types";
import { Button } from "../primitives/Button";
import { EmptyState } from "../primitives/EmptyState";
import {
  CheckIcon,
  CloseIcon,
  PlusIcon,
  SearchIcon,
  SidebarIcon,
} from "../primitives/Icons";
import { SkeletonList } from "../primitives/Skeleton";
import { Tooltip } from "../primitives/Tooltip";
import { ShortcutsTrigger } from "../shell/ShortcutsTrigger";
import { TaskList } from "../tasks/TaskList";

export interface HoldViewProps {
  route: HoldRoute;
  store: StoreSnapshot;
  visibleProps: Record<VisibleRowProp, boolean>;
  focusedTaskId: string | null;
  openTaskId: string | null;
  selectedIds: ReadonlySet<string>;
  mobileSelectMode: boolean;
  shortcutsOpen: boolean;
  onToggleShortcuts: () => void;
  onUpdateRoute: (next: HoldRoute, options?: { replace?: boolean }) => void;
  onVisualOrderChange: (ids: string[]) => void;
  onActiveTaskIdsChange: (ids: string[]) => void;
  onToggleSidebar: (anchor?: HTMLElement | null) => void;
  onToggleMobileSelectMode: () => void;
  onLongPressSelect?: (taskId: string) => void;
  onOpenCapture: () => void;
  onOpenTask: (task: TaskView) => void;
  onFocusTask: (taskId: string) => void;
  onToggleSelect: (taskId: string, shiftKey: boolean) => void;
  onMoveStatus: (taskId: string, nextStatus: TaskStatus, anchor: HTMLElement | null) => void;
  onOpenPicker: (
    task: TaskView,
    field: "status" | "priority" | "epic" | "labels",
    anchor: HTMLElement,
  ) => void;
  onNavigate: (route: NavigableRoute) => void;
  onPushErrorToast: (message: string, subtext?: string) => void;
}

const EMPTY_COLLAPSED = new Set<string>();

export function HoldView({
  route,
  store,
  visibleProps,
  focusedTaskId,
  openTaskId,
  selectedIds,
  mobileSelectMode,
  shortcutsOpen,
  onToggleShortcuts,
  onUpdateRoute,
  onVisualOrderChange,
  onActiveTaskIdsChange,
  onToggleSidebar,
  onToggleMobileSelectMode,
  onLongPressSelect,
  onOpenCapture,
  onOpenTask,
  onFocusTask,
  onToggleSelect,
  onMoveStatus,
  onOpenPicker,
  onNavigate,
  onPushErrorToast,
}: HoldViewProps) {
  const [queryInput, setQueryInput] = useState(route.q ?? "");
  const [searchResult, setSearchResult] = useState<{
    query: string;
    scope: string;
    ids: Set<string>;
  } | null>(null);

  const routeRef = useRef<HoldRoute>(route);
  routeRef.current = route;
  const urlDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const filterInputId = useId();

  useEffect(() => {
    setQueryInput(route.q ?? "");
  }, [route.q]);

  useEffect(() => {
    return () => {
      if (urlDebounceRef.current !== null) {
        clearTimeout(urlDebounceRef.current);
      }
    };
  }, []);

  const activeQuery = (route.q ?? "").trim();
  useEffect(() => {
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;

    if (!activeQuery) {
      setSearchResult(null);
      return;
    }

    const controller = new AbortController();
    searchAbortRef.current = controller;
    const scopeParam = store.scope && store.scope !== "all" ? store.scope : undefined;
    const querySnapshot = activeQuery;
    const scopeSnapshot = store.scope;

    void api
      .listTasks({ repo: scopeParam, q: querySnapshot }, controller.signal)
      .then((matches) => {
        if (controller.signal.aborted) return;
        setSearchResult({
          query: querySnapshot,
          scope: scopeSnapshot,
          ids: new Set(matches.map((t) => t.id)),
        });
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setSearchResult({
          query: querySnapshot,
          scope: scopeSnapshot,
          ids: new Set(),
        });
        if (!(err instanceof ApiError && err.status === 401)) {
          onPushErrorToast("Search failed", err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      controller.abort();
    };
  }, [activeQuery, store.scope, store.tasks, onPushErrorToast]);

  const effectiveSearchIds = useMemo<ReadonlySet<string> | null>(() => {
    if (!activeQuery) return null;
    if (searchResult && searchResult.query === activeQuery && searchResult.scope === store.scope) {
      return searchResult.ids;
    }
    return new Set();
  }, [activeQuery, searchResult, store.scope]);

  const handleQueryChange = useCallback(
    (nextVal: string) => {
      setQueryInput(nextVal);
      if (urlDebounceRef.current !== null) {
        clearTimeout(urlDebounceRef.current);
      }
      urlDebounceRef.current = setTimeout(() => {
        urlDebounceRef.current = null;
        const trimmed = nextVal.trim();
        const nextRoute: HoldRoute = { ...routeRef.current };
        if (trimmed) nextRoute.q = trimmed;
        else delete nextRoute.q;
        onUpdateRoute(nextRoute, { replace: true });
      }, 150);
    },
    [onUpdateRoute],
  );

  const handleClearQuery = useCallback(() => {
    if (urlDebounceRef.current !== null) {
      clearTimeout(urlDebounceRef.current);
      urlDebounceRef.current = null;
    }
    setQueryInput("");
    const nextRoute: HoldRoute = { kind: "hold" };
    if (routeRef.current.repo) nextRoute.repo = routeRef.current.repo;
    onUpdateRoute(nextRoute);
  }, [onUpdateRoute]);

  const holdTasks = useMemo(() => {
    const filtered = store.tasks.filter((t) => {
      if (t.status !== "on_hold") return false;
      if (effectiveSearchIds !== null && !effectiveSearchIds.has(t.id)) return false;
      return true;
    });
    return sortTasks(filtered, "priority");
  }, [store.tasks, effectiveSearchIds]);

  const groups = useMemo<TaskGroup[]>(
    () => (holdTasks.length > 0 ? [{ key: "hold:all", label: "", items: holdTasks }] : []),
    [holdTasks],
  );

  const visualIds = useMemo(() => holdTasks.map((t) => t.id), [holdTasks]);

  useEffect(() => {
    onVisualOrderChange(visualIds);
  }, [visualIds, onVisualOrderChange]);

  useEffect(() => {
    onActiveTaskIdsChange(visualIds);
  }, [visualIds, onActiveTaskIdsChange]);

  const currentRepo =
    store.scope === "all" ? null : store.repos.find((r) => r.id === store.scope) ?? null;
  const currentRepoDisplayName = currentRepo
    ? formatRepoDisplayName(currentRepo, store.repos)
    : null;
  const showRepoMonogram = store.scope === "all";

  const renderMoveToReady = useCallback(
    (task: TaskView) => (
      <Button
        variant="secondary"
        size="sm"
        className="hold-ready-btn"
        onClick={(e) => {
          e.stopPropagation();
          onMoveStatus(task.id, "ready", e.currentTarget);
        }}
      >
        Move to Ready
      </Button>
    ),
    [onMoveStatus],
  );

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

          <h1 className="vh-title">On hold</h1>
          <span className="vh-count">{holdTasks.length}</span>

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
              Filter on hold tasks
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

        <div className="vh-right">
          {holdTasks.length > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-secondary mobile-only-select"
              aria-pressed={mobileSelectMode}
              onClick={onToggleMobileSelectMode}
            >
              {mobileSelectMode ? "Done" : "Select"}
            </button>
          )}
          {store.repos.length > 0 && (
            <Tooltip label="New task" shortcut="C" placement="bottom">
              <Button variant="primary" size="sm" className="hide-mobile" onClick={onOpenCapture}>
                <PlusIcon size={12} />
                <span className="btn-label-keep">New</span>
              </Button>
            </Tooltip>
          )}
          <ShortcutsTrigger open={shortcutsOpen} onToggle={onToggleShortcuts} />
        </div>
      </header>

      {!store.loaded && store.tasks.length === 0 ? (
        <div className="view-scroll">
          <div className="skel-page-pad" aria-busy="true" aria-label="Loading on hold tasks">
            <SkeletonList rows={5} />
          </div>
        </div>
      ) : holdTasks.length === 0 ? (
        <div className="view-scroll">
          <EmptyState
            icon={<CheckIcon size={22} />}
            title={activeQuery ? "No matching tasks on hold" : "Nothing on hold"}
            description={
              activeQuery
                ? "Nothing on hold matches that filter."
                : "Paused work waits cleanly here until you're ready to resume it."
            }
            action={
              activeQuery ? (
                <Button variant="secondary" onClick={handleClearQuery}>
                  Clear filter
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <TaskList
          groups={groups}
          collapsedGroups={EMPTY_COLLAPSED}
          repos={store.repos}
          labelsCatalog={store.labels}
          visibleProps={visibleProps}
          showRepoMonogram={showRepoMonogram}
          focusedTaskId={focusedTaskId}
          openTaskId={openTaskId}
          selectedIds={selectedIds}
          mobileSelectMode={mobileSelectMode}
          renderRowActions={renderMoveToReady}
          onToggleGroup={() => {}}
          onOpenTask={onOpenTask}
          onFocusTask={onFocusTask}
          onToggleSelect={onToggleSelect}
          onLongPressSelect={onLongPressSelect}
          onOpenPicker={onOpenPicker}
          onNavigate={onNavigate}
        />
      )}
    </div>
  );
}
