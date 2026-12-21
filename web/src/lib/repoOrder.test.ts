import { afterEach, describe, expect, it } from "vitest";
import {
  REPO_MRU_STORAGE_KEY,
  REPO_ORDER_STORAGE_KEY,
  applyRepoOrder,
  buildDockScopes,
  loadRepoMru,
  loadRepoOrder,
  recordScopeVisit,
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
    expect(loadRepoMru()).toEqual([]);
    expect(saveRepoMru(["all"])).toEqual(["all"]);
  });
});
