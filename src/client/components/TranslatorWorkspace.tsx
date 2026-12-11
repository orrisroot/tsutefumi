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
import { useLanguageBarLayout } from "../hooks/useLanguageBarLayout";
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
import { Dropdown } from "./Dropdown";
import { InlineSelectionToolbar } from "./InlineSelectionToolbar";
import { ThinkingDisclosure } from "./ThinkingDisclosure";
import { ToneBar } from "./ToneBar";
import { ModelBadge } from "./ui/ModelBadge";
import { LabeledSwitch } from "./ui/Switch";
import { buttonClass, iconButtonClass } from "./ui/styles";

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
  onRememberSelection?: (excerpt: string) => void;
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
  const modeSwitcherRef = useRef<HTMLDivElement | null>(null);
  const sourcePickerRef = useRef<HTMLDivElement | null>(null);
  const targetCellRef = useRef<HTMLDivElement | null>(null);
  const { locale, messages, formatNumber, localizeLanguageShort } = useI18n();
  const {
    isSupported: ttsSupported,
    speakingKey,
    speak,
    stop: stopSpeaking,
  } = useSpeechSynthesis();
  const w = messages.workspace;
  const modeLabel = workspaceMode === "document" ? w.modeDocument : w.modeText;
  const barLayout = useLanguageBarLayout(
    modeSwitcherRef,
    sourcePickerRef,
    targetCellRef,
    modeLabel,
  );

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
          personalization: w.staleSettingPersonalization,
        },
        w.staleSettingsSeparator,
      )
    : "";

  const barStacked = barLayout === "stacked";

  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200/75 bg-white/80 shadow-sm backdrop-blur-xs dark:border-slate-800/80 dark:bg-slate-900/80">
      {/* Unified Mode & Language Bar */}
      <div className="@container border-b border-slate-200/70 bg-slate-50/35 dark:border-slate-800/80 dark:bg-slate-900/35">
        {/* "mode + source | ⇄ | target": the source and target cells are equally wide, so ⇄
            stays at the centre (over the pane divider once the panes sit side by side); the
            source starts the row and the target ends it at every width. When narrow, the mode
            switcher is labelled if that fits and an icon otherwise; when even the icon does not
            fit, it moves to a row of its own, labelled (see useLanguageBarLayout). */}
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-2 gap-y-2 px-3 py-2 @[660px]:gap-y-0">
          {/* Left: Mode selector + Source language (when stacked, its children are placed in the
              grid directly) */}
          <div
            className={`${barStacked ? "contents" : "col-start-1 row-start-1 flex min-w-0 items-center gap-x-2"} @[660px]:flex @[660px]:min-w-0 @[660px]:flex-wrap @[660px]:items-center @[660px]:gap-x-2 @[660px]:gap-y-1.5`}
          >
            <div
              ref={modeSwitcherRef}
              className={`flex shrink-0 ${barStacked ? "col-span-full row-start-1 justify-self-start" : ""}`}
            >
              <Dropdown
                options={[
                  { value: "text", label: w.modeText, icon: Languages },
                  { value: "document", label: w.modeDocument, icon: FileText },
                ]}
                value={workspaceMode}
                onChange={(next) => onWorkspaceModeChange(next as WorkspaceMode)}
                ariaLabel={w.modeSwitcherAria}
                title={modeLabel}
                disabled={busy}
                labelClassName={barLayout === "compactRow" ? "sr-only @[660px]:not-sr-only" : ""}
                chevronClassName={barLayout === "compactRow" ? "hidden @[660px]:inline" : ""}
              />
            </div>

            <span
              aria-hidden="true"
              className={`${barStacked ? "hidden" : "inline-block"} h-4 w-px shrink-0 bg-slate-200/90 @[660px]:inline-block dark:bg-slate-700`}
            />

            <div
              ref={sourcePickerRef}
              className={`flex max-w-[min(160px,100%)] min-w-0 shrink-0 ${barStacked ? "col-start-1 row-start-2 justify-self-start" : ""} @[1056px]:hidden`}
            >
              <Dropdown
                options={languages.sourceOptions.map((lang) => ({
                  value: lang.code,
                  label: lang.label,
                }))}
                value={languages.sourceLang}
                onChange={languages.onSourceChange}
                ariaLabel={w.sourceLanguageAria}
                className="max-w-full"
              />
            </div>

            <div className="hidden min-w-0 flex-wrap items-center gap-1 @[1056px]:flex">
              {quickSourceLangs.map((lang) => (
                <button
                  key={lang.code}
                  type="button"
                  onClick={() => languages.onSourceChange(lang.code)}
                  className={`rounded-lg px-1.5 py-1 text-xs font-medium transition-colors ${
                    languages.sourceLang === lang.code
                      ? "bg-white text-emerald-700 shadow-2xs ring-1 ring-slate-200 dark:bg-slate-800 dark:text-emerald-300 dark:ring-slate-700"
                      : "text-slate-600 hover:bg-slate-200/50 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                  }`}
                >
                  {lang.label}
                </button>
              ))}
              {extraSourceLangs.length > 0 && (
                <Dropdown
                  options={extraSourceLangs.map((lang) => ({
                    value: lang.code,
                    label: lang.label,
                  }))}
                  value={
                    extraSourceLangs.some((l) => l.code === languages.sourceLang)
                      ? languages.sourceLang
                      : ""
                  }
                  onChange={languages.onSourceChange}
                  ariaLabel={w.moreSourceLanguagesAria}
                  placeholder={w.moreOption}
                  className="max-w-[160px]"
                />
              )}
            </div>
          </div>

          {/* Center: Swap button */}
          <div
            className={`flex justify-center ${barStacked ? "row-start-2" : ""} @[660px]:row-start-1`}
          >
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
          <div
            ref={targetCellRef}
            className={`flex min-w-0 flex-wrap items-center justify-end gap-1 ${barStacked ? "row-start-2" : ""} @[660px]:row-start-1`}
          >
            <Dropdown
              options={languages.targetOptions.map((lang) => ({
                value: lang.code,
                label: lang.label,
              }))}
              value={languages.targetLang}
              onChange={languages.onTargetChange}
              ariaLabel={w.targetLanguageAria}
              align="auto"
              className="max-w-[min(160px,100%)] @[660px]:shrink-0 @[1056px]:hidden"
            />

            <div className="hidden min-w-0 flex-wrap items-center gap-1 @[1056px]:flex">
              {quickTargetLangs.map((lang) => (
                <button
                  key={lang.code}
                  type="button"
                  onClick={() => languages.onTargetChange(lang.code)}
                  className={`rounded-lg px-1.5 py-1 text-xs font-medium transition-colors ${
                    languages.targetLang === lang.code
                      ? "bg-white text-emerald-700 shadow-2xs ring-1 ring-slate-200 dark:bg-slate-800 dark:text-emerald-300 dark:ring-slate-700"
                      : "text-slate-600 hover:bg-slate-200/50 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                  }`}
                >
                  {lang.label}
                </button>
              ))}
              {extraTargetLangs.length > 0 && (
                <Dropdown
                  options={extraTargetLangs.map((lang) => ({
                    value: lang.code,
                    label: lang.label,
                  }))}
                  value={
                    extraTargetLangs.some((l) => l.code === languages.targetLang)
                      ? languages.targetLang
                      : ""
                  }
                  onChange={languages.onTargetChange}
                  ariaLabel={w.moreTargetLanguagesAria}
                  placeholder={w.moreOption}
                  align="auto"
                  className="max-w-[160px]"
                />
              )}
            </div>
            {translation.activeModelLabel && workspaceMode === "document" && (
              <ModelBadge label={translation.activeModelLabel} className="ml-1 @max-6xl:hidden" />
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
                    className={`${iconButtonClass("ghost", "sm")} absolute top-0 right-0`}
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
                      className={buttonClass("secondary", "xs")}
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
                      className={buttonClass(
                        speakingKey === "source" ? "selected" : "secondary",
                        "xs",
                      )}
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
                  <LabeledSwitch
                    checked={translation.autoTranslate}
                    pulsing={translation.isAutoTranslatePending}
                    onCheckedChange={() => translation.onToggleAutoTranslate()}
                    title={w.autoTranslateTitle}
                  >
                    {w.autoTranslate}
                  </LabeledSwitch>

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
                      className={buttonClass("danger", "lg")}
                    >
                      <Square className="h-4 w-4 fill-current" />
                      <span>{w.stop}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={translation.onTranslate}
                      disabled={!translation.sourceText.trim()}
                      title="Ctrl / ⌘ + Enter"
                      className={buttonClass("primary", "lg")}
                    >
                      <Sparkles className="h-4 w-4" />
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
                      className={`${buttonClass("warning", "xs")} shrink-0`}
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
                  onRememberSelection={translation.onRememberSelection}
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
                      <ModelBadge label={translation.activeModelLabel} />
                    )}
                  </div>
                ) : translation.activeModelLabel ? (
                  <div className="mt-1.5 flex justify-end">
                    <ModelBadge label={translation.activeModelLabel} />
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
                          className={buttonClass(
                            speakingKey === "target" ? "selected" : "secondary",
                            "xs",
                          )}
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
                      <ModelBadge label={translation.activeModelLabel} />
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
                      className={iconButtonClass(
                        translation.isFavorite ? "warning" : "outline",
                        "sm",
                      )}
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
                        className={buttonClass(
                          backTranslation.open ? "selected" : "secondary",
                          "sm",
                        )}
                      >
                        <ArrowLeftRight className="h-3.5 w-3.5" />
                        <span className="hidden @[460px]:inline">{w.backTranslateButton}</span>
                      </button>

                      <button
                        type="button"
                        onClick={translation.onFocusQA}
                        title={w.qaButtonTitle}
                        className={buttonClass("secondary", "sm")}
                      >
                        <MessageSquareText className="h-3.5 w-3.5" />
                        <span>{w.qaButton}</span>
                      </button>

                      <button
                        type="button"
                        onClick={translation.onOpenSaveModal}
                        title={w.saveButtonTitle}
                        className={buttonClass("secondary", "sm")}
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>{w.saveButton}</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleCopy}
                        title={w.copyTranslationTitle}
                        className={buttonClass("secondary", "sm")}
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
