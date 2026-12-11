import { type RefObject, useLayoutEffect, useState } from "react";

/**
 * How the narrow language bar fits the mode switcher beside the source language:
 * - "row": mode switcher with its label, a divider, then the source language, on one row
 * - "compactRow": the same row with only the mode icon (no label, no chevron)
 * - "stacked": the mode switcher (with its label) on a row of its own above the languages
 */
export type LanguageBarLayout = "row" | "compactRow" | "stacked";

/**
 * Room between the mode switcher and the source language on one row: the 1px divider with
 * a Tailwind gap-x-2 (8px) on each side.
 */
const MODE_SEPARATOR_PX = 8 + 1 + 8;

/**
 * Chooses the richest {@link LanguageBarLayout} that fits. The source cell is the left half
 * of the bar and is as wide as the target cell, so the target cell's width is the room
 * available. Both switcher widths are worked out from parts that every layout keeps the
 * same, so switching layouts never flips the choice back.
 *
 * @param modeRef wraps the mode switcher: a button holding an icon, its label (the first
 *   span, which must stay measurable when hidden, e.g. with sr-only) and a chevron of the
 *   icon's size
 * @param sourceRef wraps the source language picker (not allowed to shrink on one row)
 * @param targetCellRef the target language cell
 * @param remeasureKey changes when the mode label text changes (the label may be hidden then,
 *   so no element resizes)
 */
export function useLanguageBarLayout(
  modeRef: RefObject<HTMLElement | null>,
  sourceRef: RefObject<HTMLElement | null>,
  targetCellRef: RefObject<HTMLElement | null>,
  remeasureKey: string,
): LanguageBarLayout {
  const [layout, setLayout] = useState<LanguageBarLayout>("row");

  // biome-ignore lint/correctness/useExhaustiveDependencies: remeasureKey only triggers a remeasure
  useLayoutEffect(() => {
    const mode = modeRef.current;
    const source = sourceRef.current;
    const targetCell = targetCellRef.current;
    if (!mode || !source || !targetCell || typeof ResizeObserver === "undefined") return;

    const measure = () => {
      const trigger = mode.querySelector("button");
      const icon = trigger?.querySelector("svg");
      const label = trigger?.querySelector("span");
      if (!trigger || !icon || !label) return;
      const style = getComputedStyle(trigger);
      const frame =
        Number.parseFloat(style.paddingLeft) +
        Number.parseFloat(style.paddingRight) +
        Number.parseFloat(style.borderLeftWidth) +
        Number.parseFloat(style.borderRightWidth);
      const gap = Number.parseFloat(style.columnGap) || 0;
      const iconWidth = icon.getBoundingClientRect().width;
      const compactWidth = frame + iconWidth;
      // icon, label and chevron (as wide as the icon), with a gap between each
      const labelledWidth = compactWidth + 2 * gap + label.scrollWidth + iconWidth;

      const room = targetCell.getBoundingClientRect().width;
      const rest = MODE_SEPARATOR_PX + source.getBoundingClientRect().width + 1;
      setLayout(
        labelledWidth + rest <= room
          ? "row"
          : compactWidth + rest <= room
            ? "compactRow"
            : "stacked",
      );
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(targetCell);
    observer.observe(source);
    return () => observer.disconnect();
  }, [modeRef, sourceRef, targetCellRef, remeasureKey]);

  return layout;
}
