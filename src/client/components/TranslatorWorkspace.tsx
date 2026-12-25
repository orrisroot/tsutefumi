import {
  ArrowLeftRight,
  Check,
  ClipboardPaste,
  Copy,
  Download,
  ImagePlus,
  Info,
  Loader2,
  MessageSquareText,
  Mic,
  RotateCcw,
  Sparkles,
  Square,
  Star,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MAX_SOURCE_TEXT_CHARS } from "../../shared/constants.ts";
import { useSpeechSynthesis } from "../hooks/useSpeechSynthesis";
import { useStopStaleSpeech } from "../hooks/useStopStaleSpeech";
import { interpolate, useI18n } from "../i18n";
import type { LanguageOption, SpeechServices, TonePreset } from "../types";
import type {
  DocumentTranslationOutput,
  DocumentTranslationProgress,
  ParsedDocument,
} from "../utils/documents";
import { isSupportedImageFile, resolveImagePasteAction } from "../utils/image";
import { formatStaleSettingItems, type StaleSettingKey } from "../utils/translationSettings";
import { BackTranslationPanel } from "./BackTranslationPanel";
import { DocumentWorkspace } from "./DocumentWorkspace";
import { InlineSelectionToolbar } from "./InlineSelectionToolbar";
import { SpeakButton, speakButtonState } from "./SpeakButton";
import { ThinkingDisclosure } from "./ThinkingDisclosure";
import { ToneBar } from "./ToneBar";
import { ModelBadge } from "./ui/ModelBadge";
import { LabeledSwitch } from "./ui/Switch";
import { buttonClass, iconButtonClass } from "./ui/styles";
import { WorkspaceLanguageBar } from "./WorkspaceLanguageBar";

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
  supportsVision: boolean;
  isTranscribingImage: boolean;
  imagePreviewUrl: string | null;
  /** The services for voice input and reading aloud; null when not configured. */
  speechToText: SpeechServices["stt"];
  textToSpeech: SpeechServices["tts"];
  /** The voice chosen among those of `textToSpeech`. */
  voiceId: string;
  onVoiceChange: (voiceId: string) => void;
  audioRecordingSupported: boolean;
  isStartingAudio: boolean;
  isRecordingAudio: boolean;
  isTranscribingAudio: boolean;
  onToggleAudioRecording: () => void;
  onTranscribeImage: (file: File) => void;
  onImageUnsupported: () => void;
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
  /** Starting over waits for the user to confirm discarding the saved progress. */
  restartPending?: boolean;
  onConfirmRestart?: () => void;
  onCancelRestart?: () => void;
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
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const translatedTextRef = useRef<HTMLDivElement | null>(null);
  const { locale, messages, formatNumber, localizeLanguageShort } = useI18n();
  const { speechToText, textToSpeech } = translation;
  const {
    isSupported: ttsSupported,
    speakingKey,
    voiceUnavailableKey,
    speechErrorKey,
    localVoiceStatus,
    speak,
    stop: stopSpeaking,
  } = useSpeechSynthesis({
    backend: textToSpeech && { voice: translation.voiceId, streaming: textToSpeech.streaming },
  });
  const w = messages.workspace;
  const speakStateFor = (key: string, text: string, langCode: string) => {
    const state = speakButtonState(key, speakingKey, voiceUnavailableKey, speechErrorKey);
    if (state === "idle" && !textToSpeech) {
      if (localVoiceStatus(langCode, text, locale) === "unavailable") {
        return "noVoice" as const;
      }
    }
    return state;
  };
  const shownTextFor = (key: string | null): string => {
    if (workspaceMode !== "text") return "";
    if (key === "source") return translation.sourceText;
    if (key === "target") return translation.isStreaming ? "" : translation.translatedText;
    return backTranslation.open && !backTranslation.isStreaming ? backTranslation.text : "";
  };
  const markSpokenText = useStopStaleSpeech({
    speakingKey,
    shownText: shownTextFor(speakingKey),
    stop: stopSpeaking,
  });
  const readAloud = (key: string, text: string, langCode: string) => {
    markSpokenText(text);
    speak(key, text, langCode, locale);
  };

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

  const handleImageFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      translation.onTranscribeImage(file);
    }
  };

  const isVoiceInputActive =
    translation.isStartingAudio || translation.isRecordingAudio || translation.isTranscribingAudio;
  // The microphone would pick up the speech and transcribe it into the source text
  useEffect(() => {
    if (isVoiceInputActive) stopSpeaking();
  }, [isVoiceInputActive, stopSpeaking]);

  const handleSourcePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const file = Array.from(e.clipboardData.files).find(isSupportedImageFile);
    if (!file) return;
    const action = resolveImagePasteAction({
      supportsVision: translation.supportsVision,
      isTranscribingImage: translation.isTranscribingImage,
      isStreaming: translation.isStreaming || isVoiceInputActive,
    });
    // Only consume the paste when the image is handled or explained; otherwise the
    // browser keeps its normal behavior.
    if (action === "ignore") return;
    e.preventDefault();
    if (action === "transcribe") {
      translation.onTranscribeImage(file);
    } else {
      translation.onImageUnsupported();
    }
  };

  const busy =
    translation.isStreaming ||
    translation.isTranscribingImage ||
    isVoiceInputActive ||
    doc.isTranslating;
  // Speech goes to its own service whichever provider is selected; say so before it is sent.
  const withDestination = (title: string, service: { name: string } | null) =>
    service ? `${title} ${interpolate(w.speechServiceNotice, { service: service.name })}` : title;
  const voiceMenu = textToSpeech
    ? {
        voices: textToSpeech.voices,
        value: translation.voiceId,
        onChange: translation.onVoiceChange,
      }
    : undefined;
  const audioButtonTitle = translation.isStartingAudio
    ? w.audioCancelStartTitle
    : translation.isRecordingAudio
      ? w.audioStopRecordingTitle
      : !translation.audioRecordingSupported
        ? w.audioRecordingUnsupported
        : withDestination(w.audioButtonTitle, speechToText);
  const audioButtonDisabled =
    translation.isTranscribingAudio ||
    (!translation.isRecordingAudio &&
      (!translation.audioRecordingSupported ||
        translation.isStreaming ||
        translation.isTranscribingImage));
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

  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200/75 bg-white/80 shadow-sm backdrop-blur-xs dark:border-slate-800/80 dark:bg-slate-900/80">
      <WorkspaceLanguageBar
        workspaceMode={workspaceMode}
        onWorkspaceModeChange={onWorkspaceModeChange}
        languages={languages}
        busy={busy}
        activeModelLabel={translation.activeModelLabel}
      />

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
          restartPending={doc.restartPending}
          onConfirmRestart={doc.onConfirmRestart}
          onCancelRestart={doc.onCancelRestart}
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
              {translation.imagePreviewUrl && (
                <div className="mb-2 flex items-center gap-2">
                  <img
                    src={translation.imagePreviewUrl}
                    alt=""
                    aria-hidden="true"
                    className="h-12 w-auto max-w-[160px] rounded-md border border-slate-200 object-contain dark:border-slate-700"
                  />
                  {translation.isTranscribingImage && (
                    <span className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      {w.imageTranscribing}
                    </span>
                  )}
                </div>
              )}
              <input
                ref={imageInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                onChange={handleImageFileChange}
                className="hidden"
              />
              <div className="relative flex-1">
                <textarea
                  value={translation.sourceText}
                  onPaste={handleSourcePaste}
                  readOnly={translation.isTranscribingImage || isVoiceInputActive}
                  onChange={(e) => {
                    const text = e.target.value.slice(0, MAX_SOURCE_CHARS);
                    if (speakingKey === "source") markSpokenText(text);
                    translation.onSourceTextChange(text);
                  }}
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
                  <button
                    type="button"
                    onClick={() => imageInputRef.current?.click()}
                    disabled={
                      !translation.supportsVision ||
                      translation.isTranscribingImage ||
                      translation.isStreaming ||
                      isVoiceInputActive
                    }
                    title={
                      translation.supportsVision
                        ? w.imageButtonTitle
                        : w.imageButtonUnsupportedTitle
                    }
                    aria-busy={translation.isTranscribingImage}
                    className={buttonClass("secondary", "xs")}
                  >
                    {translation.isTranscribingImage ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{w.imageButton}</span>
                  </button>
                  {speechToText && (
                    <button
                      type="button"
                      onClick={translation.onToggleAudioRecording}
                      disabled={audioButtonDisabled}
                      title={audioButtonTitle}
                      aria-busy={translation.isStartingAudio || translation.isTranscribingAudio}
                      aria-pressed={translation.isRecordingAudio}
                      className={buttonClass(
                        translation.isRecordingAudio ? "danger" : "secondary",
                        "xs",
                      )}
                    >
                      {translation.isStartingAudio || translation.isTranscribingAudio ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : translation.isRecordingAudio ? (
                        <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                      ) : (
                        <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>
                        {translation.isStartingAudio
                          ? w.audioStarting
                          : translation.isRecordingAudio
                            ? w.audioRecording
                            : translation.isTranscribingAudio
                              ? w.audioTranscribing
                              : w.audioButton}
                      </span>
                    </button>
                  )}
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
                    <SpeakButton
                      state={speakStateFor("source", translation.sourceText, languages.sourceLang)}
                      idleTitle={withDestination(w.speakSourceTitle, textToSpeech)}
                      onClick={() =>
                        readAloud("source", translation.sourceText, languages.sourceLang)
                      }
                      voiceMenu={voiceMenu}
                    />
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
                        <SpeakButton
                          state={speakStateFor(
                            "target",
                            translation.translatedText,
                            languages.targetLang,
                          )}
                          idleTitle={withDestination(w.speakTranslationTitle, textToSpeech)}
                          onClick={() =>
                            readAloud("target", translation.translatedText, languages.targetLang)
                          }
                          voiceMenu={voiceMenu}
                        />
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
              speakTitle={withDestination(w.speakBackTranslationTitle, textToSpeech)}
              voiceMenu={voiceMenu}
              speakState={speakStateFor(
                "backTranslation",
                backTranslation.text,
                backTranslation.lang,
              )}
              onSpeak={() =>
                readAloud("backTranslation", backTranslation.text, backTranslation.lang)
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
