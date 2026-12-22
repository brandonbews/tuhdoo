import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { RepoView } from "../../types";
import { RepoSwitcher, buildRepoSwitcherOptions } from "./RepoSwitcher";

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

describe("RepoSwitcher bare display names and keywords", () => {
  it("renders bare name on trigger button with full owner/repo tooltip when shortened", () => {
    const repos = [
      makeRepo("tuh", "brandonbews/tuhdoo", "TUH", "#10b981"),
      makeRepo("web", "acme/console", "CON", "#3b82f6"),
    ];

    const html = renderToStaticMarkup(
      <RepoSwitcher
        repos={repos}
        scope="tuh"
        open={false}
        onOpenChange={() => {}}
        onSelectScope={() => {}}
        onOpenAttachRepo={() => {}}
      />,
    );

    expect(html).toContain('aria-label="Repository: tuhdoo"');
    expect(html).toContain('title="brandonbews/tuhdoo"');
    expect(html).toContain('<span class="repo-trigger-name truncate">tuhdoo</span>');
  });

  it("falls back to full owner/repo on trigger and options when bare names collide (case-insensitive)", () => {
    const repos = [
      makeRepo("a1", "brandonbews/API", "AP1", "#10b981"),
      makeRepo("a2", "acme/api", "AP2", "#3b82f6"),
      makeRepo("tuh", "brandonbews/tuhdoo", "TUH", "#f59e0b"),
    ];

    const html = renderToStaticMarkup(
      <RepoSwitcher
        repos={repos}
        scope="a1"
        open={false}
        onOpenChange={() => {}}
        onSelectScope={() => {}}
        onOpenAttachRepo={() => {}}
      />,
    );

    expect(html).toContain('aria-label="Repository: brandonbews/API"');
    expect(html).not.toContain('title="brandonbews/API"');
    expect(html).toContain('<span class="repo-trigger-name truncate">brandonbews/API</span>');

    const options = buildRepoSwitcherOptions(repos);
    expect(options.map((o) => ({ value: o.value, label: o.label, title: o.title }))).toEqual([
      { value: "a1", label: "brandonbews/API", title: undefined },
      { value: "a2", label: "acme/api", title: undefined },
      { value: "tuh", label: "tuhdoo", title: "brandonbews/tuhdoo" },
      { value: "all", label: "All repos", title: undefined },
    ]);
  });

  it("preserves full owner/repo in option keywords so typing owner name still filters", () => {
    const repos = [
      makeRepo("tuh", "brandonbews/tuhdoo", "TUH", "#10b981"),
      makeRepo("web", "acme/console", "CON", "#3b82f6"),
    ];
    const options = buildRepoSwitcherOptions(repos);
    const tuhOption = options.find((o) => o.value === "tuh");
    expect(tuhOption?.label).toBe("tuhdoo");
    expect(tuhOption?.title).toBe("brandonbews/tuhdoo");
    expect(tuhOption?.keywords?.toLowerCase()).toContain("brandonbews/tuhdoo");
    expect(tuhOption?.keywords?.toLowerCase()).toContain("tuh");
  });
});
