import type { ReactNode } from "react";

export interface KbdProps {
  children: ReactNode;
  onAccent?: boolean;
  className?: string;
}

export function Kbd({ children, onAccent = false, className = "" }: KbdProps) {
  return (
    <kbd className={["kbd", onAccent ? "kbd-on-accent" : "", className].filter(Boolean).join(" ")}>
      {children}
    </kbd>
  );
}
