import { Brain, ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { useState } from "react";
import { interpolate, useI18n } from "../i18n";

interface ThinkingDisclosureProps {
  reasoning: string;
  isThinking?: boolean;
  compact?: boolean;
}

export function ThinkingDisclosure({
  reasoning,
  isThinking = false,
  compact = false,
}: ThinkingDisclosureProps) {
  const [open, setOpen] = useState(false);
  const { messages, formatNumber } = useI18n();
  const th = messages.thinking;

  if (!reasoning && !isThinking) {
    return null;
  }

  return (
    <div
      className={`rounded-xl border border-emerald-200/70 bg-emerald-50/50 dark:border-emerald-900/60 dark:bg-emerald-950/25 ${
        compact ? "mb-2" : "mb-3"
      }`}
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-emerald-700 transition-colors hover:text-emerald-900 dark:text-emerald-300 dark:hover:text-emerald-100"
      >
        <span className="flex items-center gap-1.5">
          {isThinking ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-500" />
          ) : (
            <Brain className="h-3.5 w-3.5 text-emerald-500" />
          )}
          <span>
            {isThinking
              ? th.inProgress
              : interpolate(th.process, { count: formatNumber(reasoning.length) })}
          </span>
        </span>
        <span className="flex items-center gap-1 text-[11px] text-emerald-500 dark:text-emerald-400">
          <span>{open ? th.hide : th.show}</span>
          {open ? (
            <ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" />
          )}
        </span>
      </button>

      {open && (
        <div className="max-h-56 overflow-y-auto border-t border-emerald-200/60 px-3 py-2.5 text-xs leading-relaxed whitespace-pre-wrap text-slate-600 dark:border-emerald-900/50 dark:text-slate-300">
          {reasoning || th.receiving}
        </div>
      )}
    </div>
  );
}
