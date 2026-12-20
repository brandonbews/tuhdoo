import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { PriorityParam } from "../../lib/router";
import { paramToPriority } from "../../lib/tasks";
import {
  PRIORITIES,
  PRIORITY_LABELS,
  defaultLabelColor,
  type EpicView,
  type LabelView,
} from "../../types";
import { Picker, type PickerOption } from "../overlays/Picker";
import {
  BotIcon,
  CloseIcon,
  EpicIcon,
  FilterIcon,
  LabelIcon,
  PriorityIcon,
  SearchIcon,
  StatusIcon,
} from "../primitives/Icons";
import { Tooltip } from "../primitives/Tooltip";

export interface ActiveFilters {
  priority?: PriorityParam[];
  epic?: string[];
  label?: string[];
  agent?: boolean;
  blocked?: boolean;
  q?: string;
}

type FilterStep = "root" | "priority" | "epic" | "label";

export interface FilterControlsProps {
  filters: ActiveFilters;
  queryInput: string;
  epics: readonly EpicView[];
  labels: readonly LabelView[];
  overlayResetKey: number;
  onQueryInputChange: (next: string) => void;
  onUpdateFilters: (patch: Partial<ActiveFilters>) => void;
  onClearAll: () => void;
}

const PRIORITY_FILTER_OPTIONS: ReadonlyArray<{ param: PriorityParam; label: string }> = [
  ...PRIORITIES.map((p) => ({
    param: (p === 0 ? "urgent" : p === 1 ? "high" : p === 2 ? "medium" : "low") as PriorityParam,
    label: PRIORITY_LABELS[p],
  })),
  { param: "none", label: "No priority" },
];

function toggleValue<T>(list: readonly T[] | undefined, value: T): T[] | undefined {
  const cur = list ? [...list] : [];
  const idx = cur.indexOf(value);
  if (idx >= 0) {
    cur.splice(idx, 1);
  } else {
    cur.push(value);
  }
  return cur.length > 0 ? cur : undefined;
}

export function FilterBarControls({
  filters,
  queryInput,
  epics,
  labels,
  overlayResetKey,
  onQueryInputChange,
  onUpdateFilters,
  onClearAll,
}: FilterControlsProps) {
  const [step, setStep] = useState<FilterStep | null>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchId = useId();

  useEffect(() => {
    setStep(null);
    setAnchor(null);
  }, [overlayResetKey]);

  const activeFilterCount =
    (filters.priority?.length ?? 0) +
    (filters.epic?.length ?? 0) +
    (filters.label?.length ?? 0) +
    (filters.agent ? 1 : 0) +
    (filters.blocked ? 1 : 0);

  const uniqueLabels = useMemo(() => {
    const map = new Map<string, LabelView>();
    for (const label of labels) {
      if (!map.has(label.name)) {
        map.set(label.name, label);
      }
    }
    for (const name of filters.label ?? []) {
      if (!map.has(name)) {
        map.set(name, {
          repo_id: "",
          name,
          color: defaultLabelColor(name),
          task_count: 0,
        });
      }
    }
    return Array.from(map.values());
  }, [labels, filters.label]);

  const pickerConfig = useMemo<{
    title: string;
    placeholder: string;
    mode: "single" | "multi";
    options: PickerOption[];
    selectedValues: string[];
    emptyText: string;
  } | null>(() => {
    if (!step) return null;

    if (step === "root") {
      const selected: string[] = [];
      if (filters.agent) selected.push("toggle:agent");
      if (filters.blocked) selected.push("toggle:blocked");
      return {
        title: "Filter tasks",
        placeholder: "Filter by…",
        mode: "multi",
        selectedValues: selected,
        emptyText: "No matching filter",
        options: [
          {
            value: "step:priority",
            label: "Priority",
            icon: <PriorityIcon priority={1} size={13} />,
            meta: filters.priority?.length ? (
              <span className="mono">{filters.priority.length}</span>
            ) : undefined,
          },
          {
            value: "step:epic",
            label: "Epic",
            icon: <EpicIcon status="active" size={13} />,
            meta: filters.epic?.length ? (
              <span className="mono">{filters.epic.length}</span>
            ) : undefined,
          },
          {
            value: "step:label",
            label: "Label",
            icon: <LabelIcon size={13} />,
            meta: filters.label?.length ? (
              <span className="mono">{filters.label.length}</span>
            ) : undefined,
          },
          {
            value: "toggle:agent",
            label: "Agent claimed",
            icon: <BotIcon size={13} />,
          },
          {
            value: "toggle:blocked",
            label: "Blocked only",
            icon: <StatusIcon status="blocked" size={13} />,
          },
        ],
      };
    }

    if (step === "priority") {
      return {
        title: "Filter by priority",
        placeholder: "Select priorities…",
        mode: "multi",
        selectedValues: filters.priority ?? [],
        emptyText: "No matching priorities",
        options: PRIORITY_FILTER_OPTIONS.map((opt) => ({
          value: opt.param,
          label: opt.label,
          icon: <PriorityIcon priority={paramToPriority(opt.param)} size={13} />,
        })),
      };
    }

    if (step === "epic") {
      return {
        title: "Filter by epic",
        placeholder: "Select epics…",
        mode: "multi",
        selectedValues: filters.epic ?? [],
        emptyText: "No matching epics",
        options: [
          {
            value: "none",
            label: "No epic",
            icon: <EpicIcon status="planned" size={13} />,
          },
          ...epics.map((ep) => ({
            value: ep.id,
            label: ep.title,
            keywords: `${ep.display_id} ${ep.title}`,
            icon: <EpicIcon status={ep.status} color={ep.color} size={13} />,
            meta: <span className="mono">{ep.display_id}</span>,
          })),
        ],
      };
    }

    return {
      title: "Filter by label (all selected required)",
      placeholder: "Select labels…",
      mode: "multi",
      selectedValues: filters.label ?? [],
      emptyText: "No matching labels",
      options: uniqueLabels.map((l) => ({
        value: l.name,
        label: l.name,
        icon: <span className="label-dot" style={{ background: l.color }} aria-hidden="true" />,
      })),
    };
  }, [step, filters, epics, uniqueLabels]);

  const handlePickerSelect = (val: string) => {
    if (step === "root") {
      if (val === "step:priority") {
        setStep("priority");
      } else if (val === "step:epic") {
        setStep("epic");
      } else if (val === "step:label") {
        setStep("label");
      } else if (val === "toggle:agent") {
        onUpdateFilters({ agent: !filters.agent });
      } else if (val === "toggle:blocked") {
        onUpdateFilters({ blocked: !filters.blocked });
      }
      return;
    }

    if (step === "priority") {
      onUpdateFilters({ priority: toggleValue(filters.priority, val as PriorityParam) });
    } else if (step === "epic") {
      onUpdateFilters({ epic: toggleValue(filters.epic, val) });
    } else if (step === "label") {
      onUpdateFilters({ label: toggleValue(filters.label, val) });
    }
  };

  return (
    <>
      <Tooltip label="Filter active tasks" placement="bottom">
        <button
          type="button"
          className={`btn btn-sm btn-secondary collapses${activeFilterCount > 0 ? " is-filtered" : ""}`}
          aria-haspopup="dialog"
          aria-expanded={Boolean(step)}
          aria-label={activeFilterCount > 0 ? `Filter (${activeFilterCount} active)` : "Filter"}
          onClick={(e) => {
            if (step) {
              setStep(null);
              setAnchor(null);
            } else {
              setAnchor(e.currentTarget);
              setStep("root");
            }
          }}
        >
          <FilterIcon size={12} />
          <span className="btn-label">Filter</span>
          {activeFilterCount > 0 && <span className="filter-btn-badge mono">{activeFilterCount}</span>}
        </button>
      </Tooltip>

      <div
        className={`search-inline${queryInput.trim() ? " has-value" : ""}`}
        onClick={() => searchInputRef.current?.focus()}
      >
        <label className="sr-only" htmlFor={searchId}>
          Filter active tasks
        </label>
        <SearchIcon size={12} />
        <input
          ref={searchInputRef}
          id={searchId}
          type="text"
          data-inline-filter
          value={queryInput}
          placeholder="Filter… (/)"
          autoComplete="off"
          onChange={(e) => onQueryInputChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              searchInputRef.current?.blur();
            }
          }}
        />
        {queryInput && (
          <button
            type="button"
            className="clear-x"
            aria-label="Clear filter text"
            onClick={(e) => {
              e.stopPropagation();
              onQueryInputChange("");
              searchInputRef.current?.focus();
            }}
          >
            <CloseIcon size={9} />
          </button>
        )}
      </div>

      {pickerConfig && step && (
        <Picker
          key={step}
          open
          anchor={anchor}
          title={pickerConfig.title}
          placeholder={pickerConfig.placeholder}
          mode={pickerConfig.mode}
          options={pickerConfig.options}
          selectedValues={pickerConfig.selectedValues}
          emptyText={pickerConfig.emptyText}
          footer={
            step !== "root" ? (
              <button
                type="button"
                className="picker-item picker-footer-action"
                onClick={() => setStep("root")}
              >
                ← All filters
              </button>
            ) : activeFilterCount > 0 ? (
              <button
                type="button"
                className="picker-item picker-footer-action"
                onClick={() => {
                  onClearAll();
                  setStep(null);
                  setAnchor(null);
                }}
              >
                Clear all filters
              </button>
            ) : undefined
          }
          onSelect={handlePickerSelect}
          onClose={() => {
            setStep(null);
            setAnchor(null);
          }}
        />
      )}
    </>
  );
}

export interface FilterBarProps {
  filters: ActiveFilters;
  epics: readonly EpicView[];
  labels: readonly LabelView[];
  onUpdateFilters: (patch: Partial<ActiveFilters>) => void;
  onClearAll: () => void;
}

export function FilterBar({
  filters,
  epics,
  labels,
  onUpdateFilters,
  onClearAll,
}: FilterBarProps) {
  const chips: Array<{ key: string; label: string; onRemove: () => void }> = [];

  if (filters.agent) {
    chips.push({
      key: "agent",
      label: "Agent claimed",
      onRemove: () => onUpdateFilters({ agent: false }),
    });
  }

  if (filters.blocked) {
    chips.push({
      key: "blocked",
      label: "Blocked only",
      onRemove: () => onUpdateFilters({ blocked: false }),
    });
  }

  for (const pri of filters.priority ?? []) {
    const val = paramToPriority(pri);
    chips.push({
      key: `priority:${pri}`,
      label: `Priority: ${val === null ? "No priority" : PRIORITY_LABELS[val]}`,
      onRemove: () => onUpdateFilters({ priority: toggleValue(filters.priority, pri) }),
    });
  }

  for (const epicId of filters.epic ?? []) {
    const ep = epicId === "none" ? null : epics.find((e) => e.id === epicId);
    chips.push({
      key: `epic:${epicId}`,
      label: `Epic: ${epicId === "none" ? "No epic" : (ep?.title ?? epicId)}`,
      onRemove: () => onUpdateFilters({ epic: toggleValue(filters.epic, epicId) }),
    });
  }

  for (const lbl of filters.label ?? []) {
    const def = labels.find((l) => l.name === lbl);
    chips.push({
      key: `label:${lbl}`,
      label: `Label: ${def?.name ?? lbl}`,
      onRemove: () => onUpdateFilters({ label: toggleValue(filters.label, lbl) }),
    });
  }

  if (filters.q?.trim()) {
    chips.push({
      key: "q",
      label: `Query: “${filters.q.trim()}”`,
      onRemove: () => onUpdateFilters({ q: "" }),
    });
  }

  if (chips.length === 0) return null;

  return (
    <div className="filter-strip" role="region" aria-label="Active filters">
      {chips.map((chip) => (
        <span key={chip.key} className="filter-chip">
          <span>{chip.label}</span>
          <button
            type="button"
            aria-label={`Remove ${chip.label} filter`}
            onClick={chip.onRemove}
          >
            <CloseIcon size={11} />
          </button>
        </span>
      ))}
      <button type="button" className="btn btn-sm btn-ghost" onClick={onClearAll}>
        Clear all
      </button>
    </div>
  );
}
