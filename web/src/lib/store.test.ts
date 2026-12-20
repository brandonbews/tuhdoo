import { afterEach, describe, expect, it } from "vitest";
import { AUTH_TOKEN_KEY, getStoredAuthToken, parseSseEvent } from "./api";
import { mergeRefreshLevel } from "./store";

function createMemoryStorage(options?: { throwOnSet?: boolean }): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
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

describe("mergeRefreshLevel", () => {
  it("treats repos and lists as orthogonal whose union is all", () => {
    expect(mergeRefreshLevel("none", "repos")).toBe("repos");
    expect(mergeRefreshLevel("none", "lists")).toBe("lists");
    expect(mergeRefreshLevel("repos", "none")).toBe("repos");
    expect(mergeRefreshLevel("repos", "repos")).toBe("repos");
    expect(mergeRefreshLevel("lists", "lists")).toBe("lists");
    expect(mergeRefreshLevel("repos", "lists")).toBe("all");
    expect(mergeRefreshLevel("lists", "repos")).toBe("all");
    expect(mergeRefreshLevel("all", "repos")).toBe("all");
    expect(mergeRefreshLevel("lists", "all")).toBe("all");
  });
});

describe("parseSseEvent", () => {
  it("parses all daemon event variants and falls back to resync on unknown data", () => {
    expect(
      parseSseEvent("update", JSON.stringify({ type: "sync_updated", repo_id: "r1", ok: true, detail: "pushed" })),
    ).toEqual({ type: "sync_updated", repo_id: "r1", ok: true, detail: "pushed" });
    expect(
      parseSseEvent("update", JSON.stringify({ type: "task_changed", repo_id: "r1", task_id: "t1" })),
    ).toEqual({ type: "task_changed", repo_id: "r1", task_id: "t1" });
    expect(
      parseSseEvent("update", JSON.stringify({ type: "epic_changed", repo_id: "r1", epic_id: "e1" })),
    ).toEqual({ type: "epic_changed", repo_id: "r1", epic_id: "e1" });
    expect(
      parseSseEvent("update", JSON.stringify({ type: "note_added", repo_id: "r1", entity_id: "t1" })),
    ).toEqual({ type: "note_added", repo_id: "r1", entity_id: "t1" });
    expect(
      parseSseEvent("update", JSON.stringify({ type: "repo_updated", repo_id: "r1" })),
    ).toEqual({ type: "repo_updated", repo_id: "r1" });
    expect(
      parseSseEvent("update", JSON.stringify({ type: "resync", skipped: 4 })),
    ).toEqual({ type: "resync", skipped: 4 });
    expect(parseSseEvent("update", "not-json")).toEqual({ type: "resync" });
  });
});

describe("getStoredAuthToken migration", () => {
  const originalLocalDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const originalSessionDesc = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");

  afterEach(() => {
    if (originalLocalDesc) {
      Object.defineProperty(globalThis, "localStorage", originalLocalDesc);
    } else {
      delete (globalThis as Record<string, unknown>).localStorage;
    }
    if (originalSessionDesc) {
      Object.defineProperty(globalThis, "sessionStorage", originalSessionDesc);
    } else {
      delete (globalThis as Record<string, unknown>).sessionStorage;
    }
  });

  it("migrates legacy sessionStorage token into localStorage and clears sessionStorage", () => {
    const local = createMemoryStorage();
    const session = createMemoryStorage();
    session.setItem(AUTH_TOKEN_KEY, "secret-123");
    Object.defineProperty(globalThis, "localStorage", { value: local, configurable: true, writable: true });
    Object.defineProperty(globalThis, "sessionStorage", { value: session, configurable: true, writable: true });

    expect(getStoredAuthToken()).toBe("secret-123");
    expect(local.getItem(AUTH_TOKEN_KEY)).toBe("secret-123");
    expect(session.getItem(AUTH_TOKEN_KEY)).toBeNull();
  });

  it("keeps legacy sessionStorage token if localStorage.setItem fails", () => {
    const local = createMemoryStorage({ throwOnSet: true });
    const session = createMemoryStorage();
    session.setItem(AUTH_TOKEN_KEY, "secret-456");
    Object.defineProperty(globalThis, "localStorage", { value: local, configurable: true, writable: true });
    Object.defineProperty(globalThis, "sessionStorage", { value: session, configurable: true, writable: true });

    expect(getStoredAuthToken()).toBe("secret-456");
    expect(session.getItem(AUTH_TOKEN_KEY)).toBe("secret-456");
    expect(getStoredAuthToken()).toBe("secret-456");
  });
});
