/**
 * Shared class names for the app's basic controls.
 *
 * Buttons, fields, chips, badges and tabs take their look from here so that the same
 * kind of control looks the same on every screen. Controls have fixed heights (border
 * included), so a bordered button, a filled button and an input placed side by side
 * line up whatever their font size or border. Class names are written out in full so
 * that Tailwind can find them in this file.
 *
 * Sizes, from largest to smallest:
 * - lg (36px): the main action of a screen (translate, ask, download)
 * - md (32px): dialog and toolbar actions, form fields
 * - sm (28px): compact actions inside panes, cards and notices
 * - xs (24px): inline chip-like actions next to text
 */

export type ControlSize = "lg" | "md" | "sm" | "xs";

/**
 * - primary: the main action (emerald)
 * - secondary: any other action (white, bordered)
 * - selected: a secondary toggle that is currently on (emerald tint)
 * - danger: stop or confirm a deletion (rose)
 * - ai: starts an AI-assisted feature such as extraction or consolidation (teal tint)
 * - warning: an action that needs attention, such as re-running with changed settings
 * - ghost: a quiet action without a frame
 * - ghostDanger: a quiet destructive action (clear all)
 */
export type ButtonVariant =
  | "primary"
  | "secondary"
  | "selected"
  | "danger"
  | "ai"
  | "warning"
  | "ghost"
  | "ghostDanger";

export const FOCUS_RING =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500";

const BUTTON_BASE = `inline-flex items-center justify-center transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${FOCUS_RING}`;

const BUTTON_SIZES: Record<ControlSize, string> = {
  lg: "gap-1.5 rounded-xl px-4.5 text-sm",
  md: "gap-1.5 rounded-lg px-3 text-xs",
  sm: "gap-1 rounded-lg px-2.5 text-xs",
  xs: "gap-1 rounded-md px-2 text-[11px]",
};

const BUTTON_HEIGHTS: Record<ControlSize, string> = {
  lg: "h-9 whitespace-nowrap",
  md: "h-8 whitespace-nowrap",
  sm: "h-7 whitespace-nowrap",
  xs: "h-6 whitespace-nowrap",
};

// For labels that may need a second line on narrow screens: at least the usual height.
const WRAPPING_BUTTON_HEIGHTS: Record<ControlSize, string> = {
  lg: "min-h-9 py-1.5 text-left",
  md: "min-h-8 py-1 text-left",
  sm: "min-h-7 py-1 text-left",
  xs: "min-h-6 py-0.5 text-left",
};

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "bg-emerald-600 font-semibold text-white shadow-xs hover:bg-emerald-700 dark:bg-emerald-500 dark:hover:bg-emerald-600",
  secondary:
    "border border-slate-200 bg-white font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 dark:hover:text-slate-50",
  selected:
    "border border-emerald-300 bg-emerald-50 font-medium text-emerald-800 hover:bg-emerald-100/80 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-200 dark:hover:bg-emerald-900/50",
  danger:
    "bg-rose-600 font-semibold text-white shadow-xs hover:bg-rose-700 dark:bg-rose-600 dark:hover:bg-rose-500",
  ai: "border border-teal-300 bg-teal-50 font-medium text-teal-800 hover:bg-teal-100 dark:border-teal-700 dark:bg-teal-950/60 dark:text-teal-200 dark:hover:bg-teal-900/60",
  warning:
    "border border-amber-300 bg-amber-50 font-medium text-amber-800 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-200 dark:hover:bg-amber-900/50",
  ghost:
    "font-medium text-slate-500 hover:bg-slate-900/5 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-slate-100",
  ghostDanger:
    "font-medium text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-500 dark:hover:bg-rose-950/40 dark:hover:text-rose-400",
};

/**
 * Class for a button with a text label (and optionally an icon). The label stays on one
 * line unless `wrap` is set, for long labels that may need a second line.
 */
export function buttonClass(
  variant: ButtonVariant,
  size: ControlSize = "md",
  { wrap = false } = {},
): string {
  const height = wrap ? WRAPPING_BUTTON_HEIGHTS[size] : BUTTON_HEIGHTS[size];
  return `${BUTTON_BASE} ${height} ${BUTTON_SIZES[size]} ${BUTTON_VARIANTS[variant]}`;
}

/**
 * Like ButtonVariant; `subtle` takes the text color of what it sits on, for the
 * dismiss button of a colored notice.
 */
export type IconButtonVariant =
  | "ghost"
  | "ghostDanger"
  | "outline"
  | "selected"
  | "warning"
  | "subtle";

const ICON_BUTTON_SIZES: Record<ControlSize, string> = {
  lg: "h-9 w-9 rounded-xl",
  md: "h-8 w-8 rounded-lg",
  sm: "h-7 w-7 rounded-lg",
  xs: "h-6 w-6 rounded-md",
};

const ICON_BUTTON_VARIANTS: Record<IconButtonVariant, string> = {
  ghost:
    "text-slate-400 hover:bg-slate-900/5 hover:text-slate-700 dark:text-slate-500 dark:hover:bg-white/10 dark:hover:text-slate-200",
  ghostDanger:
    "text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-500 dark:hover:bg-rose-950/50 dark:hover:text-rose-400",
  outline:
    "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-slate-50",
  selected:
    "border border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/80 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-900/50",
  warning:
    "border border-amber-300 bg-amber-50 text-amber-500 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-400 dark:hover:bg-amber-900/50",
  subtle: "opacity-70 hover:bg-current/10 hover:opacity-100",
};

/** Class for a square button that shows only an icon (give it an aria-label). */
export function iconButtonClass(variant: IconButtonVariant, size: ControlSize = "sm"): string {
  return `inline-flex shrink-0 items-center justify-center transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${FOCUS_RING} ${ICON_BUTTON_SIZES[size]} ${ICON_BUTTON_VARIANTS[variant]}`;
}

export type FieldSize = "md" | "sm" | "xs";

const FIELD_SIZES: Record<FieldSize, string> = {
  md: "h-8 rounded-lg text-xs",
  sm: "h-7 rounded-lg text-xs",
  xs: "h-6 rounded-md text-[11px]",
};

const FIELD_BASE =
  "min-w-0 border border-slate-200 bg-white text-slate-800 placeholder:text-slate-400 focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/20 focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-500";

/**
 * Class for a one-line text input or a select. Set `leadingIcon` / `trailingButton` to
 * leave room for an icon placed over the start of the field or a clear button over its
 * end. The text is 12px everywhere, like the rest of the controls.
 */
export function fieldClass(
  size: FieldSize = "md",
  { leadingIcon = false, trailingButton = false } = {},
): string {
  const start = leadingIcon ? "pl-8" : size === "xs" ? "pl-2" : "pl-2.5";
  const end = trailingButton ? "pr-7" : size === "xs" ? "pr-2" : "pr-2.5";
  return `${FIELD_BASE} ${FIELD_SIZES[size]} ${start} ${end}`;
}

/** Class for a native checkbox. */
export const CHECKBOX_CLASS = "h-3.5 w-3.5 shrink-0 rounded border-slate-300 accent-emerald-600";

/** Class for the box around an add or edit form. */
export const FORM_PANEL_CLASS =
  "space-y-3 rounded-xl border border-emerald-200/90 bg-emerald-50/40 p-3.5 dark:border-emerald-800/70 dark:bg-emerald-950/20";

/** Class for an inline rose box: a confirmation before a deletion, or an error with a retry. */
export const DANGER_BOX_CLASS =
  "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300";

/** Class for a panel that shows the progress and results of an AI-assisted feature. */
export const AI_PANEL_CLASS =
  "rounded-xl border border-teal-200/90 bg-teal-50/45 p-3 dark:border-teal-800/70 dark:bg-teal-950/25";

/** Class for one row of a list of rules, glossary entries or profiles; dimmed when off. */
export function listItemClass(enabled: boolean): string {
  return `rounded-xl border px-3 py-2.5 transition-colors ${
    enabled
      ? "border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900"
      : "border-slate-200/60 bg-slate-50/70 opacity-65 dark:border-slate-800/60 dark:bg-slate-950/40"
  }`;
}

/** Class for a label written above a form field. */
export const FIELD_LABEL_CLASS =
  "block space-y-1 text-[11px] font-medium text-slate-600 dark:text-slate-300";

/**
 * Class for a rounded, toggleable chip (filters, tones, "applies to" switches, profile
 * selection). Selected chips are emerald wherever they are.
 */
export function chipClass(selected: boolean): string {
  return `inline-flex h-6 min-w-0 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_RING} ${
    selected
      ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-200"
      : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-slate-600 dark:hover:text-slate-100"
  }`;
}

export type BadgeTone = "neutral" | "emerald" | "teal" | "indigo" | "amber";

const BADGE_TONES: Record<BadgeTone, string> = {
  neutral: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
  emerald: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300",
  teal: "bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300",
  indigo: "bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300",
  amber: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
};

/**
 * Class for a small, non-interactive label (category, status, language pair). A long
 * label without spaces, such as a profile name, breaks rather than overflow.
 */
export function badgeClass(tone: BadgeTone = "neutral"): string {
  return `inline-flex min-w-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] leading-tight font-medium wrap-anywhere ${BADGE_TONES[tone]}`;
}

/**
 * Class for a tab in a row of tabs. Tab selection is navigation state, so the selected
 * tab has one accent whichever tab it is.
 */
export function tabClass(selected: boolean): string {
  return `inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold whitespace-nowrap transition-colors max-sm:gap-1 max-sm:px-2 ${FOCUS_RING} ${
    selected
      ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200"
      : "text-slate-600 hover:bg-slate-900/5 dark:text-slate-400 dark:hover:bg-white/10"
  }`;
}

/** Class for the frame around a segmented control (two or more mutually exclusive options). */
export const SEGMENTED_CLASS = "grid gap-0.5 rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800";

/** Class for one option of a segmented control. */
export function segmentClass(selected: boolean): string {
  return `inline-flex h-7 min-w-0 items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors ${FOCUS_RING} ${
    selected
      ? "bg-white text-emerald-700 shadow-2xs dark:bg-slate-700 dark:text-emerald-300"
      : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
  }`;
}
