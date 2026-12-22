import { useMemo, useRef } from "react";
import { buildRepoDisplayNameMap } from "../../lib/repoName";
import type { RepoView } from "../../types";
import { Picker, type PickerOption } from "../overlays/Picker";
import { ChevronIcon, PlusIcon } from "../primitives/Icons";
import { RepoMonogram } from "../primitives/RepoBadge";

export function buildRepoSwitcherOptions(repos: readonly RepoView[]): PickerOption[] {
  const displayNames = buildRepoDisplayNameMap(repos);
  const repoItems: PickerOption[] = repos.map((r) => {
    const displayName = displayNames.get(r.id) ?? r.name;
    return {
      value: r.id,
      label: displayName,
      title: displayName !== r.name ? r.name : undefined,
      keywords: `${r.name} ${r.prefix}`,
      icon: <RepoMonogram prefix={r.prefix} color={r.color} small />,
      meta: r.sync.last_error ? (
        <span className="sync-err-dot" role="img" aria-label="Sync failing" />
      ) : undefined,
    };
  });
  if (repos.length > 0) {
    repoItems.push({
      value: "all",
      label: "All repos",
      keywords: "all repositories",
      icon: <RepoMonogram prefix="ALL" small />,
      meta: <span className="mono">{repos.length}</span>,
    });
  }
  return repoItems;
}

interface RepoSwitcherProps {
  variant?: "sidebar" | "mobile";
  repos: RepoView[];
  scope: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectScope: (scope: string) => void;
  onOpenAttachRepo: () => void;
}

export function RepoSwitcher({
  variant = "sidebar",
  repos,
  scope,
  open,
  onOpenChange,
  onSelectScope,
  onOpenAttachRepo,
}: RepoSwitcherProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);

  const currentRepo = scope === "all" ? null : repos.find((r) => r.id === scope) ?? null;
  const scopeFailing =
    scope === "all"
      ? repos.some((r) => Boolean(r.sync.last_error))
      : Boolean(currentRepo?.sync.last_error);

  const displayNames = useMemo(() => buildRepoDisplayNameMap(repos), [repos]);
  const options = useMemo<PickerOption[]>(() => buildRepoSwitcherOptions(repos), [repos]);

  const isMobile = variant === "mobile";
  const currentDisplayName = currentRepo
    ? (displayNames.get(currentRepo.id) ?? currentRepo.name)
    : null;
  const labelText = currentDisplayName
    ? currentDisplayName
    : repos.length > 0
      ? "All repos"
      : isMobile
        ? "Attach repo"
        : "No repositories";
  const triggerTitle =
    currentRepo && currentDisplayName !== currentRepo.name ? currentRepo.name : undefined;
  const ariaLabel = `Repository: ${labelText}${scopeFailing ? ", sync failing" : ""}`;

  const triggerButton = (
    <button
      ref={triggerRef}
      type="button"
      className={isMobile ? "mobile-repo-pill" : "repo-trigger"}
      aria-haspopup={repos.length > 0 ? "listbox" : "dialog"}
      aria-expanded={open}
      aria-label={ariaLabel}
      title={triggerTitle}
      onClick={() => {
        if (repos.length === 0) {
          onOpenAttachRepo();
        } else {
          onOpenChange(!open);
        }
      }}
    >
      {repos.length > 0 ? (
        <RepoMonogram
          prefix={currentRepo ? currentRepo.prefix : "ALL"}
          color={currentRepo?.color ?? null}
          small={isMobile}
        />
      ) : (
        <span className={`repo-prefix${isMobile ? " sm" : ""}`}>+</span>
      )}
      <span className="repo-trigger-name truncate">{labelText}</span>
      {scopeFailing && <span className="sync-err-dot" aria-hidden="true" />}
      <span className="repo-trigger-chevron">
        <ChevronIcon dir="down" size={isMobile ? 11 : 12} />
      </span>
    </button>
  );

  const pickerEl = (
    <Picker
      open={open}
      anchor={triggerRef.current}
      title="Switch repository"
      placeholder="Filter repositories…"
      options={options}
      selectedValues={scope ? [scope] : []}
      enableNumberShortcuts
      emptyText="No matching repositories"
      onSelect={onSelectScope}
      onClose={() => onOpenChange(false)}
      footer={
        <button
          type="button"
          className={isMobile ? "sheet-row picker-footer-action" : "picker-item picker-footer-action"}
          onClick={() => {
            onOpenChange(false);
            onOpenAttachRepo();
          }}
        >
          <PlusIcon size={12} />
          <span>Attach repository…</span>
        </button>
      }
    />
  );

  if (isMobile) {
    return (
      <>
        {triggerButton}
        {pickerEl}
      </>
    );
  }

  return (
    <div className="sidebar-repo">
      {triggerButton}
      {pickerEl}
    </div>
  );
}
