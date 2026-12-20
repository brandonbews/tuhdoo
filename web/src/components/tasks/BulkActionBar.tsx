export interface BulkActionBarProps {
  selectedCount: number;
  canEditEpic: boolean;
  onOpenPicker: (
    field: "status" | "priority" | "epic" | "labels",
    anchor: HTMLElement,
  ) => void;
  onClear: () => void;
}

export function BulkActionBar({
  selectedCount,
  canEditEpic,
  onOpenPicker,
  onClear,
}: BulkActionBarProps) {
  if (selectedCount === 0) return null;

  return (
    <div
      className="bulk-bar is-entering"
      role="toolbar"
      aria-label={`${selectedCount} selected`}
    >
      <span className="bulk-count">{selectedCount} selected</span>
      <button
        type="button"
        className="btn btn-sm btn-secondary"
        data-bulk-action="status"
        aria-keyshortcuts="S"
        onClick={(e) => onOpenPicker("status", e.currentTarget)}
      >
        Status
      </button>
      <button
        type="button"
        className="btn btn-sm btn-secondary"
        data-bulk-action="priority"
        aria-keyshortcuts="P"
        onClick={(e) => onOpenPicker("priority", e.currentTarget)}
      >
        Priority
      </button>
      <button
        type="button"
        className="btn btn-sm btn-secondary"
        data-bulk-action="epic"
        aria-keyshortcuts="E"
        disabled={!canEditEpic}
        title={canEditEpic ? undefined : "Select tasks from one repository to set an epic"}
        onClick={(e) => onOpenPicker("epic", e.currentTarget)}
      >
        Epic
      </button>
      <button
        type="button"
        className="btn btn-sm btn-secondary"
        data-bulk-action="labels"
        aria-keyshortcuts="L"
        onClick={(e) => onOpenPicker("labels", e.currentTarget)}
      >
        Labels
      </button>
      <button
        type="button"
        className="btn btn-sm btn-ghost"
        onClick={onClear}
      >
        Clear
      </button>
    </div>
  );
}
