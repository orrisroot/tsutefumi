import { type RefObject, useEffect, useRef, useState } from "react";
import { isImeKeyEvent } from "../../utils/ime";

/** Elements that can take keyboard focus with Tab. */
const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  "summary",
  '[contenteditable=""]',
  '[contenteditable="true"]',
  "[tabindex]",
].join(",");

/** The elements inside `root` that Tab can reach, in document order. */
export function getTabbableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.tabIndex >= 0 && !el.closest("[inert]") && el.getClientRects().length > 0,
  );
}

/**
 * Where Tab (or Shift+Tab with `backwards`) has to send focus to keep it inside a dialog whose
 * tabbable elements are `items`, or null when the browser's own move already stays inside.
 * Focus on anything that is not one of the items (the dialog box itself, or outside the dialog)
 * goes to the first item, or the last one going backwards.
 */
export function nextTrappedFocus<T>(
  items: readonly T[],
  active: T | null,
  backwards: boolean,
): T | null {
  if (items.length === 0) return null;
  const first = items[0] as T;
  const last = items[items.length - 1] as T;
  const index = active === null ? -1 : items.indexOf(active);
  if (index === -1) return backwards ? last : first;
  if (backwards && index === 0) return last;
  if (!backwards && index === items.length - 1) return first;
  return null;
}

/**
 * Modal dialog behaviour shared by every dialog: locks background scrolling, closes on Escape
 * (except while an IME conversion is cancelled), keeps Tab focus inside the dialog, moves focus
 * to the first tabbable element (the header's close button) on open, and gives it back to the
 * element that had it once the dialog closes.
 */
export function useModalDialog(
  dialogRef: RefObject<HTMLElement | null>,
  onClose: () => void,
): void {
  // Read at event time, so a new onClose does not re-run the open/close effect below
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Taken during the first render, before a child (such as a form opened with the dialog) can
  // move focus into the dialog in its own effect.
  const [opener] = useState<HTMLElement | null>(() =>
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    // Leave focus alone when a child already put it inside (e.g. on a form's first field)
    if (!dialog.contains(document.activeElement)) {
      (getTabbableElements(dialog)[0] ?? dialog).focus();
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        // Escape during IME composition only cancels the conversion
        if (!isImeKeyEvent(event)) onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = getTabbableElements(dialog);
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (items.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const target = nextTrappedFocus(items, active, event.shiftKey);
      if (target) {
        event.preventDefault();
        target.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = prevOverflow;
      if (opener?.isConnected) opener.focus();
    };
  }, [dialogRef, opener]);
}
