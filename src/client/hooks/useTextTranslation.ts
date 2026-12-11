import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { releaseAbortController, replaceAbortController, runLlmStream } from "../api/llmStream";
import type { WorkspaceMode } from "../components/TranslatorWorkspace";
import { useI18n } from "../i18n";
import {
  generateHistoryId,
  historyStore,
  isPrivateHistoryId,
  PRIVATE_HISTORY_ID_PREFIX,
} from "../storage/historyStore";
import type {
  LLMProvider,
  PromptGlossaryEntry,
  PromptPreferenceRule,
  QAMessage,
  TranslateStreamResult,
  TranslationHistoryRecord,
} from "../types";
import {
  AUTO_TRANSLATE_DEBOUNCE_MS,
  buildAutoTranslateSignature,
  loadAutoTranslatePreference,
  saveAutoTranslatePreference,
  shouldScheduleAutoTranslate,
} from "../utils/autoTranslate";
import { buildPersonalizationSignature } from "../utils/personalizationPrompt";
import {
  normalizeTonePreset,
  type TranslationSettingsSnapshot,
} from "../utils/translationSettings";

export interface UseTextTranslationParams {
  workspaceMode: WorkspaceMode;
  activeProvider: LLMProvider | null;
  selectedModel: string;
  sourceLang: string;
  targetLang: string;
  sourceText: string;
  translatedText: string;
  selectedTone: string;
  customInstruction: string;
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
  currentHistory: TranslationHistoryRecord | null;
  onSetTranslatedText: (text: string) => void;
  onSetReasoningText: (text: string) => void;
  onSetCurrentHistory: (record: TranslationHistoryRecord | null) => void;
  onSetAppliedSettings: (snapshot: TranslationSettingsSnapshot | null) => void;
  onSetQaMessages: (messages: QAMessage[]) => void;
  onResetBackTranslation: () => void;
  onResetQaState: (nextMessages?: QAMessage[]) => void;
  onRefreshHistories: () => void;
}

export interface ExecuteTranslationOptions {
  tone?: string;
  customInstruction?: string;
  usePreviousTranslation?: boolean;
  saveAsNew?: boolean;
}

export function useTextTranslation({
  workspaceMode,
  activeProvider,
  selectedModel,
  sourceLang,
  targetLang,
  sourceText,
  translatedText,
  selectedTone,
  customInstruction,
  resolvePreferences,
  resolveGlossary,
  privateMode = false,
  currentHistory,
  onSetTranslatedText,
  onSetReasoningText,
  onSetCurrentHistory,
  onSetAppliedSettings,
  onSetQaMessages,
  onResetBackTranslation,
  onResetQaState,
  onRefreshHistories,
}: UseTextTranslationParams) {
  const { messages } = useI18n();
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const [isTranslating, setIsTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [autoTranslate, setAutoTranslate] = useState<boolean>(() => loadAutoTranslatePreference());
  const [isSourceComposing, setIsSourceComposing] = useState(false);
  const [isAutoTranslatePending, setIsAutoTranslatePending] = useState(false);

  const translateAbortRef = useRef<AbortController | null>(null);
  const lastAutoTranslatedSigRef = useRef("");
  // Private mode can be switched on while a response streams: read the live value on completion.
  const privateModeRef = useRef(privateMode);
  privateModeRef.current = privateMode;
  // The translation and history change on every streamed frame: read them through refs so
  // executeTranslation keeps one identity while a response streams (otherwise the auto-translate
  // debounce restarts on every frame and every handler built on it is recreated).
  const translatedTextRef = useRef(translatedText);
  translatedTextRef.current = translatedText;
  const currentHistoryRef = useRef(currentHistory);
  currentHistoryRef.current = currentHistory;

  useEffect(() => {
    return () => {
      translateAbortRef.current?.abort();
      translateAbortRef.current = null;
    };
  }, []);

  const abortTranslation = useCallback(() => {
    translateAbortRef.current?.abort();
    translateAbortRef.current = null;
    setIsTranslating(false);
    setIsAutoTranslatePending(false);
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

      setIsTranslating(true);
      setTranslateError(null);
      onSetTranslatedText("");
      onSetReasoningText("");
      onSetAppliedSettings(null);

      const shouldReuseHistory =
        !options?.saveAsNew &&
        historyAtStart !== null &&
        historyAtStart.source_text === sourceText &&
        historyAtStart.source_lang === sourceLang &&
        historyAtStart.target_lang === targetLang;
      const reuseHistoryId = shouldReuseHistory ? historyAtStart.id : null;

      if (!shouldReuseHistory) {
        onSetCurrentHistory(null);
        onResetQaState([]);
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
          onSetReasoningText(reasoning);
          onSetTranslatedText(content);
        },
        fallbackMessage: messagesRef.current.app.translateErrorFallback,
        errorMessages: messagesRef.current.apiErrors,
      });

      try {
        if (outcome.status === "error") {
          setTranslateError(outcome.error.message);
        } else if (outcome.status === "done") {
          const result = outcome.result;
          onSetTranslatedText(result.translated_text);
          onSetReasoningText(result.reasoning_text);
          onSetAppliedSettings({
            providerId: result.provider_id || requestedProviderId,
            modelId: requestedModelId || undefined,
            modelName: result.model_name,
            sourceLang: requestedSourceLang,
            targetLang: requestedTargetLang,
            tone: toneToUse,
            customInstruction: instructionToUse,
            personalizationSignature,
          });
          // Keep the result out of history if private mode was on when the request started
          // or was switched on while it streamed.
          if (privateMode || privateModeRef.current) {
            const nowIso = new Date().toISOString();
            const ephemeralRecord: TranslationHistoryRecord =
              shouldReuseHistory && historyAtStart && isPrivateHistoryId(historyAtStart.id)
                ? {
                    ...historyAtStart,
                    provider_id: result.provider_id,
                    provider_name: result.provider_name,
                    model_name: result.model_name,
                    translated_text: result.translated_text,
                    reasoning_text: result.reasoning_text,
                    tone: toneToUse,
                    custom_instruction: instructionToUse,
                    updated_at: nowIso,
                  }
                : {
                    id: `${PRIVATE_HISTORY_ID_PREFIX}${generateHistoryId()}`,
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
                    is_favorite: false,
                    qa_messages: [],
                    created_at: nowIso,
                    updated_at: nowIso,
                  };
            onSetCurrentHistory(ephemeralRecord);
            onSetQaMessages(ephemeralRecord.qa_messages);
          } else {
            try {
              const saved = await historyStore.upsertTranslation({
                existingId: isPrivateHistoryId(reuseHistoryId) ? null : reuseHistoryId,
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
              onSetCurrentHistory(saved);
              onSetQaMessages(saved.qa_messages);
              onRefreshHistories();
            } catch {
              // Do not overwrite a completed translation with an IndexedDB storage error
            }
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
      privateMode,
      sourceLang,
      targetLang,
      selectedModel,
      onSetTranslatedText,
      onSetReasoningText,
      onSetCurrentHistory,
      onSetAppliedSettings,
      onSetQaMessages,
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
        enabled: autoTranslate && workspaceMode === "text",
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
