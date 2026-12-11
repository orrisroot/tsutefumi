import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

/** Items the arrow keys move between, in document order. */
const MENU_ITEM_SELECTOR = '[role="menuitemradio"], [role="menuitem"]';

export interface MenuPopoverOptions {
  align?: "start" | "end" | "auto";
  /** "trigger": as wide as the trigger; "content": as wide as the items need (at most 288px). */
  menuWidth?: "content" | "trigger";
  disabled?: boolean;
  /** Tallest the menu may be before it scrolls (less when the viewport is short). */
  maxMenuHeight?: number;
}

/**
 * Open state, placement and keyboard handling for a menu that drops down from a trigger
 * button. The menu is meant to be rendered in a portal with `menuStyle` (fixed position),
 * so card overflow never clips it. It closes on Escape, on Tab, and on a click or focus
 * outside; while open it stays anchored to the trigger on scroll and resize. When it
 * opens, focus goes to the item marked `data-autofocus="true"`, else to the checked
 * item, else to the first item.
 */
export function useMenuPopover({
  align = "start",
  menuWidth = "content",
  disabled = false,
  maxMenuHeight = 288,
}: MenuPopoverOptions = {}) {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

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
    const maxHeight = Math.min(maxMenuHeight, Math.max(96, openUp ? spaceAbove : spaceBelow));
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
  }, [align, menuWidth, maxMenuHeight]);

  const openMenu = useCallback(() => {
    updateMenuPosition();
    setOpen(true);
  }, [updateMenuPosition]);

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  const toggleMenu = useCallback(() => {
    if (open) {
      setOpen(false);
    } else {
      openMenu();
    }
  }, [open, openMenu]);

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
    const menu = menuRef.current;
    const target =
      menu?.querySelector<HTMLElement>('[data-autofocus="true"]') ??
      menu?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]') ??
      menu?.querySelector<HTMLElement>(MENU_ITEM_SELECTOR);
    target?.focus();
  }, [open]);

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      triggerRef.current?.focus();
      setOpen(false);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR));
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
    const activeIndex = items.indexOf(document.activeElement as HTMLElement);
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex = activeIndex < 0 ? 0 : (activeIndex + delta + items.length) % items.length;
    items[nextIndex]?.focus();
  };

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    if (!open) {
      openMenu();
      return;
    }
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR) ?? [],
    );
    if (items.length === 0) return;
    const target = event.key === "ArrowUp" ? items[items.length - 1] : items[0];
    target?.focus();
  };

  return {
    open,
    menuStyle,
    triggerRef,
    menuRef,
    openMenu,
    closeMenu,
    toggleMenu,
    handleMenuKeyDown,
    handleTriggerKeyDown,
  };
}

/** Class for the floating menu box. */
export const MENU_PANEL_CLASS =
  "fixed z-[60] w-max overflow-x-hidden overflow-y-auto rounded-lg border border-slate-200 bg-white p-0.5 shadow-lg dark:border-slate-700 dark:bg-slate-900";

/** Class for one item of a floating menu; `selected` marks the checked choice. */
export function menuItemClass(selected: boolean): string {
  return `flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-emerald-500 disabled:cursor-not-allowed disabled:opacity-50 ${
    selected
      ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
  }`;
}
