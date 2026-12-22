import { useEffect, useId, useMemo, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import { buildRepoDisplayNameMap } from "../../lib/repoName";
import type { RepoActivity } from "../../lib/store";
import type { RepoView } from "../../types";
import { Kbd } from "../primitives/Kbd";
import { RepoMonogram } from "../primitives/RepoBadge";
import { useDialogFocus } from "./Picker";

export const REPO_DOCK_PEEK_MS = 250;

export type RepoDockMode = "hold" | "toggle";

export type RepoDockState =
  | { open: false }
  | {
      open: true;
      mode: RepoDockMode;
      scopes: string[];
      activeIndex: number;
    };

export const CLOSED_REPO_DOCK: RepoDockState = { open: false };

export interface RepoDockKeyEvent {
  key: string;
  altKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

export interface RepoDockKeyContext {
  canOpen: boolean;
  currentScope: string;
  buildScopes: () => string[];
}

export interface RepoDockTransition {
  state: RepoDockState;
  consumed: boolean;
  commitScope?: string;
  peekAction?: "start" | "cancel";
}

export function stepDockIndex(current: number, delta: 1 | -1, length: number): number {
  if (length <= 0) return 0;
  return (((current + delta) % length) + length) % length;
}

export function openRepoDockPeek(
  state: RepoDockState,
  ctx: RepoDockKeyContext,
): RepoDockState {
  if (state.open || !ctx.canOpen) return state;
  const scopes = ctx.buildScopes();
  if (scopes.length < 2) return state;
  const startIndex = Math.max(0, scopes.indexOf(ctx.currentScope));
  return {
    open: true,
    mode: "hold",
    scopes,
    activeIndex: startIndex,
  };
}

export function reduceRepoDockKeyDown(
  state: RepoDockState,
  event: RepoDockKeyEvent,
  ctx: RepoDockKeyContext,
): RepoDockTransition {
  if (event.isComposing || event.keyCode === 229) {
    return { state, consumed: false, peekAction: state.open ? undefined : "cancel" };
  }

  const key = event.key;
  const lower = key.toLowerCase();
  const cmdOrCtrl = Boolean(event.metaKey || event.ctrlKey);
  const alt = Boolean(event.altKey);
  const shift = Boolean(event.shiftKey);

  if (state.open) {
    if (cmdOrCtrl && !alt && lower === "k") {
      return { state: CLOSED_REPO_DOCK, consumed: false, peekAction: "cancel" };
    }

    if (key === "Escape") {
      return { state: CLOSED_REPO_DOCK, consumed: true, peekAction: "cancel" };
    }

    const len = state.scopes.length;
    if (state.mode === "hold") {
      if (!cmdOrCtrl && !shift && key === "ArrowRight") {
        return {
          state: { ...state, activeIndex: stepDockIndex(state.activeIndex, 1, len) },
          consumed: true,
        };
      }
      if (!cmdOrCtrl && !shift && key === "ArrowLeft") {
        return {
          state: { ...state, activeIndex: stepDockIndex(state.activeIndex, -1, len) },
          consumed: true,
        };
      }
      if (!cmdOrCtrl && key === "Tab") {
        return {
          state: {
            ...state,
            activeIndex: stepDockIndex(state.activeIndex, shift ? -1 : 1, len),
          },
          consumed: true,
        };
      }
      if (!cmdOrCtrl && key === "Home") {
        return { state: { ...state, activeIndex: 0 }, consumed: true };
      }
      if (!cmdOrCtrl && key === "End") {
        return { state: { ...state, activeIndex: Math.max(0, len - 1) }, consumed: true };
      }
      if (!cmdOrCtrl && key === "Enter") {
        return {
          state: CLOSED_REPO_DOCK,
          consumed: true,
          commitScope: state.scopes[state.activeIndex],
        };
      }
      return { state, consumed: false };
    }

    // Toggle mode
    if (!cmdOrCtrl && !alt && key === "\\") {
      if (event.repeat) {
        return { state, consumed: true };
      }
      return { state: CLOSED_REPO_DOCK, consumed: true, peekAction: "cancel" };
    }
    if (!cmdOrCtrl && !alt && (key === "ArrowRight" || (lower === "l" && !shift))) {
      return {
        state: { ...state, activeIndex: stepDockIndex(state.activeIndex, 1, len) },
        consumed: true,
      };
    }
    if (!cmdOrCtrl && !alt && (key === "ArrowLeft" || (lower === "h" && !shift))) {
      return {
        state: { ...state, activeIndex: stepDockIndex(state.activeIndex, -1, len) },
        consumed: true,
      };
    }
    if (!cmdOrCtrl && !alt && key === "Tab") {
      return {
        state: {
          ...state,
          activeIndex: stepDockIndex(state.activeIndex, shift ? -1 : 1, len),
        },
        consumed: true,
      };
    }
    if (!cmdOrCtrl && !alt && key === "Home") {
      return { state: { ...state, activeIndex: 0 }, consumed: true };
    }
    if (!cmdOrCtrl && !alt && key === "End") {
      return { state: { ...state, activeIndex: Math.max(0, len - 1) }, consumed: true };
    }
    if (!cmdOrCtrl && !alt && (key === "Enter" || key === " ")) {
      return {
        state: CLOSED_REPO_DOCK,
        consumed: true,
        commitScope: state.scopes[state.activeIndex],
      };
    }
    return { state, consumed: false };
  }

  // Closed state
  if (!ctx.canOpen) {
    return { state, consumed: false, peekAction: "cancel" };
  }

  if (alt && !cmdOrCtrl && !shift && (key === "ArrowRight" || key === "ArrowLeft")) {
    const scopes = ctx.buildScopes();
    if (scopes.length < 2) {
      return { state, consumed: false, peekAction: "cancel" };
    }
    const startIndex = Math.max(0, scopes.indexOf(ctx.currentScope));
    const delta = key === "ArrowRight" ? 1 : -1;
    return {
      state: {
        open: true,
        mode: "hold",
        scopes,
        activeIndex: stepDockIndex(startIndex, delta, scopes.length),
      },
      consumed: true,
      peekAction: "cancel",
    };
  }

  if (key === "Alt" && !cmdOrCtrl && !shift) {
    if (event.repeat) {
      return { state, consumed: false };
    }
    const scopes = ctx.buildScopes();
    if (scopes.length < 2) {
      return { state, consumed: false, peekAction: "cancel" };
    }
    return { state, consumed: false, peekAction: "start" };
  }

  if (key === "\\" && !cmdOrCtrl && !alt && !event.repeat) {
    const scopes = ctx.buildScopes();
    if (scopes.length < 2) {
      return { state, consumed: false, peekAction: "cancel" };
    }
    const startIndex = Math.max(0, scopes.indexOf(ctx.currentScope));
    return {
      state: {
        open: true,
        mode: "toggle",
        scopes,
        activeIndex: startIndex,
      },
      consumed: true,
      peekAction: "cancel",
    };
  }

  return { state, consumed: false, peekAction: "cancel" };
}

export function reduceRepoDockKeyUp(
  state: RepoDockState,
  event: Pick<RepoDockKeyEvent, "key">,
): RepoDockTransition {
  if (event.key !== "Alt") {
    return { state, consumed: false };
  }
  if (state.open && state.mode === "hold") {
    return {
      state: CLOSED_REPO_DOCK,
      consumed: true,
      commitScope: state.scopes[state.activeIndex],
      peekAction: "cancel",
    };
  }
  return { state, consumed: false, peekAction: "cancel" };
}

export function reconcileRepoDockState(
  state: RepoDockState,
  repos: readonly Pick<RepoView, "id">[],
): RepoDockState {
  if (!state.open) return state;
  if (repos.length === 0) return CLOSED_REPO_DOCK;
  const valid = new Set<string>(["all", ...repos.map((r) => r.id)]);
  const nextScopes = state.scopes.filter((scope) => valid.has(scope));
  if (nextScopes.length < 2) return CLOSED_REPO_DOCK;
  if (nextScopes.length === state.scopes.length) return state;
  const prevSelected = state.scopes[state.activeIndex];
  const preservedIdx = prevSelected ? nextScopes.indexOf(prevSelected) : -1;
  const activeIndex =
    preservedIdx >= 0 ? preservedIdx : Math.min(state.activeIndex, nextScopes.length - 1);
  return {
    ...state,
    scopes: nextScopes,
    activeIndex,
  };
}

export interface RepoDockTileItem {
  scope: string;
  name: string;
  fullName?: string;
  prefix: string;
  color: string | null;
  hasBlocked: boolean;
  hasActiveAgent: boolean;
}

export function buildRepoDockItems(
  scopes: readonly string[],
  repos: readonly RepoView[],
  repoActivity: Readonly<Record<string, RepoActivity>>,
): RepoDockTileItem[] {
  const displayNames = buildRepoDisplayNameMap(repos);
  const byId = new Map<string, RepoView>();
  let anyBlocked = false;
  let anyActiveAgent = false;
  for (const repo of repos) {
    byId.set(repo.id, repo);
    const activity = repoActivity[repo.id];
    if (activity?.hasBlocked) anyBlocked = true;
    if (activity?.hasActiveAgent) anyActiveAgent = true;
  }

  const items: RepoDockTileItem[] = [];
  for (const scope of scopes) {
    if (scope === "all") {
      items.push({
        scope: "all",
        name: "All repos",
        prefix: "ALL",
        color: null,
        hasBlocked: anyBlocked,
        hasActiveAgent: anyActiveAgent,
      });
      continue;
    }
    const repo = byId.get(scope);
    if (!repo) continue;
    const activity = repoActivity[repo.id];
    const displayName = displayNames.get(repo.id) ?? repo.name;
    items.push({
      scope: repo.id,
      name: displayName,
      ...(displayName !== repo.name ? { fullName: repo.name } : {}),
      prefix: repo.prefix,
      color: repo.color,
      hasBlocked: Boolean(activity?.hasBlocked),
      hasActiveAgent: Boolean(activity?.hasActiveAgent),
    });
  }
  return items;
}

function tileStatusDescription(item: RepoDockTileItem): string | null {
  if (item.hasBlocked && item.hasActiveAgent) {
    return "Has blocked tasks and active agents";
  }
  if (item.hasBlocked) return "Has blocked tasks";
  if (item.hasActiveAgent) return "Has active agents";
  return null;
}

export interface RepoDockContentProps {
  mode: RepoDockMode;
  items: readonly RepoDockTileItem[];
  activeScope: string | null;
  currentScope: string;
  listId: string;
  dockRef?: RefObject<HTMLDivElement | null>;
  listRef?: RefObject<HTMLDivElement | null>;
  activeTileRef?: RefObject<HTMLButtonElement | null>;
  onCommit: (scope: string) => void;
}

export function RepoDockContent({
  mode,
  items,
  activeScope,
  currentScope,
  listId,
  dockRef,
  listRef,
  activeTileRef,
  onCommit,
}: RepoDockContentProps) {
  const activeIdx = activeScope ? items.findIndex((item) => item.scope === activeScope) : -1;
  const activeOptionId = activeIdx >= 0 ? `${listId}-opt-${activeIdx}` : undefined;

  return (
    <div
      ref={dockRef}
      className="repo-dock"
      role="dialog"
      aria-modal="true"
      aria-label="Switch repository"
      tabIndex={-1}
    >
      <div
        ref={listRef}
        id={listId}
        className="repo-dock-list"
        role="listbox"
        aria-label="Repositories"
        aria-orientation="horizontal"
        aria-activedescendant={activeOptionId}
        tabIndex={-1}
      >
        {items.map((item, idx) => {
          const selected = idx === activeIdx;
          const isCurrent = item.scope === currentScope;
          const statusDesc = tileStatusDescription(item);
          return (
            <button
              key={item.scope}
              id={`${listId}-opt-${idx}`}
              ref={selected ? activeTileRef : undefined}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={selected}
              aria-current={isCurrent ? "true" : undefined}
              className={`repo-dock-tile${selected ? " is-selected" : ""}${isCurrent ? " is-current" : ""}`}
              title={item.fullName ?? item.name}
              onClick={() => onCommit(item.scope)}
            >
              <span className="repo-dock-tile-chip-wrap">
                <RepoMonogram
                  prefix={item.prefix}
                  color={item.color}
                  className="repo-dock-monogram"
                />
                {(item.hasBlocked || item.hasActiveAgent) && (
                  <span className="repo-dock-pips" aria-hidden="true">
                    {item.hasBlocked && <span className="repo-dock-pip is-blocked" />}
                    {item.hasActiveAgent && <span className="repo-dock-pip is-live" />}
                  </span>
                )}
              </span>
              <span className="repo-dock-tile-name truncate">{item.name}</span>
              <span className="repo-dock-current-bar" aria-hidden="true" />
              {statusDesc && <span className="sr-only">{statusDesc}</span>}
            </button>
          );
        })}
      </div>

      <div className="repo-dock-foot">
        {mode === "hold" ? (
          <span className="repo-dock-hint">
            <Kbd>←</Kbd>
            <Kbd>→</Kbd>
            <span>choose · release</span>
            <Kbd>⌥</Kbd>
            <span>to switch ·</span>
            <Kbd>Esc</Kbd>
            <span>cancel</span>
          </span>
        ) : (
          <span className="repo-dock-hint">
            <Kbd>←</Kbd>
            <Kbd>→</Kbd>
            <span>choose ·</span>
            <Kbd>↵</Kbd>
            <span>switch ·</span>
            <Kbd>Esc</Kbd>
            <span>cancel</span>
          </span>
        )}
      </div>
    </div>
  );
}

export interface RepoDockProps {
  state: RepoDockState;
  repos: readonly RepoView[];
  repoActivity: Readonly<Record<string, RepoActivity>>;
  currentScope: string;
  onCommit: (scope: string) => void;
  onCancel: () => void;
}

export function RepoDock({
  state,
  repos,
  repoActivity,
  currentScope,
  onCommit,
  onCancel,
}: RepoDockProps) {
  const dockRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const activeTileRef = useRef<HTMLButtonElement>(null);
  const listId = useId();

  const items = useMemo(
    () => (state.open ? buildRepoDockItems(state.scopes, repos, repoActivity) : []),
    [state, repos, repoActivity],
  );

  useDialogFocus({
    open: state.open,
    trapActive: false,
    containerRef: dockRef,
    initialFocusRef: listRef,
  });

  const activeScope = state.open ? (state.scopes[state.activeIndex] ?? null) : null;
  useEffect(() => {
    if (!state.open || !activeScope) return;
    activeTileRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [state.open, activeScope]);

  if (!state.open || items.length === 0 || typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <div
      className="repo-dock-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <RepoDockContent
        mode={state.mode}
        items={items}
        activeScope={activeScope}
        currentScope={currentScope}
        listId={listId}
        dockRef={dockRef}
        listRef={listRef}
        activeTileRef={activeTileRef}
        onCommit={onCommit}
      />
    </div>,
    document.body,
  );
}
