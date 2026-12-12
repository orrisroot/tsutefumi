import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_SOURCE_TEXT_CHARS } from "../../shared/constants.ts";
import { api } from "../api/client";
import { releaseAbortController, replaceAbortController, runLlmStream } from "../api/llmStream";
import { useI18n } from "../i18n";
import type { WorkspaceAction, WorkspaceState } from "../state/workspaceState";
import { historyWriterFor } from "../storage/historyWriter";
import type {
  ImageTranscribeStreamResult,
  LLMProvider,
  PromptGlossaryEntry,
  PromptPreferenceRule,
  TranslateStreamResult,
} from "../types";
import {
  AUTO_TRANSLATE_DEBOUNCE_MS,
  buildAutoTranslateSignature,
  loadAutoTranslatePreference,
  saveAutoTranslatePreference,
  shouldScheduleAutoTranslate,
} from "../utils/autoTranslate";
import { ImageProcessingError, resizeImageToDataUrl } from "../utils/image";
import { buildPersonalizationSignature } from "../utils/personalizationPrompt";
import { normalizeTonePreset } from "../utils/translationSettings";
import { usePrivateModeTracker } from "./usePrivateModeTracker";

export interface UseTextTranslationParams {
  workspace: WorkspaceState;
  dispatch: React.Dispatch<WorkspaceAction>;
  activeProvider: LLMProvider | null;
  selectedModel: string;
  resolvePreferences?: (params: {
    sourceLang: string;
    targetLang: string;
    sourceText: string;
    tone: string;
  }) => PromptPreferenceRule[];
  resolveGlossary?: (params: {
    sourceLang: string;
    targetLang: string;
    sourceText: string;
    tone: string;
  }) => PromptGlossaryEntry[];
  privateMode?: boolean;
  onResetBackTranslation: () => void;
  onResetQaState: () => void;
  onRefreshHistories: () => void;
}

export interface ExecuteTranslationOptions {
  tone?: string;
  customInstruction?: string;
  usePreviousTranslation?: boolean;
  saveAsNew?: boolean;
}

export function useTextTranslation({
  workspace,
  dispatch,
  activeProvider,
  selectedModel,
  resolvePreferences,
  resolveGlossary,
  privateMode = false,
  onResetBackTranslation,
  onResetQaState,
  onRefreshHistories,
}: UseTextTranslationParams) {
  const { messages } = useI18n();
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const {
    mode: workspaceMode,
    sourceLang,
    targetLang,
    sourceText,
    translatedText,
    tone: selectedTone,
    customInstruction,
    currentHistory,
  } = workspace;

  const [isTranslating, setIsTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [autoTranslate, setAutoTranslate] = useState<boolean>(() => loadAutoTranslatePreference());
  const [isSourceComposing, setIsSourceComposing] = useState(false);
  const [isAutoTranslatePending, setIsAutoTranslatePending] = useState(false);
  const [isTranscribingImage, setIsTranscribingImage] = useState(false);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);

  const translateAbortRef = useRef<AbortController | null>(null);
  const imageAbortRef = useRef<AbortController | null>(null);
  const imagePreviewUrlRef = useRef<string | null>(null);
  const lastAutoTranslatedSigRef = useRef("");
  const { startPrivateWork } = usePrivateModeTracker(privateMode);
  // The translation and history change on every streamed frame. Reading them through refs keeps
  // executeTranslation, and every handler built on it, stable while a response streams.
  const translatedTextRef = useRef(translatedText);
  translatedTextRef.current = translatedText;
  const currentHistoryRef = useRef(currentHistory);
  currentHistoryRef.current = currentHistory;

  useEffect(() => {
    return () => {
      translateAbortRef.current?.abort();
      translateAbortRef.current = null;
      imageAbortRef.current?.abort();
      imageAbortRef.current = null;
      if (imagePreviewUrlRef.current) {
        URL.revokeObjectURL(imagePreviewUrlRef.current);
        imagePreviewUrlRef.current = null;
      }
    };
  }, []);

  const clearImagePreview = useCallback(() => {
    if (imagePreviewUrlRef.current) {
      URL.revokeObjectURL(imagePreviewUrlRef.current);
      imagePreviewUrlRef.current = null;
    }
    setImagePreviewUrl(null);
  }, []);

  const abortTranslation = useCallback(() => {
    translateAbortRef.current?.abort();
    translateAbortRef.current = null;
    setIsTranslating(false);
    setIsAutoTranslatePending(false);
  }, []);

  /**
   * Transcribe an image (paste/drop/file) with the selected vision-capable model and stream the
   * result into the source pane, reusing the normal text workflow for translation afterwards.
   * The previous source text is restored when transcription fails.
   */
  const transcribeImage = useCallback(
    async (file: File) => {
      if (isTranslating || isTranscribingImage) return;
      if (!activeProvider) {
        setTranslateError(messagesRef.current.app.noProvidersTranslateError);
        return;
      }

      const previousSourceText = sourceText;
      let resized: Awaited<ReturnType<typeof resizeImageToDataUrl>>;
      try {
        resized = await resizeImageToDataUrl(file);
      } catch (err) {
        const workspaceMessages = messagesRef.current.workspace;
        const message =
          err instanceof ImageProcessingError
            ? err.code === "unsupported_type"
              ? workspaceMessages.imageErrorUnsupportedType
              : err.code === "too_large"
                ? workspaceMessages.imageErrorTooLarge
                : workspaceMessages.imageErrorDecodeFailed
            : workspaceMessages.imageTranscribeErrorFallback;
        setTranslateError(message);
        return;
      }

      clearImagePreview();
      imagePreviewUrlRef.current = resized.previewUrl;
      setImagePreviewUrl(resized.previewUrl);

      const controller = replaceAbortController(imageAbortRef);
      setIsTranscribingImage(true);
      setTranslateError(null);

      const outcome = await runLlmStream<ImageTranscribeStreamResult>({
        request: (onEvent, signal) =>
          api.streamImageTranscribe(
            {
              provider_id: activeProvider.id,
              model: selectedModel || activeProvider.default_model,
              image_data_url: resized.dataUrl,
            },
            onEvent,
            signal,
          ),
        signal: controller.signal,
        onProgress: ({ content }) => {
          dispatch({
            type: "sourceTextChanged",
            text: content.slice(0, MAX_SOURCE_TEXT_CHARS),
          });
        },
        fallbackMessage: messagesRef.current.workspace.imageTranscribeErrorFallback,
        errorMessages: messagesRef.current.apiErrors,
      });

      try {
        if (outcome.status === "done") {
          dispatch({
            type: "sourceTextChanged",
            text: outcome.result.transcribed_text.slice(0, MAX_SOURCE_TEXT_CHARS),
          });
        } else if (outcome.status === "aborted") {
          // The user moved on; restore the prior text without an error banner.
          dispatch({ type: "sourceTextChanged", text: previousSourceText });
        } else {
          dispatch({ type: "sourceTextChanged", text: previousSourceText });
          setTranslateError(outcome.error.message);
        }
      } finally {
        clearImagePreview();
        if (releaseAbortController(imageAbortRef, controller)) {
          setIsTranscribingImage(false);
        }
      }
    },
    [
      activeProvider,
      clearImagePreview,
      dispatch,
      isTranscribingImage,
      isTranslating,
      selectedModel,
      sourceText,
    ],
  );

  /** Explain why an image paste did nothing (the selected model cannot read images). */
  const notifyImageUnsupported = useCallback(() => {
    setTranslateError(messagesRef.current.workspace.imageUnsupportedModel);
  }, []);

  const markAutoTranslated = useCallback(
    (params?: { sourceLang: string; targetLang: string; sourceText: string }) => {
      lastAutoTranslatedSigRef.current = params ? buildAutoTranslateSignature(params) : "";
      setIsAutoTranslatePending(false);
    },
    [],
  );

  const executeTranslation = useCallback(
    async (options?: ExecuteTranslationOptions) => {
      const trimmedSource = sourceText.trim();
      if (!trimmedSource) return;

      if (!activeProvider) {
        setTranslateError(messagesRef.current.app.noProvidersTranslateError);
        return;
      }

      const toneToUse = normalizeTonePreset(options?.tone ?? selectedTone);
      const instructionToUse = options?.customInstruction ?? customInstruction;
      const resolvedPreferences = resolvePreferences
        ? resolvePreferences({
            sourceLang,
            targetLang,
            sourceText,
            tone: toneToUse,
          })
        : [];
      const resolvedGlossary = resolveGlossary
        ? resolveGlossary({
            sourceLang,
            targetLang,
            sourceText,
            tone: toneToUse,
          })
        : [];
      const personalizationSignature = buildPersonalizationSignature(
        resolvedPreferences,
        resolvedGlossary,
      );
      const prevTranslation = options?.usePreviousTranslation ? translatedTextRef.current : "";
      const historyAtStart = currentHistoryRef.current;
      const keepPrivate = startPrivateWork();
      const requestedProviderId = activeProvider.id;
      const requestedModelId = selectedModel || activeProvider.default_model || "";
      const requestedSourceLang = sourceLang;
      const requestedTargetLang = targetLang;

      lastAutoTranslatedSigRef.current = buildAutoTranslateSignature({
        sourceLang,
        targetLang,
        sourceText,
      });
      setIsAutoTranslatePending(false);

      onResetBackTranslation();
      const controller = replaceAbortController(translateAbortRef);

      // A translation of the shown record's text, settings aside, updates that record
      const shouldReuseHistory =
        !options?.saveAsNew &&
        historyAtStart !== null &&
        historyAtStart.source_text === sourceText &&
        historyAtStart.source_lang === sourceLang &&
        historyAtStart.target_lang === targetLang;

      setIsTranslating(true);
      setTranslateError(null);
      dispatch({ type: "translationStarted", keepsHistory: shouldReuseHistory });
      if (!shouldReuseHistory) {
        onResetQaState();
      }

      const outcome = await runLlmStream<TranslateStreamResult>({
        request: (onEvent, signal) =>
          api.streamTranslate(
            {
              provider_id: activeProvider.id,
              model: selectedModel || activeProvider.default_model,
              source_text: sourceText,
              source_lang: sourceLang,
              target_lang: targetLang,
              tone: toneToUse,
              custom_instruction: instructionToUse,
              previous_translation: prevTranslation,
              ...(resolvedPreferences.length > 0 ? { user_preferences: resolvedPreferences } : {}),
              ...(resolvedGlossary.length > 0 ? { glossary_terms: resolvedGlossary } : {}),
            },
            onEvent,
            signal,
          ),
        signal: controller.signal,
        onProgress: ({ content, reasoning }) => {
          dispatch({
            type: "translationProgressed",
            translatedText: content,
            reasoningText: reasoning,
          });
        },
        fallbackMessage: messagesRef.current.app.translateErrorFallback,
        errorMessages: messagesRef.current.apiErrors,
      });

      try {
        if (outcome.status === "error") {
          setTranslateError(outcome.error.message);
        } else if (outcome.status === "done") {
          const result = outcome.result;
          dispatch({
            type: "translationFinished",
            translatedText: result.translated_text,
            reasoningText: result.reasoning_text,
            appliedSettings: {
              providerId: result.provider_id || requestedProviderId,
              modelId: requestedModelId || undefined,
              modelName: result.model_name,
              sourceLang: requestedSourceLang,
              targetLang: requestedTargetLang,
              tone: toneToUse,
              customInstruction: instructionToUse,
              personalizationSignature,
            },
          });
          // Private mode keeps the result out of history if it was on when the request started
          // or was switched on while it streamed.
          const historyWriter = historyWriterFor(keepPrivate());
          try {
            const saved = await historyWriter.saveTranslation({
              existing: shouldReuseHistory ? historyAtStart : null,
              saveAsNew: options?.saveAsNew ?? false,
              provider_id: result.provider_id,
              provider_name: result.provider_name,
              model_name: result.model_name,
              source_lang: sourceLang,
              target_lang: targetLang,
              source_text: sourceText,
              translated_text: result.translated_text,
              reasoning_text: result.reasoning_text,
              tone: toneToUse,
              custom_instruction: instructionToUse,
            });
            if (controller.signal.aborted) return;
            dispatch(
              historyWriter.persistent
                ? { type: "historyRecorded", record: saved }
                : // Q&A on the record while this streamed is not in `historyAtStart`
                  { type: "historyKeptInMemory", record: saved },
            );
            if (historyWriter.persistent) onRefreshHistories();
          } catch {
            // Do not overwrite a completed translation with an IndexedDB storage error
          }
        }
      } finally {
        if (releaseAbortController(translateAbortRef, controller)) {
          setIsTranslating(false);
        }
      }
    },
    [
      sourceText,
      activeProvider,
      selectedTone,
      customInstruction,
      resolvePreferences,
      resolveGlossary,
      startPrivateWork,
      sourceLang,
      targetLang,
      selectedModel,
      dispatch,
      onResetBackTranslation,
      onResetQaState,
      onRefreshHistories,
    ],
  );

  // The debounce timer calls the latest executeTranslation without restarting when it changes:
  // only input changes (text, languages, composition, provider) restart the 700ms wait.
  const executeTranslationRef = useRef(executeTranslation);
  executeTranslationRef.current = executeTranslation;

  const toggleAutoTranslate = useCallback(() => {
    setAutoTranslate((prev) => {
      const next = !prev;
      saveAutoTranslatePreference(next);
      if (!next) {
        setIsAutoTranslatePending(false);
      }
      return next;
    });
  }, []);

  const stopTranslate = useCallback(() => {
    lastAutoTranslatedSigRef.current = buildAutoTranslateSignature({
      sourceLang,
      targetLang,
      sourceText,
    });
    setIsAutoTranslatePending(false);
    translateAbortRef.current?.abort();
  }, [sourceLang, targetLang, sourceText]);

  // Optional debounced auto-translation mode (opt-in, pauses during IME composition)
  useEffect(() => {
    if (
      !shouldScheduleAutoTranslate({
        enabled: autoTranslate && !isTranscribingImage && workspaceMode === "text",
        isComposing: isSourceComposing,
        hasProvider: Boolean(activeProvider),
        sourceLang,
        targetLang,
        sourceText,
        lastCompletedSignature: lastAutoTranslatedSigRef.current,
      })
    ) {
      setIsAutoTranslatePending(false);
      return;
    }

    setIsAutoTranslatePending(true);
    const timer = window.setTimeout(() => {
      setIsAutoTranslatePending(false);
      void executeTranslationRef.current({ usePreviousTranslation: false });
    }, AUTO_TRANSLATE_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    autoTranslate,
    isTranscribingImage,
    workspaceMode,
    isSourceComposing,
    activeProvider,
    sourceLang,
    targetLang,
    sourceText,
  ]);

  return {
    isTranslating,
    translateError,
    setTranslateError,
    isTranscribingImage,
    imagePreviewUrl,
    transcribeImage,
    notifyImageUnsupported,
    autoTranslate,
    isAutoTranslatePending,
    setIsSourceComposing,
    executeTranslation,
    stopTranslate,
    abortTranslation,
    toggleAutoTranslate,
    markAutoTranslated,
  };
}
