import { Suspense, lazy, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppShell } from "./components/shell/AppShell";
import {
  getAppearance,
  initAppearance,
  setAppearance,
  subscribeAppearance,
  type PersistedAppearance,
} from "./lib/appearance";
import {
  BASE_PATH,
  currentBrowserUrl,
  formatRoute,
  navigateRoute,
  parseRoute,
  readBackgroundUrl,
  resolveRouteForScopeChange,
  type AppRoute,
  type NavigableRoute,
} from "./lib/router";
import {
  TuhdooStore,
  type EpicPatchFields,
  type PatchEpicOptions,
  type PatchTasksOptions,
  type TaskPatchFields,
} from "./lib/store";
import type { EpicStatus, Priority, TaskStatus, TaskView } from "./types";

const DevComponentSheet = import.meta.env.DEV
  ? lazy(() =>
      import("./dev/ComponentSheet").then((m) => ({ default: m.ComponentSheet })),
    )
  : null;

function isDevComponentSheetPath(pathname: string): boolean {
  if (!import.meta.env.DEV) return false;
  const target = `${BASE_PATH}/dev/components`;
  return pathname === target || pathname === `${target}/`;
}

export function Root() {
  const [store] = useState(() => new TuhdooStore());
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  const [appearance, setAppearanceState] = useState(() => initAppearance());
  const [devSheetActive, setDevSheetActive] = useState(() =>
    isDevComponentSheetPath(window.location.pathname),
  );
  const [route, setRoute] = useState<AppRoute>(() => parseRoute(currentBrowserUrl()));
  const [bgHistoryVersion, setBgHistoryVersion] = useState(0);
  const routeRef = useRef<AppRoute>(route);
  routeRef.current = route;

  useEffect(() => {
    setAppearanceState(getAppearance());
    return subscribeAppearance(setAppearanceState);
  }, []);

  useEffect(() => {
    if (devSheetActive) return;
    store.setCallbacks({
      onDisplayIdChanged: (repoId, newDisplayId) => {
        const cur = routeRef.current;
        if (cur.kind !== "task" || cur.repo !== repoId) return;
        const next: NavigableRoute = { ...cur, displayId: newDisplayId };
        const bgUrl = readBackgroundUrl(window.history.state);
        navigateRoute(next, {
          replace: true,
          state: bgUrl ? { backgroundUrl: bgUrl } : null,
        });
        setRoute(next);
      },
      onActiveTaskRemoved: () => {
        const cur = routeRef.current;
        if (cur.kind !== "task") return;
        const bgUrl = readBackgroundUrl(window.history.state);
        const bgParsed = bgUrl ? parseRoute(bgUrl) : null;
        const fallback: NavigableRoute =
          bgParsed && bgParsed.kind !== "not_found" && bgParsed.kind !== "task"
            ? bgParsed
            : { kind: "active" };
        navigateRoute(fallback, { replace: true });
        setRoute(fallback);
      },
      onEpicRouteCanonicalized: (repoId, displayId) => {
        const cur = routeRef.current;
        if (cur.kind === "epic") {
          const next: NavigableRoute = { kind: "epic", repo: repoId, displayId };
          navigateRoute(next, { replace: true });
          setRoute(next);
        } else if (cur.kind === "task" && !cur.full) {
          const bgUrl = readBackgroundUrl(window.history.state);
          const bgParsed = bgUrl ? parseRoute(bgUrl) : null;
          if (bgParsed && bgParsed.kind === "epic") {
            const nextBgUrl = formatRoute({ kind: "epic", repo: repoId, displayId });
            window.history.replaceState({ backgroundUrl: nextBgUrl }, "", currentBrowserUrl());
            setBgHistoryVersion((v) => v + 1);
          }
        }
      },
    });
    store.start();
    return () => store.stop();
  }, [store, devSheetActive]);

  useEffect(() => {
    const syncFromBrowser = () => {
      setDevSheetActive(isDevComponentSheetPath(window.location.pathname));
      setRoute(parseRoute(currentBrowserUrl()));
    };
    window.addEventListener("popstate", syncFromBrowser);
    window.addEventListener("hashchange", syncFromBrowser);
    return () => {
      window.removeEventListener("popstate", syncFromBrowser);
      window.removeEventListener("hashchange", syncFromBrowser);
    };
  }, []);

  useEffect(() => {
    if (devSheetActive) return;
    if (route.kind === "task") {
      const currentScope = store.getSnapshot().scope;
      if (currentScope !== "all" && currentScope !== route.repo) {
        store.setScope(route.repo, { persist: false });
      }
      if (!route.full) {
        const bgUrl = readBackgroundUrl(window.history.state);
        const bgParsed = bgUrl ? parseRoute(bgUrl) : null;
        if (bgParsed && bgParsed.kind === "epic") {
          store.setActiveEpicTarget(
            "displayId" in bgParsed
              ? { repo: bgParsed.repo, displayId: bgParsed.displayId }
              : { id: bgParsed.id, repo: bgParsed.repo },
          );
        } else {
          store.setActiveEpicTarget(null);
        }
      } else {
        store.setActiveEpicTarget(null);
      }
      store.setActiveTaskTarget({ repo: route.repo, displayId: route.displayId });
      return;
    }

    store.setActiveTaskTarget(null);
    if (route.kind === "epic") {
      if ("displayId" in route) {
        const currentScope = store.getSnapshot().scope;
        if (currentScope !== "all" && currentScope !== route.repo) {
          store.setScope(route.repo, { persist: false });
        }
        store.setActiveEpicTarget({ repo: route.repo, displayId: route.displayId });
        return;
      }
      store.setActiveEpicTarget({ id: route.id, repo: route.repo });
    } else {
      store.setActiveEpicTarget(null);
    }

    if (route.kind !== "not_found") {
      if (route.repo) {
        store.setScope(route.repo, { persist: false });
      } else {
        const fallbackScope = store.getPersistedScope() ?? store.getSnapshot().repos[0]?.id ?? "";
        if (fallbackScope) {
          store.setScope(fallbackScope, { persist: false });
        }
      }
    }
  }, [route, store, devSheetActive]);

  const handleNavigate = useCallback(
    (target: NavigableRoute, options?: { replace?: boolean }) => {
      const isOpeningTask = target.kind === "task" && route.kind !== "task";
      const backgroundUrl = isOpeningTask ? currentBrowserUrl() : readBackgroundUrl(window.history.state);
      const replace = options?.replace ?? (target.kind === "task" && route.kind === "task");
      navigateRoute(target, {
        replace,
        state: target.kind === "task" && backgroundUrl ? { backgroundUrl } : null,
      });
      setRoute(target);
    },
    [route],
  );

  const handleSelectScope = useCallback(
    (nextScope: string) => {
      store.setScope(nextScope, { persist: true });
      const resolution = resolveRouteForScopeChange({
        route,
        nextScope,
        backgroundUrl: route.kind === "task" ? readBackgroundUrl(window.history.state) : null,
        activeEpicRepoId: store.getSnapshot().activeEpic?.repo_id ?? null,
      });
      if (resolution.nextRoute) {
        navigateRoute(resolution.nextRoute, { replace: resolution.replace });
        setRoute(resolution.nextRoute);
        return;
      }
      if (resolution.nextBackgroundUrl) {
        window.history.replaceState(
          { backgroundUrl: resolution.nextBackgroundUrl },
          "",
          currentBrowserUrl(),
        );
        setBgHistoryVersion((v) => v + 1);
      }
    },
    [route, store],
  );

  const handleUpdateAppearance = useCallback((patch: Partial<PersistedAppearance>) => {
    setAppearance(patch);
  }, []);

  const handleRetrySync = useCallback(
    (repoId: string) => {
      void store.syncRepo(repoId);
    },
    [store],
  );

  const handleRetryConnect = useCallback(() => {
    store.retryConnection();
  }, [store]);

  const handleSignIn = useCallback(
    (token: string) => store.signIn(token),
    [store],
  );

  const handlePatchTask = useCallback(
    (taskId: string, patch: TaskPatchFields, options?: PatchTasksOptions) =>
      store.patchTask(taskId, patch, options),
    [store],
  );

  const handlePatchTasks = useCallback(
    (
      taskIds: string[],
      patchFor: (task: TaskView) => TaskPatchFields,
      options?: PatchTasksOptions,
    ) => store.patchTasks(taskIds, patchFor, options),
    [store],
  );

  const handleCreateTask = useCallback(
    (body: {
      repo: string;
      title: string;
      description?: string;
      status?: TaskStatus;
      priority?: Priority | null;
      epic_id?: string | null;
      labels?: string[];
    }) => store.createTask(body),
    [store],
  );

  const handleUpsertLabel = useCallback(
    (body: { repo: string; name: string; color?: string }) => store.upsertLabel(body),
    [store],
  );

  const handleDeleteLabel = useCallback(
    (repoId: string, name: string) => store.deleteLabel(repoId, name),
    [store],
  );

  const handleCreateEpic = useCallback(
    (body: {
      repo: string;
      title: string;
      description?: string;
      status?: EpicStatus;
      priority?: Priority | null;
      color?: string | null;
    }) => store.createEpic(body),
    [store],
  );

  const handlePatchEpic = useCallback(
    (
      epicId: string,
      repoId: string,
      patch: EpicPatchFields,
      options?: PatchEpicOptions,
    ) => store.patchEpic(epicId, repoId, patch, options),
    [store],
  );

  const handleAddEpicNote = useCallback(
    (
      epicId: string,
      body: { repo?: string; actor?: string; is_agent?: boolean; body: string },
    ) => store.addEpicNote(epicId, body),
    [store],
  );

  const handleSignOut = useCallback(() => {
    store.signOut();
  }, [store]);

  const handleAttachRepo = useCallback((path: string) => store.attachRepo(path), [store]);

  const handlePatchRepo = useCallback(
    (repoId: string, body: { color?: string | null; ledger_remote?: string | null }) =>
      store.patchRepo(repoId, body),
    [store],
  );

  const handleMoveRepo = useCallback(
    (repoId: string, delta: -1 | 1) => store.moveRepo(repoId, delta),
    [store],
  );

  const handleReorderRepos = useCallback(
    (order: string[]) => store.setRepoOrder(order),
    [store],
  );

  const handleResetRepoOrder = useCallback(() => store.resetRepoOrder(), [store]);

  const handleAddTaskNote = useCallback(
    (
      taskId: string,
      body: { repo?: string; actor?: string; is_agent?: boolean; body: string },
      options?: { silent?: boolean },
    ) => store.addTaskNote(taskId, body, options),
    [store],
  );

  const handlePushToast = useCallback(
    (message: string) => {
      store.pushToast({ message });
    },
    [store],
  );

  const handlePushErrorToast = useCallback(
    (message: string, subtext?: string) => {
      store.pushToast({ message, subtext, tone: "error" });
    },
    [store],
  );

  useEffect(() => {
    if (devSheetActive) {
      document.title = "Component sheet — tuhdoo";
      return;
    }
    if (route.kind === "not_found") {
      document.title = "Not found — tuhdoo";
    } else if (route.kind === "task") {
      document.title = `${route.displayId} — tuhdoo`;
    } else if (route.kind === "epic") {
      const displayId =
        "displayId" in route
          ? route.displayId
          : snapshot.activeEpic?.id === route.id
            ? snapshot.activeEpic.display_id
            : null;
      document.title = displayId ? `${displayId} — tuhdoo` : "tuhdoo";
    } else {
      document.title = "tuhdoo";
    }
  }, [route, devSheetActive, snapshot.activeEpic?.id, snapshot.activeEpic?.display_id]);

  if (import.meta.env.DEV && devSheetActive && DevComponentSheet) {
    return (
      <Suspense fallback={null}>
        <DevComponentSheet
          appearance={appearance}
          onUpdateAppearance={handleUpdateAppearance}
        />
      </Suspense>
    );
  }

  return (
    <AppShell
      route={route}
      bgHistoryVersion={bgHistoryVersion}
      store={snapshot}
      appearance={appearance}
      onUpdateAppearance={handleUpdateAppearance}
      onNavigate={handleNavigate}
      onSelectScope={handleSelectScope}
      onRetrySync={handleRetrySync}
      onRetryConnect={handleRetryConnect}
      onSignIn={handleSignIn}
      onPatchTask={handlePatchTask}
      onPatchTasks={handlePatchTasks}
      onCreateTask={handleCreateTask}
      onUpsertLabel={handleUpsertLabel}
      onDeleteLabel={handleDeleteLabel}
      onCreateEpic={handleCreateEpic}
      onPatchEpic={handlePatchEpic}
      onAddEpicNote={handleAddEpicNote}
      onAttachRepo={handleAttachRepo}
      onPatchRepo={handlePatchRepo}
      onMoveRepo={handleMoveRepo}
      onReorderRepos={handleReorderRepos}
      onResetRepoOrder={handleResetRepoOrder}
      onAddTaskNote={handleAddTaskNote}
      onSignOut={handleSignOut}
      onDismissToast={store.dismissToast}
      onPushToast={handlePushToast}
      onPushErrorToast={handlePushErrorToast}
    />
  );
}
