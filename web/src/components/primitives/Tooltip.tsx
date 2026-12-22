import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Kbd } from "./Kbd";

export interface TooltipProps {
  label: string;
  shortcut?: string;
  placement?: "top" | "bottom";
  className?: string;
  children: ReactNode;
}

export function Tooltip({
  label,
  shortcut,
  placement = "top",
  className,
  children,
}: TooltipProps) {
  const [visible, setVisible] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number }>({ top: -9999, left: -9999 });
  const wrapRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const delayRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tipId = useId();

  const clearDelay = () => {
    if (delayRef.current !== null) {
      clearTimeout(delayRef.current);
      delayRef.current = null;
    }
  };

  const show = () => {
    if (
      typeof window !== "undefined" &&
      window.matchMedia &&
      !window.matchMedia("(hover: hover)").matches
    ) {
      return;
    }
    clearDelay();
    delayRef.current = setTimeout(() => setVisible(true), 240);
  };

  const handleFocus = (e: FocusEvent<HTMLSpanElement>) => {
    if (e.target instanceof HTMLElement && e.target.matches(":focus-visible")) {
      clearDelay();
      setVisible(true);
    }
  };

  const hide = () => {
    clearDelay();
    setVisible(false);
  };

  useEffect(() => () => clearDelay(), []);

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setVisible(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible]);

  useLayoutEffect(() => {
    if (!visible || !wrapRef.current || !tipRef.current) return;
    const anchor = wrapRef.current.getBoundingClientRect();
    const tip = tipRef.current.getBoundingClientRect();
    const margin = 8;
    const centeredLeft = anchor.left + anchor.width / 2 - tip.width / 2;
    const left = Math.min(window.innerWidth - tip.width - margin, Math.max(margin, centeredLeft));

    let top: number;
    if (placement === "top") {
      top = anchor.top - tip.height - 6;
      if (top < margin) top = anchor.bottom + 6;
    } else {
      top = anchor.bottom + 6;
      if (top + tip.height + margin > window.innerHeight) {
        top = Math.max(margin, anchor.top - tip.height - 6);
      }
    }
    setCoords({ top, left });
  }, [visible, placement, label, shortcut]);

  return (
    <span
      ref={wrapRef}
      className={className ? `tooltip-wrap ${className}` : "tooltip-wrap"}
      aria-describedby={visible ? tipId : undefined}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={handleFocus}
      onBlur={hide}
      onPointerDown={hide}
    >
      {children}
      {visible &&
        typeof document !== "undefined" &&
        createPortal(
          <span
            ref={tipRef}
            id={tipId}
            role="tooltip"
            className={`tip tip-floating${shortcut ? "" : " label-only"}`}
            style={{ top: coords.top, left: coords.left }}
          >
            <span>{label}</span>
            {shortcut && <Kbd>{shortcut}</Kbd>}
          </span>,
          document.body,
        )}
    </span>
  );
}
