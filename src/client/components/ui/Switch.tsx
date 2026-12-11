import type { ButtonHTMLAttributes, ReactNode } from "react";
import { buttonClass, FOCUS_RING } from "./styles";

/**
 * The track and knob of a switch. It is decorative; the button around it carries the
 * state. `pulsing` makes the knob pulse while the switched feature is about to act.
 */
export function SwitchTrack({ checked, pulsing = false }: { checked: boolean; pulsing?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
        checked ? "bg-emerald-500" : "bg-slate-300 dark:bg-slate-600"
      }`}
    >
      <span
        className={`inline-block h-3 w-3 rounded-full bg-white shadow-2xs transition-transform ${
          checked ? "translate-x-3.5" : "translate-x-0.5"
        } ${pulsing ? "animate-pulse" : ""}`}
      />
    </span>
  );
}

type SwitchButtonAttributes = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "type" | "role" | "aria-checked" | "onClick" | "onChange" | "children"
>;

interface SwitchProps extends SwitchButtonAttributes {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

/** A switch with no visible label: give it an aria-label or aria-labelledby. */
export function Switch({ checked, onCheckedChange, className = "", ...rest }: SwitchProps) {
  return (
    <button
      {...rest}
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onCheckedChange(!checked)}
      className={`inline-flex shrink-0 rounded-full disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_RING} ${className}`}
    >
      <SwitchTrack checked={checked} />
    </button>
  );
}

interface LabeledSwitchProps extends SwitchProps {
  pulsing?: boolean;
  children: ReactNode;
}

/** A switch drawn as a small button that holds the switch and its label; long labels wrap. */
export function LabeledSwitch({
  checked,
  onCheckedChange,
  className = "",
  pulsing = false,
  children,
  ...rest
}: LabeledSwitchProps) {
  return (
    <button
      {...rest}
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onCheckedChange(!checked)}
      className={`${buttonClass(checked ? "selected" : "secondary", "sm", { wrap: true })} ${className}`}
    >
      <SwitchTrack checked={checked} pulsing={pulsing} />
      {children}
    </button>
  );
}
