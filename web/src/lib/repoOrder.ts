import type { RepoView } from "../types";

export const REPO_ORDER_STORAGE_KEY = "tuhdoo.repoOrder.v1";
export const REPO_MRU_STORAGE_KEY = "tuhdoo.repoMru.v1";

function sanitizeStringList(values: readonly unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function loadStringList(key: string): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return sanitizeStringList(parsed);
  } catch {
    return [];
  }
}

function saveStringList(key: string, values: readonly string[]): string[] {
  const clean = sanitizeStringList(values);
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(key, JSON.stringify(clean));
    } catch {
      // Ignore storage errors (private mode, quota exceeded).
    }
  }
  return clean;
}

export function loadRepoOrder(): string[] {
  return loadStringList(REPO_ORDER_STORAGE_KEY);
}

export function saveRepoOrder(order: readonly string[]): string[] {
  return saveStringList(REPO_ORDER_STORAGE_KEY, order);
}

export function clearRepoOrder(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(REPO_ORDER_STORAGE_KEY);
  } catch {
    // Ignore storage errors (private mode, restricted storage).
  }
}

export function loadRepoMru(): string[] {
  return loadStringList(REPO_MRU_STORAGE_KEY);
}

export function saveRepoMru(mru: readonly string[]): string[] {
  return saveStringList(REPO_MRU_STORAGE_KEY, mru);
}

export function applyRepoOrder<T extends Pick<RepoView, "id">>(
  repos: readonly T[],
  savedOrder: readonly string[],
): T[] {
  if (repos.length <= 1 || savedOrder.length === 0) {
    return [...repos];
  }
  const byId = new Map<string, T>();
  for (const repo of repos) {
    byId.set(repo.id, repo);
  }

  const ordered: T[] = [];
  const placed = new Set<string>();
  for (const id of savedOrder) {
    const repo = byId.get(id);
    if (repo && !placed.has(repo.id)) {
      placed.add(repo.id);
      ordered.push(repo);
    }
  }
  for (const repo of repos) {
    if (!placed.has(repo.id)) {
      placed.add(repo.id);
      ordered.push(repo);
    }
  }
  return ordered;
}

export function pruneRepoOrder(
  repos: readonly Pick<RepoView, "id">[],
  savedOrder: readonly string[],
): string[] {
  const clean = sanitizeStringList(savedOrder);
  if (repos.length === 0 || clean.length === 0) return clean;
  const valid = new Set(repos.map((r) => r.id));
  return clean.filter((id) => valid.has(id));
}

export function hasCustomRepoOrder(
  defaultRepos: readonly Pick<RepoView, "id">[],
  savedOrder: readonly string[],
): boolean {
  if (defaultRepos.length <= 1 || savedOrder.length === 0) return false;
  const ordered = applyRepoOrder(defaultRepos, savedOrder);
  for (let i = 0; i < defaultRepos.length; i++) {
    if (ordered[i].id !== defaultRepos[i].id) return true;
  }
  return false;
}

export function reorderRepoIds(
  currentIds: readonly string[],
  fromIndex: number,
  toIndex: number,
): string[] {
  const clean = sanitizeStringList(currentIds);
  if (
    fromIndex < 0 ||
    fromIndex >= clean.length ||
    toIndex < 0 ||
    toIndex >= clean.length ||
    fromIndex === toIndex
  ) {
    return clean;
  }
  const next = [...clean];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function moveRepoInOrder(
  repos: readonly Pick<RepoView, "id">[],
  savedOrder: readonly string[],
  repoId: string,
  delta: -1 | 1,
): string[] {
  const orderedIds = applyRepoOrder(repos, savedOrder).map((r) => r.id);
  const idx = orderedIds.indexOf(repoId);
  if (idx < 0) return orderedIds;
  const targetIdx = idx + delta;
  if (targetIdx < 0 || targetIdx >= orderedIds.length) return orderedIds;
  return reorderRepoIds(orderedIds, idx, targetIdx);
}

export type DropPosition = "before" | "after";

export function resolveDropPosition(
  clientY: number,
  rect: { top: number; height: number },
): DropPosition {
  return clientY < rect.top + rect.height / 2 ? "before" : "after";
}

export function placeRepoRelative(
  orderedIds: readonly string[],
  draggedId: string,
  targetId: string,
  position: DropPosition,
): string[] {
  const clean = sanitizeStringList(orderedIds);
  if (!draggedId || !targetId || draggedId === targetId) return clean;
  if (!clean.includes(draggedId) || !clean.includes(targetId)) return clean;

  const withoutDragged = clean.filter((id) => id !== draggedId);
  const targetIdx = withoutDragged.indexOf(targetId);
  const insertIdx = position === "before" ? targetIdx : targetIdx + 1;
  withoutDragged.splice(insertIdx, 0, draggedId);
  return withoutDragged;
}

export function isEffectiveRepoDrop(
  orderedIds: readonly string[],
  draggedId: string,
  targetId: string,
  position: DropPosition,
): boolean {
  const clean = sanitizeStringList(orderedIds);
  const next = placeRepoRelative(clean, draggedId, targetId, position);
  if (next.length !== clean.length) return false;
  for (let i = 0; i < next.length; i++) {
    if (next[i] !== clean[i]) return true;
  }
  return false;
}

export function recordScopeVisit(mru: readonly string[], scope: string): string[] {
  const trimmed = scope.trim();
  const clean = sanitizeStringList(mru);
  if (!trimmed) return clean;
  return [trimmed, ...clean.filter((entry) => entry !== trimmed)];
}

export function buildDockScopes(
  orderedRepos: readonly Pick<RepoView, "id">[],
  currentScope: string,
  mru: readonly string[],
): string[] {
  if (orderedRepos.length === 0) return [];
  const baseOrder = ["all", ...orderedRepos.map((r) => r.id)];
  const valid = new Set(baseOrder);

  const validMru: string[] = [];
  const seenMru = new Set<string>();
  for (const entry of mru) {
    if (valid.has(entry) && !seenMru.has(entry)) {
      seenMru.add(entry);
      validMru.push(entry);
    }
  }

  if (validMru.length === 0) {
    return baseOrder;
  }

  const out: string[] = [];
  const added = new Set<string>();
  const pushIfValid = (scope: string) => {
    if (valid.has(scope) && !added.has(scope)) {
      added.add(scope);
      out.push(scope);
    }
  };

  pushIfValid(currentScope);
  for (const scope of validMru) {
    pushIfValid(scope);
  }
  for (const scope of baseOrder) {
    pushIfValid(scope);
  }

  return out;
}
