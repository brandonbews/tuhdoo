import { describe, expect, it } from "vitest";
import { BASE_PATH, epicRouteFor, formatRoute, parseRoute, type NavigableRoute } from "./router";

const BASES = ["", "/next"] as const;

const ROUND_TRIP_CASES: Array<{ label: string; route: NavigableRoute; expectedSuffix: string }> = [
  { label: "now", route: { kind: "now" }, expectedSuffix: "/now" },
  { label: "now with repo", route: { kind: "now", repo: "all" }, expectedSuffix: "/now?repo=all" },
  { label: "inbox default", route: { kind: "inbox" }, expectedSuffix: "/inbox" },
  {
    label: "inbox list with repo",
    route: { kind: "inbox", repo: "seed-repo", view: "list" },
    expectedSuffix: "/inbox?repo=seed-repo&view=list",
  },
  {
    label: "active full query",
    route: {
      kind: "active",
      repo: "seed-repo",
      layout: "list",
      group: "epic",
      order: "updated",
      priority: ["urgent", "high", "none"],
      epic: ["01JABC00000000000000000000", "none"],
      label: ["v1.0", "infra/ops"],
      agent: true,
      blocked: true,
      q: "sync retry",
    },
    expectedSuffix:
      "/active?repo=seed-repo&layout=list&group=epic&order=updated&priority=urgent,high,none&epic=01JABC00000000000000000000,none&label=v1.0,infra%2Fops&agent=1&blocked=1&q=sync%20retry",
  },
  { label: "epics", route: { kind: "epics" }, expectedSuffix: "/epics" },
  {
    label: "epics filtered",
    route: { kind: "epics", repo: "all", status: "active", q: "shell" },
    expectedSuffix: "/epics?repo=all&status=active&q=shell",
  },
  {
    label: "epic detail canonical",
    route: { kind: "epic", repo: "seed-repo", displayId: "SEE-E1" },
    expectedSuffix: "/epics/seed-repo/SEE-E1",
  },
  {
    label: "epic detail legacy ulid",
    route: { kind: "epic", id: "01JXYZ1234567890ABCDEFGHJK", repo: "seed-repo" },
    expectedSuffix: "/epics/01JXYZ1234567890ABCDEFGHJK?repo=seed-repo",
  },
  { label: "hold", route: { kind: "hold", q: "waiting" }, expectedSuffix: "/hold?q=waiting" },
  {
    label: "done",
    route: { kind: "done", repo: "seed-repo", q: "shipped" },
    expectedSuffix: "/done?repo=seed-repo&q=shipped",
  },
  { label: "settings", route: { kind: "settings" }, expectedSuffix: "/settings" },
  {
    label: "settings with section",
    route: { kind: "settings", repo: "seed-repo", section: "repos" },
    expectedSuffix: "/settings?repo=seed-repo#repos",
  },
  {
    label: "settings access anchor",
    route: { kind: "settings", section: "access" },
    expectedSuffix: "/settings#access",
  },
  {
    label: "task split pane",
    route: { kind: "task", repo: "seed-repo", displayId: "SEE-42", full: false },
    expectedSuffix: "/t/seed-repo/SEE-42",
  },
  {
    label: "task full page",
    route: { kind: "task", repo: "alpha_web", displayId: "ALP-7", full: true },
    expectedSuffix: "/t/alpha_web/ALP-7/full",
  },
];

describe("router", () => {
  it("uses root as the active base path", () => {
    expect(BASE_PATH).toBe("");
    expect(parseRoute("/")).toEqual({ kind: "now" });
    expect(parseRoute("/next")).toEqual({ kind: "not_found", path: "/next" });
    expect(parseRoute("/next/now")).toEqual({ kind: "not_found", path: "/next/now" });
  });

  for (const base of BASES) {
    describe(`base "${base}"`, () => {
      it("parses root path as Now", () => {
        const rootUrl = base || "/";
        expect(parseRoute(rootUrl, base)).toEqual({ kind: "now" });
        if (base) {
          expect(parseRoute(`${base}/`, base)).toEqual({ kind: "now" });
        }
        expect(parseRoute(`${rootUrl}?repo=seed-repo`, base)).toEqual({
          kind: "now",
          repo: "seed-repo",
        });
      });

      for (const tc of ROUND_TRIP_CASES) {
        it(`round-trips ${tc.label}`, () => {
          const formatted = formatRoute(tc.route, base);
          expect(formatted).toBe(`${base}${tc.expectedSuffix}`);
          const parsed = parseRoute(formatted, base);
          expect(parsed).toEqual(tc.route);

          const pathname = new URL(formatted, "http://tuhdoo.local").pathname;
          for (const segment of pathname.split("/").filter(Boolean)) {
            expect(segment).not.toContain(".");
          }
        });
      }

      it("returns not_found for unknown or dotted paths", () => {
        const prefix = base || "";
        const invalidPaths = [
          `${prefix}/does-not-exist`,
          `${prefix}/active/extra`,
          `${prefix}/epics/seed-repo/SEE-E1/extra`,
          `${prefix}/epics/bad.repo/SEE-E1`,
          `${prefix}/epics/seed-repo/SEE.E1`,
          `${prefix}/t/seed-repo`,
          `${prefix}/t/seed-repo/SEE-1/other`,
          `${prefix}/epics/bad.id`,
          `${prefix}/t/bad.repo/SEE-1`,
          `${prefix}/t/seed-repo/SEE.1`,
        ];
        for (const path of invalidPaths) {
          expect(parseRoute(path, base)).toEqual({ kind: "not_found", path });
        }
      });
    });
  }

  it("returns not_found when path is outside non-empty base", () => {
    expect(parseRoute("/active", "/next")).toEqual({ kind: "not_found", path: "/active" });
    expect(parseRoute("/next-other/now", "/next")).toEqual({
      kind: "not_found",
      path: "/next-other/now",
    });
  });

  it("returns not_found for protocol-relative URLs", () => {
    expect(parseRoute("//", "")).toEqual({ kind: "not_found", path: "//" });
    expect(parseRoute("//active", "")).toEqual({ kind: "not_found", path: "//active" });
    expect(parseRoute("//evil.example/now", "/next")).toEqual({
      kind: "not_found",
      path: "//evil.example/now",
    });
  });

  it("rejects dot-containing path segments when formatting", () => {
    expect(() =>
      formatRoute({ kind: "task", repo: "my.repo", displayId: "MY-1", full: false }, "/next"),
    ).toThrow();
    expect(() => formatRoute({ kind: "epic", id: "epic.1" }, "/next")).toThrow();
    expect(() =>
      formatRoute({ kind: "epic", repo: "my.repo", displayId: "MY-E1" }, "/next"),
    ).toThrow();
    expect(() =>
      formatRoute({ kind: "epic", repo: "seed-repo", displayId: "SEE.E1" }, "/next"),
    ).toThrow();
  });

  it("builds canonical epic routes via epicRouteFor when display_id is available", () => {
    expect(
      epicRouteFor({ repo_id: "seed-repo", id: "01EPIC", display_id: "SEE-E2" }),
    ).toEqual({ kind: "epic", repo: "seed-repo", displayId: "SEE-E2" });
    expect(
      epicRouteFor({ repo_id: "seed-repo", id: "01EPIC", display_id: null }),
    ).toEqual({ kind: "epic", id: "01EPIC", repo: "seed-repo" });
  });
});
