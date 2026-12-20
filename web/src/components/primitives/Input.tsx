import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from "react";
import { AlertIcon, CheckIcon, CloseIcon, SearchIcon } from "./Icons";

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  label?: ReactNode;
  hideLabel?: boolean;
  optionalTag?: string;
  error?: string | null;
  help?: ReactNode;
  mono?: boolean;
  affix?: ReactNode;
  wrapperClassName?: string;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    id,
    label,
    hideLabel = false,
    optionalTag,
    error,
    help,
    mono = false,
    affix,
    className = "",
    wrapperClassName = "",
    "aria-describedby": ariaDescribedBy,
    ...rest
  },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const errId = `${inputId}-err`;
  const helpId = `${inputId}-help`;

  const describedBy = [
    error ? errId : null,
    help ? helpId : null,
    ariaDescribedBy ?? null,
  ]
    .filter(Boolean)
    .join(" ") || undefined;

  const inputEl = (
    <input
      ref={ref}
      id={inputId}
      className={["text-input", mono ? "mono" : "", error ? "is-error" : "", className]
        .filter(Boolean)
        .join(" ")}
      aria-invalid={error ? true : undefined}
      aria-describedby={describedBy}
      {...rest}
    />
  );

  return (
    <div className={["field-card", wrapperClassName].filter(Boolean).join(" ")}>
      {label !== undefined && (
        <label
          className={hideLabel ? "sr-only" : "field-label"}
          htmlFor={inputId}
        >
          {label}
          {optionalTag && <span className="field-optional"> {optionalTag}</span>}
        </label>
      )}
      {affix ? (
        <div className="input-affix">
          {inputEl}
          <span className="input-tag">{affix}</span>
        </div>
      ) : (
        inputEl
      )}
      {error && (
        <span id={errId} className="field-error-msg" role="alert">
          <AlertIcon size={12} />
          <span>{error}</span>
        </span>
      )}
      {help && (
        <span id={helpId} className="field-help">
          {help}
        </span>
      )}
    </div>
  );
});

export interface SearchInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> {
  label: string;
  value: string;
  onChange: (next: string) => void;
  onClear?: () => void;
  trailing?: ReactNode;
  wrapperClassName?: string;
}

export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  {
    id,
    label,
    value,
    onChange,
    onClear,
    trailing,
    wrapperClassName = "",
    placeholder = "Search…",
    ...rest
  },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;

  return (
    <div className={["search-field", wrapperClassName].filter(Boolean).join(" ")}>
      <label className="sr-only" htmlFor={inputId}>
        {label}
      </label>
      <span className="search-field-icon" aria-hidden="true">
        <SearchIcon size={13} />
      </span>
      <input
        ref={ref}
        id={inputId}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        {...rest}
      />
      {value && (
        <button
          type="button"
          className="clear-x"
          aria-label="Clear search"
          onClick={() => {
            onChange("");
            onClear?.();
          }}
        >
          <CloseIcon size={10} />
        </button>
      )}
      {trailing}
    </div>
  );
});

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  label: ReactNode;
}

export function Checkbox({ label, className = "", ...rest }: CheckboxProps) {
  return (
    <label className={["check-label", className].filter(Boolean).join(" ")}>
      <input type="checkbox" {...rest} />
      <span className="check-box" aria-hidden="true">
        <CheckIcon size={9} />
      </span>
      <span>{label}</span>
    </label>
  );
}

export interface SwitchProps {
  id?: string;
  label: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  className?: string;
}

export function Switch({
  id,
  label,
  checked,
  disabled = false,
  onChange,
  className = "",
}: SwitchProps) {
  const autoId = useId();
  const labelId = id ?? `${autoId}-label`;

  return (
    <div className={["toggle-row", className].filter(Boolean).join(" ")}>
      <span id={labelId} className="toggle-row-label">
        {label}
      </span>
      <button
        type="button"
        role="switch"
        className="toggle-btn"
        aria-checked={checked}
        aria-labelledby={labelId}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      />
    </div>
  );
}
