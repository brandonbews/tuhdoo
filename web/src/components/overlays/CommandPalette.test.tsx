import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { applyRepoOrder } from "../../lib/repoOrder";
import type { RepoView } from "../../types";
import { CommandPaletteContent, buildRepoSwitchEntries } from "./CommandPalette";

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

const REPOS = [
  makeRepo("alpha", "Alpha", "ALP", "#2fe884"),
  makeRepo("beta", "Beta", "BET", "#7c8aff"),
  makeRepo("gamma", "Gamma", "GAM", null),
];

describe("CommandPalette repo switch entries", () => {
  it("returns empty list when no repos are attached", () => {
    expect(buildRepoSwitchEntries([], "all", "")).toEqual([]);
  });

  it("lists repos in custom order followed by All repos and marks active scope", () => {
    const custom = applyRepoOrder(REPOS, ["gamma", "alpha", "beta"]);
    const entries = buildRepoSwitchEntries(custom, "alpha", "");
    expect(entries.map((e) => e.scope)).toEqual(["gamma", "alpha", "beta", "all"]);
    expect(entries.map((e) => e.label)).toEqual([
      "Switch to Gamma",
      "Switch to Alpha",
      "Switch to Beta",
      "Switch to All repos",
    ]);
    expect(entries.find((e) => e.scope === "alpha")?.selected).toBe(true);
    expect(entries.find((e) => e.scope === "gamma")?.selected).toBe(false);
  });

  it("filters repo entries by name, prefix, or switch keywords while preserving custom order", () => {
    const custom = applyRepoOrder(REPOS, ["gamma", "beta", "alpha"]);
    expect(buildRepoSwitchEntries(custom, "all", "bet").map((e) => e.scope)).toEqual(["beta"]);
    expect(buildRepoSwitchEntries(custom, "all", "gam").map((e) => e.scope)).toEqual(["gamma"]);
    expect(buildRepoSwitchEntries(custom, "all", "switch").map((e) => e.scope)).toEqual([
      "gamma",
      "beta",
      "alpha",
      "all",
    ]);
  });

  it("keeps aria-selected exclusively on the active listbox option and uses aria-current for active repo", () => {
    const custom = applyRepoOrder(REPOS, ["gamma", "alpha", "beta"]);
    const repoEntries = buildRepoSwitchEntries(custom, "alpha", "");
    const groups = [
      {
        name: "Recent tasks",
        entries: [
          {
            index: 0,
            item: {
              id: "task-1",
              group: "Recent tasks",
              label: "Ship ordering",
              run: () => {},
            },
          },
        ],
      },
      {
        name: "Repositories",
        entries: repoEntries.map((entry, idx) => ({
          index: idx + 1,
          item: {
            id: entry.id,
            group: "Repositories",
            label: entry.label,
            selected: entry.selected,
            run: () => {},
          },
        })),
      },
    ];

    // Cursor on index 0 (task): only index 0 has aria-selected="true"; current repo Alpha has aria-current="true"
    const htmlOnTask = renderToStaticMarkup(
      <CommandPaletteContent
        dialogLabel="Command palette"
        stepLabel={null}
        placeholder="Search…"
        query=""
        listId="pal"
        activeOptionId="pal-opt-0"
        activeIdx={0}
        mode="command"
        hasStep={false}
        itemsCount={5}
        groups={groups}
        onBackFromStep={() => {}}
        onQueryChange={() => {}}
        onInputKeyDown={() => {}}
        onHoverIndex={() => {}}
      />,
    );

    const selectedMatches = htmlOnTask.match(/aria-selected="true"/g) ?? [];
    expect(selectedMatches).toHaveLength(1);
    expect(htmlOnTask).toMatch(/id="pal-opt-0"[^>]*aria-selected="true"/);
    expect(htmlOnTask).toMatch(/id="pal-opt-2"[^>]*aria-selected="false"[^>]*aria-current="true"/);

    // Cursor on non-current repo Gamma (index 1): aria-selected="true" moves to Gamma while Alpha keeps aria-current="true"
    const htmlOnGamma = renderToStaticMarkup(
      <CommandPaletteContent
        dialogLabel="Command palette"
        stepLabel={null}
        placeholder="Search…"
        query=""
        listId="pal"
        activeOptionId="pal-opt-1"
        activeIdx={1}
        mode="command"
        hasStep={false}
        itemsCount={5}
        groups={groups}
        onBackFromStep={() => {}}
        onQueryChange={() => {}}
        onInputKeyDown={() => {}}
        onHoverIndex={() => {}}
      />,
    );

    expect(htmlOnGamma.match(/aria-selected="true"/g) ?? []).toHaveLength(1);
    expect(htmlOnGamma).toMatch(/id="pal-opt-1"[^>]*aria-selected="true"/);
    expect(htmlOnGamma).toMatch(/id="pal-opt-2"[^>]*aria-selected="false"[^>]*aria-current="true"/);
  });
});
