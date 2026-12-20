import { useEffect, useId, useRef, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { PACKS, type AppearanceState } from "../../lib/appearance";
import { formatRoute, type AppRoute, type NavigableRoute } from "../../lib/router";
import type { RepoView, TaskView } from "../../types";
import { useDialogFocus } from "../overlays/Picker";
import {
  CloseIcon,
  MoreIcon,
  NavActiveIcon,
  NavDoneIcon,
  NavEpicsIcon,
  NavHoldIcon,
  NavInboxIcon,
  NavNowIcon,
  SettingsIcon,
} from "../primitives/Icons";
import { getRepoSyncState } from "./SyncIndicator";

export interface MobileTabBarProps {
  route: AppRoute;
  repos: RepoView[];
  tasks: TaskView[];
  appearance: AppearanceState;
  offline: boolean;
  moreOpen: boolean;
  onMoreOpenChange: (open: boolean) => void;
  onNavigate: (route: NavigableRoute) => void;
  onOpenAppearance: (anchor: HTMLElement) => void;
  onOpenSync: (anchor: HTMLElement) => void;
  onOpenShortcuts: () => void;
}

function isPlainClick(e: MouseEvent<HTMLAnchorElement>): boolean {
  return !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0;
}

export function MobileTabBar({
  route,
  repos,
  tasks,
  appearance,
  offline,
  moreOpen,
  onMoreOpenChange,
  onNavigate,
  onOpenAppearance,
  onOpenSync,
  onOpenShortcuts,
}: MobileTabBarProps) {
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const sheetTitleId = useId();

  useDialogFocus({
    open: moreOpen,
    containerRef: sheetRef,
    skipAutoFocus: true,
    restoreFocusTo: moreBtnRef.current,
  });

  useEffect(() => {
    if (!moreOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onMoreOpenChange(false);
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [moreOpen, onMoreOpenChange]);

  const liveCount = tasks.filter((t) => t.active_agent && t.status !== "blocked").length;
  const inboxCount = tasks.filter((t) => t.status === "inbox").length;
  const holdCount = tasks.filter((t) => t.status === "on_hold").length;
  const failingCount = repos.filter((r) => getRepoSyncState(r) === "failing").length;

  const explicitRepo = "repo" in route && route.kind !== "task" ? route.repo : undefined;
  const withRepo = <T extends Exclude<NavigableRoute, { kind: "task" }>>(target: T): T =>
    explicitRepo && !target.repo ? { ...target, repo: explicitRepo } : target;

  const handleLink = (target: NavigableRoute) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (isPlainClick(e)) {
      e.preventDefault();
      onMoreOpenChange(false);
      onNavigate(target);
    }
  };

  const nowTarget = withRepo({ kind: "now" });
  const inboxTarget = withRepo({ kind: "inbox" });
  const activeTarget = withRepo({ kind: "active" });
  const epicsTarget = withRepo({ kind: "epics" });
  const holdTarget = withRepo({ kind: "hold" });
  const doneTarget = withRepo({ kind: "done" });
  const settingsTarget = withRepo({ kind: "settings" });

  const moreActive =
    route.kind === "hold" || route.kind === "done" || route.kind === "settings";

  const packSpec = PACKS.find((p) => p.id === appearance.pack) ?? PACKS[0];
  const syncDotClass = offline
    ? "sync-warn-dot"
    : failingCount > 0
      ? "sync-err-dot"
      : repos.some((r) => getRepoSyncState(r) === "synced")
        ? "sync-ok-dot"
        : "sync-idle-dot";

  return (
    <>
      <nav className="mobile-tabbar" aria-label="Mobile navigation">
        <a
          className={`mobile-tab${route.kind === "now" ? " active" : ""}`}
          href={formatRoute(nowTarget)}
          aria-current={route.kind === "now" ? "page" : undefined}
          onClick={handleLink(nowTarget)}
        >
          <NavNowIcon size={17} />
          <span>Now</span>
          {liveCount > 0 && (
            <span
              className="live-dot mobile-tab-live-dot"
              aria-label={`${liveCount} ${liveCount === 1 ? "agent" : "agents"} working`}
            />
          )}
        </a>

        <a
          className={`mobile-tab${route.kind === "inbox" ? " active" : ""}`}
          href={formatRoute(inboxTarget)}
          aria-current={route.kind === "inbox" ? "page" : undefined}
          onClick={handleLink(inboxTarget)}
        >
          <NavInboxIcon size={17} />
          <span>Inbox</span>
          {inboxCount > 0 && <span className="mobile-tab-badge">{inboxCount}</span>}
        </a>

        <a
          className={`mobile-tab${route.kind === "active" ? " active" : ""}`}
          href={formatRoute(activeTarget)}
          aria-current={route.kind === "active" ? "page" : undefined}
          onClick={handleLink(activeTarget)}
        >
          <NavActiveIcon size={17} />
          <span>Active</span>
        </a>

        <a
          className={`mobile-tab${route.kind === "epics" || route.kind === "epic" ? " active" : ""}`}
          href={formatRoute(epicsTarget)}
          aria-current={route.kind === "epics" || route.kind === "epic" ? "page" : undefined}
          onClick={handleLink(epicsTarget)}
        >
          <NavEpicsIcon size={17} />
          <span>Epics</span>
        </a>

        <button
          ref={moreBtnRef}
          type="button"
          className={`mobile-tab${moreActive || moreOpen ? " active" : ""}`}
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          onClick={() => onMoreOpenChange(!moreOpen)}
        >
          <MoreIcon size={17} />
          <span>More</span>
        </button>
      </nav>

      {moreOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="sheet-backdrop"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) onMoreOpenChange(false);
            }}
          >
            <div
              ref={sheetRef}
              className="bottom-sheet mobile-more-sheet"
              role="dialog"
              aria-modal="true"
              aria-labelledby={sheetTitleId}
              tabIndex={-1}
            >
              <div className="sheet-grab" aria-hidden="true" />
              <div className="sheet-head">
                <span id={sheetTitleId} className="sheet-title">
                  More
                </span>
                <button
                  type="button"
                  className="btn btn-icon"
                  aria-label="Close"
                  onClick={() => onMoreOpenChange(false)}
                >
                  <CloseIcon size={15} />
                </button>
              </div>

              <div className="sheet-list">
                <a
                  className={`sheet-row${route.kind === "hold" ? " is-selected" : ""}`}
                  href={formatRoute(holdTarget)}
                  aria-current={route.kind === "hold" ? "page" : undefined}
                  onClick={handleLink(holdTarget)}
                >
                  <span className="picker-item-icon">
                    <NavHoldIcon size={16} />
                  </span>
                  <span className="picker-item-label">On hold</span>
                  {holdCount > 0 && <span className="picker-item-meta mono">{holdCount}</span>}
                </a>

                <a
                  className={`sheet-row${route.kind === "done" ? " is-selected" : ""}`}
                  href={formatRoute(doneTarget)}
                  aria-current={route.kind === "done" ? "page" : undefined}
                  onClick={handleLink(doneTarget)}
                >
                  <span className="picker-item-icon">
                    <NavDoneIcon size={16} />
                  </span>
                  <span className="picker-item-label">Done</span>
                </a>

                <a
                  className={`sheet-row${route.kind === "settings" ? " is-selected" : ""}`}
                  href={formatRoute(settingsTarget)}
                  aria-current={route.kind === "settings" ? "page" : undefined}
                  onClick={handleLink(settingsTarget)}
                >
                  <span className="picker-item-icon">
                    <SettingsIcon size={16} />
                  </span>
                  <span className="picker-item-label">Settings</span>
                </a>

                <div className="popover-sep mobile-more-sep" />

                <button
                  type="button"
                  className="sheet-row"
                  onClick={() => {
                    onMoreOpenChange(false);
                    if (moreBtnRef.current) {
                      onOpenAppearance(moreBtnRef.current);
                    }
                  }}
                >
                  <span className="picker-item-icon">
                    <span className="swatch-dot" aria-hidden="true" />
                  </span>
                  <span className="picker-item-label">Appearance</span>
                  <span className="picker-item-meta">
                    {packSpec.name} · {appearance.resolved === "dark" ? "Dark" : "Light"}
                  </span>
                </button>

                <button
                  type="button"
                  className="sheet-row"
                  onClick={() => {
                    onMoreOpenChange(false);
                    if (moreBtnRef.current) {
                      onOpenSync(moreBtnRef.current);
                    }
                  }}
                >
                  <span className="picker-item-icon">
                    <span className={syncDotClass} aria-hidden="true" />
                  </span>
                  <span className="picker-item-label">Sync status</span>
                  {failingCount > 0 && (
                    <span className="picker-item-meta">{failingCount} failing</span>
                  )}
                </button>

                <button
                  type="button"
                  className="sheet-row"
                  onClick={() => {
                    onMoreOpenChange(false);
                    onOpenShortcuts();
                  }}
                >
                  <span className="picker-item-icon mono">?</span>
                  <span className="picker-item-label">Keyboard shortcuts</span>
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
