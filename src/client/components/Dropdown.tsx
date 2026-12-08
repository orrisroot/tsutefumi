import { Check, ChevronDown, type LucideIcon } from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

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
  menuClassName = "",
}: DropdownProps) {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const selectedOption = options.find((option) => option.value === value);
  const triggerLabel = selectedOption?.label ?? placeholder ?? "";
  const TriggerIcon = leadingIcon ?? selectedOption?.icon;
  const accessibleLabel = selectedOption ? `${ariaLabel}: ${selectedOption.label}` : ariaLabel;

  const updateMenuPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const margin = 8;
    const gap = 4;
    const spaceBelow = viewportHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
    const maxHeight = Math.min(288, Math.max(96, openUp ? spaceAbove : spaceBelow));
    const resolvedAlign =
      align === "auto" ? (rect.left + rect.width / 2 > viewportWidth / 2 ? "end" : "start") : align;

    const style: CSSProperties = { maxHeight };
    if (openUp) {
      style.bottom = viewportHeight - rect.top + gap;
    } else {
      style.top = rect.bottom + gap;
    }

    if (menuWidth === "trigger") {
      style.width = Math.min(rect.width, viewportWidth - margin * 2);
      style.maxWidth = viewportWidth - margin * 2;
    } else {
      const available = Math.min(
        288,
        resolvedAlign === "end" ? rect.right - margin : viewportWidth - rect.left - margin,
      );
      style.minWidth = Math.min(rect.width, Math.max(96, available));
      style.maxWidth = Math.max(96, available);
    }

    if (resolvedAlign === "end") {
      style.right = Math.max(margin, viewportWidth - rect.right);
    } else {
      style.left = Math.max(margin, rect.left);
    }

    setMenuStyle(style);
  }, [align, menuWidth]);

  const openMenu = useCallback(() => {
    updateMenuPosition();
    setOpen(true);
  }, [updateMenuPosition]);

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  // Keep the floating menu anchored while scrolling or resizing
  useEffect(() => {
    if (!open) return;
    const handleViewportChange = () => updateMenuPosition();
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleViewportChange, true);
    return () => {
      window.removeEventListener("resize", handleViewportChange);
      window.removeEventListener("scroll", handleViewportChange, true);
    };
  }, [open, updateMenuPosition]);

  // Close on outside interaction or Escape
  useEffect(() => {
    if (!open) return;
    const isInside = (target: Node | null) =>
      Boolean(
        target && (triggerRef.current?.contains(target) || menuRef.current?.contains(target)),
      );
    const handlePointerDown = (event: PointerEvent) => {
      if (!isInside(event.target as Node)) setOpen(false);
    };
    const handleFocusIn = (event: FocusEvent) => {
      if (!isInside(event.target as Node)) setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenu(true);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("focusin", handleFocusIn);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("focusin", handleFocusIn);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, closeMenu]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  // Move focus into the menu when it opens
  useEffect(() => {
    if (!open) return;
    const selected = menuRef.current?.querySelector<HTMLButtonElement>(
      '[role="menuitemradio"][aria-checked="true"]',
    );
    const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]');
    (selected ?? first)?.focus();
  }, [open]);

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      triggerRef.current?.focus();
      setOpen(false);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
    );
    if (items.length === 0) return;
    event.preventDefault();
    if (event.key === "Home") {
      items[0]?.focus();
      return;
    }
    if (event.key === "End") {
      items[items.length - 1]?.focus();
      return;
    }
    const activeIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex = activeIndex < 0 ? 0 : (activeIndex + delta + items.length) % items.length;
    items[nextIndex]?.focus();
  };

  const menu =
    open && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={ariaLabel}
            onKeyDown={handleMenuKeyDown}
            style={menuStyle}
            className={`fixed z-[60] w-max overflow-x-hidden overflow-y-auto rounded-lg border border-slate-200 bg-white p-0.5 shadow-lg dark:border-slate-700 dark:bg-slate-900 ${menuClassName}`}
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
                  className={`flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-emerald-500 ${
                    selected
                      ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                  }`}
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
        onClick={() => {
          if (open) {
            setOpen(false);
          } else {
            openMenu();
          }
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          if (!open) {
            openMenu();
            return;
          }
          const items = Array.from(
            menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [],
          );
          if (items.length === 0) return;
          const target = event.key === "ArrowUp" ? items[items.length - 1] : items[0];
          target?.focus();
        }}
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
          className={`h-3.5 w-3.5 shrink-0 opacity-60 transition-transform ${
            open ? "rotate-180" : ""
          }`}
          aria-hidden="true"
        />
      </button>
      {menu}
    </>
  );
}
