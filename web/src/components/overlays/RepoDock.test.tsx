import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildDockScopes } from "../../lib/repoOrder";
import { computeRepoActivity } from "../../lib/store";
import type { RepoView, TaskView } from "../../types";
import {
  CLOSED_REPO_DOCK,
  RepoDockContent,
  buildRepoDockItems,
  openRepoDockPeek,
  reconcileRepoDockState,
  reduceRepoDockKeyDown,
  reduceRepoDockKeyUp,
  type RepoDockKeyContext,
  type RepoDockState,
} from "./RepoDock";

function makeRepo(id: string, name: string, prefix: string, color: string | null = null): RepoView {
  return {
    id,
    name,
    local_path: `/tmp/${id}`,
    prefix,
    color,
    ledger_remote: null,
    labels: [],
    sync: { head_oid: null, last_synced_at: null, last_error: null },
  };
}

function makeTask(overrides: Partial<TaskView> = {}): TaskView {
  return {
    repo_id: "alpha",
    id: "01TASK00000000000000000001",
    seq: 1,
    display_id: "ALP-1",
    title: "Test task",
    description: "",
    status: "ready",
    priority: 1,
    epic_id: null,
    epic_display_id: null,
    epic_title: null,
    epic_color: null,
    blocked_reason: null,
    blocked_by: [],
    labels: [],
    active_agent: null,
    created_at: 1_000,
    updated_at: 2_000,
    closed_at: null,
    note_count: 0,
    latest_note: null,
    ...overrides,
  };
}

const REPOS = [
  makeRepo("alpha", "Alpha", "ALP", "#2fe884"),
  makeRepo("beta", "Beta", "BET", "#7c8aff"),
  makeRepo("gamma", "Gamma", "GAM", null),
];

function makeCtx(overrides: Partial<RepoDockKeyContext> = {}): RepoDockKeyContext {
  return {
    canOpen: true,
    currentScope: "alpha",
    buildScopes: () => buildDockScopes(REPOS, "alpha", ["alpha", "beta"]),
    ...overrides,
  };
}

describe("RepoDock hold-and-step state machine", () => {
  it("opens on Alt+ArrowRight at slot 1 (previous MRU), wraps cleanly, and commits on Alt keyup", () => {
    const buildScopes = vi.fn(() => ["alpha", "beta", "all", "gamma"]);
    const ctx = makeCtx({ buildScopes });

    // Open and step +1 -> beta (index 1)
    let t = reduceRepoDockKeyDown(
      CLOSED_REPO_DOCK,
      { key: "ArrowRight", altKey: true },
      ctx,
    );
    expect(t.consumed).toBe(true);
    expect(t.peekAction).toBe("cancel");
    expect(t.state).toEqual({
      open: true,
      mode: "hold",
      scopes: ["alpha", "beta", "all", "gamma"],
      activeIndex: 1,
    });
    expect(buildScopes).toHaveBeenCalledTimes(1);

    // Step +1 again -> all (index 2); does NOT call buildScopes again (frozen while open)
    t = reduceRepoDockKeyDown(t.state, { key: "ArrowRight", altKey: true }, ctx);
    expect(t.consumed).toBe(true);
    expect(t.state.open && t.state.activeIndex).toBe(2);
    expect(buildScopes).toHaveBeenCalledTimes(1);

    // Step +1 -> gamma (index 3), then wrap to alpha (index 0)
    t = reduceRepoDockKeyDown(t.state, { key: "ArrowRight", altKey: true }, ctx);
    expect(t.state.open && t.state.activeIndex).toBe(3);
    t = reduceRepoDockKeyDown(t.state, { key: "ArrowRight", altKey: true }, ctx);
    expect(t.state.open && t.state.activeIndex).toBe(0);

    // Step -1 -> wraps back to gamma (index 3)
    t = reduceRepoDockKeyDown(t.state, { key: "ArrowLeft", altKey: true }, ctx);
    expect(t.state.open && t.state.activeIndex).toBe(3);

    // Tab / Shift+Tab also step while holding Alt
    t = reduceRepoDockKeyDown(t.state, { key: "Tab", altKey: true }, ctx);
    expect(t.state.open && t.state.activeIndex).toBe(0);
    t = reduceRepoDockKeyDown(t.state, { key: "Tab", altKey: true, shiftKey: true }, ctx);
    expect(t.state.open && t.state.activeIndex).toBe(3);

    // Releasing Alt commits "gamma" and closes
    const up = reduceRepoDockKeyUp(t.state, { key: "Alt" });
    expect(up.consumed).toBe(true);
    expect(up.commitScope).toBe("gamma");
    expect(up.state).toEqual(CLOSED_REPO_DOCK);
  });

  it("steps from currentScope's index when MRU is empty (base order)", () => {
    const ctx = makeCtx({
      currentScope: "alpha",
      buildScopes: () => buildDockScopes(REPOS, "alpha", []),
    });
    // Base order is ["all", "alpha", "beta", "gamma"]; alpha is index 1 -> ArrowRight lands on beta (index 2)
    const right = reduceRepoDockKeyDown(
      CLOSED_REPO_DOCK,
      { key: "ArrowRight", altKey: true },
      ctx,
    );
    expect(right.state).toEqual({
      open: true,
      mode: "hold",
      scopes: ["all", "alpha", "beta", "gamma"],
      activeIndex: 2,
    });

    // ArrowLeft from alpha (index 1) lands on "all" (index 0)
    const left = reduceRepoDockKeyDown(
      CLOSED_REPO_DOCK,
      { key: "ArrowLeft", altKey: true },
      ctx,
    );
    expect(left.state.open && left.state.activeIndex).toBe(0);
  });

  it("cancels cleanly on Escape so subsequent Alt keyup does not commit", () => {
    const ctx = makeCtx();
    const opened = reduceRepoDockKeyDown(
      CLOSED_REPO_DOCK,
      { key: "ArrowRight", altKey: true },
      ctx,
    );
    expect(opened.state.open).toBe(true);

    const escaped = reduceRepoDockKeyDown(opened.state, { key: "Escape", altKey: true }, ctx);
    expect(escaped.consumed).toBe(true);
    expect(escaped.commitScope).toBeUndefined();
    expect(escaped.state).toEqual(CLOSED_REPO_DOCK);

    const up = reduceRepoDockKeyUp(escaped.state, { key: "Alt" });
    expect(up.commitScope).toBeUndefined();
    expect(up.state).toEqual(CLOSED_REPO_DOCK);
  });

  it("starts peek timer on fresh Alt keydown, ignores Alt repeat, and cancels peek on unrelated keys or Alt keyup", () => {
    const ctx = makeCtx();

    const altDown = reduceRepoDockKeyDown(CLOSED_REPO_DOCK, { key: "Alt", altKey: true }, ctx);
    expect(altDown.consumed).toBe(false);
    expect(altDown.peekAction).toBe("start");
    expect(altDown.state).toEqual(CLOSED_REPO_DOCK);

    // OS repeat of Alt must not cancel the running peek timer
    const altRepeat = reduceRepoDockKeyDown(
      CLOSED_REPO_DOCK,
      { key: "Alt", altKey: true, repeat: true },
      ctx,
    );
    expect(altRepeat.peekAction).toBeUndefined();

    // Unrelated combo (e.g. Option+c or Shift) cancels peek immediately
    const otherKey = reduceRepoDockKeyDown(
      CLOSED_REPO_DOCK,
      { key: "c", altKey: true },
      ctx,
    );
    expect(otherKey.peekAction).toBe("cancel");
    expect(otherKey.consumed).toBe(false);

    // Releasing Alt before 250ms cancels peek without committing
    const altUp = reduceRepoDockKeyUp(CLOSED_REPO_DOCK, { key: "Alt" });
    expect(altUp.peekAction).toBe("cancel");
    expect(altUp.commitScope).toBeUndefined();

    // Firing peek after 250ms opens hold mode at current scope (index 0)
    const peeked = openRepoDockPeek(CLOSED_REPO_DOCK, ctx);
    expect(peeked).toEqual({
      open: true,
      mode: "hold",
      scopes: ["alpha", "beta", "all", "gamma"],
      activeIndex: 0,
    });
  });

  it("ignores Alt+Shift+Arrow and Meta/Ctrl+Alt+Arrow combos", () => {
    const ctx = makeCtx();
    for (const ev of [
      { key: "ArrowRight", altKey: true, shiftKey: true },
      { key: "ArrowRight", altKey: true, metaKey: true },
      { key: "ArrowRight", altKey: true, ctrlKey: true },
      { key: "Alt", altKey: true, ctrlKey: true },
      { key: "Alt", altKey: true, metaKey: true },
      { key: "Alt", altKey: true, shiftKey: true },
      { key: "AltGraph" },
    ]) {
      const res = reduceRepoDockKeyDown(CLOSED_REPO_DOCK, ev, ctx);
      expect(res.state).toEqual(CLOSED_REPO_DOCK);
      expect(res.consumed).toBe(false);
      expect(res.peekAction).toBe("cancel");
    }
  });
});

describe("RepoDock toggle mode (backslash)", () => {
  it("opens on backslash, navigates with arrows or h/l, commits on Enter, and cancels on Escape or backslash", () => {
    const ctx = makeCtx();
    let t = reduceRepoDockKeyDown(CLOSED_REPO_DOCK, { key: "\\" }, ctx);
    expect(t.consumed).toBe(true);
    expect(t.state).toEqual({
      open: true,
      mode: "toggle",
      scopes: ["alpha", "beta", "all", "gamma"],
      activeIndex: 0,
    });

    // Alt keyup does nothing in toggle mode
    const up = reduceRepoDockKeyUp(t.state, { key: "Alt" });
    expect(up.state).toBe(t.state);
    expect(up.commitScope).toBeUndefined();

    // Navigate right with l and ArrowRight, left with h
    t = reduceRepoDockKeyDown(t.state, { key: "l" }, ctx);
    expect(t.state.open && t.state.activeIndex).toBe(1);
    t = reduceRepoDockKeyDown(t.state, { key: "ArrowRight" }, ctx);
    expect(t.state.open && t.state.activeIndex).toBe(2);
    t = reduceRepoDockKeyDown(t.state, { key: "h" }, ctx);
    expect(t.state.open && t.state.activeIndex).toBe(1);

    // Commit on Enter
    const committed = reduceRepoDockKeyDown(t.state, { key: "Enter" }, ctx);
    expect(committed.consumed).toBe(true);
    expect(committed.commitScope).toBe("beta");
    expect(committed.state).toEqual(CLOSED_REPO_DOCK);

    // Re-open and cancel on second backslash
    const reopened = reduceRepoDockKeyDown(CLOSED_REPO_DOCK, { key: "\\" }, ctx);
    const closedBySlash = reduceRepoDockKeyDown(reopened.state, { key: "\\" }, ctx);
    expect(closedBySlash.consumed).toBe(true);
    expect(closedBySlash.commitScope).toBeUndefined();
    expect(closedBySlash.state).toEqual(CLOSED_REPO_DOCK);
  });

  it("closes without consuming Cmd+K so CommandPalette can take over", () => {
    const ctx = makeCtx();
    const opened = reduceRepoDockKeyDown(CLOSED_REPO_DOCK, { key: "\\" }, ctx);
    const cmdK = reduceRepoDockKeyDown(opened.state, { key: "k", metaKey: true }, ctx);
    expect(cmdK.state).toEqual(CLOSED_REPO_DOCK);
    expect(cmdK.consumed).toBe(false);
    expect(cmdK.commitScope).toBeUndefined();
  });
});

describe("RepoDock guards", () => {
  it("never opens when canOpen is false, during IME composition, or with 0 repos", () => {
    const blockedCtx = makeCtx({ canOpen: false });
    expect(
      reduceRepoDockKeyDown(CLOSED_REPO_DOCK, { key: "ArrowRight", altKey: true }, blockedCtx)
        .state,
    ).toEqual(CLOSED_REPO_DOCK);
    expect(
      reduceRepoDockKeyDown(CLOSED_REPO_DOCK, { key: "\\" }, blockedCtx).state,
    ).toEqual(CLOSED_REPO_DOCK);
    expect(openRepoDockPeek(CLOSED_REPO_DOCK, blockedCtx)).toEqual(CLOSED_REPO_DOCK);

    const imeCtx = makeCtx();
    expect(
      reduceRepoDockKeyDown(
        CLOSED_REPO_DOCK,
        { key: "ArrowRight", altKey: true, isComposing: true },
        imeCtx,
      ).state,
    ).toEqual(CLOSED_REPO_DOCK);
    expect(
      reduceRepoDockKeyDown(CLOSED_REPO_DOCK, { key: "\\", keyCode: 229 }, imeCtx).state,
    ).toEqual(CLOSED_REPO_DOCK);

    const emptyCtx = makeCtx({ buildScopes: () => [] });
    expect(
      reduceRepoDockKeyDown(CLOSED_REPO_DOCK, { key: "ArrowRight", altKey: true }, emptyCtx).state,
    ).toEqual(CLOSED_REPO_DOCK);
    expect(reduceRepoDockKeyDown(CLOSED_REPO_DOCK, { key: "\\" }, emptyCtx).state).toEqual(
      CLOSED_REPO_DOCK,
    );
    expect(reduceRepoDockKeyDown(CLOSED_REPO_DOCK, { key: "Alt" }, emptyCtx).peekAction).toBe(
      "cancel",
    );
    expect(openRepoDockPeek(CLOSED_REPO_DOCK, emptyCtx)).toEqual(CLOSED_REPO_DOCK);
  });
  it("reconciles open dock state when a repo is detached via SSE", () => {
    const openState: RepoDockState = {
      open: true,
      mode: "hold",
      scopes: ["alpha", "beta", "all", "gamma"],
      activeIndex: 3, // gamma
    };

    // Detaching beta before activeIndex preserves selection on gamma at its new index
    const pruned = reconcileRepoDockState(openState, [REPOS[0], REPOS[2]]);
    expect(pruned).toEqual({
      open: true,
      mode: "hold",
      scopes: ["alpha", "all", "gamma"],
      activeIndex: 2,
    });

    // Detaching the highlighted repo itself clamps to a valid index
    const selectedDetached = reconcileRepoDockState(openState, [REPOS[0], REPOS[1]]);
    expect(selectedDetached).toEqual({
      open: true,
      mode: "hold",
      scopes: ["alpha", "beta", "all"],
      activeIndex: 2,
    });

    // Detaching the final repo closes the dock cleanly
    expect(reconcileRepoDockState(openState, [])).toEqual(CLOSED_REPO_DOCK);
  });
});

describe("RepoDock rendering & status pips", () => {
  it("computes blocked and active-agent pips per repo and aggregated for All repos", () => {
    const tasks: TaskView[] = [
      makeTask({ id: "t1", repo_id: "alpha", status: "blocked" }),
      makeTask({
        id: "t2",
        repo_id: "beta",
        status: "in_progress",
        active_agent: { name: "claude", machine: "mac", started_at: 1000 },
      }),
      makeTask({
        id: "t3",
        repo_id: "gamma",
        status: "done",
        active_agent: { name: "old", machine: "mac", started_at: 1000 },
      }),
    ];

    const activity = computeRepoActivity(tasks);
    const items = buildRepoDockItems(["all", "alpha", "beta", "gamma"], REPOS, activity);
    expect(items).toEqual([
      {
        scope: "all",
        name: "All repos",
        prefix: "ALL",
        color: null,
        hasBlocked: true,
        hasActiveAgent: true,
      },
      {
        scope: "alpha",
        name: "Alpha",
        prefix: "ALP",
        color: "#2fe884",
        hasBlocked: true,
        hasActiveAgent: false,
      },
      {
        scope: "beta",
        name: "Beta",
        prefix: "BET",
        color: "#7c8aff",
        hasBlocked: false,
        hasActiveAgent: true,
      },
      {
        scope: "gamma",
        name: "Gamma",
        prefix: "GAM",
        color: null,
        hasBlocked: false,
        hasActiveAgent: false,
      },
    ]);
  });

  it("renders focusable listbox with aria-activedescendant, tiles, status pips, and mode hints", () => {
    const activity = computeRepoActivity([
      makeTask({ id: "t1", repo_id: "alpha", status: "blocked" }),
      makeTask({
        id: "t2",
        repo_id: "beta",
        status: "in_progress",
        active_agent: { name: "agent", machine: "box", started_at: 1 },
      }),
    ]);
    const items = buildRepoDockItems(["alpha", "beta", "all"], REPOS, activity);

    const holdHtml = renderToStaticMarkup(
      <RepoDockContent
        mode="hold"
        items={items}
        activeScope="beta"
        currentScope="alpha"
        listId="dock"
        onCommit={() => {}}
      />,
    );
    expect(holdHtml).toContain('role="dialog"');
    expect(holdHtml).toContain('role="listbox"');
    expect(holdHtml).toContain('aria-activedescendant="dock-opt-1"');
    expect(holdHtml).toMatch(/role="listbox"[^>]*tabindex="-1"/i);
    expect(holdHtml).toContain("ALP");
    expect(holdHtml).toContain("BET");
    expect(holdHtml).toContain("ALL");
    expect(holdHtml).toContain("repo-dock-pip is-blocked");
    expect(holdHtml).toContain("repo-dock-pip is-live");
    expect(holdHtml).toContain("release");
    expect(holdHtml).toContain("⌥");

    const toggleState: Extract<RepoDockState, { open: true }> = {
      open: true,
      mode: "toggle",
      scopes: ["alpha", "beta", "all"],
      activeIndex: 0,
    };
    const toggleHtml = renderToStaticMarkup(
      <RepoDockContent
        mode={toggleState.mode}
        items={items}
        activeScope={toggleState.scopes[toggleState.activeIndex]}
        currentScope="alpha"
        listId="dock"
        onCommit={() => {}}
      />,
    );
    expect(toggleHtml).toContain("↵");
    expect(toggleHtml).toContain("switch");
    expect(toggleHtml).not.toContain("release");
  });

  it("displays bare repo names with full owner/repo tooltips and disambiguates colliding bare names", () => {
    const prefixedRepos = [
      makeRepo("tuh", "brandonbews/tuhdoo", "TUH", "#10b981"),
      makeRepo("api1", "brandonbews/API", "AP1", "#7c8aff"),
      makeRepo("api2", "acme/api", "AP2", null),
    ];

    const items = buildRepoDockItems(["tuh", "api1", "api2", "all"], prefixedRepos, {});
    expect(items.map((i) => ({ scope: i.scope, name: i.name, fullName: i.fullName }))).toEqual([
      { scope: "tuh", name: "tuhdoo", fullName: "brandonbews/tuhdoo" },
      { scope: "api1", name: "brandonbews/API", fullName: undefined },
      { scope: "api2", name: "acme/api", fullName: undefined },
      { scope: "all", name: "All repos", fullName: undefined },
    ]);

    const html = renderToStaticMarkup(
      <RepoDockContent
        mode="toggle"
        items={items}
        activeScope="tuh"
        currentScope="tuh"
        listId="dock-bare"
        onCommit={() => {}}
      />,
    );

    expect(html).toContain('title="brandonbews/tuhdoo"');
    expect(html).toContain('<span class="repo-dock-tile-name truncate">tuhdoo</span>');
    expect(html).toContain('<span class="repo-dock-tile-name truncate">brandonbews/API</span>');
    expect(html).toContain('<span class="repo-dock-tile-name truncate">acme/api</span>');
  });
});
