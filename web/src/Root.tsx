import { Suspense, lazy, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import "./styles/tokens.css";
import "./styles/app.css";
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
  navigateRoute,
  parseRoute,
  readBackgroundUrl,
  type AppRoute,
  type NavigableRoute,
} from "./lib/router";
import {
  TuhdooStore,
  type PatchTasksOptions,
  type TaskPatchFields,
} from "./lib/store";
import { loadUiPrefs } from "./lib/uiPrefs";
import type { Priority, TaskStatus, TaskView } from "./types";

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

  useEffect(() => {
    setAppearanceState(getAppearance());
    return subscribeAppearance(setAppearanceState);
  }, []);

  useEffect(() => {
    if (devSheetActive) return;
    store.setCallbacks({
      onDisplayIdChanged: (repoId, newDisplayId) => {
        setRoute((cur) => {
          if (cur.kind !== "task" || cur.repo !== repoId) return cur;
          const next: NavigableRoute = { ...cur, displayId: newDisplayId };
          navigateRoute(next, {
            replace: true,
            state: readBackgroundUrl(window.history.state)
              ? { backgroundUrl: readBackgroundUrl(window.history.state)! }
              : null,
          });
          return next;
        });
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
      store.setActiveEpicId(null);
      store.setActiveTaskTarget({ repo: route.repo, displayId: route.displayId });
      return;
    }

    store.setActiveTaskTarget(null);
    if (route.kind === "epic") {
      store.setActiveEpicId(route.id);
    } else {
      store.setActiveEpicId(null);
    }

    if (route.kind !== "not_found") {
      if (route.repo) {
        store.setScope(route.repo, { persist: false });
      } else {
        const fallbackScope = loadUiPrefs().lastRepo ?? store.getSnapshot().repos[0]?.id ?? "";
        if (fallbackScope) {
          store.setScope(fallbackScope, { persist: false });
        }
      }
    }
  }, [route, store, devSheetActive]);

  const handleNavigate = useCallback(
    (target: NavigableRoute) => {
      const isOpeningTask = target.kind === "task" && route.kind !== "task";
      const backgroundUrl = isOpeningTask ? currentBrowserUrl() : readBackgroundUrl(window.history.state);
      const replace = target.kind === "task" && route.kind === "task";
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
      if (route.kind === "task") {
        if (nextScope !== "all" && nextScope !== route.repo) {
          const fallback: NavigableRoute = { kind: "active", repo: nextScope };
          navigateRoute(fallback);
          setRoute(fallback);
        }
        return;
      }
      if (route.kind !== "not_found" && route.repo) {
        const updated: NavigableRoute = { ...route, repo: nextScope };
        navigateRoute(updated, { replace: true });
        setRoute(updated);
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

  const handleAttachRepo = useCallback((path: string) => store.attachRepo(path), [store]);

  const handlePatchRepo = useCallback(
    (repoId: string, body: { color?: string | null; ledger_remote?: string | null }) =>
      store.patchRepo(repoId, body),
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
    } else {
      document.title = "tuhdoo";
    }
  }, [route, devSheetActive]);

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
      onAttachRepo={handleAttachRepo}
      onPatchRepo={handlePatchRepo}
      onDismissToast={store.dismissToast}
      onPushToast={handlePushToast}
      onPushErrorToast={handlePushErrorToast}
    />
  );
}
