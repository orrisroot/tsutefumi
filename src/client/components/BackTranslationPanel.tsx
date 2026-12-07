import {
  ArrowLeftRight,
  Check,
  Copy,
  Loader2,
  RotateCcw,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useState } from "react";
import { useI18n } from "../i18n";
import type { LanguageOption } from "../types";
import { ThinkingDisclosure } from "./ThinkingDisclosure";

export interface BackTranslationPanelProps {
  targetLangShort: string;
  targetLanguages: LanguageOption[];
  backTranslateLang: string;
  backTranslatedText: string;
  backTranslateReasoning: string;
  isBackTranslating: boolean;
  backTranslateError: string | null;
  ttsSupported: boolean;
  isSpeaking: boolean;
  onSpeak: () => void;
  onChangeLang: (lang: string) => void;
  onRun: () => void;
  onStop: () => void;
  onClose: () => void;
}

export function BackTranslationPanel({
  targetLangShort,
  targetLanguages,
  backTranslateLang,
  backTranslatedText,
  backTranslateReasoning,
  isBackTranslating,
  backTranslateError,
  ttsSupported,
  isSpeaking,
  onSpeak,
  onChangeLang,
  onRun,
  onStop,
  onClose,
}: BackTranslationPanelProps) {
  const [backCopied, setBackCopied] = useState(false);
  const { messages } = useI18n();
  const w = messages.workspace;

  const handleCopy = async () => {
    if (!backTranslatedText) return;
    try {
      await navigator.clipboard.writeText(backTranslatedText);
      setBackCopied(true);
      window.setTimeout(() => setBackCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="border-t border-emerald-200/70 bg-emerald-50/35 px-3.5 py-2.5 dark:border-emerald-900/50 dark:bg-emerald-950/20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
            <ArrowLeftRight className="h-3.5 w-3.5" />
            <span>{w.backTranslatePanelTitle}</span>
          </span>
          <div className="inline-flex items-center gap-1 rounded-lg border border-emerald-200/80 bg-white/80 px-2 py-0.5 text-[11px] text-slate-600 dark:border-emerald-800/70 dark:bg-slate-900/70 dark:text-slate-300">
            <span className="font-medium">{targetLangShort}</span>
            <span aria-hidden="true" className="text-slate-400">
              →
            </span>
            <select
              aria-label={w.backTranslateTargetAria}
              value={backTranslateLang}
              disabled={isBackTranslating}
              onChange={(e) => onChangeLang(e.target.value)}
              className="cursor-pointer bg-transparent font-semibold text-emerald-700 focus:outline-none disabled:opacity-50 dark:text-emerald-300"
            >
              {targetLanguages.map((lang) => (
                <option key={lang.code} value={lang.code} className="bg-white dark:bg-slate-800">
                  {lang.label}
                </option>
              ))}
            </select>
          </div>

          {!isBackTranslating && ttsSupported && backTranslatedText && (
            <button
              type="button"
              onClick={onSpeak}
              title={isSpeaking ? w.stopSpeakingTitle : w.speakBackTranslationTitle}
              aria-label={isSpeaking ? w.stopSpeakingTitle : w.speakBackTranslationTitle}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                isSpeaking
                  ? "border-emerald-300 bg-emerald-100/80 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                  : "border-slate-200 bg-white/80 text-slate-500 hover:bg-white hover:text-slate-800 dark:border-slate-700 dark:bg-slate-900/60 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              }`}
            >
              {isSpeaking ? (
                <>
                  <VolumeX className="h-3 w-3" />
                  <span>{w.speaking}</span>
                </>
              ) : (
                <>
                  <Volume2 className="h-3 w-3" />
                  <span>{w.speak}</span>
                </>
              )}
            </button>
          )}
        </div>

        <div className="flex items-center gap-1">
          {isBackTranslating ? (
            <button
              type="button"
              onClick={onStop}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-rose-600 px-2.5 text-xs font-medium text-white transition-colors hover:bg-rose-700"
            >
              <Square className="h-3 w-3 fill-current" />
              <span>{w.stop}</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onRun}
                title={w.backTranslateRefreshTitle}
                aria-label={w.backTranslateRefreshTitle}
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>

              {backTranslatedText && (
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  {backCopied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-teal-500" />
                      <span className="text-teal-600 dark:text-teal-400">{w.copied}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">{w.copy}</span>
                    </>
                  )}
                </button>
              )}
            </>
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label={w.backTranslateCloseAria}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/80 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="mt-2">
        <ThinkingDisclosure
          reasoning={backTranslateReasoning}
          isThinking={isBackTranslating && !backTranslatedText && Boolean(backTranslateReasoning)}
          compact
        />

        {backTranslateError ? (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
            {backTranslateError}
          </div>
        ) : backTranslatedText ? (
          <div className="rounded-xl border border-emerald-200/60 bg-white/80 px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap text-slate-800 dark:border-emerald-900/40 dark:bg-slate-900/65 dark:text-slate-100">
            {backTranslatedText}
            {isBackTranslating && (
              <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-xs bg-emerald-500 align-middle" />
            )}
          </div>
        ) : isBackTranslating ? (
          <div className="flex items-center gap-2 py-2 text-xs text-slate-500 dark:text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-500" />
            <span>{backTranslateReasoning ? w.organizingThoughts : w.backTranslateGenerating}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
