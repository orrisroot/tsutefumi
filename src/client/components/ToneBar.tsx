import { Sparkles, Wand2, X } from "lucide-react";
import { MAX_CUSTOM_INSTRUCTION_CHARS } from "../../shared/constants.ts";
import { useI18n } from "../i18n";
import type { TonePreset } from "../types";

interface ToneBarProps {
  tones: TonePreset[];
  selectedTone: string;
  customInstruction: string;
  onSelectTone: (toneId: string) => void;
  onCustomInstructionChange: (value: string) => void;
  onApplyCustomInstruction: () => void;
  disabled?: boolean;
  hasTranslation: boolean;
}

export function ToneBar({
  tones,
  selectedTone,
  customInstruction,
  onSelectTone,
  onCustomInstructionChange,
  onApplyCustomInstruction,
  disabled = false,
  hasTranslation,
}: ToneBarProps) {
  const { messages } = useI18n();
  const tb = messages.toneBar;
  const activeToneMeta = tones.find((t) => t.id === selectedTone);

  return (
    <div className="@container border-t border-slate-200/70 bg-slate-50/35 dark:border-slate-800/80 dark:bg-slate-900/35">
      <div className="px-3.5 py-2">
        <div className="flex flex-col gap-2 @[860px]:flex-row @[860px]:items-center @[860px]:justify-between">
          <div className="flex flex-wrap items-center gap-1">
            <span className="mr-1 inline-flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-slate-400">
              <Sparkles className="h-3.5 w-3.5 text-emerald-500" />
              {tb.label}
            </span>
            {tones.map((tone) => {
              const isSelected = selectedTone === tone.id;
              return (
                <button
                  key={tone.id}
                  type="button"
                  disabled={disabled}
                  title={tone.description}
                  onClick={() => onSelectTone(tone.id)}
                  className={`rounded-full px-2.5 py-0.5 text-xs font-medium transition-all disabled:cursor-not-allowed disabled:opacity-50 ${
                    isSelected
                      ? "bg-emerald-600 text-white shadow-xs dark:bg-emerald-500"
                      : "border border-slate-200 bg-white text-slate-700 hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-emerald-500 dark:hover:text-emerald-300"
                  }`}
                >
                  {tone.label}
                </button>
              );
            })}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              onApplyCustomInstruction();
            }}
            className="flex flex-1 items-center gap-1.5 @[860px]:min-w-[220px] @[860px]:max-w-sm @[1400px]:max-w-md"
          >
            <div className="relative flex-1">
              <input
                type="text"
                maxLength={MAX_CUSTOM_INSTRUCTION_CHARS}
                value={customInstruction}
                onChange={(e) =>
                  onCustomInstructionChange(e.target.value.slice(0, MAX_CUSTOM_INSTRUCTION_CHARS))
                }
                disabled={disabled}
                placeholder={tb.customPlaceholder}
                className="w-full rounded-lg border border-slate-200 bg-white py-1 pr-7 pl-2.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/20 focus:outline-none disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500"
              />
              {customInstruction && (
                <button
                  type="button"
                  onClick={() => onCustomInstructionChange("")}
                  className="absolute top-1/2 right-2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                  aria-label={tb.clearCustomAria}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={disabled || (!customInstruction.trim() && !hasTranslation)}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-45 dark:border-emerald-800/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-900/60"
            >
              <Wand2 className="h-3.5 w-3.5" />
              <span>{hasTranslation ? tb.retranslate : tb.apply}</span>
            </button>
          </form>
        </div>

        {activeToneMeta && (
          <p className="mt-1 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
            {activeToneMeta.description}
            {hasTranslation && tb.retranslateHint}
          </p>
        )}
      </div>
    </div>
  );
}
