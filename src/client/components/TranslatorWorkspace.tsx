import {
  ArrowLeftRight,
  Check,
  ClipboardPaste,
  Copy,
  Download,
  FileText,
  Info,
  Languages,
  Loader2,
  MessageSquareText,
  RotateCcw,
  Sparkles,
  Square,
  Star,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MAX_SOURCE_TEXT_CHARS } from "../../shared/constants.ts";
import { useSpeechSynthesis } from "../hooks/useSpeechSynthesis";
import { interpolate, useI18n } from "../i18n";
import type { LanguageOption, TonePreset } from "../types";
import type {
  DocumentTranslationOutput,
  DocumentTranslationProgress,
  ParsedDocument,
} from "../utils/documents";
import { formatStaleSettingItems, type StaleSettingKey } from "../utils/translationSettings";
import { BackTranslationPanel } from "./BackTranslationPanel";
import { DocumentWorkspace } from "./DocumentWorkspace";
import { InlineSelectionToolbar } from "./InlineSelectionToolbar";
import { ThinkingDisclosure } from "./ThinkingDisclosure";
import { ToneBar } from "./ToneBar";

export type WorkspaceMode = "text" | "document";

export interface WorkspaceLanguageProps {
  sourceOptions: LanguageOption[];
  targetOptions: LanguageOption[];
  sourceLang: string;
  targetLang: string;
  onSourceChange: (lang: string) => void;
  onTargetChange: (lang: string) => void;
  onSwap: () => void;
}

export interface WorkspaceTranslationProps {
  sourceText: string;
  translatedText: string;
  reasoningText: string;
  isStreaming: boolean;
  autoTranslate: boolean;
  isAutoTranslatePending: boolean;
  isFavorite: boolean;
  hasHistory: boolean;
  canFavorite?: boolean;
  activeModelLabel: string;
  staleSettings: StaleSettingKey[];
  error: string | null;
  onSourceTextChange: (text: string) => void;
  onClearSource: () => void;
  onTranslate: () => void;
  onStopTranslate: () => void;
  onToggleAutoTranslate: () => void;
  onSourceCompositionChange: (composing: boolean) => void;
  onToggleFavorite: () => void;
  onFocusQA: () => void;
  onOpenSaveModal: () => void;
  onAskSelection: (question: string) => void;
  onPrefillSelectionQA: (prefix: string) => void;
}

export interface WorkspaceStyleProps {
  tones: TonePreset[];
  selectedTone: string;
  customInstruction: string;
  onSelectTone: (toneId: string) => void;
  onCustomInstructionChange: (val: string) => void;
  onSubmitCustomInstruction: () => void;
}

export interface WorkspaceBackTranslationProps {
  open: boolean;
  lang: string;
  text: string;
  reasoning: string;
  isStreaming: boolean;
  error: string | null;
  onToggle: () => void;
  onChangeLang: (lang: string) => void;
  onRun: () => void;
  onStop: () => void;
  onClose: () => void;
}

export interface WorkspaceDocumentProps {
  parsedDoc: ParsedDocument | null;
  isParsing: boolean;
  parseError: string | null;
  isTranslating: boolean;
  progress: DocumentTranslationProgress | null;
  output: DocumentTranslationOutput | null;
  resumableChunks?: number;
  staleSettings: StaleSettingKey[];
  error: string | null;
  onSelectFile: (file: File) => void;
  onClear: () => void;
  onTranslate: () => void;
  onResume?: () => void;
  onDiscardCheckpoint?: () => void;
  onStop: () => void;
  onSendToTextWorkspace: () => void;
}

export interface TranslatorWorkspaceProps {
  workspaceMode: WorkspaceMode;
  onWorkspaceModeChange: (mode: WorkspaceMode) => void;
  languages: WorkspaceLanguageProps;
  translation: WorkspaceTranslationProps;
  style: WorkspaceStyleProps;
  backTranslation: WorkspaceBackTranslationProps;
  document: WorkspaceDocumentProps;
}

const QUICK_SOURCE_CODES = ["auto", "ja", "en"];
const QUICK_TARGET_CODES = ["ja", "en"];
const MAX_SOURCE_CHARS = MAX_SOURCE_TEXT_CHARS;

export function TranslatorWorkspace({
  workspaceMode,
  onWorkspaceModeChange,
  languages,
  translation,
  style,
  backTranslation,
  document: doc,
}: TranslatorWorkspaceProps) {
  const [copied, setCopied] = useState(false);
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

  const quickSourceLangs = languages.sourceOptions.filter((l) =>
    QUICK_SOURCE_CODES.includes(l.code),
  );
  const extraSourceLangs = languages.sourceOptions.filter(
    (l) => !QUICK_SOURCE_CODES.includes(l.code),
  );

  const quickTargetLangs = languages.targetOptions.filter((l) =>
    QUICK_TARGET_CODES.includes(l.code),
  );
  const extraTargetLangs = languages.targetOptions.filter(
    (l) => !QUICK_TARGET_CODES.includes(l.code),
  );

  // Stop speech automatically when the spoken content changes or streaming restarts
  useEffect(() => {
    if (speakingKey === "source" && !translation.sourceText.trim()) {
      stopSpeaking();
    }
  }, [translation.sourceText, speakingKey, stopSpeaking]);

  useEffect(() => {
    if (
      speakingKey === "target" &&
      (translation.isStreaming || !translation.translatedText.trim())
    ) {
      stopSpeaking();
    }
  }, [translation.translatedText, translation.isStreaming, speakingKey, stopSpeaking]);

  useEffect(() => {
    if (
      speakingKey === "backTranslation" &&
      (!backTranslation.open || backTranslation.isStreaming || !backTranslation.text.trim())
    ) {
      stopSpeaking();
    }
  }, [
    backTranslation.open,
    backTranslation.text,
    backTranslation.isStreaming,
    speakingKey,
    stopSpeaking,
  ]);

  const handleCopy = async () => {
    if (!translation.translatedText) return;
    try {
      await navigator.clipboard.writeText(translation.translatedText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const targetLangShort = localizeLanguageShort(
    languages.targetLang,
    languages.targetOptions.find((l) => l.code === languages.targetLang)?.label,
  );

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        translation.onSourceTextChange(text.slice(0, MAX_SOURCE_CHARS));
      }
    } catch {
      // Clipboard API may be denied in non-HTTPS contexts
    }
  };

  const busy = translation.isStreaming || doc.isTranslating;
  const hasStaleTextSettings =
    Boolean(translation.translatedText) &&
    !translation.isStreaming &&
    translation.staleSettings.length > 0;
  const staleTextSettingItems = hasStaleTextSettings
    ? formatStaleSettingItems(
        translation.staleSettings,
        {
          model: w.staleSettingModel,
          sourceLang: w.staleSettingSourceLang,
          targetLang: w.staleSettingTargetLang,
          tone: w.staleSettingTone,
          customInstruction: w.staleSettingCustomInstruction,
        },
        w.staleSettingsSeparator,
      )
    : "";

  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200/75 bg-white/80 shadow-sm backdrop-blur-xs dark:border-slate-800/80 dark:bg-slate-900/80">
      {/* Unified Mode & Language Bar */}
      <div className="@container border-b border-slate-200/70 bg-slate-50/35 dark:border-slate-800/80 dark:bg-slate-900/35">
        <div className="flex flex-col gap-2 px-3 py-2 @3xl:flex-row @3xl:items-center @3xl:justify-between @6xl:grid @6xl:grid-cols-[1fr_auto_1fr]">
          {/* Left: Mode switcher + Source language */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <div
              role="tablist"
              aria-label={w.modeSwitcherAria}
              className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-slate-200/85 bg-slate-200/65 p-0.5 dark:border-slate-700/80 dark:bg-slate-800/90"
            >
              <button
                type="button"
                role="tab"
                disabled={busy}
                aria-selected={workspaceMode === "text"}
                onClick={() => onWorkspaceModeChange("text")}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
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
                role="tab"
                disabled={busy}
                aria-selected={workspaceMode === "document"}
                onClick={() => onWorkspaceModeChange("document")}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                  workspaceMode === "document"
                    ? "bg-white text-emerald-700 shadow-2xs dark:bg-slate-900 dark:text-emerald-300"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                }`}
              >
                <FileText className="h-3.5 w-3.5" />
                <span>{w.modeDocument}</span>
              </button>
            </div>

            <span
              aria-hidden="true"
              className="hidden h-4 w-px shrink-0 bg-slate-200/90 @lg:inline-block dark:bg-slate-700"
            />

            <div className="flex flex-wrap items-center gap-1">
              {quickSourceLangs.map((lang) => (
                <button
                  key={lang.code}
                  type="button"
                  onClick={() => languages.onSourceChange(lang.code)}
                  className={`rounded-lg px-2 py-1 text-xs font-medium transition-colors ${
                    languages.sourceLang === lang.code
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
                  value={
                    extraSourceLangs.some((l) => l.code === languages.sourceLang)
                      ? languages.sourceLang
                      : ""
                  }
                  onChange={(e) => {
                    if (e.target.value) languages.onSourceChange(e.target.value);
                  }}
                  className={`max-w-[140px] rounded-lg px-2 py-1 text-xs font-medium focus:outline-none ${
                    extraSourceLangs.some((l) => l.code === languages.sourceLang)
                      ? "bg-white text-emerald-700 shadow-2xs ring-1 ring-slate-200 dark:bg-slate-800 dark:text-emerald-300 dark:ring-slate-700"
                      : "bg-transparent text-slate-500 hover:bg-slate-200/50 dark:text-slate-400 dark:hover:bg-slate-800"
                  }`}
                >
                  <option value="" className="bg-white dark:bg-slate-800">
                    {w.moreOption}
                  </option>
                  {extraSourceLangs.map((lang) => (
                    <option
                      key={lang.code}
                      value={lang.code}
                      className="bg-white dark:bg-slate-800"
                    >
                      {lang.label}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {/* Center: Swap button */}
          <div className="flex justify-center">
            <button
              type="button"
              onClick={languages.onSwap}
              disabled={busy}
              title={w.swapLanguagesTitle}
              className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 transition-all hover:border-emerald-300 hover:text-emerald-600 disabled:opacity-45 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-emerald-500 dark:hover:text-emerald-300"
            >
              <ArrowLeftRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Right: Target language (+ active model badge in document mode on wide screens) */}
          <div className="flex flex-wrap items-center gap-1 @3xl:justify-end">
            {quickTargetLangs.map((lang) => (
              <button
                key={lang.code}
                type="button"
                onClick={() => languages.onTargetChange(lang.code)}
                className={`rounded-lg px-2 py-1 text-xs font-medium transition-colors ${
                  languages.targetLang === lang.code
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
                value={
                  extraTargetLangs.some((l) => l.code === languages.targetLang)
                    ? languages.targetLang
                    : ""
                }
                onChange={(e) => {
                  if (e.target.value) languages.onTargetChange(e.target.value);
                }}
                className={`max-w-[140px] rounded-lg px-2 py-1 text-xs font-medium focus:outline-none ${
                  extraTargetLangs.some((l) => l.code === languages.targetLang)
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
            {translation.activeModelLabel && workspaceMode === "document" && (
              <span className="ml-1 hidden max-w-[180px] truncate rounded bg-slate-200/60 px-1.5 py-0.5 text-[10px] text-slate-600 @6xl:inline-block dark:bg-slate-800 dark:text-slate-400">
                {translation.activeModelLabel}
              </span>
            )}
          </div>
        </div>
      </div>

      {workspaceMode === "document" ? (
        <DocumentWorkspace
          doc={doc.parsedDoc}
          isParsing={doc.isParsing}
          parseError={doc.parseError}
          isTranslating={doc.isTranslating}
          progress={doc.progress}
          output={doc.output}
          resumableChunks={doc.resumableChunks}
          staleSettings={doc.staleSettings}
          translateError={doc.error}
          onSelectFile={doc.onSelectFile}
          onClearDocument={doc.onClear}
          onTranslateDocument={doc.onTranslate}
          onResumeDocument={doc.onResume}
          onDiscardCheckpoint={doc.onDiscardCheckpoint}
          onStopDocumentTranslate={doc.onStop}
          onSendToTextWorkspace={doc.onSendToTextWorkspace}
        />
      ) : (
        <>
          {/* Main 2-Pane Translation Area */}
          <div className="grid grid-cols-1 divide-y divide-slate-200/80 md:grid-cols-2 md:divide-x md:divide-y-0 dark:divide-slate-800">
            {/* Left: Source Pane */}
            <div className="@container flex min-h-[220px] flex-col p-3.5 md:min-h-[clamp(240px,46dvh,340px)]">
              <div className="relative flex-1">
                <textarea
                  value={translation.sourceText}
                  onChange={(e) =>
                    translation.onSourceTextChange(e.target.value.slice(0, MAX_SOURCE_CHARS))
                  }
                  onCompositionStart={() => translation.onSourceCompositionChange(true)}
                  onCompositionEnd={() => translation.onSourceCompositionChange(false)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      if (!translation.isStreaming && translation.sourceText.trim()) {
                        translation.onTranslate();
                      }
                    }
                  }}
                  placeholder={w.sourcePlaceholder}
                  className="h-full min-h-[140px] w-full resize-none bg-transparent pr-7 text-[15px] leading-relaxed text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
                />
                {translation.sourceText && (
                  <button
                    type="button"
                    onClick={translation.onClearSource}
                    title={w.clearSourceTitle}
                    className="absolute top-0 right-0 rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              {/* Left Pane Bottom Bar */}
              <div className="mt-2.5 flex min-h-8 flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 dark:border-slate-800/80">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] text-slate-400 tabular-nums dark:text-slate-500">
                    {interpolate(w.charCountRatio, {
                      current: formatNumber(translation.sourceText.length),
                      max: formatNumber(MAX_SOURCE_CHARS),
                    })}
                  </span>
                  {!translation.sourceText ? (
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
                      onClick={() =>
                        speak("source", translation.sourceText, languages.sourceLang, locale)
                      }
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
                    aria-checked={translation.autoTranslate}
                    onClick={translation.onToggleAutoTranslate}
                    title={w.autoTranslateTitle}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors ${
                      translation.autoTranslate
                        ? "border-emerald-300 bg-emerald-50/90 text-emerald-700 dark:border-emerald-700/80 dark:bg-emerald-950/60 dark:text-emerald-300"
                        : "border-slate-200 bg-white/80 text-slate-500 hover:bg-slate-50 hover:text-slate-800 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`relative inline-flex h-3.5 w-6 shrink-0 items-center rounded-full transition-colors ${
                        translation.autoTranslate
                          ? "bg-emerald-500 dark:bg-emerald-500"
                          : "bg-slate-300 dark:bg-slate-600"
                      }`}
                    >
                      <span
                        className={`inline-block h-2.5 w-2.5 rounded-full bg-white shadow-2xs transition-transform ${
                          translation.autoTranslate ? "translate-x-3" : "translate-x-0.5"
                        } ${translation.isAutoTranslatePending ? "animate-pulse" : ""}`}
                      />
                    </span>
                    <span>{w.autoTranslate}</span>
                  </button>

                  {translation.isAutoTranslatePending ? (
                    <span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                      {w.autoTranslatePending}
                    </span>
                  ) : (
                    <span className="hidden text-[11px] text-slate-400 @[460px]:inline">
                      Ctrl / ⌘ + Enter
                    </span>
                  )}
                  {translation.isStreaming ? (
                    <button
                      type="button"
                      onClick={translation.onStopTranslate}
                      className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-rose-600 px-4 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-rose-700"
                    >
                      <Square className="h-3.5 w-3.5 fill-current" />
                      <span>{w.stop}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={translation.onTranslate}
                      disabled={!translation.sourceText.trim()}
                      title="Ctrl / ⌘ + Enter"
                      className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-emerald-600 px-4.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-emerald-500 dark:hover:bg-emerald-600"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>{w.translate}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Right: Target Translation Pane */}
            <div className="@container flex min-h-[220px] flex-col bg-slate-50/30 p-3.5 md:min-h-[clamp(240px,46dvh,340px)] dark:bg-slate-950/25">
              <div ref={translatedAreaRef} className="relative flex-1">
                {hasStaleTextSettings && (
                  <div
                    role="status"
                    className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200/90 bg-amber-50/80 px-2.5 py-1.5 text-xs text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/35 dark:text-amber-200"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Info className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      <span>
                        {interpolate(w.staleSettingsNotice, {
                          items: staleTextSettingItems,
                        })}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={translation.onTranslate}
                      disabled={!translation.sourceText.trim()}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-amber-300/90 bg-white/90 px-2 py-0.5 text-[11px] font-semibold text-amber-800 transition-colors hover:bg-amber-100/80 disabled:opacity-45 dark:border-amber-700/80 dark:bg-amber-950/70 dark:text-amber-200 dark:hover:bg-amber-900/70"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>{w.retranslateWithChanges}</span>
                    </button>
                  </div>
                )}

                {/* Thinking model reasoning disclosure (cleanly separated from translation body) */}
                <ThinkingDisclosure
                  reasoning={translation.reasoningText}
                  isThinking={
                    translation.isStreaming &&
                    !translation.translatedText &&
                    Boolean(translation.reasoningText)
                  }
                />

                {/* Floating inline selection action menu */}
                <InlineSelectionToolbar
                  areaRef={translatedAreaRef}
                  textRef={translatedTextRef}
                  enabled={
                    !translation.isStreaming &&
                    translation.hasHistory &&
                    Boolean(translation.translatedText)
                  }
                  onAskSelection={translation.onAskSelection}
                  onPrefillSelectionQA={translation.onPrefillSelectionQA}
                />

                {translation.error ? (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-relaxed text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                    {translation.error}
                  </div>
                ) : translation.translatedText ? (
                  <div
                    ref={translatedTextRef}
                    className="text-[15px] leading-relaxed whitespace-pre-wrap text-slate-900 selection:bg-emerald-200/70 dark:text-slate-100 dark:selection:bg-emerald-700/50"
                  >
                    {translation.translatedText}
                    {translation.isStreaming && (
                      <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-xs bg-emerald-500 align-middle" />
                    )}
                  </div>
                ) : translation.isStreaming ? (
                  <div className="flex items-center gap-2 py-4 text-xs text-slate-400">
                    <Loader2 className="h-4 w-4 animate-spin text-emerald-500" />
                    <span>
                      {translation.reasoningText ? w.organizingThoughts : w.generatingTranslation}
                    </span>
                  </div>
                ) : (
                  <div className="flex h-full min-h-[140px] items-center justify-center text-center">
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

              {translation.translatedText &&
                (!translation.isStreaming && translation.hasHistory ? (
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-slate-400/90 dark:text-slate-500">
                    <span className="min-w-0 truncate">{w.selectionHint}</span>
                    {translation.activeModelLabel && (
                      <span className="max-w-[180px] shrink-0 truncate rounded bg-slate-200/60 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                        {translation.activeModelLabel}
                      </span>
                    )}
                  </div>
                ) : translation.activeModelLabel ? (
                  <div className="mt-1.5 flex justify-end">
                    <span className="max-w-[180px] truncate rounded bg-slate-200/60 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                      {translation.activeModelLabel}
                    </span>
                  </div>
                ) : null)}

              {/* Right Pane Bottom Action Bar */}
              <div className="mt-2.5 flex min-h-8 flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-2.5 dark:border-slate-800/80">
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400 dark:text-slate-500">
                  {translation.translatedText ? (
                    <>
                      <span className="tabular-nums">
                        {interpolate(w.charCount, {
                          count: formatNumber(translation.translatedText.length),
                        })}
                      </span>
                      {!translation.isStreaming && ttsSupported && (
                        <button
                          type="button"
                          onClick={() =>
                            speak(
                              "target",
                              translation.translatedText,
                              languages.targetLang,
                              locale,
                            )
                          }
                          title={
                            speakingKey === "target" ? w.stopSpeakingTitle : w.speakTranslationTitle
                          }
                          aria-label={
                            speakingKey === "target" ? w.stopSpeakingTitle : w.speakTranslationTitle
                          }
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                            speakingKey === "target"
                              ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                              : "border-slate-200 text-slate-500 hover:bg-slate-50 hover:text-slate-800 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                          }`}
                        >
                          {speakingKey === "target" ? (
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
                    </>
                  ) : (
                    translation.activeModelLabel && (
                      <span className="max-w-[180px] truncate rounded bg-slate-200/60 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                        {translation.activeModelLabel}
                      </span>
                    )
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  {(translation.canFavorite ?? translation.hasHistory) && (
                    <button
                      type="button"
                      onClick={translation.onToggleFavorite}
                      title={translation.isFavorite ? w.removeFavoriteTitle : w.addFavoriteTitle}
                      aria-label={
                        translation.isFavorite ? w.removeFavoriteTitle : w.addFavoriteTitle
                      }
                      className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition-colors ${
                        translation.isFavorite
                          ? "border-amber-200 bg-amber-50 text-amber-500 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-400"
                          : "border-slate-200 bg-white text-slate-500 hover:text-amber-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400"
                      }`}
                    >
                      <Star
                        className="h-3.5 w-3.5"
                        fill={translation.isFavorite ? "currentColor" : "none"}
                      />
                    </button>
                  )}

                  {translation.translatedText && !translation.isStreaming && (
                    <>
                      <button
                        type="button"
                        onClick={backTranslation.onToggle}
                        title={w.backTranslateTitle}
                        aria-label={w.backTranslateTitle}
                        className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-xs font-medium transition-colors ${
                          backTranslation.open
                            ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                        }`}
                      >
                        <ArrowLeftRight className="h-3.5 w-3.5" />
                        <span className="hidden @[460px]:inline">{w.backTranslateButton}</span>
                      </button>

                      <button
                        type="button"
                        onClick={translation.onFocusQA}
                        title={w.qaButtonTitle}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        <MessageSquareText className="h-3.5 w-3.5" />
                        <span>{w.qaButton}</span>
                      </button>

                      <button
                        type="button"
                        onClick={translation.onOpenSaveModal}
                        title={w.saveButtonTitle}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>{w.saveButton}</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleCopy}
                        title={w.copyTranslationTitle}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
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
          {backTranslation.open && translation.translatedText && (
            <BackTranslationPanel
              targetLangShort={targetLangShort}
              targetLanguages={languages.targetOptions}
              backTranslateLang={backTranslation.lang}
              backTranslatedText={backTranslation.text}
              backTranslateReasoning={backTranslation.reasoning}
              isBackTranslating={backTranslation.isStreaming}
              backTranslateError={backTranslation.error}
              ttsSupported={ttsSupported}
              isSpeaking={speakingKey === "backTranslation"}
              onSpeak={() =>
                speak("backTranslation", backTranslation.text, backTranslation.lang, locale)
              }
              onChangeLang={backTranslation.onChangeLang}
              onRun={backTranslation.onRun}
              onStop={backTranslation.onStop}
              onClose={backTranslation.onClose}
            />
          )}
        </>
      )}

      {/* Tone & Custom Style Adjustment Bar */}
      <ToneBar
        tones={style.tones}
        selectedTone={style.selectedTone}
        customInstruction={style.customInstruction}
        onSelectTone={style.onSelectTone}
        onCustomInstructionChange={style.onCustomInstructionChange}
        onSubmitCustomInstruction={style.onSubmitCustomInstruction}
        disabled={busy}
      />
    </section>
  );
}
