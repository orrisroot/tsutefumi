import {
  ArrowLeftRight,
  BookOpen,
  Check,
  ClipboardPaste,
  Copy,
  Download,
  FileText,
  Languages,
  Loader2,
  MessageSquarePlus,
  MessageSquareText,
  RotateCcw,
  Sparkles,
  Square,
  Star,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_SOURCE_TEXT_CHARS } from "../../shared/constants.ts";
import { useSpeechSynthesis } from "../hooks/useSpeechSynthesis";
import { interpolate, useI18n } from "../i18n";
import type { LanguageOption, TonePreset } from "../types";
import type {
  DocumentTranslationOutput,
  DocumentTranslationProgress,
  ParsedDocument,
} from "../utils/documents";
import { buildSelectionPrompt, normalizeSelectedExcerpt } from "../utils/inlineSelection";
import { DocumentWorkspace } from "./DocumentWorkspace";
import { ThinkingDisclosure } from "./ThinkingDisclosure";
import { ToneBar } from "./ToneBar";

export type WorkspaceMode = "text" | "document";

interface SelectionToolbarState {
  text: string;
  top: number;
  left: number;
  placement: "above" | "below";
}

interface TranslatorWorkspaceProps {
  workspaceMode: WorkspaceMode;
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
  autoTranslate: boolean;
  isAutoTranslatePending: boolean;
  isFavorite: boolean;
  hasHistory: boolean;
  activeModelLabel: string;
  error: string | null;
  backTranslateOpen: boolean;
  backTranslateLang: string;
  backTranslatedText: string;
  backTranslateReasoning: string;
  isBackTranslating: boolean;
  backTranslateError: string | null;
  parsedDoc: ParsedDocument | null;
  isParsingDoc: boolean;
  docParseError: string | null;
  isTranslatingDoc: boolean;
  docProgress: DocumentTranslationProgress | null;
  docOutput: DocumentTranslationOutput | null;
  docError: string | null;
  onWorkspaceModeChange: (mode: WorkspaceMode) => void;
  onSourceLangChange: (lang: string) => void;
  onTargetLangChange: (lang: string) => void;
  onSwapLanguages: () => void;
  onSourceTextChange: (text: string) => void;
  onClearSource: () => void;
  onTranslate: () => void;
  onStopTranslate: () => void;
  onRetranslate: () => void;
  onToggleAutoTranslate: () => void;
  onSourceCompositionChange: (composing: boolean) => void;
  onSelectTone: (toneId: string) => void;
  onCustomInstructionChange: (val: string) => void;
  onApplyCustomInstruction: () => void;
  onToggleFavorite: () => void;
  onFocusQA: () => void;
  onOpenSaveModal: () => void;
  onAskSelection: (question: string) => void;
  onPrefillSelectionQA: (prefix: string) => void;
  onToggleBackTranslate: () => void;
  onBackTranslateLangChange: (lang: string) => void;
  onRunBackTranslate: () => void;
  onStopBackTranslate: () => void;
  onCloseBackTranslate: () => void;
  onSelectDocumentFile: (file: File) => void;
  onClearDocument: () => void;
  onTranslateDocument: () => void;
  onStopDocumentTranslate: () => void;
  onSendDocumentToTextWorkspace: () => void;
}

const QUICK_SOURCE_CODES = ["auto", "ja", "en"];
const QUICK_TARGET_CODES = ["ja", "en"];
const MAX_SOURCE_CHARS = MAX_SOURCE_TEXT_CHARS;

export function TranslatorWorkspace({
  workspaceMode,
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
  autoTranslate,
  isAutoTranslatePending,
  isFavorite,
  hasHistory,
  activeModelLabel,
  error,
  backTranslateOpen,
  backTranslateLang,
  backTranslatedText,
  backTranslateReasoning,
  isBackTranslating,
  backTranslateError,
  parsedDoc,
  isParsingDoc,
  docParseError,
  isTranslatingDoc,
  docProgress,
  docOutput,
  docError,
  onWorkspaceModeChange,
  onSourceLangChange,
  onTargetLangChange,
  onSwapLanguages,
  onSourceTextChange,
  onClearSource,
  onTranslate,
  onStopTranslate,
  onRetranslate,
  onToggleAutoTranslate,
  onSourceCompositionChange,
  onSelectTone,
  onCustomInstructionChange,
  onApplyCustomInstruction,
  onToggleFavorite,
  onFocusQA,
  onOpenSaveModal,
  onAskSelection,
  onPrefillSelectionQA,
  onToggleBackTranslate,
  onBackTranslateLangChange,
  onRunBackTranslate,
  onStopBackTranslate,
  onCloseBackTranslate,
  onSelectDocumentFile,
  onClearDocument,
  onTranslateDocument,
  onStopDocumentTranslate,
  onSendDocumentToTextWorkspace,
}: TranslatorWorkspaceProps) {
  const [copied, setCopied] = useState(false);
  const [backCopied, setBackCopied] = useState(false);
  const [selectionToolbar, setSelectionToolbar] = useState<SelectionToolbarState | null>(null);
  const translatedAreaRef = useRef<HTMLDivElement | null>(null);
  const translatedTextRef = useRef<HTMLDivElement | null>(null);
  const { locale, messages, formatNumber, localizeLanguageShort } = useI18n();
  const {
    isSupported: ttsSupported,
    speakingKey,
    speak,
    stop: stopSpeaking,
  } = useSpeechSynthesis();
  const w = messages.workspace;

  const quickSourceLangs = sourceLanguages.filter((l) => QUICK_SOURCE_CODES.includes(l.code));
  const extraSourceLangs = sourceLanguages.filter((l) => !QUICK_SOURCE_CODES.includes(l.code));

  const quickTargetLangs = targetLanguages.filter((l) => QUICK_TARGET_CODES.includes(l.code));
  const extraTargetLangs = targetLanguages.filter((l) => !QUICK_TARGET_CODES.includes(l.code));

  // Stop speech automatically when the spoken content changes or streaming restarts
  useEffect(() => {
    if (speakingKey === "source" && !sourceText.trim()) {
      stopSpeaking();
    }
  }, [sourceText, speakingKey, stopSpeaking]);

  useEffect(() => {
    if (speakingKey === "target" && (isStreaming || !translatedText.trim())) {
      stopSpeaking();
    }
  }, [translatedText, isStreaming, speakingKey, stopSpeaking]);

  useEffect(() => {
    if (
      speakingKey === "backTranslation" &&
      (!backTranslateOpen || isBackTranslating || !backTranslatedText.trim())
    ) {
      stopSpeaking();
    }
  }, [backTranslateOpen, backTranslatedText, isBackTranslating, speakingKey, stopSpeaking]);

  // Inline selection detection inside the translated text container
  const updateSelectionToolbar = useCallback(() => {
    if (isStreaming || !hasHistory || !translatedText) {
      setSelectionToolbar(null);
      return;
    }

    const areaEl = translatedAreaRef.current;
    const textEl = translatedTextRef.current;
    if (!areaEl || !textEl) {
      setSelectionToolbar(null);
      return;
    }

    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setSelectionToolbar(null);
      return;
    }

    const { anchorNode, focusNode } = selection;
    if (!anchorNode || !focusNode || !textEl.contains(anchorNode) || !textEl.contains(focusNode)) {
      setSelectionToolbar(null);
      return;
    }

    const normalized = normalizeSelectedExcerpt(selection.toString());
    if (!normalized) {
      setSelectionToolbar(null);
      return;
    }

    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setSelectionToolbar(null);
      return;
    }

    const areaRect = areaEl.getBoundingClientRect();
    const relTop = rect.top - areaRect.top;
    const relBottom = rect.bottom - areaRect.top;
    const centerX = rect.left - areaRect.left + rect.width / 2;
    const halfMargin = Math.min(130, areaRect.width / 2);
    const clampedLeft = Math.max(halfMargin, Math.min(areaRect.width - halfMargin, centerX));
    const placement: "above" | "below" = relTop >= 44 ? "above" : "below";

    setSelectionToolbar({
      text: normalized,
      top: placement === "above" ? relTop - 8 : relBottom + 8,
      left: clampedLeft,
      placement,
    });
  }, [isStreaming, hasHistory, translatedText]);

  useEffect(() => {
    if (isStreaming || !hasHistory || !translatedText) {
      setSelectionToolbar(null);
      return;
    }

    let selectionTimer: number | null = null;

    const handleSelectionChange = () => {
      if (selectionTimer !== null) {
        window.clearTimeout(selectionTimer);
      }
      const textEl = translatedTextRef.current;
      const selection = window.getSelection();
      if (
        !selection ||
        selection.isCollapsed ||
        !textEl ||
        !selection.anchorNode ||
        !textEl.contains(selection.anchorNode)
      ) {
        setSelectionToolbar(null);
        return;
      }
      selectionTimer = window.setTimeout(() => {
        updateSelectionToolbar();
      }, 120);
    };

    const handlePointerOrKeyUp = () => {
      if (selectionTimer !== null) {
        window.clearTimeout(selectionTimer);
        selectionTimer = null;
      }
      updateSelectionToolbar();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectionToolbar(null);
      }
    };

    document.addEventListener("selectionchange", handleSelectionChange);
    document.addEventListener("mouseup", handlePointerOrKeyUp);
    document.addEventListener("keyup", handlePointerOrKeyUp);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      if (selectionTimer !== null) {
        window.clearTimeout(selectionTimer);
      }
      document.removeEventListener("selectionchange", handleSelectionChange);
      document.removeEventListener("mouseup", handlePointerOrKeyUp);
      document.removeEventListener("keyup", handlePointerOrKeyUp);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isStreaming, hasHistory, translatedText, updateSelectionToolbar]);

  const clearTextSelection = () => {
    setSelectionToolbar(null);
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // Ignore selection cleanup errors
    }
  };

  const handleSelectionAction = (kind: "alternatives" | "explain" | "ask") => {
    if (!selectionToolbar) return;
    const selected = selectionToolbar.text;
    clearTextSelection();

    if (kind === "alternatives") {
      const prompt = buildSelectionPrompt(w.selectionAlternativesPrompt, selected);
      if (prompt) onAskSelection(prompt);
    } else if (kind === "explain") {
      const prompt = buildSelectionPrompt(w.selectionExplainPrompt, selected);
      if (prompt) onAskSelection(prompt);
    } else {
      const prefix = buildSelectionPrompt(w.selectionAskPrefix, selected);
      if (prefix) onPrefillSelectionQA(prefix);
    }
  };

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

  const handleCopyBackTranslation = async () => {
    if (!backTranslatedText) return;
    try {
      await navigator.clipboard.writeText(backTranslatedText);
      setBackCopied(true);
      window.setTimeout(() => setBackCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const targetLangShort = localizeLanguageShort(
    targetLang,
    targetLanguages.find((l) => l.code === targetLang)?.label,
  );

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

  const busy = isStreaming || isTranslatingDoc;

  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white/84 shadow-sm backdrop-blur-md dark:border-slate-800/85 dark:bg-slate-900/80">
      {/* Mode Switcher Bar (Text vs. Document) */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200/70 bg-slate-50/40 px-3 py-2 dark:border-slate-800/80 dark:bg-slate-900/50">
        <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200/80 bg-slate-100/80 p-0.5 dark:border-slate-700/80 dark:bg-slate-800/80">
          <button
            type="button"
            disabled={busy}
            onClick={() => onWorkspaceModeChange("text")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
              workspaceMode === "text"
                ? "bg-white text-emerald-700 shadow-2xs dark:bg-slate-900 dark:text-emerald-300"
                : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
            }`}
          >
            <Languages className="h-3.5 w-3.5" />
            <span>{w.modeText}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onWorkspaceModeChange("document")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
              workspaceMode === "document"
                ? "bg-white text-emerald-700 shadow-2xs dark:bg-slate-900 dark:text-emerald-300"
                : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            <span>{w.modeDocument}</span>
          </button>
        </div>

        {activeModelLabel && workspaceMode === "document" && (
          <span className="max-w-[220px] truncate rounded bg-slate-200/60 px-2 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-400">
            {activeModelLabel}
          </span>
        )}
      </div>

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
            disabled={busy}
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

      {workspaceMode === "document" ? (
        <DocumentWorkspace
          doc={parsedDoc}
          isParsing={isParsingDoc}
          parseError={docParseError}
          isTranslating={isTranslatingDoc}
          progress={docProgress}
          output={docOutput}
          translateError={docError}
          onSelectFile={onSelectDocumentFile}
          onClearDocument={onClearDocument}
          onTranslateDocument={onTranslateDocument}
          onStopDocumentTranslate={onStopDocumentTranslate}
          onSendToTextWorkspace={onSendDocumentToTextWorkspace}
        />
      ) : (
        <>
          {/* Main 2-Pane Translation Area */}
          <div className="grid grid-cols-1 divide-y divide-slate-200/80 md:grid-cols-2 md:divide-x md:divide-y-0 dark:divide-slate-800">
            {/* Left: Source Pane */}
            <div className="flex min-h-[300px] flex-col p-4 md:min-h-[340px]">
              <div className="relative flex-1">
                <textarea
                  value={sourceText}
                  onChange={(e) => onSourceTextChange(e.target.value.slice(0, MAX_SOURCE_CHARS))}
                  onCompositionStart={() => onSourceCompositionChange(true)}
                  onCompositionEnd={() => onSourceCompositionChange(false)}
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
                  {!sourceText ? (
                    <button
                      type="button"
                      onClick={handlePaste}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-0.5 text-[11px] text-slate-500 hover:bg-slate-50 hover:text-slate-800 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                    >
                      <ClipboardPaste className="h-3 w-3" />
                      <span>{w.paste}</span>
                    </button>
                  ) : ttsSupported ? (
                    <button
                      type="button"
                      onClick={() => speak("source", sourceText, sourceLang, locale)}
                      title={speakingKey === "source" ? w.stopSpeakingTitle : w.speakSourceTitle}
                      aria-label={
                        speakingKey === "source" ? w.stopSpeakingTitle : w.speakSourceTitle
                      }
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                        speakingKey === "source"
                          ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                          : "border-slate-200 text-slate-500 hover:bg-slate-50 hover:text-slate-800 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                      }`}
                    >
                      {speakingKey === "source" ? (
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
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoTranslate}
                    onClick={onToggleAutoTranslate}
                    title={w.autoTranslateTitle}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors ${
                      autoTranslate
                        ? "border-emerald-300 bg-emerald-50/90 text-emerald-700 dark:border-emerald-700/80 dark:bg-emerald-950/60 dark:text-emerald-300"
                        : "border-slate-200 bg-white/80 text-slate-500 hover:bg-slate-50 hover:text-slate-800 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`relative inline-flex h-3.5 w-6 shrink-0 items-center rounded-full transition-colors ${
                        autoTranslate
                          ? "bg-emerald-500 dark:bg-emerald-500"
                          : "bg-slate-300 dark:bg-slate-600"
                      }`}
                    >
                      <span
                        className={`inline-block h-2.5 w-2.5 rounded-full bg-white shadow-2xs transition-transform ${
                          autoTranslate ? "translate-x-3" : "translate-x-0.5"
                        } ${isAutoTranslatePending ? "animate-pulse" : ""}`}
                      />
                    </span>
                    <span>{w.autoTranslate}</span>
                  </button>

                  <span className="hidden text-[11px] text-slate-400 sm:inline">
                    {isAutoTranslatePending ? w.autoTranslatePending : "Ctrl / ⌘ + Enter"}
                  </span>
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
              <div ref={translatedAreaRef} className="relative flex-1">
                {/* Thinking model reasoning disclosure (cleanly separated from translation body) */}
                <ThinkingDisclosure
                  reasoning={reasoningText}
                  isThinking={isStreaming && !translatedText && Boolean(reasoningText)}
                />

                {/* Floating inline selection action menu */}
                {selectionToolbar && (
                  <div
                    role="toolbar"
                    aria-label={w.selectionToolbarAria}
                    style={{
                      top: `${selectionToolbar.top}px`,
                      left: `${selectionToolbar.left}px`,
                    }}
                    onMouseDown={(e) => e.preventDefault()}
                    className={`absolute z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-xl border border-emerald-200/90 bg-white/95 p-1 text-xs shadow-lg backdrop-blur-md dark:border-emerald-800/80 dark:bg-slate-900/95 ${
                      selectionToolbar.placement === "above" ? "-translate-y-full" : ""
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectionAction("alternatives")}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium whitespace-nowrap text-emerald-700 transition-colors hover:bg-emerald-50 dark:text-emerald-300 dark:hover:bg-emerald-950/60"
                    >
                      <Sparkles className="h-3 w-3 shrink-0" />
                      <span>{w.selectionAlternatives}</span>
                    </button>
                    <span className="h-4 w-px bg-slate-200 dark:bg-slate-700" />
                    <button
                      type="button"
                      onClick={() => handleSelectionAction("explain")}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium whitespace-nowrap text-teal-700 transition-colors hover:bg-teal-50 dark:text-teal-300 dark:hover:bg-teal-950/60"
                    >
                      <BookOpen className="h-3 w-3 shrink-0" />
                      <span>{w.selectionExplain}</span>
                    </button>
                    <span className="h-4 w-px bg-slate-200 dark:bg-slate-700" />
                    <button
                      type="button"
                      onClick={() => handleSelectionAction("ask")}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium whitespace-nowrap text-slate-700 transition-colors hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <MessageSquarePlus className="h-3 w-3 shrink-0" />
                      <span>{w.selectionAsk}</span>
                    </button>
                  </div>
                )}

                {error ? (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-relaxed text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                    {error}
                  </div>
                ) : translatedText ? (
                  <div
                    ref={translatedTextRef}
                    className="text-[15px] leading-relaxed whitespace-pre-wrap text-slate-900 selection:bg-emerald-200/70 dark:text-slate-100 dark:selection:bg-emerald-700/50"
                  >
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
                      <p className="text-xs text-slate-400/80 dark:text-slate-600">
                        {w.emptySubtitle}
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {translatedText && !isStreaming && hasHistory && (
                <p className="mt-2 text-[11px] text-slate-400/90 dark:text-slate-500">
                  {w.selectionHint}
                </p>
              )}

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

                <div className="flex flex-wrap items-center gap-1.5">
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
                      {ttsSupported && (
                        <button
                          type="button"
                          onClick={() => speak("target", translatedText, targetLang, locale)}
                          title={
                            speakingKey === "target" ? w.stopSpeakingTitle : w.speakTranslationTitle
                          }
                          aria-label={
                            speakingKey === "target" ? w.stopSpeakingTitle : w.speakTranslationTitle
                          }
                          className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                            speakingKey === "target"
                              ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                              : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                          }`}
                        >
                          {speakingKey === "target" ? (
                            <>
                              <VolumeX className="h-3.5 w-3.5" />
                              <span className="hidden sm:inline">{w.speaking}</span>
                            </>
                          ) : (
                            <>
                              <Volume2 className="h-3.5 w-3.5" />
                              <span className="hidden sm:inline">{w.speak}</span>
                            </>
                          )}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={onToggleBackTranslate}
                        title={w.backTranslateTitle}
                        className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                          backTranslateOpen
                            ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                        }`}
                      >
                        <ArrowLeftRight className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">{w.backTranslateButton}</span>
                      </button>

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
                        onClick={onOpenSaveModal}
                        title={w.saveButtonTitle}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50/80 px-2.5 text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-100 dark:border-emerald-800/80 dark:bg-emerald-950/50 dark:text-emerald-300 dark:hover:bg-emerald-900/50"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>{w.saveButton}</span>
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

          {/* Auxiliary Back-Translation Verification Panel */}
          {backTranslateOpen && translatedText && (
            <div className="border-t border-emerald-200/70 bg-emerald-50/35 px-4 py-3.5 dark:border-emerald-900/50 dark:bg-emerald-950/20">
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
                      onChange={(e) => onBackTranslateLangChange(e.target.value)}
                      className="cursor-pointer bg-transparent font-semibold text-emerald-700 focus:outline-none disabled:opacity-50 dark:text-emerald-300"
                    >
                      {targetLanguages.map((lang) => (
                        <option
                          key={lang.code}
                          value={lang.code}
                          className="bg-white dark:bg-slate-800"
                        >
                          {lang.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  {isBackTranslating ? (
                    <button
                      type="button"
                      onClick={onStopBackTranslate}
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-rose-600 px-2.5 text-xs font-medium text-white transition-colors hover:bg-rose-700"
                    >
                      <Square className="h-3 w-3 fill-current" />
                      <span>{w.stop}</span>
                    </button>
                  ) : (
                    <>
                      {ttsSupported && backTranslatedText && (
                        <button
                          type="button"
                          onClick={() =>
                            speak("backTranslation", backTranslatedText, backTranslateLang, locale)
                          }
                          title={
                            speakingKey === "backTranslation"
                              ? w.stopSpeakingTitle
                              : w.speakBackTranslationTitle
                          }
                          aria-label={
                            speakingKey === "backTranslation"
                              ? w.stopSpeakingTitle
                              : w.speakBackTranslationTitle
                          }
                          className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-xs font-medium transition-colors ${
                            speakingKey === "backTranslation"
                              ? "border-emerald-300 bg-emerald-100/80 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                              : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                          }`}
                        >
                          {speakingKey === "backTranslation" ? (
                            <VolumeX className="h-3.5 w-3.5" />
                          ) : (
                            <Volume2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={onRunBackTranslate}
                        title={w.backTranslateRefreshTitle}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>

                      {backTranslatedText && (
                        <button
                          type="button"
                          onClick={handleCopyBackTranslation}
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
                    onClick={onCloseBackTranslate}
                    aria-label={w.backTranslateCloseAria}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/80 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="mt-2.5">
                <ThinkingDisclosure
                  reasoning={backTranslateReasoning}
                  isThinking={
                    isBackTranslating && !backTranslatedText && Boolean(backTranslateReasoning)
                  }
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
                    <span>
                      {backTranslateReasoning ? w.organizingThoughts : w.backTranslateGenerating}
                    </span>
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </>
      )}

      {/* Tone & Custom Style Adjustment Bar */}
      <ToneBar
        tones={tones}
        selectedTone={selectedTone}
        customInstruction={customInstruction}
        onSelectTone={onSelectTone}
        onCustomInstructionChange={onCustomInstructionChange}
        onApplyCustomInstruction={onApplyCustomInstruction}
        disabled={busy}
        hasTranslation={workspaceMode === "text" ? Boolean(translatedText) : Boolean(docOutput)}
      />
    </section>
  );
}
