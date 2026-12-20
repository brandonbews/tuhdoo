import { useState } from "react";
import { Avatar } from "../components/primitives/Avatar";
import { Button, type ButtonVariant } from "../components/primitives/Button";
import { EmptyState } from "../components/primitives/EmptyState";
import {
  AlertIcon,
  BoardIcon,
  BotIcon,
  BrandMark,
  CheckIcon,
  ChevronIcon,
  CloseIcon,
  EpicIcon,
  ExpandIcon,
  FilterIcon,
  LabelIcon,
  LinkIcon,
  ListIcon,
  MoreIcon,
  NavActiveIcon,
  NavDoneIcon,
  NavEpicsIcon,
  NavHoldIcon,
  NavInboxIcon,
  NavNowIcon,
  PersonIcon,
  PlusIcon,
  PriorityIcon,
  SearchIcon,
  SettingsIcon,
  SidebarIcon,
  SlidersIcon,
  StatusIcon,
} from "../components/primitives/Icons";
import { Checkbox, Input, SearchInput, Switch } from "../components/primitives/Input";
import { Kbd } from "../components/primitives/Kbd";
import { LabelChip } from "../components/primitives/LabelChip";
import { ProgressRing } from "../components/primitives/ProgressRing";
import { RepoBadge } from "../components/primitives/RepoBadge";
import { SegmentedControl } from "../components/primitives/SegmentedControl";
import { SkeletonCard, SkeletonList } from "../components/primitives/Skeleton";
import { SwatchPicker } from "../components/primitives/SwatchPicker";
import { Tooltip } from "../components/primitives/Tooltip";
import {
  DENSITIES,
  FONTS,
  PACKS,
  setActiveRepoColor,
  type AppearanceMode,
  type AppearanceState,
  type PersistedAppearance,
} from "../lib/appearance";
import { renderMarkdown, toggleMarkdownCheckbox } from "../lib/markdown";
import { BOARD_STATUS_LABELS } from "../lib/tasks";
import {
  EPIC_STATUSES,
  EPIC_STATUS_LABELS,
  PRIORITIES,
  PRIORITY_LABELS,
  type TaskStatus,
} from "../types";

const STATUSES: readonly TaskStatus[] = [
  "inbox",
  "on_hold",
  "ready",
  "in_progress",
  "blocked",
  "done",
  "cancelled",
];

const BUTTON_VARIANTS: readonly { variant: ButtonVariant; label: string }[] = [
  { variant: "primary", label: "Primary" },
  { variant: "secondary", label: "Secondary" },
  { variant: "ghost", label: "Ghost" },
  { variant: "danger", label: "Danger" },
  { variant: "icon", label: "Icon" },
];

const SAMPLE_MD = `## Checklist
- [x] Render **bold**, *italic*, and \`inline code\`
- [ ] Toggle checkboxes in place
- Safe link: [tuhdoo](https://tuhdoo.com)
- Blocked script: <script>alert(1)</script> and [bad](javascript:alert(1))`;

export function ComponentSheet({
  appearance,
  onUpdateAppearance,
}: {
  appearance: AppearanceState;
  onUpdateAppearance: (patch: Partial<PersistedAppearance>) => void;
}) {
  const [segValue, setSegValue] = useState<"board" | "list">("board");
  const [searchValue, setSearchValue] = useState("picker");
  const [switchOn, setSwitchOn] = useState(true);
  const [checkOn, setCheckOn] = useState(true);
  const [swatchColor, setSwatchColor] = useState<string | null>("#10b981");
  const [repoPreviewColor, setRepoPreviewColor] = useState<string | null>(null);
  const [mdSource, setMdSource] = useState(SAMPLE_MD);

  const handleRepoColorPreview = (hex: string | null) => {
    setRepoPreviewColor(hex);
    setActiveRepoColor(hex);
  };

  return (
    <div style={{ height: "100dvh", overflowY: "auto", background: "var(--bg-app)" }}>
      <div className="repo-top-bar" aria-hidden="true" />
      <header
        style={{
          position: "sticky",
          top: "var(--repo-bar-h)",
          zIndex: "var(--z-sticky)",
          background: "color-mix(in srgb, var(--bg-app) 90%, transparent)",
          backdropFilter: "blur(12px)",
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        <div
          style={{
            maxWidth: 1320,
            margin: "0 auto",
            padding: "10px 24px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <BrandMark size={20} />
            <span className="display" style={{ fontSize: 15 }}>
              tuhdoo · Component Sheet
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <SegmentedControl
              ariaLabel="Color pack"
              value={appearance.pack}
              options={PACKS.map((p) => ({ value: p.id, label: p.name }))}
              onChange={(pack) => onUpdateAppearance({ pack })}
            />
            <SegmentedControl<AppearanceMode>
              ariaLabel="Color mode"
              value={appearance.mode}
              options={[
                { value: "light", label: "Light" },
                { value: "dark", label: "Dark" },
                { value: "system", label: "System" },
              ]}
              onChange={(mode) => onUpdateAppearance({ mode })}
            />
            <SegmentedControl
              ariaLabel="Font profile"
              value={appearance.font}
              options={FONTS.map((f) => ({ value: f.id, label: f.name }))}
              onChange={(font) => onUpdateAppearance({ font })}
            />
            <SegmentedControl
              ariaLabel="Density"
              value={appearance.density}
              options={DENSITIES.map((d) => ({ value: d.id, label: d.name }))}
              onChange={(density) => onUpdateAppearance({ density })}
            />
            <SwatchPicker
              value={repoPreviewColor}
              onChange={handleRepoColorPreview}
              ariaLabel="Preview repo identity color"
              showLabel
            />
          </div>
        </div>
      </header>

      <main
        style={{
          maxWidth: 1320,
          margin: "0 auto",
          padding: "28px 24px 80px",
          display: "flex",
          flexDirection: "column",
          gap: 32,
        }}
      >
        {/* 1. Buttons & Controls */}
        <section className="panel-card">
          <div className="section-eyebrow">01 · Buttons &amp; Controls</div>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 720 }}>
              <thead>
                <tr
                  style={{
                    borderBottom: "1px solid var(--border-subtle)",
                    fontSize: "var(--text-2xs)",
                    color: "var(--fg-muted)",
                    textAlign: "left",
                  }}
                >
                  <th style={{ padding: "6px 10px" }}>Variant</th>
                  <th style={{ padding: "6px 10px" }}>Default</th>
                  <th style={{ padding: "6px 10px" }}>Hover</th>
                  <th style={{ padding: "6px 10px" }}>Focus-visible</th>
                  <th style={{ padding: "6px 10px" }}>Active</th>
                  <th style={{ padding: "6px 10px" }}>Disabled</th>
                  <th style={{ padding: "6px 10px" }}>Loading</th>
                </tr>
              </thead>
              <tbody>
                {BUTTON_VARIANTS.map(({ variant, label }) => {
                  const content =
                    variant === "icon" ? <PlusIcon size={14} /> : label;
                  const ariaLabel = variant === "icon" ? "Add item" : undefined;
                  return (
                    <tr key={variant} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                      <td style={{ padding: "10px", fontSize: "var(--text-xs)", fontWeight: 600 }}>
                        {label}
                      </td>
                      <td style={{ padding: "10px" }}>
                        <Button variant={variant} aria-label={ariaLabel}>
                          {content}
                        </Button>
                      </td>
                      <td style={{ padding: "10px" }}>
                        <Button variant={variant} className="sim-hover" aria-label={ariaLabel}>
                          {content}
                        </Button>
                      </td>
                      <td style={{ padding: "10px" }}>
                        <Button variant={variant} className="sim-focus" aria-label={ariaLabel}>
                          {content}
                        </Button>
                      </td>
                      <td style={{ padding: "10px" }}>
                        <Button variant={variant} className="sim-active" aria-label={ariaLabel}>
                          {content}
                        </Button>
                      </td>
                      <td style={{ padding: "10px" }}>
                        <Button variant={variant} disabled aria-label={ariaLabel}>
                          {content}
                        </Button>
                      </td>
                      <td style={{ padding: "10px" }}>
                        <Button variant={variant} loading aria-label={ariaLabel}>
                          {variant === "icon" ? null : "Saving…"}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", paddingTop: 8 }}>
            <SegmentedControl
              ariaLabel="Layout example"
              value={segValue}
              options={[
                { value: "board", label: "Board", icon: <BoardIcon size={12} /> },
                { value: "list", label: "List", icon: <ListIcon size={12} /> },
              ]}
              onChange={setSegValue}
            />
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Kbd>⌘K</Kbd>
              <Kbd>C</Kbd>
              <Kbd>G N</Kbd>
              <Kbd>Esc</Kbd>
            </div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
              <Tooltip label="Toggle sidebar" shortcut="[" placement="top">
                <Button variant="icon" aria-label="Toggle sidebar">
                  <SidebarIcon size={14} />
                </Button>
              </Tooltip>
              <span className="tip">
                <span>Command palette</span>
                <Kbd>⌘K</Kbd>
              </span>
            </div>
          </div>
        </section>

        {/* 2. Inputs & SwatchPicker */}
        <section className="panel-card">
          <div className="section-eyebrow">02 · Inputs &amp; SwatchPicker</div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: 14,
            }}
          >
            <Input label="Default" placeholder="Task title…" />
            <Input
              label="Focus"
              defaultValue="Wire keyboard shortcuts"
              className="sim-focus-field"
            />
            <Input
              label="Error"
              defaultValue="not-a-url"
              error="Invalid remote URL format"
              mono
            />
            <Input label="Disabled" defaultValue="Locked value" disabled />
            <Input
              label="With affix"
              defaultValue="~/Development/tuhdoo"
              affix="Local path"
              mono
            />
            <div className="field-card">
              <span className="field-label">SearchInput</span>
              <SearchInput
                label="Filter tasks"
                value={searchValue}
                onChange={setSearchValue}
                placeholder="Filter tasks…"
                trailing={<Kbd>/</Kbd>}
              />
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 18, flexWrap: "wrap", paddingTop: 6 }}>
            <Checkbox
              label="Create another"
              checked={checkOn}
              onChange={(e) => setCheckOn(e.target.checked)}
            />
            <Checkbox label="Disabled unchecked" disabled />
            <div style={{ minWidth: 220 }}>
              <Switch label="Show On hold column" checked={switchOn} onChange={setSwitchOn} />
            </div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <span className="field-label">SwatchPicker</span>
              <SwatchPicker
                value={swatchColor}
                onChange={setSwatchColor}
                ariaLabel="Label color"
                showLabel
              />
            </div>
          </div>
        </section>

        {/* 3. Semantic Icons, Avatars, Chips & Badges */}
        <section className="panel-card">
          <div className="section-eyebrow">03 · Icons, Avatars, Chips &amp; Badges</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
            {STATUSES.map((st) => (
              <div key={st} className="stat-tile" style={{ minWidth: 120 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <StatusIcon status={st} size={14} />
                  <StatusIcon status={st} size={18} />
                </div>
                <span className="stat-tile-label">{BOARD_STATUS_LABELS[st]}</span>
              </div>
            ))}
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
            {[...PRIORITIES, null].map((p) => (
              <div key={String(p)} className="stat-tile" style={{ minWidth: 110 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <PriorityIcon priority={p} size={14} />
                  <PriorityIcon priority={p} size={18} />
                </div>
                <span className="stat-tile-label">
                  {p === null ? "None" : PRIORITY_LABELS[p]}
                </span>
              </div>
            ))}
            {EPIC_STATUSES.map((es) => (
              <div key={es} className="stat-tile" style={{ minWidth: 110 }}>
                <EpicIcon status={es} size={16} />
                <span className="stat-tile-label">Epic · {EPIC_STATUS_LABELS[es]}</span>
              </div>
            ))}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", color: "var(--fg-secondary)" }}>
            <NavNowIcon />
            <NavInboxIcon />
            <NavActiveIcon />
            <NavEpicsIcon />
            <NavHoldIcon />
            <NavDoneIcon />
            <SearchIcon />
            <PlusIcon />
            <ChevronIcon dir="down" />
            <CheckIcon />
            <CloseIcon />
            <ExpandIcon />
            <LinkIcon />
            <SidebarIcon />
            <SettingsIcon />
            <FilterIcon />
            <SlidersIcon />
            <BoardIcon />
            <ListIcon />
            <BotIcon />
            <PersonIcon />
            <AlertIcon />
            <MoreIcon />
            <LabelIcon />
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <Avatar kind="agent" size="sm" live />
              <Avatar kind="agent" size="md" live />
              <Avatar kind="agent" size="lg" live />
            </div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <Avatar kind="human" size="sm" />
              <Avatar kind="human" size="md" />
              <Avatar kind="human" size="lg" />
            </div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <ProgressRing done={0} total={6} size={16} />
              <ProgressRing done={2} total={6} color="#3b82f6" size={16} />
              <ProgressRing done={4} total={6} color="#a855f7" size={16} />
              <ProgressRing done={6} total={6} color="#10b981" size={16} />
            </div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <RepoBadge repo={{ name: "tuhdoo", prefix: "TUH", color: "#10b981" }} showDot />
              <RepoBadge repo={{ name: "alpha-web", prefix: "ALP", color: "#a855f7" }} compact />
              <RepoBadge repo={null} compact />
            </div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <LabelChip name="web" color="#3b82f6" count={12} />
              <LabelChip name="perf" color="#f59e0b" />
              <LabelChip name="docs" color="#10b981" onRemove={() => {}} />
            </div>
          </div>
        </section>

        {/* 4. Feedback: Toasts, EmptyState, Skeletons & Safe Markdown */}
        <section className="panel-card">
          <div className="section-eyebrow">04 · Toasts, Empty States, Skeletons &amp; Markdown</div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
              gap: 14,
              alignItems: "start",
            }}
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="toast-spec" role="status">
                <span className="toast-icon">
                  <CheckIcon size={13} />
                </span>
                <span className="toast-text">Moved APP-12 to Done</span>
                <span className="toast-actions">
                  <button type="button" className="toast-action">
                    Undo
                  </button>
                </span>
              </div>

              <div className="toast-spec" role="status">
                <span className="toast-icon">
                  <CheckIcon size={13} />
                </span>
                <span className="toast-text">Note posted on APP-8</span>
              </div>

              <div className="toast-spec is-error" role="alert">
                <span className="toast-icon is-error">
                  <AlertIcon size={14} />
                </span>
                <span className="toast-text">
                  <span>Couldn&apos;t update 2 of 5 tasks</span>
                  <span className="toast-sub">Daemon returned 503. Those 2 were rolled back.</span>
                </span>
                <span className="toast-actions">
                  <button type="button" className="toast-action err">
                    Retry
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon toast-dismiss"
                    aria-label="Dismiss"
                  >
                    <CloseIcon size={12} />
                  </button>
                </span>
              </div>
            </div>

            <EmptyState
              compact
              icon={<CheckIcon size={16} />}
              title="Inbox zero"
              description="All captured tasks have been triaged. Press C to capture a new one."
              action={
                <Button variant="secondary" size="sm">
                  New task <Kbd>C</Kbd>
                </Button>
              }
            />

            <EmptyState
              compact
              icon={<FilterIcon size={16} />}
              title="No filter results"
              description="No tasks match the active filters."
              action={
                <Button variant="primary" size="sm">
                  Reset filters
                </Button>
              }
            />
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
              gap: 14,
              alignItems: "start",
            }}
          >
            <SkeletonCard />
            <SkeletonList rows={3} />
            <div className="stat-tile">
              <span className="stat-tile-label">Safe Markdown Preview</span>
              {renderMarkdown(mdSource, {
                onToggleCheckbox: (idx) =>
                  setMdSource((prev) => toggleMarkdownCheckbox(prev, idx)),
              })}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
