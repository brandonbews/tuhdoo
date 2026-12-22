import type { ActiveGroup, ActiveLayout, ActiveOrder, InboxLayout } from "./uiPrefs";

export const BASE_PATH = "";

export type PriorityParam = "urgent" | "high" | "medium" | "low" | "none";
export type EpicsStatusFilter = "all" | "active" | "planned" | "paused" | "completed";
export type SettingsSection = "appearance" | "repos" | "labels" | "access";

export interface NowRoute {
  kind: "now";
  repo?: string;
}

export interface InboxRoute {
  kind: "inbox";
  repo?: string;
  view?: InboxLayout;
}

export interface ActiveRoute {
  kind: "active";
  repo?: string;
  layout?: ActiveLayout;
  group?: ActiveGroup;
  order?: ActiveOrder;
  priority?: PriorityParam[];
  epic?: string[];
  label?: string[];
  agent?: boolean;
  blocked?: boolean;
  q?: string;
}

export interface EpicsRoute {
  kind: "epics";
  repo?: string;
  status?: EpicsStatusFilter;
  q?: string;
}

export type EpicDetailRoute =
  | {
      kind: "epic";
      repo: string;
      displayId: string;
    }
  | {
      kind: "epic";
      id: string;
      repo?: string;
    };

export function epicRouteFor(epic: {
  repo_id: string;
  id: string;
  display_id?: string | null;
}): EpicDetailRoute {
  if (epic.display_id) {
    return { kind: "epic", repo: epic.repo_id, displayId: epic.display_id };
  }
  return { kind: "epic", id: epic.id, repo: epic.repo_id };
}

export interface HoldRoute {
  kind: "hold";
  repo?: string;
  q?: string;
}

export interface DoneRoute {
  kind: "done";
  repo?: string;
  q?: string;
}

export interface SettingsRoute {
  kind: "settings";
  repo?: string;
  section?: SettingsSection;
}

export interface TaskRoute {
  kind: "task";
  repo: string;
  displayId: string;
  full: boolean;
}

export interface NotFoundRoute {
  kind: "not_found";
  path: string;
}

export type NavigableRoute =
  | NowRoute
  | InboxRoute
  | ActiveRoute
  | EpicsRoute
  | EpicDetailRoute
  | HoldRoute
  | DoneRoute
  | SettingsRoute
  | TaskRoute;

export type AppRoute = NavigableRoute | NotFoundRoute;

export interface TaskHistoryState {
  backgroundUrl: string;
}

const VALID_LAYOUTS = new Set<string>(["board", "list"]);
const VALID_GROUPS = new Set<string>(["status", "epic", "priority", "none"]);
const VALID_ORDERS = new Set<string>(["priority", "updated", "created"]);
const VALID_INBOX_VIEWS = new Set<string>(["stack", "list"]);
const VALID_EPIC_STATUSES = new Set<string>(["all", "active", "planned", "paused", "completed"]);
const VALID_PRIORITIES = new Set<string>(["urgent", "high", "medium", "low", "none"]);
const VALID_SETTINGS_SECTIONS = new Set<string>(["appearance", "repos", "labels", "access"]);

function normalizeBasePath(basePath: string): string {
  const trimmed = basePath.trim();
  if (!trimmed || trimmed === "/") return "";
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withSlash.replace(/\/+$/, "");
}

function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function isDotlessSegment(seg: string): boolean {
  return seg.length > 0 && !seg.includes(".") && !seg.includes("/");
}

function assertDotlessSegment(seg: string, field: string): string {
  const trimmed = seg.trim();
  if (!isDotlessSegment(trimmed)) {
    throw new Error(`Invalid route segment for ${field}: "${seg}"`);
  }
  return encodeURIComponent(trimmed);
}

function parseCsv(raw: string | null): string[] | undefined {
  if (!raw) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out.length > 0 ? out : undefined;
}

function parsePriorities(raw: string | null): PriorityParam[] | undefined {
  const parts = parseCsv(raw);
  if (!parts) return undefined;
  const filtered = parts.filter((p): p is PriorityParam => VALID_PRIORITIES.has(p));
  return filtered.length > 0 ? filtered : undefined;
}

function parseOptionalNonEmpty(raw: string | null): string | undefined {
  const trimmed = raw?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseRepoParam(params: URLSearchParams): string | undefined {
  return parseOptionalNonEmpty(params.get("repo"));
}

function formatQuery(entries: Array<[string, string, boolean?]>): string {
  const parts: string[] = [];
  for (const [key, value, keepCommas] of entries) {
    if (!value) continue;
    const encoded = keepCommas
      ? value
          .split(",")
          .map((item) => encodeURIComponent(item))
          .join(",")
      : encodeURIComponent(value);
    parts.push(`${encodeURIComponent(key)}=${encoded}`);
  }
  return parts.length > 0 ? `?${parts.join("&")}` : "";
}

export function parseRoute(url: string, basePath: string = BASE_PATH): AppRoute {
  const base = normalizeBasePath(basePath);
  if (url.startsWith("//")) {
    return { kind: "not_found", path: url };
  }
  let parsed: URL;
  try {
    parsed = new URL(url, "http://tuhdoo.local");
  } catch {
    return { kind: "not_found", path: url };
  }
  const pathname = parsed.pathname;

  let relativePath = pathname;
  if (base) {
    if (pathname === base) {
      relativePath = "/";
    } else if (pathname.startsWith(`${base}/`)) {
      relativePath = pathname.slice(base.length);
    } else {
      return { kind: "not_found", path: pathname };
    }
  }

  const rawSegments = relativePath.split("/").filter(Boolean);
  const segments = rawSegments.map(decodeSegment);
  if (segments.some((seg) => !isDotlessSegment(seg))) {
    return { kind: "not_found", path: pathname };
  }

  const params = parsed.searchParams;
  const repo = parseRepoParam(params);

  if (segments.length === 0 || (segments.length === 1 && segments[0] === "now")) {
    return repo ? { kind: "now", repo } : { kind: "now" };
  }

  const [head, second, third, fourth] = segments;

  if (head === "inbox" && segments.length === 1) {
    const rawView = params.get("view");
    const route: InboxRoute = { kind: "inbox" };
    if (repo) route.repo = repo;
    if (rawView && VALID_INBOX_VIEWS.has(rawView)) route.view = rawView as InboxLayout;
    return route;
  }

  if (head === "active" && segments.length === 1) {
    const route: ActiveRoute = { kind: "active" };
    if (repo) route.repo = repo;
    const layout = params.get("layout");
    if (layout && VALID_LAYOUTS.has(layout)) route.layout = layout as ActiveLayout;
    const group = params.get("group");
    if (group && VALID_GROUPS.has(group)) route.group = group as ActiveGroup;
    const order = params.get("order");
    if (order && VALID_ORDERS.has(order)) route.order = order as ActiveOrder;
    const priority = parsePriorities(params.get("priority"));
    if (priority) route.priority = priority;
    const epic = parseCsv(params.get("epic"));
    if (epic) route.epic = epic;
    const label = parseCsv(params.get("label"));
    if (label) route.label = label;
    if (params.get("agent") === "1") route.agent = true;
    if (params.get("blocked") === "1") route.blocked = true;
    const q = parseOptionalNonEmpty(params.get("q"));
    if (q) route.q = q;
    return route;
  }

  if (head === "epics" && segments.length === 1) {
    const route: EpicsRoute = { kind: "epics" };
    if (repo) route.repo = repo;
    const status = params.get("status");
    if (status && VALID_EPIC_STATUSES.has(status)) route.status = status as EpicsStatusFilter;
    const q = parseOptionalNonEmpty(params.get("q"));
    if (q) route.q = q;
    return route;
  }

  if (head === "epics" && segments.length === 2 && second) {
    const route: EpicDetailRoute = { kind: "epic", id: second };
    if (repo) route.repo = repo;
    return route;
  }

  if (head === "epics" && segments.length === 3 && second && third) {
    return { kind: "epic", repo: second, displayId: third };
  }

  if (head === "hold" && segments.length === 1) {
    const route: HoldRoute = { kind: "hold" };
    if (repo) route.repo = repo;
    const q = parseOptionalNonEmpty(params.get("q"));
    if (q) route.q = q;
    return route;
  }

  if (head === "done" && segments.length === 1) {
    const route: DoneRoute = { kind: "done" };
    if (repo) route.repo = repo;
    const q = parseOptionalNonEmpty(params.get("q"));
    if (q) route.q = q;
    return route;
  }

  if (head === "settings" && segments.length === 1) {
    const route: SettingsRoute = { kind: "settings" };
    if (repo) route.repo = repo;
    const hash = parsed.hash.replace(/^#/, "");
    if (hash && VALID_SETTINGS_SECTIONS.has(hash)) {
      route.section = hash as SettingsSection;
    }
    return route;
  }

  if (head === "t" && second && third) {
    if (segments.length === 3) {
      return { kind: "task", repo: second, displayId: third, full: false };
    }
    if (segments.length === 4 && fourth === "full") {
      return { kind: "task", repo: second, displayId: third, full: true };
    }
  }

  return { kind: "not_found", path: pathname };
}

export function formatRoute(route: NavigableRoute, basePath: string = BASE_PATH): string {
  const base = normalizeBasePath(basePath);
  const query: Array<[string, string, boolean?]> = [];
  let path = "";
  let hash = "";

  switch (route.kind) {
    case "now":
      path = "/now";
      if (route.repo) query.push(["repo", route.repo]);
      break;
    case "inbox":
      path = "/inbox";
      if (route.repo) query.push(["repo", route.repo]);
      if (route.view) query.push(["view", route.view]);
      break;
    case "active":
      path = "/active";
      if (route.repo) query.push(["repo", route.repo]);
      if (route.layout) query.push(["layout", route.layout]);
      if (route.group) query.push(["group", route.group]);
      if (route.order) query.push(["order", route.order]);
      if (route.priority?.length) query.push(["priority", route.priority.join(","), true]);
      if (route.epic?.length) query.push(["epic", route.epic.join(","), true]);
      if (route.label?.length) query.push(["label", route.label.join(","), true]);
      if (route.agent) query.push(["agent", "1"]);
      if (route.blocked) query.push(["blocked", "1"]);
      if (route.q?.trim()) query.push(["q", route.q.trim()]);
      break;
    case "epics":
      path = "/epics";
      if (route.repo) query.push(["repo", route.repo]);
      if (route.status) query.push(["status", route.status]);
      if (route.q?.trim()) query.push(["q", route.q.trim()]);
      break;
    case "epic":
      if ("displayId" in route) {
        const repoSeg = assertDotlessSegment(route.repo, "epic.repo");
        const idSeg = assertDotlessSegment(route.displayId, "epic.displayId");
        path = `/epics/${repoSeg}/${idSeg}`;
      } else {
        path = `/epics/${assertDotlessSegment(route.id, "epic.id")}`;
        if (route.repo) query.push(["repo", route.repo]);
      }
      break;
    case "hold":
      path = "/hold";
      if (route.repo) query.push(["repo", route.repo]);
      if (route.q?.trim()) query.push(["q", route.q.trim()]);
      break;
    case "done":
      path = "/done";
      if (route.repo) query.push(["repo", route.repo]);
      if (route.q?.trim()) query.push(["q", route.q.trim()]);
      break;
    case "settings":
      path = "/settings";
      if (route.repo) query.push(["repo", route.repo]);
      if (route.section) hash = `#${route.section}`;
      break;
    case "task": {
      const repoSeg = assertDotlessSegment(route.repo, "task.repo");
      const idSeg = assertDotlessSegment(route.displayId, "task.displayId");
      path = `/t/${repoSeg}/${idSeg}${route.full ? "/full" : ""}`;
      break;
    }
  }

  return `${base}${path}${formatQuery(query)}${hash}`;
}

export function readBackgroundUrl(state: unknown): string | null {
  if (!state || typeof state !== "object") return null;
  const candidate = (state as Partial<TaskHistoryState>).backgroundUrl;
  return typeof candidate === "string" && candidate.length > 0 ? candidate : null;
}

export function currentBrowserUrl(): string {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

export function navigateToUrl(
  url: string,
  options?: { replace?: boolean; state?: TaskHistoryState | null },
): void {
  const replace = options?.replace ?? false;
  const nextState = options?.state !== undefined ? options.state : null;
  if (currentBrowserUrl() !== url) {
    if (replace) {
      window.history.replaceState(nextState, "", url);
    } else {
      window.history.pushState(nextState, "", url);
    }
  }
}

export function navigateRoute(
  route: NavigableRoute,
  options?: { replace?: boolean; state?: TaskHistoryState | null },
): string {
  const url = formatRoute(route);
  navigateToUrl(url, options);
  return url;
}

export interface ScopeSwitchRouteInput {
  route: AppRoute;
  nextScope: string;
  backgroundUrl?: string | null;
  activeEpicRepoId?: string | null;
}

export interface ScopeSwitchRouteResult {
  nextRoute: NavigableRoute | null;
  replace?: boolean;
  nextBackgroundUrl?: string | null;
}

export function resolveEpicRouteRepo(
  route: EpicDetailRoute,
  activeEpicRepoId?: string | null,
): string | null {
  if ("displayId" in route) return route.repo;
  if (route.repo && route.repo !== "all") return route.repo;
  return activeEpicRepoId ?? null;
}

export function resolveRouteForScopeChange({
  route,
  nextScope,
  backgroundUrl = null,
  activeEpicRepoId = null,
}: ScopeSwitchRouteInput): ScopeSwitchRouteResult {
  if (route.kind === "task") {
    if (nextScope !== "all" && nextScope !== route.repo) {
      if (!route.full && backgroundUrl) {
        const bg = parseRoute(backgroundUrl);
        if (bg.kind === "epic") {
          const bgEpicRepo = resolveEpicRouteRepo(bg, activeEpicRepoId);
          if (bgEpicRepo && bgEpicRepo !== nextScope) {
            const hadExplicitRepo = !("displayId" in bg) && Boolean(bg.repo);
            return {
              nextRoute: hadExplicitRepo ? { kind: "epics", repo: nextScope } : { kind: "epics" },
            };
          }
          return { nextRoute: bg };
        }
        if (bg.kind !== "not_found" && bg.kind !== "task") {
          return {
            nextRoute: bg.repo ? { ...bg, repo: nextScope } : bg,
          };
        }
      }
      return { nextRoute: { kind: "active" } };
    }

    if (!route.full && backgroundUrl) {
      const bg = parseRoute(backgroundUrl);
      if (
        bg.kind !== "not_found" &&
        bg.kind !== "task" &&
        !(bg.kind === "epic" && "displayId" in bg) &&
        bg.repo &&
        bg.repo !== nextScope
      ) {
        return {
          nextRoute: null,
          nextBackgroundUrl: formatRoute({ ...bg, repo: nextScope }),
        };
      }
    }
    return { nextRoute: null };
  }

  if (route.kind === "epic") {
    const epicRepo = resolveEpicRouteRepo(route, activeEpicRepoId);
    if (nextScope !== "all" && epicRepo && nextScope !== epicRepo) {
      const hadExplicitRepo = !("displayId" in route) && Boolean(route.repo);
      return {
        nextRoute: hadExplicitRepo ? { kind: "epics", repo: nextScope } : { kind: "epics" },
      };
    }
    if (!("displayId" in route) && route.repo && route.repo !== nextScope) {
      return {
        nextRoute: { ...route, repo: nextScope },
        replace: true,
      };
    }
    return { nextRoute: null };
  }

  if (route.kind !== "not_found" && route.repo && route.repo !== nextScope) {
    return {
      nextRoute: { ...route, repo: nextScope },
      replace: true,
    };
  }

  return { nextRoute: null };
}
