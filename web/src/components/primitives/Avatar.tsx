import { BotIcon, PersonIcon } from "./Icons";

export interface AvatarProps {
  kind: "agent" | "human";
  size?: "sm" | "md" | "lg";
  live?: boolean;
  label?: string;
  className?: string;
}

export function Avatar({
  kind,
  size = "md",
  live = false,
  label,
  className = "",
}: AvatarProps) {
  const sizeClass = size === "md" ? "" : size;
  const iconSize = size === "sm" ? 10 : size === "lg" ? 16 : 13;

  if (kind === "agent") {
    return (
      <span
        className={["avatar-agent", sizeClass, className].filter(Boolean).join(" ")}
        role={label ? "img" : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
      >
        <BotIcon size={iconSize} />
        {live && <span className="avatar-live-badge" aria-hidden="true" />}
      </span>
    );
  }

  return (
    <span
      className={["avatar-human", sizeClass, className].filter(Boolean).join(" ")}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <PersonIcon size={iconSize} />
    </span>
  );
}
