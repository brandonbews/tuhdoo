import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AppearanceState } from "../../lib/appearance";
import type { StoreSnapshot } from "../../lib/store";
import type { RepoView } from "../../types";
import {
  SettingsView,
  resolveMoveFocusDirection,
  resolveRepoCardDragOver,
  resolveRepoCardDrop,
} from "./SettingsView";

const BASE_APPEARANCE: AppearanceState = {
  pack: "signal",
  mode: "dark",
  resolved: "dark",
  font: "system",
  density: "default",
  repoTint: "identity",
  repoColor: null,
};

function makeRepo(id: string, name: string, prefix: string): RepoView {
  return {
    id,
    name,
    local_path: `/tmp/${id}`,
    prefix,
    color: null,
    ledger_remote: null,
    labels: [],
    sync: { head_oid: null, last_synced_at: null, last_error: null },
  };
}

function makeStore(overrides: Partial<StoreSnapshot> = {}): StoreSnapshot {
  return {
    repos: [],
    epics: [],
    labels: [],
    tasks: [],
    repoActivity: {},
    activeTask: null,
    activeTaskNotFound: false,
    activeEpic: null,
    activeEpicNotFound: false,
    scope: "all",
    repoOrder: [],
    hasCustomRepoOrder: false,
    repoMru: [],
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

function renderSettings(storeOverrides: Partial<StoreSnapshot>) {
  return renderToStaticMarkup(
    <SettingsView
      route={{ kind: "settings", section: "repos" }}
      store={makeStore(storeOverrides)}
      appearance={BASE_APPEARANCE}
      overlayResetKey={0}
      shortcutsOpen={false}
      onToggleShortcuts={() => {}}
      onUpdateAppearance={() => {}}
      onNavigate={() => {}}
      onToggleSidebar={() => {}}
      onOpenAttachRepo={() => {}}
      onRetrySync={() => {}}
      onPatchRepo={async () => makeRepo("alpha", "Alpha", "ALP")}
      onMoveRepo={() => {}}
      onReorderRepos={() => {}}
      onResetRepoOrder={() => {}}
      onUpsertLabel={async () => ({ repo_id: "alpha", name: "web", color: "#3b82f6", task_count: 0 })}
      onDeleteLabel={async () => {}}
      onSignOut={() => {}}
      onPushToast={() => {}}
      onPushErrorToast={() => {}}
    />,
  );
}

describe("SettingsView repository reorder UI", () => {
  const ALPHA = makeRepo("alpha", "Alpha", "ALP");
  const BETA = makeRepo("beta", "Beta", "BET");
  const GAMMA = makeRepo("gamma", "Gamma", "GAM");

  it("hides reorder controls and Reset order when 0 or 1 repository is attached", () => {
    const emptyHtml = renderSettings({ repos: [] });
    expect(emptyHtml).not.toContain("repo-drag-handle");
    expect(emptyHtml).not.toContain("repo-reorder-btns");
    expect(emptyHtml).not.toContain("Reset order");

    const singleHtml = renderSettings({ repos: [ALPHA] });
    expect(singleHtml).toContain('data-repo-card="alpha"');
    expect(singleHtml).not.toContain("repo-drag-handle");
    expect(singleHtml).not.toContain("repo-reorder-btns");
    expect(singleHtml).not.toContain("Move Alpha up");
    expect(singleHtml).not.toContain("Reset order");
  });

  it("renders drag handles only on handles (not cards), accessible Move up/down buttons with disabled bounds, and hides Reset order in default order", () => {
    const html = renderSettings({
      repos: [ALPHA, BETA, GAMMA],
      hasCustomRepoOrder: false,
    });

    // Cards are rendered in store order and are not directly draggable (protects nested inputs/buttons)
    const alphaIdx = html.indexOf('data-repo-card="alpha"');
    const betaIdx = html.indexOf('data-repo-card="beta"');
    const gammaIdx = html.indexOf('data-repo-card="gamma"');
    expect(alphaIdx).toBeGreaterThan(-1);
    expect(betaIdx).toBeGreaterThan(alphaIdx);
    expect(gammaIdx).toBeGreaterThan(betaIdx);
    expect(html).not.toMatch(/data-repo-card="alpha"[^>]*draggable/);

    // Drag handles are present and draggable
    expect(html).toContain('data-repo-drag-handle="alpha"');
    expect(html).toContain('data-repo-drag-handle="beta"');
    expect(html).toContain('data-repo-drag-handle="gamma"');
    expect(html).toMatch(/class="repo-drag-handle"[^>]*draggable="true"/);

    // Top repo has Move up disabled and Move down enabled
    expect(html).toMatch(/aria-label="Move Alpha up"[^>]*disabled=""/);
    expect(html).toContain('aria-label="Move Alpha down"');
    expect(html).not.toMatch(/aria-label="Move Alpha down"[^>]*disabled=""/);

    // Middle repo has both enabled
    expect(html).not.toMatch(/aria-label="Move Beta up"[^>]*disabled=""/);
    expect(html).not.toMatch(/aria-label="Move Beta down"[^>]*disabled=""/);

    // Bottom repo has Move up enabled and Move down disabled
    expect(html).not.toMatch(/aria-label="Move Gamma up"[^>]*disabled=""/);
    expect(html).toMatch(/aria-label="Move Gamma down"[^>]*disabled=""/);

    // No Reset order button when custom order is not active
    expect(html).not.toContain("Reset order");
  });

  it("renders cards in custom order and shows Reset order button when hasCustomRepoOrder is true", () => {
    const html = renderSettings({
      repos: [GAMMA, ALPHA, BETA],
      repoOrder: ["gamma", "alpha", "beta"],
      hasCustomRepoOrder: true,
    });

    const gammaIdx = html.indexOf('data-repo-card="gamma"');
    const alphaIdx = html.indexOf('data-repo-card="alpha"');
    const betaIdx = html.indexOf('data-repo-card="beta"');
    expect(gammaIdx).toBeGreaterThan(-1);
    expect(alphaIdx).toBeGreaterThan(gammaIdx);
    expect(betaIdx).toBeGreaterThan(alphaIdx);

    expect(html).toMatch(/aria-label="Move Gamma up"[^>]*disabled=""/);
    expect(html).toMatch(/aria-label="Move Beta down"[^>]*disabled=""/);
    expect(html).toContain("Reset order");
  });
});

describe("SettingsView drag-and-drop and keyboard focus helpers", () => {
  const ORDER = ["alpha", "beta", "gamma"];
  const RECT = { top: 100, height: 100 };

  it("ignores external drags when no repo drag is active", () => {
    expect(resolveRepoCardDragOver(null, ORDER, "beta", 120, RECT)).toBeNull();
    expect(resolveRepoCardDrop(null, ORDER, { repoId: "beta", position: "before" })).toBeNull();
  });

  it("returns null drop target for adjacent no-ops and exact targets for effective drops", () => {
    // Dragging alpha over top half of beta is a no-op (alpha is already above beta)
    expect(resolveRepoCardDragOver("alpha", ORDER, "beta", 110, RECT)).toBeNull();

    // Dragging alpha over bottom half of beta targets after beta -> [beta, alpha, gamma]
    const target = resolveRepoCardDragOver("alpha", ORDER, "beta", 175, RECT);
    expect(target).toEqual({ repoId: "beta", position: "after" });
    expect(resolveRepoCardDrop("alpha", ORDER, target)).toEqual(["beta", "alpha", "gamma"]);

    // Dragging gamma over top half of alpha targets before alpha -> [gamma, alpha, beta]
    const topTarget = resolveRepoCardDragOver("gamma", ORDER, "alpha", 110, RECT);
    expect(topTarget).toEqual({ repoId: "alpha", position: "before" });
    expect(resolveRepoCardDrop("gamma", ORDER, topTarget)).toEqual(["gamma", "alpha", "beta"]);
  });

  it("shifts keyboard focus to the opposite direction button when hitting top or bottom bounds", () => {
    expect(resolveMoveFocusDirection(-1, 1, 3)).toBe("up");
    expect(resolveMoveFocusDirection(-1, 0, 3)).toBe("down");
    expect(resolveMoveFocusDirection(1, 1, 3)).toBe("down");
    expect(resolveMoveFocusDirection(1, 2, 3)).toBe("up");
  });
});

describe("SettingsView bare repo display names", () => {
  it("shows bare heading with full owner/repo in card metadata when shortened, and falls back on collision", () => {
    const repos = [
      makeRepo("tuh", "brandonbews/tuhdoo", "TUH"),
      makeRepo("api1", "brandonbews/API", "AP1"),
      makeRepo("api2", "acme/api", "AP2"),
    ];

    const html = renderSettings({ repos });

    // Non-colliding prefixed repo shows bare heading and retains full owner/repo in metadata row
    expect(html).toContain(
      '<strong class="repo-card-name" title="brandonbews/tuhdoo">tuhdoo</strong>',
    );
    expect(html).toContain(
      '<span class="mono repo-card-full-name truncate" title="brandonbews/tuhdoo">brandonbews/tuhdoo</span>',
    );
    expect(html).toContain('aria-label="Move tuhdoo up"');
    expect(html).toContain('aria-label="Manage labels for repository: tuhdoo"');
    expect(html).toContain('placeholder="New label in tuhdoo…"');

    // Colliding repos fall back to full owner/repo headings without duplicating full name in metadata
    expect(html).toContain('<strong class="repo-card-name">brandonbews/API</strong>');
    expect(html).toContain('<strong class="repo-card-name">acme/api</strong>');
    expect(html).not.toContain(
      '<span class="mono repo-card-full-name truncate" title="brandonbews/API">',
    );
    expect(html).not.toContain(
      '<span class="mono repo-card-full-name truncate" title="acme/api">',
    );
    expect(html).toContain('aria-label="Move brandonbews/API up"');
    expect(html).toContain('aria-label="Move acme/api down"');
  });
});
