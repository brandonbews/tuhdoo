import { useIsPhone } from "../overlays/Picker";
import { QuestionIcon } from "../primitives/Icons";
import { Tooltip } from "../primitives/Tooltip";

export interface ShortcutsTriggerProps {
  open: boolean;
  onToggle: () => void;
}

export function ShortcutsTriggerButton({ open, onToggle }: ShortcutsTriggerProps) {
  return (
    <Tooltip
      label="Keyboard shortcuts"
      shortcut="?"
      placement="bottom"
      className="hide-mobile header-shortcuts-wrap"
    >
      <button
        type="button"
        className={`icon-btn header-shortcuts-btn${open ? " active" : ""}`}
        aria-label="Keyboard shortcuts"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={onToggle}
      >
        <QuestionIcon size={14} />
      </button>
    </Tooltip>
  );
}

export function ShortcutsTrigger({ open, onToggle }: ShortcutsTriggerProps) {
  const isPhone = useIsPhone();
  if (isPhone) return null;

  return <ShortcutsTriggerButton open={open} onToggle={onToggle} />;
}
