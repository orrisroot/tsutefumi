import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_SOURCE_TEXT_CHARS } from "../../shared/constants.ts";
import { api } from "../api/client";
import { useI18n } from "../i18n";
import type { LLMProvider } from "../types";
import { resolveBackTranslationTargetLang } from "../utils/languageDetect";
import { createRafBatcher } from "../utils/rafBatch";
import { createStreamAccumulator } from "../utils/streamAccumulator";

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

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setIsBackTranslating(true);
      setBackTranslateError(null);
      setBackTranslatedText("");
      setBackTranslateReasoning("");

      const accumulator = createStreamAccumulator();
      const streamBatcher = createRafBatcher<{ content: string; reasoning: string }>((next) => {
        if (controller.signal.aborted) return;
        setBackTranslateReasoning(next.reasoning);
        setBackTranslatedText(next.content);
      });
      // Clamp to MAX_SOURCE_TEXT_CHARS because translatedText can be up to 30,000 chars.
      const boundedInput = translatedText.slice(0, MAX_SOURCE_TEXT_CHARS);

      try {
        await api.streamTranslate(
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
          (event) => {
            if (controller.signal.aborted) return;
            switch (event.type) {
              case "reasoning":
              case "promote_to_reasoning":
              case "content": {
                const next = accumulator.applyDelta(event);
                streamBatcher.schedule(next);
                break;
              }
              case "done": {
                streamBatcher.cancel();
                const next = accumulator.setFinal(
                  event.result.translated_text,
                  event.result.reasoning_text,
                );
                setBackTranslatedText(next.content);
                setBackTranslateReasoning(next.reasoning);
                break;
              }
              case "error":
                streamBatcher.flush();
                setBackTranslateError(event.message);
                break;
            }
          },
          controller.signal,
        );
      } catch (err) {
        if (
          !controller.signal.aborted &&
          !(err instanceof DOMException && err.name === "AbortError")
        ) {
          setBackTranslateError(
            err instanceof Error
              ? err.message
              : messagesRef.current.workspace.backTranslateErrorFallback,
          );
        }
      } finally {
        streamBatcher.cancel();
        if (abortRef.current === controller) {
          abortRef.current = null;
          setIsBackTranslating(false);
        }
      }
    },
    [translatedText, sourceLang, targetLang, sourceText, locale, activeProvider, selectedModel],
  );

  const toggleBackTranslate = useCallback(() => {
    if (backTranslateOpen) {
      abortRef.current?.abort();
      setBackTranslateOpen(false);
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
