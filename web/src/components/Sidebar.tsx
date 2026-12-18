import { ProgressRing } from "../icons";
import type { EpicView, NavTarget, RepoView } from "../types";
import { EPIC_COLORS, PRIORITY_LABELS } from "../types";

interface SidebarProps {
  repos: RepoView[];
  selectedRepo: string;
  onSelectRepo: (repo: string) => void;
  onOpenAttachRepo: () => void;
  nav: NavTarget;
  onNavigate: (target: NavTarget) => void;
  counts: { inbox: number; active: number; epics: number; hold: number; done: number };
  epics: EpicView[];
  onOpenNewEpic: () => void;
  sseConnected: boolean;
  activeAgentCount: number;
  onSyncNow: () => void;
  syncing: boolean;
  onSignOut?: () => void;
}

export function Sidebar({
  repos,
  selectedRepo,
  onSelectRepo,
  onOpenAttachRepo,
  nav,
  onNavigate,
  counts,
  epics,
  onOpenNewEpic,
  sseConnected,
  activeAgentCount,
  onSyncNow,
  syncing,
  onSignOut,
}: SidebarProps) {
  return (
    <aside className="rail">
      <div className="repo-bar">
        <div className="repo-picker">
          <span className="brand-mark">t</span>
          <select
            className="repo-select"
            aria-label="Repository"
            value={selectedRepo}
            onChange={(e) => onSelectRepo(e.target.value)}
          >
            {repos.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
            {repos.length > 1 && <option value="all">All repos ({repos.length})</option>}
            {repos.length === 0 && <option value="">No repos attached</option>}
          </select>
          <span className="repo-caret">▾</span>
        </div>
        <button
          type="button"
          className="icon-square"
          title="Attach local git repo"
          onClick={onOpenAttachRepo}
        >
          +
        </button>
      </div>

      <nav className="nav-group">
        <button
          type="button"
          className={`nav-item ${nav.kind === "inbox" ? "active" : ""}`}
          onClick={() => onNavigate({ kind: "inbox" })}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M2.5 9.5h3l1 2h3l1-2h3" />
            <rect x="2.5" y="3" width="11" height="10" rx="2" />
          </svg>
          <span className="nav-text">Inbox</span>
          {counts.inbox > 0 && <span className="nav-badge accent">{counts.inbox}</span>}
        </button>

        <button
          type="button"
          className={`nav-item ${nav.kind === "active" ? "active" : ""}`}
          onClick={() => onNavigate({ kind: "active" })}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="8" cy="8" r="5.5" />
            <path d="M8 2.5A5.5 5.5 0 0 1 13.5 8H8Z" fill="currentColor" stroke="none" />
          </svg>
          <span className="nav-text">Active</span>
          <span className="nav-badge">{counts.active}</span>
        </button>

        <button
          type="button"
          className={`nav-item ${nav.kind === "epics" ? "active" : ""}`}
          onClick={() => onNavigate({ kind: "epics" })}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <rect x="2.5" y="3" width="11" height="3.5" rx="1" />
            <rect x="2.5" y="9.5" width="11" height="3.5" rx="1" />
          </svg>
          <span className="nav-text">Epics</span>
          <span className="nav-badge">{counts.epics}</span>
        </button>

        <button
          type="button"
          className={`nav-item ${nav.kind === "hold" ? "active" : ""}`}
          onClick={() => onNavigate({ kind: "hold" })}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="8" cy="8" r="5.5" />
            <path d="M6.5 6v4M9.5 6v4" />
          </svg>
          <span className="nav-text">On Hold</span>
          {counts.hold > 0 && <span className="nav-badge">{counts.hold}</span>}
        </button>

        <button
          type="button"
          className={`nav-item ${nav.kind === "done" ? "active" : ""}`}
          onClick={() => onNavigate({ kind: "done" })}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="8" cy="8" r="5.5" />
            <path d="M5.5 8.2 7.2 10l3.3-3.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="nav-text">Done</span>
          {counts.done > 0 && <span className="nav-badge">{counts.done}</span>}
        </button>
      </nav>

      <div className="nav-group rail-epics">
        <div className="nav-section-head">
          <span className="nav-label">Epics</span>
          <button
            type="button"
            className="nav-mini-btn"
            title="New Epic"
            disabled={repos.length === 0}
            onClick={onOpenNewEpic}
          >
            +
          </button>
        </div>
        {epics
          .filter((e) => e.status !== "completed")
          .map((e, idx) => (
            <button
              key={e.id}
              type="button"
              className={`nav-item ${nav.kind === "epic" && nav.epicId === e.id ? "active" : ""}`}
              title={
                e.priority !== null ? `${e.title} (${PRIORITY_LABELS[e.priority]})` : e.title
              }
              onClick={() => onNavigate({ kind: "epic", epicId: e.id })}
            >
              <ProgressRing
                done={e.done_count}
                total={e.total_count}
                color={e.color || EPIC_COLORS[idx % EPIC_COLORS.length]}
                size={13}
              />
              <span className="nav-text">{e.title}</span>
            </button>
          ))}
      </div>

      <div className="rail-footer">
        <div className="sync-row">
          <span className="sync-status">
            <span className={`status-dot ${sseConnected ? "" : "offline"}`} />
            <span>
              {sseConnected ? "Live" : "Reconnecting"}
              {activeAgentCount > 0 ? ` · ${activeAgentCount} agent${activeAgentCount > 1 ? "s" : ""}` : ""}
            </span>
          </span>
          {selectedRepo && selectedRepo !== "all" && (
            <button
              type="button"
              className="btn btn-sm"
              style={{ padding: "1px 6px", fontSize: 11 }}
              disabled={syncing}
              onClick={onSyncNow}
            >
              {syncing ? "…" : "Sync"}
            </button>
          )}
        </div>
        <div className="kbd-row">
          <span>
            <kbd>C</kbd> New
          </span>
          <span>
            <kbd>J</kbd>/<kbd>K</kbd> Move
          </span>
          <span>
            <kbd>/</kbd> Search
          </span>
          {onSignOut && (
            <button type="button" className="rail-signout-btn" onClick={onSignOut}>
              Sign out
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
