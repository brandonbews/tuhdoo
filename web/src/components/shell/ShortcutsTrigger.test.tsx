import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppearanceState } from "../../lib/appearance";
import type { AppRoute } from "../../lib/router";
import type { StoreSnapshot } from "../../lib/store";
import { UI_STORAGE_KEY } from "../../lib/uiPrefs";
import type { EpicDetail, EpicView, RepoView, TaskDetail as TaskDetailModel, TaskView } from "../../types";
import { TaskDetail } from "../tasks/TaskDetail";
import { NowView } from "../views/NowView";
import { SettingsView } from "../views/SettingsView";
import { AppShell } from "./AppShell";
import { ShortcutsTrigger, ShortcutsTriggerButton } from "./ShortcutsTrigger";

const BASE_APPEARANCE: AppearanceState = {
  pack: "signal",
  mode: "dark",
  resolved: "dark",
  font: "system",
  density: "default",
  repoTint: "identity",
  repoColor: null,
};

const SAMPLE_REPO: RepoView = {
  id: "tuhdoo",
  name: "brandonbews/tuhdoo",
  local_path: "/tmp/tuhdoo",
  prefix: "TUH",
  color: "#10b981",
  ledger_remote: null,
  labels: [],
  sync: { head_oid: "abc1234", last_synced_at: 1_700_000_000_000, last_error: null },
};

const SAMPLE_TASK: TaskView = {
  id: "01TASK00000000000000000001",
  repo_id: "tuhdoo",
  display_id: "TUH-1",
  seq: 1,
  title: "Ship top header shortcuts button",
  description: "",
  status: "ready",
  priority: 2,
  epic_id: null,
  epic_title: null,
  epic_display_id: null,
  epic_color: null,
  labels: [],
  blocked_by: [],
  blocked_reason: null,
  active_agent: null,
  note_count: 0,
  latest_note: null,
  created_at: 1_700_000_000_000,
  updated_at: 1_700_000_000_000,
  closed_at: null,
};

const SAMPLE_TASK_DETAIL: TaskDetailModel = {
  ...SAMPLE_TASK,
  notes: [],
};

const SAMPLE_EPIC: EpicView = {
  id: "01EPIC00000000000000000001",
  repo_id: "tuhdoo",
  display_id: "TUH-E1",
  seq: 1,
  title: "Desktop polish",
  description: "Polish desktop controls.",
  status: "active",
  priority: 2,
  color: "#10b981",
  total_count: 1,
  done_count: 0,
  active_count: 1,
  created_at: 1_700_000_000_000,
  updated_at: 1_700_000_000_000,
};

const SAMPLE_EPIC_DETAIL: EpicDetail = {
  ...SAMPLE_EPIC,
  notes: [],
  tasks: [SAMPLE_TASK],
};

function makeStore(overrides: Partial<StoreSnapshot> = {}): StoreSnapshot {
  return {
    repos: [SAMPLE_REPO],
    epics: [SAMPLE_EPIC],
    labels: [],
    tasks: [SAMPLE_TASK],
    repoActivity: {},
    activeTask: null,
    activeTaskNotFound: false,
    activeEpic: null,
    activeEpicNotFound: false,
    scope: "all",
    repoOrder: ["tuhdoo"],
    hasCustomRepoOrder: false,
    repoMru: ["tuhdoo"],
    loaded: true,
    error: null,
    sseConnected: true,
    sseStatus: "connected",
    authRequired: false,
    authReason: null,
    hasAuthToken: false,
    syncingRepoIds: {},
    toasts: [],
    ...overrides,
  };
}

function renderShell(route: AppRoute, storeOverrides: Partial<StoreSnapshot> = {}): string {
  return renderToStaticMarkup(
    <AppShell
      route={route}
      bgHistoryVersion={0}
      store={makeStore(storeOverrides)}
      appearance={BASE_APPEARANCE}
      onUpdateAppearance={() => {}}
      onNavigate={() => {}}
      onSelectScope={() => {}}
      onRetrySync={() => {}}
      onRetryConnect={() => {}}
      onSignIn={async () => {}}
      onPatchTask={async () => true}
      onPatchTasks={async () => true}
      onCreateTask={async () => ({})}
      onUpsertLabel={async () => ({
        repo_id: "tuhdoo",
        name: "ux",
        color: "#10b981",
        task_count: 0,
      })}
      onDeleteLabel={async () => {}}
      onCreateEpic={async () => SAMPLE_EPIC}
      onPatchEpic={async () => true}
      onAddEpicNote={async () => ({})}
      onAttachRepo={async () => SAMPLE_REPO}
      onPatchRepo={async () => SAMPLE_REPO}
      onMoveRepo={() => {}}
      onReorderRepos={() => {}}
      onResetRepoOrder={() => {}}
      onAddTaskNote={async () => ({})}
      onSignOut={() => {}}
      onDismissToast={() => {}}
      onPushToast={() => {}}
      onPushErrorToast={() => {}}
    />,
  );
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    count += 1;
    idx += needle.length;
  }
  return count;
}

const originalWindow = globalThis.window;
const originalLocalStorage = globalThis.localStorage;

function stubWindow(options: { maxWidthMatches?: boolean; sidebarCollapsed?: boolean }) {
  const storageMap = new Map<string, string>();
  if (options.sidebarCollapsed) {
    storageMap.set(UI_STORAGE_KEY, JSON.stringify({ sidebarCollapsed: true }));
  }

  const fakeStorage = {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storageMap.set(key, value);
    },
    removeItem: (key: string) => {
      storageMap.delete(key);
    },
    clear: () => {
      storageMap.clear();
    },
    key: () => null,
    length: 0,
  };

  const fakeWindow = {
    matchMedia: (query: string) => ({
      matches:
        query === "(max-width: 640px)" ? Boolean(options.maxWidthMatches) : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    history: { state: null },
    location: { host: "127.0.0.1:7420", pathname: "/", search: "", hash: "" },
    localStorage: fakeStorage,
  };

  Object.defineProperty(globalThis, "window", {
    value: fakeWindow,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: fakeStorage,
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  Object.defineProperty(globalThis, "window", {
    value: originalWindow,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: originalLocalStorage,
    configurable: true,
    writable: true,
  });
});

describe("ShortcutsTrigger", () => {
  it("renders accessible dialog trigger markup and toggles active/expanded state cleanly", () => {
    const closedHtml = renderToStaticMarkup(
      <ShortcutsTrigger open={false} onToggle={() => {}} />,
    );
    expect(closedHtml).toContain("tooltip-wrap hide-mobile header-shortcuts-wrap");
    expect(closedHtml).toMatch(
      /class="icon-btn header-shortcuts-btn"[^>]*aria-label="Keyboard shortcuts"[^>]*aria-haspopup="dialog"[^>]*aria-expanded="false"/,
    );
    expect(closedHtml).toContain("<svg");

    const openHtml = renderToStaticMarkup(
      <ShortcutsTrigger open={true} onToggle={() => {}} />,
    );
    expect(openHtml).toMatch(
      /class="icon-btn header-shortcuts-btn active"[^>]*aria-label="Keyboard shortcuts"[^>]*aria-haspopup="dialog"[^>]*aria-expanded="true"/,
    );
  });

  it("omits itself on phone viewports so shortcuts stay in the More sheet", () => {
    stubWindow({ maxWidthMatches: true });
    const html = renderToStaticMarkup(<ShortcutsTrigger open={false} onToggle={() => {}} />);
    expect(html).toBe("");
  });

  it("wires Tooltip bottom placement with '?' shortcut and invokes onToggle from button click", () => {
    const onToggle = vi.fn();
    const element = ShortcutsTriggerButton({ open: false, onToggle });
    expect(element.props.label).toBe("Keyboard shortcuts");
    expect(element.props.shortcut).toBe("?");
    expect(element.props.placement).toBe("bottom");
    const button = element.props.children as {
      props: { onClick: () => void; "aria-expanded": boolean };
    };
    expect(button.props["aria-expanded"]).toBe(false);
    button.props.onClick();
    expect(onToggle).toHaveBeenCalledTimes(1);

    const openElement = ShortcutsTriggerButton({ open: true, onToggle });
    const openButton = openElement.props.children as {
      props: { className: string; "aria-expanded": boolean };
    };
    expect(openButton.props["aria-expanded"]).toBe(true);
    expect(openButton.props.className).toContain("active");
  });
});

describe("Desktop top-header shortcuts trigger across views", () => {
  const routes: Array<{
    name: string;
    route: AppRoute;
    store?: Partial<StoreSnapshot>;
    expectAfterNew?: boolean;
  }> = [
    { name: "Now", route: { kind: "now" }, expectAfterNew: true },
    { name: "Inbox", route: { kind: "inbox" }, expectAfterNew: true },
    { name: "Active", route: { kind: "active" }, expectAfterNew: true },
    { name: "Epics", route: { kind: "epics" }, expectAfterNew: true },
    {
      name: "Epic detail (loaded)",
      route: { kind: "epic", repo: "tuhdoo", displayId: "TUH-E1" },
      store: { activeEpic: SAMPLE_EPIC_DETAIL },
    },
    {
      name: "Epic detail (loading)",
      route: { kind: "epic", repo: "tuhdoo", displayId: "TUH-E1" },
      store: { activeEpic: null, activeEpicNotFound: false },
    },
    {
      name: "Epic detail (not found)",
      route: { kind: "epic", repo: "tuhdoo", displayId: "TUH-E99" },
      store: { activeEpic: null, activeEpicNotFound: true },
    },
    { name: "On hold", route: { kind: "hold" }, expectAfterNew: true },
    { name: "Done (empty)", route: { kind: "done" }, store: { tasks: [] } },
    {
      name: "Done (with closed task)",
      route: { kind: "done" },
      store: { tasks: [{ ...SAMPLE_TASK, status: "done", closed_at: 1_700_000_000_000 }] },
    },
    { name: "Settings", route: { kind: "settings" } },
    {
      name: "Task detail (full page, loaded)",
      route: { kind: "task", repo: "tuhdoo", displayId: "TUH-1", full: true },
      store: { activeTask: SAMPLE_TASK_DETAIL },
    },
    {
      name: "Task detail (full page, loading)",
      route: { kind: "task", repo: "tuhdoo", displayId: "TUH-1", full: true },
      store: { activeTask: null, activeTaskNotFound: false },
    },
    {
      name: "Task detail (full page, not found)",
      route: { kind: "task", repo: "tuhdoo", displayId: "TUH-99", full: true },
      store: { activeTask: null, activeTaskNotFound: true },
    },
    {
      name: "Welcome (first-run empty state)",
      route: { kind: "now" },
      store: { repos: [], tasks: [], epics: [], loaded: true },
    },
    {
      name: "Not found",
      route: { kind: "not_found", path: "/missing" },
    },
  ];

  for (const tc of routes) {
    it(`renders exactly one top-header shortcuts trigger on ${tc.name}`, () => {
      const html = renderShell(tc.route, tc.store);

      expect(countOccurrences(html, 'aria-label="Keyboard shortcuts"')).toBe(1);
      expect(html).toContain("header-shortcuts-btn");
      expect(html).toMatch(
        /class="icon-btn header-shortcuts-btn"[^>]*aria-label="Keyboard shortcuts"[^>]*aria-haspopup="dialog"[^>]*aria-expanded="false"/,
      );

      // Sidebar never duplicates the trigger
      const sidebarEnd = html.indexOf("</aside>");
      if (sidebarEnd > -1) {
        expect(html.slice(0, sidebarEnd)).not.toContain('aria-label="Keyboard shortcuts"');
      }

      if (tc.expectAfterNew) {
        const newIdx = html.indexOf("btn-label-keep");
        const shortcutsIdx = html.indexOf('aria-label="Keyboard shortcuts"');
        expect(newIdx).toBeGreaterThan(-1);
        expect(shortcutsIdx).toBeGreaterThan(newIdx);
      }
    });
  }

  it("does not duplicate the shortcuts trigger when a task is open in the desktop split pane", () => {
    const html = renderShell(
      { kind: "task", repo: "tuhdoo", displayId: "TUH-1", full: false },
      { activeTask: SAMPLE_TASK_DETAIL },
    );

    expect(countOccurrences(html, 'aria-label="Keyboard shortcuts"')).toBe(1);
    const splitIdx = html.indexOf('class="split-pane"');
    const shortcutsIdx = html.indexOf('aria-label="Keyboard shortcuts"');
    expect(splitIdx).toBeGreaterThan(-1);
    expect(shortcutsIdx).toBeGreaterThan(-1);
    expect(shortcutsIdx).toBeLessThan(splitIdx);
  });

  it("keeps the top-header shortcuts trigger visible and interactive when the sidebar is collapsed", () => {
    stubWindow({ maxWidthMatches: false, sidebarCollapsed: true });
    const html = renderShell({ kind: "now" });

    expect(html).toContain('class="app-shell sidebar-collapsed"');
    expect(html).toMatch(/<aside[^>]*class="sidebar"[^>]*inert=""/);
    expect(countOccurrences(html, 'aria-label="Keyboard shortcuts"')).toBe(1);

    const sidebarCloseIdx = html.indexOf("</aside>");
    const shortcutsIdx = html.indexOf('aria-label="Keyboard shortcuts"');
    expect(shortcutsIdx).toBeGreaterThan(sidebarCloseIdx);
  });

  it("hides the header shortcuts trigger on phone viewports and keeps MobileHeader clean", () => {
    stubWindow({ maxWidthMatches: true });
    const html = renderShell({ kind: "now" });

    expect(html).toContain('class="mobile-header"');
    expect(html).not.toContain('aria-label="Keyboard shortcuts"');
    expect(html).toContain('class="mobile-tabbar"');
  });

  it("reflects active and aria-expanded state in view headers and full-page TaskDetail when shortcuts are open", () => {
    const nowOpenHtml = renderToStaticMarkup(
      <NowView
        route={{ kind: "now" }}
        store={makeStore()}
        focusedTaskId={null}
        openTaskId={null}
        shortcutsOpen={true}
        onToggleShortcuts={() => {}}
        onVisualOrderChange={() => {}}
        onToggleSidebar={() => {}}
        onOpenCapture={() => {}}
        onOpenTask={() => {}}
        onFocusTask={() => {}}
        onAnswerTask={() => {}}
        onMoveStatus={() => {}}
        onNavigate={() => {}}
      />,
    );
    expect(nowOpenHtml).toMatch(
      /class="icon-btn header-shortcuts-btn active"[^>]*aria-label="Keyboard shortcuts"[^>]*aria-haspopup="dialog"[^>]*aria-expanded="true"/,
    );

    const settingsOpenHtml = renderToStaticMarkup(
      <SettingsView
        route={{ kind: "settings" }}
        store={makeStore()}
        appearance={BASE_APPEARANCE}
        overlayResetKey={0}
        shortcutsOpen={true}
        onToggleShortcuts={() => {}}
        onUpdateAppearance={() => {}}
        onNavigate={() => {}}
        onToggleSidebar={() => {}}
        onOpenAttachRepo={() => {}}
        onRetrySync={() => {}}
        onPatchRepo={async () => SAMPLE_REPO}
        onMoveRepo={() => {}}
        onReorderRepos={() => {}}
        onResetRepoOrder={() => {}}
        onUpsertLabel={async () => ({
          repo_id: "tuhdoo",
          name: "ux",
          color: "#10b981",
          task_count: 0,
        })}
        onDeleteLabel={async () => {}}
        onSignOut={() => {}}
        onPushToast={() => {}}
        onPushErrorToast={() => {}}
      />,
    );
    expect(settingsOpenHtml).toMatch(
      /class="icon-btn header-shortcuts-btn active"[^>]*aria-label="Keyboard shortcuts"[^>]*aria-haspopup="dialog"[^>]*aria-expanded="true"/,
    );

    const fullTaskOpenHtml = renderToStaticMarkup(
      <TaskDetail
        mode="full"
        task={SAMPLE_TASK_DETAIL}
        notFound={false}
        missingDisplayId="TUH-1"
        missingRepoId="tuhdoo"
        allTasks={[SAMPLE_TASK]}
        repos={[SAMPLE_REPO]}
        labelsCatalog={[]}
        scope="all"
        visualTaskIds={[SAMPLE_TASK.id]}
        overlayResetKey={0}
        controllerRef={{ current: null }}
        onClose={() => {}}
        onToggleFull={() => {}}
        onStepTask={() => {}}
        onOpenTask={() => {}}
        onOpenPicker={() => {}}
        onRequestStatusChange={() => {}}
        onReleaseClaim={() => {}}
        onCopyTaskLink={() => {}}
        onSearchMissing={() => {}}
        onNavigate={() => {}}
        onPatchTask={async () => true}
        onAddTaskNote={async () => ({})}
        onPostAndMarkReady={async () => true}
        onPushErrorToast={() => {}}
        shortcutsOpen={true}
        onToggleShortcuts={() => {}}
      />,
    );
    expect(fullTaskOpenHtml).toMatch(
      /class="icon-btn header-shortcuts-btn active"[^>]*aria-label="Keyboard shortcuts"[^>]*aria-haspopup="dialog"[^>]*aria-expanded="true"/,
    );
  });
});
