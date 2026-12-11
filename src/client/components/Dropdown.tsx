import { Check, ChevronDown, type LucideIcon } from "lucide-react";
import { createPortal } from "react-dom";
import { MENU_PANEL_CLASS, menuItemClass, useMenuPopover } from "./ui/useMenuPopover";

export interface DropdownOption {
  value: string;
  label: string;
  icon?: LucideIcon;
}

export type DropdownVariant = "boxed" | "ghost" | "bare";
export type DropdownSize = "xs" | "sm" | "none";

export interface DropdownProps {
  options: DropdownOption[];
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  placeholder?: string;
  leadingIcon?: LucideIcon;
  iconClassName?: string;
  variant?: DropdownVariant;
  size?: DropdownSize;
  align?: "start" | "end" | "auto";
  menuWidth?: "content" | "trigger";
  disabled?: boolean;
  title?: string;
  className?: string;
  labelClassName?: string;
  chevronClassName?: string;
  menuClassName?: string;
}

const VARIANT_CLASSES: Record<DropdownVariant, string> = {
  boxed:
    "rounded-lg border border-slate-200/85 bg-white/80 font-medium text-slate-700 shadow-2xs hover:border-slate-300 hover:bg-white dark:border-slate-700/80 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:border-slate-600 dark:hover:bg-slate-800",
  ghost:
    "rounded-md bg-transparent font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-700",
  bare: "",
};

const SIZE_CLASSES: Record<DropdownSize, string> = {
  xs: "gap-1 py-1 pl-2 pr-1.5 text-xs",
  sm: "h-8 gap-1.5 px-2 text-xs",
  none: "gap-1",
};

/**
 * Accessible custom select used across the app. The menu is rendered in a
 * portal with fixed positioning so it is never clipped by card overflow.
 */
export function Dropdown({
  options,
  value,
  onChange,
  ariaLabel,
  placeholder,
  leadingIcon,
  iconClassName,
  variant = "boxed",
  size = "xs",
  align = "start",
  menuWidth = "content",
  disabled = false,
  title,
  className = "",
  labelClassName = "",
  chevronClassName = "",
  menuClassName = "",
}: DropdownProps) {
  const {
    open,
    menuStyle,
    triggerRef,
    menuRef,
    closeMenu,
    toggleMenu,
    handleMenuKeyDown,
    handleTriggerKeyDown,
  } = useMenuPopover({ align, menuWidth, disabled });

  const selectedOption = options.find((option) => option.value === value);
  const triggerLabel = selectedOption?.label ?? placeholder ?? "";
  const TriggerIcon = leadingIcon ?? selectedOption?.icon;
  const accessibleLabel = selectedOption ? `${ariaLabel}: ${selectedOption.label}` : ariaLabel;

  const menu =
    open && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={ariaLabel}
            onKeyDown={handleMenuKeyDown}
            style={menuStyle}
            className={`${MENU_PANEL_CLASS} ${menuClassName}`}
          >
            {options.map((option) => {
              const selected = option.value === value;
              const Icon = option.icon;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  title={option.label}
                  onClick={(event) => {
                    onChange(option.value);
                    closeMenu(event.detail === 0);
                  }}
                  className={menuItemClass(selected)}
                >
                  {Icon && <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  <Check
                    className={`h-3.5 w-3.5 shrink-0 ${selected ? "opacity-100" : "opacity-0"}`}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={accessibleLabel}
        title={title}
        disabled={disabled}
        onClick={toggleMenu}
        onKeyDown={handleTriggerKeyDown}
        className={`inline-flex min-w-0 cursor-pointer items-center truncate transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:cursor-not-allowed disabled:opacity-50 ${SIZE_CLASSES[size]} ${VARIANT_CLASSES[variant]} ${className}`}
      >
        {TriggerIcon && (
          <TriggerIcon
            className={`h-3.5 w-3.5 shrink-0 ${iconClassName ?? "opacity-70"}`}
            aria-hidden="true"
          />
        )}
        <span
          className={`min-w-0 truncate ${selectedOption ? "" : "text-slate-500 dark:text-slate-400"} ${labelClassName}`}
        >
          {triggerLabel}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 opacity-60 transition-transform ${open ? "rotate-180" : ""} ${chevronClassName}`}
          aria-hidden="true"
        />
      </button>
      {menu}
    </>
  );
}
