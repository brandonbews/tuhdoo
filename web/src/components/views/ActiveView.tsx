import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, isAbortError } from "../../lib/api";
import { formatRepoDisplayName } from "../../lib/repoName";
import type { ActiveRoute, NavigableRoute } from "../../lib/router";
import type { StoreSnapshot } from "../../lib/store";
import {
  buildBoardColumns,
  filterActiveTasks,
  getBoardVisualOrderIds,
  getListVisualOrderIds,
  groupTasks,
  sortTasks,
} from "../../lib/tasks";
import type {
  ActiveGroup,
  ActiveLayout,
  ActiveOrder,
  UiPrefs,
  VisibleRowProp,
} from "../../lib/uiPrefs";
import type { TaskStatus, TaskView } from "../../types";
import { DisplayPopover } from "../overlays/DisplayPopover";
import { useIsPhone } from "../overlays/Picker";
import { Button } from "../primitives/Button";
import { EmptyState } from "../primitives/EmptyState";
import {
  BoardIcon,
  CheckIcon,
  ListIcon,
  PlusIcon,
  SidebarIcon,
  SlidersIcon,
} from "../primitives/Icons";
import { SegmentedControl } from "../primitives/SegmentedControl";
import { BoardSkeleton, SkeletonList } from "../primitives/Skeleton";
import { Tooltip } from "../primitives/Tooltip";
import { ShortcutsTrigger } from "../shell/ShortcutsTrigger";
import { FilterBar, FilterBarControls, type ActiveFilters } from "../tasks/FilterBar";
import { TaskBoard } from "../tasks/TaskBoard";
import { TaskList } from "../tasks/TaskList";

export interface ActiveViewProps {
  route: ActiveRoute;
  store: StoreSnapshot;
  uiPrefs: UiPrefs;
  focusedTaskId: string | null;
  openTaskId: string | null;
  selectedIds: ReadonlySet<string>;
  mobileSelectMode: boolean;
  overlayResetKey: number;
  shortcutsOpen: boolean;
  onToggleShortcuts: () => void;
  onUpdateRoute: (next: ActiveRoute, options?: { replace?: boolean }) => void;
  onUpdateUiPrefs: (patch: Partial<UiPrefs>) => void;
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

export function ActiveView({
  route,
  store,
  uiPrefs,
  focusedTaskId,
  openTaskId,
  selectedIds,
  mobileSelectMode,
  overlayResetKey,
  shortcutsOpen,
  onToggleShortcuts,
  onUpdateRoute,
  onUpdateUiPrefs,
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
}: ActiveViewProps) {
  const isPhone = useIsPhone();
  const layout: ActiveLayout = route.layout ?? uiPrefs.activeLayout;
  const groupBy: ActiveGroup = route.group ?? uiPrefs.activeGroup;
  const orderBy: ActiveOrder = route.order ?? uiPrefs.activeOrder;
  const showHoldCol = uiPrefs.showHoldCol;
  const visibleProps = uiPrefs.visibleProps;

  const [displayAnchor, setDisplayAnchor] = useState<HTMLElement | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [queryInput, setQueryInput] = useState(route.q ?? "");
  const [searchResult, setSearchResult] = useState<{
    query: string;
    scope: string;
    ids: Set<string>;
  } | null>(null);

  const routeRef = useRef<ActiveRoute>(route);
  routeRef.current = route;
  const urlDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setDisplayAnchor(null);
  }, [overlayResetKey]);

  // Sync query input when the route's `?q=` changes externally (e.g., Back/Forward or Clear).
  useEffect(() => {
    setQueryInput(route.q ?? "");
  }, [route.q]);

  // Server full-text search for `?q=`, aborting superseded requests.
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
        onPushErrorToast("Search failed", err instanceof Error ? err.message : String(err));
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

  useEffect(() => {
    return () => {
      if (urlDebounceRef.current !== null) {
        clearTimeout(urlDebounceRef.current);
      }
    };
  }, []);

  const filters: ActiveFilters = useMemo(
    () => ({
      priority: route.priority,
      epic: route.epic,
      label: route.label,
      agent: route.agent,
      blocked: route.blocked,
      q: route.q,
    }),
    [route.priority, route.epic, route.label, route.agent, route.blocked, route.q],
  );

  const hasAnyFilter = Boolean(
    route.priority?.length ||
      route.epic?.length ||
      route.label?.length ||
      route.agent ||
      route.blocked ||
      route.q?.trim(),
  );

  const scopedEpics = useMemo(
    () =>
      store.scope === "all"
        ? store.epics
        : store.epics.filter((e) => e.repo_id === store.scope),
    [store.epics, store.scope],
  );

  const filteredTasks = useMemo(
    () =>
      filterActiveTasks(store.tasks, {
        layout,
        showHoldCol,
        priority: route.priority,
        epic: route.epic,
        label: route.label,
        agent: route.agent,
        blocked: route.blocked,
        searchMatchedIds: effectiveSearchIds,
      }),
    [
      store.tasks,
      layout,
      showHoldCol,
      route.priority,
      route.epic,
      route.label,
      route.agent,
      route.blocked,
      effectiveSearchIds,
    ],
  );

  const sortedTasks = useMemo(
    () => sortTasks(filteredTasks, orderBy),
    [filteredTasks, orderBy],
  );

  const boardColumns = useMemo(
    () => buildBoardColumns(sortedTasks, showHoldCol),
    [sortedTasks, showHoldCol],
  );

  const listGroups = useMemo(
    () => groupTasks(sortedTasks, groupBy),
    [sortedTasks, groupBy],
  );

  const visualOrderIds = useMemo(
    () =>
      layout === "board"
        ? getBoardVisualOrderIds(boardColumns)
        : getListVisualOrderIds(listGroups, collapsedGroups),
    [layout, boardColumns, listGroups, collapsedGroups],
  );

  useEffect(() => {
    onVisualOrderChange(visualOrderIds);
  }, [visualOrderIds, onVisualOrderChange]);

  const activeTaskIds = useMemo(() => sortedTasks.map((t) => t.id), [sortedTasks]);
  useEffect(() => {
    onActiveTaskIdsChange(activeTaskIds);
  }, [activeTaskIds, onActiveTaskIdsChange]);

  const handleSetLayout = useCallback(
    (nextLayout: ActiveLayout) => {
      onUpdateUiPrefs({ activeLayout: nextLayout });
      onUpdateRoute({ ...route, layout: nextLayout });
    },
    [route, onUpdateRoute, onUpdateUiPrefs],
  );

  const handleSetGroup = useCallback(
    (nextGroup: ActiveGroup) => {
      onUpdateUiPrefs({ activeGroup: nextGroup });
      onUpdateRoute({ ...route, group: nextGroup });
    },
    [route, onUpdateRoute, onUpdateUiPrefs],
  );

  const handleSetOrder = useCallback(
    (nextOrder: ActiveOrder) => {
      onUpdateUiPrefs({ activeOrder: nextOrder });
      onUpdateRoute({ ...route, order: nextOrder });
    },
    [route, onUpdateRoute, onUpdateUiPrefs],
  );

  const handleToggleHoldCol = useCallback(
    (next: boolean) => {
      onUpdateUiPrefs({ showHoldCol: next });
    },
    [onUpdateUiPrefs],
  );

  const handleToggleProp = useCallback(
    (prop: VisibleRowProp) => {
      onUpdateUiPrefs({
        visibleProps: {
          ...visibleProps,
          [prop]: !visibleProps[prop],
        },
      });
    },
    [visibleProps, onUpdateUiPrefs],
  );

  const handleUpdateFilters = useCallback(
    (patch: Partial<ActiveFilters>) => {
      const next: ActiveRoute = { ...route };
      if ("priority" in patch) {
        if (patch.priority && patch.priority.length > 0) next.priority = patch.priority;
        else delete next.priority;
      }
      if ("epic" in patch) {
        if (patch.epic && patch.epic.length > 0) next.epic = patch.epic;
        else delete next.epic;
      }
      if ("label" in patch) {
        if (patch.label && patch.label.length > 0) next.label = patch.label;
        else delete next.label;
      }
      if ("agent" in patch) {
        if (patch.agent) next.agent = true;
        else delete next.agent;
      }
      if ("blocked" in patch) {
        if (patch.blocked) next.blocked = true;
        else delete next.blocked;
      }
      if ("q" in patch) {
        if (urlDebounceRef.current !== null) {
          clearTimeout(urlDebounceRef.current);
          urlDebounceRef.current = null;
        }
        const trimmed = patch.q?.trim() ?? "";
        if (trimmed) next.q = trimmed;
        else delete next.q;
        setQueryInput(trimmed);
      }
      onUpdateRoute(next);
    },
    [route, onUpdateRoute],
  );

  const handleQueryInputChange = useCallback(
    (nextValue: string) => {
      setQueryInput(nextValue);
      if (urlDebounceRef.current !== null) {
        clearTimeout(urlDebounceRef.current);
      }
      urlDebounceRef.current = setTimeout(() => {
        urlDebounceRef.current = null;
        const trimmed = nextValue.trim();
        const nextRoute: ActiveRoute = { ...routeRef.current };
        if (trimmed) nextRoute.q = trimmed;
        else delete nextRoute.q;
        onUpdateRoute(nextRoute, { replace: true });
      }, 150);
    },
    [onUpdateRoute],
  );

  const handleClearFilters = useCallback(() => {
    if (urlDebounceRef.current !== null) {
      clearTimeout(urlDebounceRef.current);
      urlDebounceRef.current = null;
    }
    setQueryInput("");
    const next: ActiveRoute = { kind: "active" };
    if (route.repo) next.repo = route.repo;
    if (route.layout) next.layout = route.layout;
    if (route.group) next.group = route.group;
    if (route.order) next.order = route.order;
    onUpdateRoute(next);
  }, [route, onUpdateRoute]);

  const handleToggleGroup = useCallback((groupKey: string) => {
    setCollapsedGroups((cur) => {
      const next = new Set(cur);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  }, []);

  const currentRepo =
    store.scope === "all" ? null : store.repos.find((r) => r.id === store.scope) ?? null;
  const currentRepoDisplayName = currentRepo
    ? formatRepoDisplayName(currentRepo, store.repos)
    : null;
  const showRepoMonogram = store.scope === "all";

  const layoutOptions = useMemo(
    () => [
      {
        value: "board" as const,
        icon: <BoardIcon size={12} />,
        label: <span className="btn-label">Board</span>,
      },
      {
        value: "list" as const,
        icon: <ListIcon size={12} />,
        label: <span className="btn-label">List</span>,
      },
    ],
    [],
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

          <h1 className="vh-title">Active</h1>
          <span className="vh-count">{sortedTasks.length}</span>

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

          <FilterBarControls
            filters={filters}
            queryInput={queryInput}
            epics={scopedEpics}
            labels={store.labels}
            overlayResetKey={overlayResetKey}
            onQueryInputChange={handleQueryInputChange}
            onUpdateFilters={handleUpdateFilters}
            onClearAll={handleClearFilters}
          />
        </div>

        <div className="vh-right">
          {sortedTasks.length > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-secondary mobile-only-select"
              aria-pressed={mobileSelectMode}
              onClick={onToggleMobileSelectMode}
            >
              {mobileSelectMode ? "Done" : "Select"}
            </button>
          )}

          <SegmentedControl
            ariaLabel="Active layout"
            value={layout}
            options={layoutOptions}
            onChange={handleSetLayout}
          />

          <Tooltip label="Display options" placement="bottom">
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              aria-haspopup="dialog"
              aria-expanded={Boolean(displayAnchor)}
              aria-label="Display options"
              onClick={(e) => {
                const target = e.currentTarget;
                setDisplayAnchor((cur) => (cur ? null : target));
              }}
            >
              <SlidersIcon size={12} />
              <span className="btn-label">Display</span>
            </button>
          </Tooltip>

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

      <FilterBar
        filters={filters}
        epics={scopedEpics}
        labels={store.labels}
        onUpdateFilters={handleUpdateFilters}
        onClearAll={handleClearFilters}
      />

      {!store.loaded && store.tasks.length === 0 ? (
        layout === "board" ? (
          <BoardSkeleton columns={isPhone ? 1 : 3} />
        ) : (
          <div className="view-scroll">
            <div className="skel-page-pad" aria-busy="true" aria-label="Loading tasks">
              <SkeletonList rows={7} />
            </div>
          </div>
        )
      ) : sortedTasks.length === 0 ? (
        <div className="view-scroll">
          <EmptyState
            icon={<CheckIcon size={22} />}
            title={hasAnyFilter ? "No matching active tasks" : "No active tasks"}
            description={
              hasAnyFilter
                ? "Clear your active filters or capture a new task to get moving."
                : "Capture a task or triage items from your Inbox to bring them onto Active."
            }
            action={
              <div className="empty-actions-row">
                {hasAnyFilter && (
                  <Button variant="secondary" onClick={handleClearFilters}>
                    Reset filters
                  </Button>
                )}
                {store.repos.length > 0 && (
                  <Button variant="primary" onClick={onOpenCapture}>
                    New task
                  </Button>
                )}
              </div>
            }
          />
        </div>
      ) : layout === "board" ? (
        <TaskBoard
          columns={boardColumns}
          repos={store.repos}
          labelsCatalog={store.labels}
          visibleProps={visibleProps}
          showRepoMonogram={showRepoMonogram}
          focusedTaskId={focusedTaskId}
          openTaskId={openTaskId}
          selectedIds={selectedIds}
          mobileSelectMode={mobileSelectMode}
          onMoveStatus={onMoveStatus}
          onOpenTask={onOpenTask}
          onFocusTask={onFocusTask}
          onToggleSelect={onToggleSelect}
          onLongPressSelect={onLongPressSelect}
          onOpenPicker={onOpenPicker}
          onNavigate={onNavigate}
        />
      ) : (
        <TaskList
          groups={listGroups}
          collapsedGroups={collapsedGroups}
          repos={store.repos}
          labelsCatalog={store.labels}
          visibleProps={visibleProps}
          showRepoMonogram={showRepoMonogram}
          focusedTaskId={focusedTaskId}
          openTaskId={openTaskId}
          selectedIds={selectedIds}
          mobileSelectMode={mobileSelectMode}
          onToggleGroup={handleToggleGroup}
          onOpenTask={onOpenTask}
          onFocusTask={onFocusTask}
          onToggleSelect={onToggleSelect}
          onLongPressSelect={onLongPressSelect}
          onOpenPicker={onOpenPicker}
          onNavigate={onNavigate}
        />
      )}

      <DisplayPopover
        anchor={displayAnchor}
        groupBy={groupBy}
        orderBy={orderBy}
        showHoldCol={showHoldCol}
        visibleProps={visibleProps}
        onChangeGroup={handleSetGroup}
        onChangeOrder={handleSetOrder}
        onToggleHoldCol={handleToggleHoldCol}
        onToggleProp={handleToggleProp}
        onClose={() => setDisplayAnchor(null)}
      />
    </div>
  );
}
