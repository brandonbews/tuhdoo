import type { CSSProperties } from "react";
import { CloseIcon } from "./Icons";

export interface LabelChipProps {
  name: string;
  color?: string | null;
  count?: number;
  onRemove?: () => void;
  className?: string;
}

export function LabelChip({
  name,
  color = null,
  count,
  onRemove,
  className = "",
}: LabelChipProps) {
  const style = color ? ({ "--chip-c": color } as CSSProperties) : undefined;
  return (
    <span className={["label-chip", className].filter(Boolean).join(" ")} style={style}>
      <span className="label-dot" aria-hidden="true" />
      <span className="truncate">{name}</span>
      {count !== undefined && <span className="label-count">{count}</span>}
      {onRemove && (
        <button
          type="button"
          className="label-chip-x"
          aria-label={`Remove ${name}`}
          onClick={onRemove}
        >
          <CloseIcon size={9} />
        </button>
      )}
    </span>
  );
}
