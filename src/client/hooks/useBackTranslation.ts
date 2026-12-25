import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_SOURCE_TEXT_CHARS } from "../../shared/constants.ts";
import { api } from "../api/client";
import { releaseAbortController, replaceAbortController, runLlmStream } from "../api/llmStream";
import { useI18n } from "../i18n";
import type { LLMProvider, TranslateStreamResult } from "../types";
import { resolveBackTranslationTargetLang } from "../utils/languageDetect";

export interface UseBackTranslationParams {
  activeProvider: LLMProvider | null;
  selectedModel: string;
  sourceLang: string;
  targetLang: string;
  sourceText: string;
  translatedText: string;
}

export function useBackTranslation({
  activeProvider,
  selectedModel,
  sourceLang,
  targetLang,
  sourceText,
  translatedText,
}: UseBackTranslationParams) {
  const { locale, messages } = useI18n();
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const [backTranslateOpen, setBackTranslateOpen] = useState(false);
  const [backTranslateLang, setBackTranslateLang] = useState("ja");
  const [backTranslatedText, setBackTranslatedText] = useState("");
  const [backTranslateReasoning, setBackTranslateReasoning] = useState("");
  const [isBackTranslating, setIsBackTranslating] = useState(false);
  const [backTranslateError, setBackTranslateError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const resetBackTranslation = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setBackTranslateOpen(false);
    setBackTranslatedText("");
    setBackTranslateReasoning("");
    setBackTranslateError(null);
    setIsBackTranslating(false);
  }, []);

  const stopBackTranslation = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const executeBackTranslation = useCallback(
    async (overrideLang?: string) => {
      const trimmedTranslated = translatedText.trim();
      if (!trimmedTranslated) return;

      const langToUse =
        overrideLang ??
        resolveBackTranslationTargetLang({
          sourceLang,
          targetLang,
          sourceText,
          uiLocale: locale,
        });
      setBackTranslateLang(langToUse);
      setBackTranslateOpen(true);

      if (!activeProvider) {
        setBackTranslateError(messagesRef.current.app.noProvidersTranslateError);
        return;
      }

      const controller = replaceAbortController(abortRef);

      setIsBackTranslating(true);
      setBackTranslateError(null);
      setBackTranslatedText("");
      setBackTranslateReasoning("");

      // Clamp to MAX_SOURCE_TEXT_CHARS because translatedText can be up to 30,000 chars.
      const boundedInput = translatedText.slice(0, MAX_SOURCE_TEXT_CHARS);

      const outcome = await runLlmStream<TranslateStreamResult>({
        request: (onEvent, signal) =>
          api.streamTranslate(
            {
              provider_id: activeProvider.id,
              model: selectedModel || activeProvider.default_model,
              source_text: boundedInput,
              source_lang: targetLang,
              target_lang: langToUse,
              tone: "standard",
              custom_instruction: "",
              previous_translation: "",
            },
            onEvent,
            signal,
          ),
        signal: controller.signal,
        onProgress: ({ content, reasoning }) => {
          setBackTranslateReasoning(reasoning);
          setBackTranslatedText(content);
        },
        fallbackMessage: messagesRef.current.workspace.backTranslateErrorFallback,
        errorMessages: messagesRef.current.apiErrors,
      });

      if (outcome.status === "done") {
        setBackTranslatedText(outcome.result.translated_text);
        setBackTranslateReasoning(outcome.result.reasoning_text);
      } else if (outcome.status === "error") {
        setBackTranslateError(outcome.error.message);
      }
      if (releaseAbortController(abortRef, controller)) {
        setIsBackTranslating(false);
      }
    },
    [translatedText, sourceLang, targetLang, sourceText, locale, activeProvider, selectedModel],
  );

  const toggleBackTranslate = useCallback(() => {
    if (backTranslateOpen) {
      abortRef.current?.abort();
      setBackTranslateOpen(false);
      if (isBackTranslating) {
        // Reopening starts over instead of showing a cut-off translation as if it were complete
        setBackTranslatedText("");
        setBackTranslateReasoning("");
      }
      return;
    }

    const defaultLang = resolveBackTranslationTargetLang({
      sourceLang,
      targetLang,
      sourceText,
      uiLocale: locale,
    });
    setBackTranslateLang(defaultLang);
    setBackTranslateOpen(true);

    if (!backTranslatedText.trim() && !isBackTranslating) {
      void executeBackTranslation(defaultLang);
    }
  }, [
    backTranslateOpen,
    sourceLang,
    targetLang,
    sourceText,
    locale,
    backTranslatedText,
    isBackTranslating,
    executeBackTranslation,
  ]);

  const changeBackTranslateLang = useCallback(
    (nextLang: string) => {
      setBackTranslateLang(nextLang);
      if (translatedText.trim()) {
        void executeBackTranslation(nextLang);
      }
    },
    [translatedText, executeBackTranslation],
  );

  return {
    backTranslateOpen,
    backTranslateLang,
    backTranslatedText,
    backTranslateReasoning,
    isBackTranslating,
    backTranslateError,
    executeBackTranslation,
    toggleBackTranslate,
    changeBackTranslateLang,
    stopBackTranslation,
    resetBackTranslation,
  };
}
