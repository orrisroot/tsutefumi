import {
  ArrowLeftRight,
  Check,
  ClipboardPaste,
  Copy,
  Loader2,
  MessageSquareText,
  RotateCcw,
  Sparkles,
  Square,
  Star,
  X,
} from "lucide-react";
import { useState } from "react";
import { MAX_SOURCE_TEXT_CHARS } from "../../shared/constants.ts";
import { interpolate, useI18n } from "../i18n";
import type { LanguageOption, TonePreset } from "../types";
import { ThinkingDisclosure } from "./ThinkingDisclosure";
import { ToneBar } from "./ToneBar";

interface TranslatorWorkspaceProps {
  sourceLanguages: LanguageOption[];
  targetLanguages: LanguageOption[];
  tones: TonePreset[];
  sourceLang: string;
  targetLang: string;
  sourceText: string;
  translatedText: string;
  reasoningText: string;
  selectedTone: string;
  customInstruction: string;
  isStreaming: boolean;
  isFavorite: boolean;
  hasHistory: boolean;
  activeModelLabel: string;
  error: string | null;
  onSourceLangChange: (lang: string) => void;
  onTargetLangChange: (lang: string) => void;
  onSwapLanguages: () => void;
  onSourceTextChange: (text: string) => void;
  onClearSource: () => void;
  onTranslate: () => void;
  onStopTranslate: () => void;
  onRetranslate: () => void;
  onSelectTone: (toneId: string) => void;
  onCustomInstructionChange: (val: string) => void;
  onApplyCustomInstruction: () => void;
  onToggleFavorite: () => void;
  onFocusQA: () => void;
}

const QUICK_SOURCE_CODES = ["auto", "ja", "en"];
const QUICK_TARGET_CODES = ["ja", "en"];
const MAX_SOURCE_CHARS = MAX_SOURCE_TEXT_CHARS;

export function TranslatorWorkspace({
  sourceLanguages,
  targetLanguages,
  tones,
  sourceLang,
  targetLang,
  sourceText,
  translatedText,
  reasoningText,
  selectedTone,
  customInstruction,
  isStreaming,
  isFavorite,
  hasHistory,
  activeModelLabel,
  error,
  onSourceLangChange,
  onTargetLangChange,
  onSwapLanguages,
  onSourceTextChange,
  onClearSource,
  onTranslate,
  onStopTranslate,
  onRetranslate,
  onSelectTone,
  onCustomInstructionChange,
  onApplyCustomInstruction,
  onToggleFavorite,
  onFocusQA,
}: TranslatorWorkspaceProps) {
  const [copied, setCopied] = useState(false);
  const { messages, formatNumber } = useI18n();
  const w = messages.workspace;

  const quickSourceLangs = sourceLanguages.filter((l) => QUICK_SOURCE_CODES.includes(l.code));
  const extraSourceLangs = sourceLanguages.filter((l) => !QUICK_SOURCE_CODES.includes(l.code));

  const quickTargetLangs = targetLanguages.filter((l) => QUICK_TARGET_CODES.includes(l.code));
  const extraTargetLangs = targetLanguages.filter((l) => !QUICK_TARGET_CODES.includes(l.code));

  const handleCopy = async () => {
    if (!translatedText) return;
    try {
      await navigator.clipboard.writeText(translatedText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        onSourceTextChange(text.slice(0, MAX_SOURCE_CHARS));
      }
    } catch {
      // Clipboard API may be denied in non-HTTPS contexts
    }
  };

  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white/84 shadow-sm backdrop-blur-md dark:border-slate-800/85 dark:bg-slate-900/80">
      {/* Language Selector Bar */}
      <div className="flex flex-col gap-2 border-b border-slate-200/80 bg-slate-50/60 px-3 py-2.5 md:flex-row md:items-center md:justify-between dark:border-slate-800 dark:bg-slate-900/60">
        {/* Source language */}
        <div className="flex flex-1 flex-wrap items-center gap-1">
          {quickSourceLangs.map((lang) => (
            <button
              key={lang.code}
              type="button"
              onClick={() => onSourceLangChange(lang.code)}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                sourceLang === lang.code
                  ? "bg-white text-emerald-700 shadow-2xs ring-1 ring-slate-200 dark:bg-slate-800 dark:text-emerald-300 dark:ring-slate-700"
                  : "text-slate-600 hover:bg-slate-200/50 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              }`}
            >
              {lang.label}
            </button>
          ))}
          {extraSourceLangs.length > 0 && (
            <select
              aria-label={w.moreSourceLanguagesAria}
              value={extraSourceLangs.some((l) => l.code === sourceLang) ? sourceLang : ""}
              onChange={(e) => {
                if (e.target.value) onSourceLangChange(e.target.value);
              }}
              className={`rounded-lg px-2 py-1.5 text-xs font-medium focus:outline-none ${
                extraSourceLangs.some((l) => l.code === sourceLang)
                  ? "bg-white text-emerald-700 shadow-2xs ring-1 ring-slate-200 dark:bg-slate-800 dark:text-emerald-300 dark:ring-slate-700"
                  : "bg-transparent text-slate-500 hover:bg-slate-200/50 dark:text-slate-400 dark:hover:bg-slate-800"
              }`}
            >
              <option value="" className="bg-white dark:bg-slate-800">
                {w.moreOption}
              </option>
              {extraSourceLangs.map((lang) => (
                <option key={lang.code} value={lang.code} className="bg-white dark:bg-slate-800">
                  {lang.label}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Swap button */}
        <div className="flex justify-center">
          <button
            type="button"
            onClick={onSwapLanguages}
            disabled={isStreaming}
            title={w.swapLanguagesTitle}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 transition-all hover:border-emerald-300 hover:text-emerald-600 disabled:opacity-45 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-emerald-500 dark:hover:text-emerald-300"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Target language */}
        <div className="flex flex-1 flex-wrap items-center gap-1 md:justify-end">
          {quickTargetLangs.map((lang) => (
            <button
              key={lang.code}
              type="button"
              onClick={() => onTargetLangChange(lang.code)}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                targetLang === lang.code
                  ? "bg-white text-emerald-700 shadow-2xs ring-1 ring-slate-200 dark:bg-slate-800 dark:text-emerald-300 dark:ring-slate-700"
                  : "text-slate-600 hover:bg-slate-200/50 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              }`}
            >
              {lang.label}
            </button>
          ))}
          {extraTargetLangs.length > 0 && (
            <select
              aria-label={w.moreTargetLanguagesAria}
              value={extraTargetLangs.some((l) => l.code === targetLang) ? targetLang : ""}
              onChange={(e) => {
                if (e.target.value) onTargetLangChange(e.target.value);
              }}
              className={`rounded-lg px-2 py-1.5 text-xs font-medium focus:outline-none ${
                extraTargetLangs.some((l) => l.code === targetLang)
                  ? "bg-white text-emerald-700 shadow-2xs ring-1 ring-slate-200 dark:bg-slate-800 dark:text-emerald-300 dark:ring-slate-700"
                  : "bg-transparent text-slate-500 hover:bg-slate-200/50 dark:text-slate-400 dark:hover:bg-slate-800"
              }`}
            >
              <option value="" className="bg-white dark:bg-slate-800">
                {w.moreOption}
              </option>
              {extraTargetLangs.map((lang) => (
                <option key={lang.code} value={lang.code} className="bg-white dark:bg-slate-800">
                  {lang.label}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Main 2-Pane Translation Area */}
      <div className="grid grid-cols-1 divide-y divide-slate-200/80 md:grid-cols-2 md:divide-x md:divide-y-0 dark:divide-slate-800">
        {/* Left: Source Pane */}
        <div className="flex min-h-[300px] flex-col p-4 md:min-h-[340px]">
          <div className="relative flex-1">
            <textarea
              value={sourceText}
              onChange={(e) => onSourceTextChange(e.target.value.slice(0, MAX_SOURCE_CHARS))}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  if (!isStreaming && sourceText.trim()) {
                    onTranslate();
                  }
                }
              }}
              placeholder={w.sourcePlaceholder}
              className="h-full min-h-[220px] w-full resize-none bg-transparent pr-7 text-[15px] leading-relaxed text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
            />
            {sourceText && (
              <button
                type="button"
                onClick={onClearSource}
                title={w.clearSourceTitle}
                className="absolute top-0 right-0 rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {/* Left Pane Bottom Bar */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800/80">
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-slate-400 tabular-nums dark:text-slate-500">
                {interpolate(w.charCountRatio, {
                  current: formatNumber(sourceText.length),
                  max: formatNumber(MAX_SOURCE_CHARS),
                })}
              </span>
              {!sourceText && (
                <button
                  type="button"
                  onClick={handlePaste}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-0.5 text-[11px] text-slate-500 hover:bg-slate-50 hover:text-slate-800 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                >
                  <ClipboardPaste className="h-3 w-3" />
                  <span>{w.paste}</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="hidden text-[11px] text-slate-400 sm:inline">Ctrl / ⌘ + Enter</span>
              {isStreaming ? (
                <button
                  type="button"
                  onClick={onStopTranslate}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-rose-700"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  <span>{w.stop}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onTranslate}
                  disabled={!sourceText.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-5 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-emerald-500 dark:hover:bg-emerald-600"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{w.translate}</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Right: Target Translation Pane */}
        <div className="flex min-h-[300px] flex-col bg-slate-50/45 p-4 md:min-h-[340px] dark:bg-slate-950/35">
          <div className="flex-1">
            {/* Thinking model reasoning disclosure (cleanly separated from translation body) */}
            <ThinkingDisclosure
              reasoning={reasoningText}
              isThinking={isStreaming && !translatedText && Boolean(reasoningText)}
            />

            {error ? (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-relaxed text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                {error}
              </div>
            ) : translatedText ? (
              <div className="text-[15px] leading-relaxed whitespace-pre-wrap text-slate-900 dark:text-slate-100">
                {translatedText}
                {isStreaming && (
                  <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-xs bg-emerald-500 align-middle" />
                )}
              </div>
            ) : isStreaming ? (
              <div className="flex items-center gap-2 py-4 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-emerald-500" />
                <span>{reasoningText ? w.organizingThoughts : w.generatingTranslation}</span>
              </div>
            ) : (
              <div className="flex h-full min-h-[200px] items-center justify-center text-center">
                <div className="max-w-xs space-y-1">
                  <p className="text-sm font-medium text-slate-400 dark:text-slate-500">
                    {w.emptyTitle}
                  </p>
                  <p className="text-xs text-slate-400/80 dark:text-slate-600">{w.emptySubtitle}</p>
                </div>
              </div>
            )}
          </div>

          {/* Right Pane Bottom Action Bar */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-3 dark:border-slate-800/80">
            <div className="flex items-center gap-2 text-[11px] text-slate-400 dark:text-slate-500">
              {translatedText && (
                <span className="tabular-nums">
                  {interpolate(w.charCount, { count: formatNumber(translatedText.length) })}
                </span>
              )}
              {activeModelLabel && (
                <span className="max-w-[180px] truncate rounded bg-slate-200/60 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                  {activeModelLabel}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {hasHistory && (
                <button
                  type="button"
                  onClick={onToggleFavorite}
                  title={isFavorite ? w.removeFavoriteTitle : w.addFavoriteTitle}
                  className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                    isFavorite
                      ? "border-amber-200 bg-amber-50 text-amber-500 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-400"
                      : "border-slate-200 bg-white text-slate-500 hover:text-amber-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400"
                  }`}
                >
                  <Star className="h-3.5 w-3.5" fill={isFavorite ? "currentColor" : "none"} />
                </button>
              )}

              {translatedText && !isStreaming && (
                <>
                  <button
                    type="button"
                    onClick={onRetranslate}
                    title={w.retranslateTitle}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">{w.retranslate}</span>
                  </button>

                  <button
                    type="button"
                    onClick={onFocusQA}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-teal-200 bg-teal-50/80 px-2.5 text-xs font-medium text-teal-700 transition-colors hover:bg-teal-100 dark:border-teal-800/80 dark:bg-teal-950/50 dark:text-teal-300 dark:hover:bg-teal-900/50"
                  >
                    <MessageSquareText className="h-3.5 w-3.5" />
                    <span>{w.qaButton}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-teal-500" />
                        <span className="text-teal-600 dark:text-teal-400">{w.copied}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>{w.copy}</span>
                      </>
                    )}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Tone & Custom Style Adjustment Bar */}
      <ToneBar
        tones={tones}
        selectedTone={selectedTone}
        customInstruction={customInstruction}
        onSelectTone={onSelectTone}
        onCustomInstructionChange={onCustomInstructionChange}
        onApplyCustomInstruction={onApplyCustomInstruction}
        disabled={isStreaming}
        hasTranslation={Boolean(translatedText)}
      />
    </section>
  );
}
