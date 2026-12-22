import { afterEach, describe, expect, it } from "vitest";
import {
  REPO_MRU_STORAGE_KEY,
  REPO_ORDER_STORAGE_KEY,
  applyRepoOrder,
  buildDockScopes,
  clearRepoOrder,
  hasCustomRepoOrder,
  isEffectiveRepoDrop,
  loadRepoMru,
  loadRepoOrder,
  moveRepoInOrder,
  placeRepoRelative,
  pruneRepoOrder,
  recordScopeVisit,
  reorderRepoIds,
  resolveDropPosition,
  saveRepoMru,
  saveRepoOrder,
} from "./repoOrder";

function createMemoryStorage(options?: { throwOnGet?: boolean; throwOnSet?: boolean }): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      if (options?.throwOnGet) throw new Error("SecurityError");
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      if (options?.throwOnSet) throw new Error("QuotaExceededError");
      map.set(key, value);
    },
  };
}

const REPOS = [
  { id: "alpha", name: "Alpha" },
  { id: "beta", name: "Beta" },
  { id: "gamma", name: "Gamma" },
];

describe("applyRepoOrder", () => {
  it("preserves original order when savedOrder is empty", () => {
    expect(applyRepoOrder(REPOS, []).map((r) => r.id)).toEqual(["alpha", "beta", "gamma"]);
  });

  it("orders repos by savedOrder, reconciles new repos at the end, and prunes detached repos", () => {
    const ordered = applyRepoOrder(REPOS, ["gamma", "detached", "gamma", "alpha"]);
    expect(ordered.map((r) => r.id)).toEqual(["gamma", "alpha", "beta"]);
  });

  it("does not mutate the input array", () => {
    const copy = [...REPOS];
    applyRepoOrder(copy, ["gamma", "beta", "alpha"]);
    expect(copy.map((r) => r.id)).toEqual(["alpha", "beta", "gamma"]);
  });
});

describe("pruneRepoOrder and hasCustomRepoOrder", () => {
  it("prunes detached repos while preserving saved relative order", () => {
    expect(pruneRepoOrder(REPOS, ["gamma", "detached", "alpha", "gamma"])).toEqual([
      "gamma",
      "alpha",
    ]);
    expect(pruneRepoOrder(REPOS, ["detached-1", "detached-2"])).toEqual([]);
    expect(pruneRepoOrder([], ["gamma", "alpha"])).toEqual(["gamma", "alpha"]);
  });

  it("reports hasCustomRepoOrder only when effective order differs from default registry order", () => {
    expect(hasCustomRepoOrder(REPOS, [])).toBe(false);
    expect(hasCustomRepoOrder(REPOS, ["alpha", "beta", "gamma"])).toBe(false);
    expect(hasCustomRepoOrder(REPOS, ["alpha", "detached"])).toBe(false);
    expect(hasCustomRepoOrder(REPOS, ["detached-1", "detached-2"])).toBe(false);
    expect(hasCustomRepoOrder([REPOS[0]], ["alpha"])).toBe(false);
    expect(hasCustomRepoOrder([], ["alpha"])).toBe(false);

    expect(hasCustomRepoOrder(REPOS, ["beta", "alpha", "gamma"])).toBe(true);
    expect(hasCustomRepoOrder(REPOS, ["gamma"])).toBe(true);
    expect(hasCustomRepoOrder(REPOS, ["beta", "detached"])).toBe(true);
  });
});

describe("reorderRepoIds and moveRepoInOrder", () => {
  it("reorders indices safely and ignores out-of-bounds or no-op moves", () => {
    expect(reorderRepoIds(["alpha", "beta", "gamma"], 0, 2)).toEqual(["beta", "gamma", "alpha"]);
    expect(reorderRepoIds(["alpha", "beta", "gamma"], 2, 0)).toEqual(["gamma", "alpha", "beta"]);
    expect(reorderRepoIds(["alpha", "beta", "gamma"], 1, 1)).toEqual(["alpha", "beta", "gamma"]);
    expect(reorderRepoIds(["alpha", "beta", "gamma"], -1, 1)).toEqual(["alpha", "beta", "gamma"]);
    expect(reorderRepoIds(["alpha", "beta", "gamma"], 1, 9)).toEqual(["alpha", "beta", "gamma"]);
  });

  it("moves repos up and down respecting bounds and existing saved order", () => {
    expect(moveRepoInOrder(REPOS, [], "alpha", -1)).toEqual(["alpha", "beta", "gamma"]);
    expect(moveRepoInOrder(REPOS, [], "gamma", 1)).toEqual(["alpha", "beta", "gamma"]);
    expect(moveRepoInOrder(REPOS, [], "alpha", 1)).toEqual(["beta", "alpha", "gamma"]);
    expect(moveRepoInOrder(REPOS, ["gamma", "detached"], "beta", -1)).toEqual([
      "gamma",
      "beta",
      "alpha",
    ]);
    expect(moveRepoInOrder(REPOS, [], "unknown", 1)).toEqual(["alpha", "beta", "gamma"]);
  });
});

describe("drag-and-drop placement helpers", () => {
  const FOUR = ["alpha", "beta", "gamma", "delta"];

  it("resolves drop position above or below vertical midpoint", () => {
    const rect = { top: 100, height: 80 };
    expect(resolveDropPosition(100, rect)).toBe("before");
    expect(resolveDropPosition(139, rect)).toBe("before");
    expect(resolveDropPosition(140, rect)).toBe("after");
    expect(resolveDropPosition(180, rect)).toBe("after");
  });

  it("computes exact target placement without off-by-one shifts", () => {
    expect(placeRepoRelative(FOUR, "alpha", "beta", "before")).toEqual(FOUR);
    expect(placeRepoRelative(FOUR, "alpha", "beta", "after")).toEqual([
      "beta",
      "alpha",
      "gamma",
      "delta",
    ]);
    expect(placeRepoRelative(FOUR, "alpha", "gamma", "before")).toEqual([
      "beta",
      "alpha",
      "gamma",
      "delta",
    ]);
    expect(placeRepoRelative(FOUR, "alpha", "delta", "after")).toEqual([
      "beta",
      "gamma",
      "delta",
      "alpha",
    ]);
    expect(placeRepoRelative(FOUR, "delta", "alpha", "before")).toEqual([
      "delta",
      "alpha",
      "beta",
      "gamma",
    ]);
    expect(placeRepoRelative(FOUR, "delta", "gamma", "after")).toEqual(FOUR);
    expect(placeRepoRelative(FOUR, "beta", "delta", "before")).toEqual([
      "alpha",
      "gamma",
      "beta",
      "delta",
    ]);
    expect(placeRepoRelative(FOUR, "gamma", "alpha", "after")).toEqual([
      "alpha",
      "gamma",
      "beta",
      "delta",
    ]);
  });

  it("detects effective drops vs adjacent/self no-ops", () => {
    expect(isEffectiveRepoDrop(FOUR, "alpha", "alpha", "before")).toBe(false);
    expect(isEffectiveRepoDrop(FOUR, "alpha", "beta", "before")).toBe(false);
    expect(isEffectiveRepoDrop(FOUR, "delta", "gamma", "after")).toBe(false);
    expect(isEffectiveRepoDrop(FOUR, "missing", "beta", "after")).toBe(false);

    expect(isEffectiveRepoDrop(FOUR, "alpha", "beta", "after")).toBe(true);
    expect(isEffectiveRepoDrop(FOUR, "alpha", "gamma", "before")).toBe(true);
    expect(isEffectiveRepoDrop(FOUR, "delta", "alpha", "before")).toBe(true);
  });
});

describe("recordScopeVisit", () => {
  it("moves visited scope to index 0 without duplicates", () => {
    let mru: string[] = [];
    mru = recordScopeVisit(mru, "alpha");
    expect(mru).toEqual(["alpha"]);
    mru = recordScopeVisit(mru, "beta");
    expect(mru).toEqual(["beta", "alpha"]);
    mru = recordScopeVisit(mru, "all");
    expect(mru).toEqual(["all", "beta", "alpha"]);
    mru = recordScopeVisit(mru, "alpha");
    expect(mru).toEqual(["alpha", "all", "beta"]);
  });

  it("ignores empty or whitespace-only scopes and deduplicates existing entries", () => {
    expect(recordScopeVisit(["beta", "alpha", "beta"], "  ")).toEqual(["beta", "alpha"]);
    expect(recordScopeVisit(["beta", "alpha", "beta"], " alpha ")).toEqual(["alpha", "beta"]);
  });
});

describe("buildDockScopes", () => {
  it("returns empty array when no repos are attached", () => {
    expect(buildDockScopes([], "all", ["all"])).toEqual([]);
  });

  it("falls back to base order (all + ordered repos) when MRU is empty", () => {
    expect(buildDockScopes(REPOS, "alpha", [])).toEqual(["all", "alpha", "beta", "gamma"]);
  });

  it("falls back to base order when MRU contains only detached repos", () => {
    expect(buildDockScopes(REPOS, "beta", ["removed-1", "removed-2"])).toEqual([
      "all",
      "alpha",
      "beta",
      "gamma",
    ]);
  });

  it("places currentScope at slot 0, previous MRU scope at slot 1, and untouched scopes in base order", () => {
    expect(buildDockScopes(REPOS, "beta", ["beta", "alpha"])).toEqual([
      "beta",
      "alpha",
      "all",
      "gamma",
    ]);
  });

  it("enables instant slot-1 ping-pong across switches", () => {
    let mru = recordScopeVisit(recordScopeVisit([], "alpha"), "gamma");
    expect(buildDockScopes(REPOS, "gamma", mru)).toEqual(["gamma", "alpha", "all", "beta"]);

    // Ping-pong back to slot 1 ("alpha")
    mru = recordScopeVisit(mru, "alpha");
    expect(buildDockScopes(REPOS, "alpha", mru)).toEqual(["alpha", "gamma", "all", "beta"]);
  });

  it("respects custom base ordering for trailing untouched repos and prunes detached entries", () => {
    const customOrdered = applyRepoOrder(REPOS, ["gamma", "beta", "alpha"]);
    expect(buildDockScopes(customOrdered, "alpha", ["alpha", "removed"])).toEqual([
      "alpha",
      "all",
      "gamma",
      "beta",
    ]);
  });

  it("supports switching between a single attached repo and All repos", () => {
    const single = [{ id: "alpha" }];
    expect(buildDockScopes(single, "alpha", [])).toEqual(["all", "alpha"]);
    expect(buildDockScopes(single, "alpha", ["alpha", "all"])).toEqual(["alpha", "all"]);
  });
});

describe("localStorage persistence", () => {
  const originalLocalDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  afterEach(() => {
    if (originalLocalDesc) {
      Object.defineProperty(globalThis, "localStorage", originalLocalDesc);
    } else {
      delete (globalThis as Record<string, unknown>).localStorage;
    }
  });

  it("saves and loads repo order and MRU safely", () => {
    const storage = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });

    expect(loadRepoOrder()).toEqual([]);
    expect(loadRepoMru()).toEqual([]);

    expect(saveRepoOrder(["beta", "alpha", "beta", ""])).toEqual(["beta", "alpha"]);
    expect(storage.getItem(REPO_ORDER_STORAGE_KEY)).toBe('["beta","alpha"]');
    expect(loadRepoOrder()).toEqual(["beta", "alpha"]);

    clearRepoOrder();
    expect(storage.getItem(REPO_ORDER_STORAGE_KEY)).toBeNull();
    expect(loadRepoOrder()).toEqual([]);

    expect(saveRepoMru(["gamma", "all", "gamma"])).toEqual(["gamma", "all"]);
    expect(storage.getItem(REPO_MRU_STORAGE_KEY)).toBe('["gamma","all"]');
    expect(loadRepoMru()).toEqual(["gamma", "all"]);
  });

  it("survives corrupt JSON, non-array payloads, and private-mode storage exceptions", () => {
    const corrupt = createMemoryStorage();
    corrupt.setItem(REPO_MRU_STORAGE_KEY, "{not-json");
    corrupt.setItem(REPO_ORDER_STORAGE_KEY, '{"bad":true}');
    Object.defineProperty(globalThis, "localStorage", { value: corrupt, configurable: true });

    expect(loadRepoMru()).toEqual([]);
    expect(loadRepoOrder()).toEqual([]);

    const throwing = createMemoryStorage({ throwOnGet: true, throwOnSet: true });
    Object.defineProperty(globalThis, "localStorage", { value: throwing, configurable: true });

    expect(loadRepoMru()).toEqual([]);
    expect(saveRepoMru(["alpha", "beta"])).toEqual(["alpha", "beta"]);
    expect(loadRepoOrder()).toEqual([]);
    expect(saveRepoOrder(["beta"])).toEqual(["beta"]);
  });

  it("is SSR-safe when localStorage is undefined", () => {
    delete (globalThis as Record<string, unknown>).localStorage;
    expect(loadRepoOrder()).toEqual([]);
    expect(saveRepoOrder(["alpha"])).toEqual(["alpha"]);
    expect(() => clearRepoOrder()).not.toThrow();
    expect(loadRepoMru()).toEqual([]);
    expect(saveRepoMru(["all"])).toEqual(["all"]);
  });
});
