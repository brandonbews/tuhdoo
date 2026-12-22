import { describe, expect, it } from "vitest";
import {
  buildRepoDisplayNameMap,
  formatRepoDisplayName,
  getBareRepoName,
  type RepoNameLike,
} from "./repoName";

describe("getBareRepoName", () => {
  it("strips owner and nested namespace prefixes", () => {
    expect(getBareRepoName("brandonbews/tuhdoo")).toBe("tuhdoo");
    expect(getBareRepoName("org/sub/repo")).toBe("repo");
    expect(getBareRepoName("tuhdoo")).toBe("tuhdoo");
  });

  it("handles trailing slashes, leading slashes, and surrounding whitespace", () => {
    expect(getBareRepoName("brandonbews/tuhdoo/")).toBe("tuhdoo");
    expect(getBareRepoName("brandonbews/tuhdoo///")).toBe("tuhdoo");
    expect(getBareRepoName("  brandonbews / tuhdoo /  ")).toBe("tuhdoo");
    expect(getBareRepoName("/tuhdoo")).toBe("tuhdoo");
  });

  it("gracefully handles blank, whitespace, and slash-only strings", () => {
    expect(getBareRepoName("")).toBe("");
    expect(getBareRepoName("   ")).toBe("");
    expect(getBareRepoName("/")).toBe("/");
    expect(getBareRepoName("///")).toBe("///");
  });
});

describe("formatRepoDisplayName and buildRepoDisplayNameMap", () => {
  it("returns bare names when all attached repos have distinct bare names", () => {
    const repos: RepoNameLike[] = [
      { id: "r1", name: "brandonbews/tuhdoo" },
      { id: "r2", name: "acme/web-app" },
      { id: "r3", name: "standalone" },
    ];

    expect(formatRepoDisplayName(repos[0], repos)).toBe("tuhdoo");
    expect(formatRepoDisplayName(repos[1], repos)).toBe("web-app");
    expect(formatRepoDisplayName(repos[2], repos)).toBe("standalone");

    const map = buildRepoDisplayNameMap(repos);
    expect(map.get("r1")).toBe("tuhdoo");
    expect(map.get("r2")).toBe("web-app");
    expect(map.get("r3")).toBe("standalone");
  });

  it("falls back to full name only for repos colliding on bare name (case-insensitive)", () => {
    const repos: RepoNameLike[] = [
      { id: "r1", name: "brandonbews/API" },
      { id: "r2", name: "acme/api" },
      { id: "r3", name: "brandonbews/tuhdoo" },
      { id: "r4", name: "ops/web/" },
      { id: "r5", name: "core/web" },
    ];

    expect(formatRepoDisplayName(repos[0], repos)).toBe("brandonbews/API");
    expect(formatRepoDisplayName(repos[1], repos)).toBe("acme/api");
    expect(formatRepoDisplayName(repos[2], repos)).toBe("tuhdoo");
    expect(formatRepoDisplayName(repos[3], repos)).toBe("ops/web/");
    expect(formatRepoDisplayName(repos[4], repos)).toBe("core/web");

    const map = buildRepoDisplayNameMap(repos);
    for (const repo of repos) {
      expect(map.get(repo.id)).toBe(formatRepoDisplayName(repo, repos));
    }
  });

  it("disambiguates when a bare repo collides with an owner/repo entry", () => {
    const repos: RepoNameLike[] = [
      { id: "r1", name: "api" },
      { id: "r2", name: "acme/api" },
    ];

    expect(formatRepoDisplayName(repos[0], repos)).toBe("api");
    expect(formatRepoDisplayName(repos[1], repos)).toBe("acme/api");
  });

  it("never collides a repo with itself and checks collisions for a repo not yet in allRepos", () => {
    const existing: RepoNameLike[] = [
      { id: "r1", name: "brandonbews/tuhdoo" },
      { id: "r1", name: "brandonbews/tuhdoo" },
    ];
    expect(formatRepoDisplayName(existing[0], existing)).toBe("tuhdoo");
    expect(buildRepoDisplayNameMap(existing).get("r1")).toBe("tuhdoo");

    const incomingCollision: RepoNameLike = { id: "r2", name: "acme/tuhdoo" };
    expect(formatRepoDisplayName(incomingCollision, existing)).toBe("acme/tuhdoo");

    const incomingUnique: RepoNameLike = { id: "r3", name: "acme/docs" };
    expect(formatRepoDisplayName(incomingUnique, existing)).toBe("docs");
  });

  it("preserves empty or slash-only names cleanly", () => {
    const repos: RepoNameLike[] = [
      { id: "r1", name: "" },
      { id: "r2", name: "/" },
    ];
    expect(formatRepoDisplayName(repos[0], repos)).toBe("");
    expect(formatRepoDisplayName(repos[1], repos)).toBe("/");
    expect(buildRepoDisplayNameMap(repos).get("r1")).toBe("");
    expect(buildRepoDisplayNameMap(repos).get("r2")).toBe("/");
  });
});
