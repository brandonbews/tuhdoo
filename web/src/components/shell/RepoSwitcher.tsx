import { useMemo, useRef } from "react";
import type { RepoView } from "../../types";
import { Picker, type PickerOption } from "../overlays/Picker";
import { ChevronIcon, PlusIcon } from "../primitives/Icons";
import { RepoMonogram } from "../primitives/RepoBadge";

interface RepoSwitcherProps {
  repos: RepoView[];
  scope: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectScope: (scope: string) => void;
  onOpenAttachRepo: () => void;
}

export function RepoSwitcher({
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

  const options = useMemo<PickerOption[]>(() => {
    const repoItems: PickerOption[] = repos.map((r) => ({
      value: r.id,
      label: r.name,
      keywords: r.prefix,
      icon: <RepoMonogram prefix={r.prefix} color={r.color} small />,
      meta: r.sync.last_error ? (
        <span className="sync-err-dot" role="img" aria-label="Sync failing" />
      ) : undefined,
    }));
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
  }, [repos]);

  const labelText = currentRepo
    ? currentRepo.name
    : repos.length > 0
      ? "All repos"
      : "No repositories";
  const ariaLabel = `Repository: ${labelText}${scopeFailing ? ", sync failing" : ""}`;

  return (
    <div className="sidebar-repo">
      <button
        ref={triggerRef}
        type="button"
        className="repo-trigger"
        aria-haspopup={repos.length > 0 ? "listbox" : "dialog"}
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => {
          if (repos.length === 0) {
            onOpenAttachRepo();
          } else {
            onOpenChange(!open);
          }
        }}
      >
        <RepoMonogram
          prefix={currentRepo ? currentRepo.prefix : "ALL"}
          color={currentRepo?.color ?? null}
        />
        <span className="repo-trigger-name truncate">{labelText}</span>
        {scopeFailing && <span className="sync-err-dot" aria-hidden="true" />}
        <span className="repo-trigger-chevron">
          <ChevronIcon dir="down" size={12} />
        </span>
      </button>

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
            className="picker-item picker-footer-action"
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
    </div>
  );
}
