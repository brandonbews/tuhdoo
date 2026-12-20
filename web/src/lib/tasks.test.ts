import { describe, expect, it } from "vitest";
import type { TaskDetail, TaskView } from "../types";
import {
  INBOX_PREVIEW_SHOWN,
  UP_NEXT_SHOWN,
  buildBoardColumns,
  buildTaskTimeline,
  classifyDoneBucket,
  createEditableField,
  deriveNowViewModel,
  filterActiveTasks,
  getAgentsLiveTasks,
  getBoardVisualOrderIds,
  getDoneTodayTasks,
  getEpicActiveAgents,
  getInboxTasks,
  getListVisualOrderIds,
  getNowVisualOrderIds,
  groupDoneTasks,
  groupEpicTasks,
  groupTasks,
  isEditableFieldDirty,
  isSameLocalCalendarDay,
  nextBoardColumnStatus,
  reconcileEditableField,
  resolveFieldKeepMine,
  resolveFieldUseTheirs,
  selectVisualRange,
  sortNeedsYouTasks,
  sortTasks,
  stepVisualFocus,
} from "./tasks";

function makeTask(overrides: Partial<TaskView> = {}): TaskView {
  return {
    repo_id: "seed-repo",
    id: "01TASK00000000000000000001",
    seq: 1,
    display_id: "SEE-1",
    title: "Test task",
    description: "",
    status: "ready",
    priority: 2,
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

describe("filterActiveTasks", () => {
  const sample: TaskView[] = [
    makeTask({ id: "t-ready", status: "ready", priority: 1, labels: ["web", "api"], epic_id: "ep1" }),
    makeTask({
      id: "t-prog",
      status: "in_progress",
      priority: 0,
      labels: ["web"],
      epic_id: "ep1",
      active_agent: { name: "claude", machine: "mbp", started_at: 1_500 },
    }),
    makeTask({ id: "t-blocked", status: "blocked", priority: null, labels: ["api"], epic_id: null }),
    makeTask({ id: "t-hold", status: "on_hold", priority: 2, labels: ["web"] }),
    makeTask({ id: "t-inbox", status: "inbox", priority: 1 }),
    makeTask({ id: "t-done", status: "done", priority: 0 }),
  ];

  it("includes only ready, in_progress, blocked by default, and adds on_hold on board when enabled", () => {
    expect(
      filterActiveTasks(sample, { layout: "board", showHoldCol: false }).map((t) => t.id),
    ).toEqual(["t-ready", "t-prog", "t-blocked"]);

    expect(
      filterActiveTasks(sample, { layout: "board", showHoldCol: true }).map((t) => t.id),
    ).toEqual(["t-ready", "t-prog", "t-blocked", "t-hold"]);

    expect(
      filterActiveTasks(sample, { layout: "list", showHoldCol: true }).map((t) => t.id),
    ).toEqual(["t-ready", "t-prog", "t-blocked"]);
  });

  it("applies AND across multiple labels, OR within priority/epic, agent, blocked, and searchMatchedIds", () => {
    expect(
      filterActiveTasks(sample, {
        layout: "list",
        showHoldCol: false,
        label: ["web", "api"],
      }).map((t) => t.id),
    ).toEqual(["t-ready"]);

    expect(
      filterActiveTasks(sample, {
        layout: "list",
        showHoldCol: false,
        priority: ["urgent", "none"],
      }).map((t) => t.id),
    ).toEqual(["t-prog", "t-blocked"]);

    expect(
      filterActiveTasks(sample, {
        layout: "list",
        showHoldCol: false,
        epic: ["none"],
      }).map((t) => t.id),
    ).toEqual(["t-blocked"]);

    expect(
      filterActiveTasks(sample, {
        layout: "list",
        showHoldCol: false,
        agent: true,
      }).map((t) => t.id),
    ).toEqual(["t-prog"]);

    expect(
      filterActiveTasks(sample, {
        layout: "list",
        showHoldCol: false,
        blocked: true,
      }).map((t) => t.id),
    ).toEqual(["t-blocked"]);

    expect(
      filterActiveTasks(sample, {
        layout: "list",
        showHoldCol: false,
        searchMatchedIds: new Set(["t-ready", "t-done"]),
      }).map((t) => t.id),
    ).toEqual(["t-ready"]);
  });
});

describe("sortTasks and groupTasks", () => {
  const tasks: TaskView[] = [
    makeTask({ id: "a", priority: null, updated_at: 9_000, created_at: 100, status: "ready" }),
    makeTask({ id: "b", priority: 1, updated_at: 3_000, created_at: 500, status: "in_progress", epic_id: "e1", epic_display_id: "SEE-E1", epic_title: "Alpha" }),
    makeTask({ id: "c", priority: 1, updated_at: 7_000, created_at: 200, status: "blocked", epic_id: "e2", epic_display_id: "SEE-E2", epic_title: "Beta" }),
    makeTask({ id: "d", priority: 0, updated_at: 1_000, created_at: 400, status: "ready", epic_id: "e1", epic_display_id: "SEE-E1", epic_title: "Alpha" }),
  ];

  it("sorts by priority (null last) then updated_at desc by default", () => {
    expect(sortTasks(tasks, "priority").map((t) => t.id)).toEqual(["d", "c", "b", "a"]);
    expect(sortTasks(tasks, "updated").map((t) => t.id)).toEqual(["a", "c", "b", "d"]);
    expect(sortTasks(tasks, "created").map((t) => t.id)).toEqual(["b", "d", "c", "a"]);
  });

  it("groups by status, priority, epic (No epic last), and none", () => {
    const sorted = sortTasks(tasks, "priority");
    expect(groupTasks(sorted, "status").map((g) => [g.key, g.items.map((t) => t.id)])).toEqual([
      ["status:in_progress", ["b"]],
      ["status:blocked", ["c"]],
      ["status:ready", ["d", "a"]],
    ]);
    expect(groupTasks(sorted, "priority").map((g) => g.label)).toEqual([
      "Urgent",
      "High",
      "No priority",
    ]);
    expect(groupTasks(sorted, "epic").map((g) => [g.epicDisplayId, g.label])).toEqual([
      ["SEE-E1", "Alpha"],
      ["SEE-E2", "Beta"],
      [null, "No epic"],
    ]);
    expect(groupTasks(sorted, "none")).toHaveLength(1);
  });
});

describe("visual order navigation and board movement", () => {
  const tasks: TaskView[] = [
    makeTask({ id: "r1", status: "ready", priority: 0, updated_at: 500 }),
    makeTask({ id: "r2", status: "ready", priority: 1, updated_at: 400 }),
    makeTask({ id: "p1", status: "in_progress", priority: 0, updated_at: 600 }),
    makeTask({ id: "b1", status: "blocked", priority: 1, updated_at: 300 }),
  ];

  it("walks board columns top-to-bottom, left-to-right", () => {
    const cols = buildBoardColumns(sortTasks(tasks, "priority"), false);
    const ids = getBoardVisualOrderIds(cols);
    expect(ids).toEqual(["r1", "r2", "p1", "b1"]);
    expect(stepVisualFocus(ids, null, 1)).toBe("r1");
    expect(stepVisualFocus(ids, "r1", 1)).toBe("r2");
    expect(stepVisualFocus(ids, "r2", 1)).toBe("p1");
    expect(stepVisualFocus(ids, "b1", 1)).toBe("b1");
    expect(stepVisualFocus(ids, "p1", -1)).toBe("r2");
  });

  it("skips collapsed list groups and supports Shift+click ranges", () => {
    const groups = groupTasks(sortTasks(tasks, "priority"), "status");
    const ids = getListVisualOrderIds(groups, new Set(["status:blocked"]));
    expect(ids).toEqual(["p1", "r1", "r2"]);
    expect(selectVisualRange(ids, "r2", "p1")).toEqual(["p1", "r1", "r2"]);
  });

  it("computes adjacent board column statuses respecting Hold visibility", () => {
    expect(nextBoardColumnStatus("ready", -1, false)).toBeNull();
    expect(nextBoardColumnStatus("ready", 1, false)).toBe("in_progress");
    expect(nextBoardColumnStatus("blocked", 1, false)).toBeNull();
    expect(nextBoardColumnStatus("blocked", 1, true)).toBe("on_hold");
    expect(nextBoardColumnStatus("on_hold", -1, true)).toBe("blocked");
  });
});

describe("buildTaskTimeline", () => {
  it("emits only created, claimed, closed events plus notes in chronological order", () => {
    const task: TaskDetail = {
      ...makeTask({
        id: "t1",
        display_id: "SEE-4",
        status: "done",
        created_at: 100,
        active_agent: { name: "codex", machine: "mbp", started_at: 200 },
        closed_at: 400,
      }),
      notes: [
        {
          id: "n2",
          entity_id: "t1",
          actor: "you",
          is_agent: false,
          body: "LGTM",
          created_at: 350,
        },
        {
          id: "n1",
          entity_id: "t1",
          actor: "codex",
          is_agent: true,
          body: "Implemented",
          created_at: 250,
        },
      ],
    };

    const timeline = buildTaskTimeline(task);
    expect(timeline.map((item) => (item.kind === "event" ? item.text : item.note.id))).toEqual([
      "Created SEE-4",
      "Claimed by codex on mbp",
      "n1",
      "n2",
      "Closed SEE-4",
    ]);

    const cancelled: TaskDetail = {
      ...makeTask({
        id: "t2",
        display_id: "SEE-5",
        status: "cancelled",
        created_at: 100,
        closed_at: 200,
      }),
      notes: [],
    };
    expect(buildTaskTimeline(cancelled).map((i) => (i.kind === "event" ? i.text : ""))).toEqual([
      "Created SEE-5",
      "Cancelled SEE-5",
    ]);
  });
});

describe("concurrent-edit field reconciliation", () => {
  it("updates untouched fields silently on server refresh", () => {
    const initial = createEditableField("Original");
    const updated = reconcileEditableField(initial, "Changed remotely");
    expect(updated.draft).toBe("Changed remotely");
    expect(updated.baseline).toBe("Changed remotely");
    expect(updated.conflictServerValue).toBeNull();
  });

  it("never overwrites a field being edited and supports Use theirs / Keep mine", () => {
    let field = createEditableField("Original");
    field = { ...field, editing: true, draft: "My local draft" };
    expect(isEditableFieldDirty(field)).toBe(true);

    const conflicted = reconcileEditableField(field, "Remote edit");
    expect(conflicted.draft).toBe("My local draft");
    expect(conflicted.conflictServerValue).toBe("Remote edit");

    const theirs = resolveFieldUseTheirs(conflicted);
    expect(theirs.draft).toBe("Remote edit");
    expect(theirs.baseline).toBe("Remote edit");
    expect(theirs.conflictServerValue).toBeNull();
    expect(isEditableFieldDirty(theirs)).toBe(false);

    const mine = resolveFieldKeepMine(conflicted);
    expect(mine.draft).toBe("My local draft");
    expect(mine.baseline).toBe("Remote edit");
    expect(mine.conflictServerValue).toBeNull();
    expect(isEditableFieldDirty(mine)).toBe(true);
  });

  it("preserves unsaved draft and avoids false conflict when failed save leaves server value unchanged", () => {
    const edited = {
      ...createEditableField("Original"),
      editing: false,
      draft: "Unsaved draft after blur",
    };
    expect(isEditableFieldDirty(edited)).toBe(true);

    const afterRollback = reconcileEditableField(edited, "Original");
    expect(afterRollback.draft).toBe("Unsaved draft after blur");
    expect(afterRollback.baseline).toBe("Original");
    expect(afterRollback.conflictServerValue).toBeNull();
    expect(isEditableFieldDirty(afterRollback)).toBe(true);
  });

  it("clears conflict when server value converges to user draft", () => {
    const conflicted = {
      draft: "Same text",
      baseline: "Old",
      editing: true,
      conflictServerValue: "Other remote",
    };
    const converged = reconcileEditableField(conflicted, "Same text");
    expect(converged.conflictServerValue).toBeNull();
    expect(converged.baseline).toBe("Same text");
  });
});

describe("Now and Inbox derivations", () => {
  it("sorts Needs you strictly by priority (null last), then oldest updated_at first", () => {
    const tasks: TaskView[] = [
      makeTask({ id: "b-none-old", status: "blocked", priority: null, updated_at: 100 }),
      makeTask({ id: "b-p1-new", status: "blocked", priority: 1, updated_at: 500 }),
      makeTask({ id: "b-p1-old", status: "blocked", priority: 1, updated_at: 200 }),
      makeTask({ id: "b-p0-new", status: "blocked", priority: 0, updated_at: 900 }),
      makeTask({ id: "b-p0-old", status: "blocked", priority: 0, updated_at: 300 }),
      makeTask({ id: "ready-urgent", status: "ready", priority: 0, updated_at: 50 }),
    ];

    expect(sortNeedsYouTasks(tasks).map((t) => t.id)).toEqual([
      "b-p0-old",
      "b-p0-new",
      "b-p1-old",
      "b-p1-new",
      "b-none-old",
    ]);
  });

  it("filters Agents live to claimed non-blocked tasks, ordered longest-running first", () => {
    const tasks: TaskView[] = [
      makeTask({
        id: "live-newer",
        status: "in_progress",
        active_agent: { name: "claude", machine: "mbp", started_at: 5_000 },
      }),
      makeTask({
        id: "live-older",
        status: "in_progress",
        active_agent: { name: "codex", machine: "vps", started_at: 2_000 },
      }),
      makeTask({
        id: "blocked-claimed",
        status: "blocked",
        active_agent: { name: "codex", machine: "vps", started_at: 1_000 },
      }),
      makeTask({ id: "unclaimed", status: "in_progress", active_agent: null }),
    ];

    expect(getAgentsLiveTasks(tasks).map((t) => t.id)).toEqual(["live-older", "live-newer"]);
  });

  it("checks Done today against the local calendar day for done and cancelled tasks", () => {
    const todayNoon = new Date(2026, 5, 15, 12, 0, 0).getTime();
    const todayStart = new Date(2026, 5, 15, 0, 0, 1).getTime();
    const todayLate = new Date(2026, 5, 15, 23, 59, 59).getTime();
    const yesterdayEnd = new Date(2026, 5, 14, 23, 59, 59).getTime();
    const tomorrowStart = new Date(2026, 5, 16, 0, 0, 0).getTime();

    expect(isSameLocalCalendarDay(todayStart, todayNoon)).toBe(true);
    expect(isSameLocalCalendarDay(todayLate, todayNoon)).toBe(true);
    expect(isSameLocalCalendarDay(yesterdayEnd, todayNoon)).toBe(false);
    expect(isSameLocalCalendarDay(tomorrowStart, todayNoon)).toBe(false);
    expect(isSameLocalCalendarDay(null, todayNoon)).toBe(false);

    const tasks: TaskView[] = [
      makeTask({ id: "done-today-1", status: "done", closed_at: todayStart }),
      makeTask({ id: "cancelled-today", status: "cancelled", closed_at: todayLate }),
      makeTask({ id: "done-yesterday", status: "done", closed_at: yesterdayEnd }),
      makeTask({ id: "done-no-ts", status: "done", closed_at: null }),
      makeTask({ id: "ready-with-ts", status: "ready", closed_at: todayNoon }),
    ];

    expect(getDoneTodayTasks(tasks, todayNoon).map((t) => t.id)).toEqual([
      "cancelled-today",
      "done-today-1",
    ]);
  });

  it("orders inbox tasks newest first and keeps Now counts consistent with unsliced lists", () => {
    const todayNoon = new Date(2026, 5, 15, 12, 0, 0).getTime();
    const tasks: TaskView[] = [
      makeTask({ id: "blk-1", status: "blocked", priority: 1, updated_at: 500 }),
      makeTask({
        id: "ag-1",
        status: "in_progress",
        active_agent: { name: "codex", machine: "box", started_at: 1_000 },
      }),
      ...Array.from({ length: 7 }, (_, i) =>
        makeTask({ id: `r-${i}`, status: "ready", priority: 2, updated_at: 100 + i }),
      ),
      ...Array.from({ length: 5 }, (_, i) =>
        makeTask({ id: `in-${i}`, status: "inbox", created_at: 100 + i }),
      ),
      makeTask({ id: "done-1", status: "done", closed_at: todayNoon }),
    ];

    expect(getInboxTasks(tasks).map((t) => t.id)).toEqual(["in-4", "in-3", "in-2", "in-1", "in-0"]);

    const model = deriveNowViewModel(tasks, todayNoon);
    expect(model.needs.length).toBe(1);
    expect(model.live.length).toBe(1);
    expect(model.ready.length).toBe(7);
    expect(model.upNext.length).toBe(UP_NEXT_SHOWN);
    expect(model.inbox.length).toBe(5);
    expect(model.inboxPreview.length).toBe(INBOX_PREVIEW_SHOWN);
    expect(model.doneToday.length).toBe(1);

    const visualIds = getNowVisualOrderIds(model);
    expect(visualIds[0]).toBe("blk-1");
    expect(visualIds[1]).toBe("ag-1");
    expect(visualIds).toHaveLength(1 + 1 + UP_NEXT_SHOWN + INBOX_PREVIEW_SHOWN + 1);

    // Deduplicates a task appearing in both Agents live and Up next (claimed + ready)
    const claimedReady = makeTask({
      id: "claimed-ready",
      status: "ready",
      priority: 0,
      active_agent: { name: "codex", machine: "box", started_at: 2_000 },
    });
    const dedupModel = deriveNowViewModel([claimedReady], todayNoon);
    expect(dedupModel.live.map((t) => t.id)).toEqual(["claimed-ready"]);
    expect(dedupModel.upNext.map((t) => t.id)).toEqual(["claimed-ready"]);
    expect(getNowVisualOrderIds(dedupModel)).toEqual(["claimed-ready"]);
  });
});

describe("Done local-time date grouping", () => {
  it("groups done and cancelled tasks into Today, This week, and Earlier in local time", () => {
    const now = new Date(2026, 5, 15, 14, 30, 0).getTime();
    const todayEarly = new Date(2026, 5, 15, 0, 5, 0).getTime();
    const todayRecent = new Date(2026, 5, 15, 14, 0, 0).getTime();
    const yesterday = new Date(2026, 5, 14, 23, 55, 0).getTime();
    const sevenDaysAgoStart = new Date(2026, 5, 8, 0, 0, 0).getTime();
    const eightDaysAgo = new Date(2026, 5, 7, 23, 59, 59).getTime();

    expect(classifyDoneBucket(todayEarly, now)).toBe("today");
    expect(classifyDoneBucket(todayRecent, now)).toBe("today");
    expect(classifyDoneBucket(yesterday, now)).toBe("week");
    expect(classifyDoneBucket(sevenDaysAgoStart, now)).toBe("week");
    expect(classifyDoneBucket(eightDaysAgo, now)).toBe("earlier");
    expect(classifyDoneBucket(null, now)).toBe("earlier");

    const tasks = [
      makeTask({ id: "open", status: "ready", closed_at: todayRecent }),
      makeTask({ id: "t-early", status: "done", closed_at: todayEarly }),
      makeTask({ id: "t-recent", status: "cancelled", closed_at: todayRecent }),
      makeTask({ id: "w-yest", status: "done", closed_at: yesterday }),
      makeTask({ id: "w-edge", status: "done", closed_at: sevenDaysAgoStart }),
      makeTask({ id: "e-old", status: "done", closed_at: eightDaysAgo }),
      makeTask({ id: "e-null", status: "done", closed_at: null, updated_at: 999 }),
    ];

    const groups = groupDoneTasks(tasks, now);
    expect(groups.map((g) => g.label)).toEqual(["Today", "This week", "Earlier"]);
    expect(groups[0].items.map((t) => t.id)).toEqual(["t-recent", "t-early"]);
    expect(groups[1].items.map((t) => t.id)).toEqual(["w-yest", "w-edge"]);
    expect(groups[2].items.map((t) => t.id)).toEqual(["e-old", "e-null"]);
  });

  it("omits empty date buckets", () => {
    const now = new Date(2026, 5, 15, 12, 0, 0).getTime();
    const groups = groupDoneTasks(
      [makeTask({ id: "only-today", status: "done", closed_at: now - 1000 })],
      now,
    );
    expect(groups.map((g) => g.label)).toEqual(["Today"]);
    expect(groups[0].items.map((t) => t.id)).toEqual(["only-today"]);
  });
});

describe("epic active agent derivation and task grouping", () => {
  it("derives active agents exclusively from child tasks active_agent claims", () => {
    const tasks = [
      makeTask({
        id: "t1",
        epic_id: "epic-a",
        status: "in_progress",
        active_agent: { name: "claude-2", machine: "box", started_at: 2000 },
      }),
      makeTask({
        id: "t2",
        epic_id: "epic-a",
        status: "ready",
        active_agent: null,
      }),
      makeTask({
        id: "t3",
        epic_id: "epic-a",
        status: "blocked",
        active_agent: { name: "claude-1", machine: "mac", started_at: 1000 },
      }),
      makeTask({
        id: "t4",
        epic_id: "epic-b",
        status: "in_progress",
        active_agent: { name: "other-agent", machine: "srv", started_at: 500 },
      }),
    ];

    const agentsA = getEpicActiveAgents("epic-a", tasks);
    expect(agentsA.map((t) => [t.id, t.active_agent?.name])).toEqual([
      ["t3", "claude-1"],
      ["t1", "claude-2"],
    ]);

    expect(getEpicActiveAgents("epic-c", tasks)).toEqual([]);
  });

  it("groups epic child tasks by status in visual priority order", () => {
    const groups = groupEpicTasks([
      makeTask({ id: "d1", status: "done", priority: 1 }),
      makeTask({ id: "r1", status: "ready", priority: 2 }),
      makeTask({ id: "p1", status: "in_progress", priority: 0 }),
      makeTask({ id: "b1", status: "blocked", priority: 1 }),
    ]);
    expect(groups.map((g) => g.status)).toEqual(["in_progress", "blocked", "ready", "done"]);
  });
});
