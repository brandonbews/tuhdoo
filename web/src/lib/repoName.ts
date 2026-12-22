import type { RepoView } from "../types";

export type RepoNameLike = Pick<RepoView, "id" | "name">;

export function getBareRepoName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "";
  const parts = trimmed
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : trimmed;
}

export function buildRepoDisplayNameMap(
  allRepos: readonly RepoNameLike[],
): Map<string, string> {
  const idsByBareLower = new Map<string, Set<string>>();
  const bareById = new Map<string, string>();

  for (const repo of allRepos) {
    const bare = getBareRepoName(repo.name);
    bareById.set(repo.id, bare);
    if (!bare) continue;
    const key = bare.toLowerCase();
    let ids = idsByBareLower.get(key);
    if (!ids) {
      ids = new Set<string>();
      idsByBareLower.set(key, ids);
    }
    ids.add(repo.id);
  }

  const displayNames = new Map<string, string>();
  for (const repo of allRepos) {
    const bare = bareById.get(repo.id) ?? getBareRepoName(repo.name);
    const collides = bare ? (idsByBareLower.get(bare.toLowerCase())?.size ?? 0) > 1 : false;
    displayNames.set(repo.id, collides || !bare ? repo.name : bare);
  }
  return displayNames;
}

export function formatRepoDisplayName(
  repo: RepoNameLike,
  allRepos: readonly RepoNameLike[],
): string {
  const bare = getBareRepoName(repo.name);
  if (!bare) return repo.name;
  const bareLower = bare.toLowerCase();
  const collides = allRepos.some(
    (other) => other.id !== repo.id && getBareRepoName(other.name).toLowerCase() === bareLower,
  );
  return collides ? repo.name : bare;
}
