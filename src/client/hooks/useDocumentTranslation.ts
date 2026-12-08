import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_CUSTOM_INSTRUCTION_CHARS } from "../../shared/constants.ts";
import { api } from "../api/client";
import { useI18n } from "../i18n";
import type { LLMProvider } from "../types";
import {
  type DocumentTranslationOutput,
  type DocumentTranslationProgress,
  type ParsedDocument,
  parseDocumentFile,
  translateParsedDocument,
} from "../utils/documents";

import {
  normalizeTonePreset,
  type TranslationSettingsSnapshot,
} from "../utils/translationSettings";

export interface UseDocumentTranslationParams {
  activeProvider: LLMProvider | null;
  selectedModel: string;
  selectedModelDisplayName: string;
  sourceLang: string;
  targetLang: string;
  selectedTone: string;
  customInstruction: string;
}

/**
 * Combine user style instructions with required batch-marker guidance without
 * ever truncating the system batch-marker instruction at MAX_CUSTOM_INSTRUCTION_CHARS.
 */
export function buildChunkCustomInstruction(
  baseInstruction: string,
  extraInstruction?: string,
): string {
  const base = baseInstruction.trim();
  const extra = (extraInstruction ?? "").trim();
  if (!extra) {
    return base.slice(0, MAX_CUSTOM_INSTRUCTION_CHARS);
  }
  if (!base) {
    return extra.slice(0, MAX_CUSTOM_INSTRUCTION_CHARS);
  }
  const availableForBase = MAX_CUSTOM_INSTRUCTION_CHARS - extra.length - 1;
  if (availableForBase <= 0) {
    return extra.slice(0, MAX_CUSTOM_INSTRUCTION_CHARS);
  }
  return `${base.slice(0, availableForBase)} ${extra}`;
}

export function useDocumentTranslation({
  activeProvider,
  selectedModel,
  selectedModelDisplayName,
  sourceLang,
  targetLang,
  selectedTone,
  customInstruction,
}: UseDocumentTranslationParams) {
  const { messages } = useI18n();
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const [parsedDoc, setParsedDoc] = useState<ParsedDocument | null>(null);
  const [isParsingDoc, setIsParsingDoc] = useState(false);
  const [docParseError, setDocParseError] = useState<string | null>(null);
  const [isTranslatingDoc, setIsTranslatingDoc] = useState(false);
  const [docProgress, setDocProgress] = useState<DocumentTranslationProgress | null>(null);
  const [docOutput, setDocOutput] = useState<DocumentTranslationOutput | null>(null);
  const [docAppliedSettings, setDocAppliedSettings] = useState<TranslationSettingsSnapshot | null>(
    null,
  );
  const [docError, setDocError] = useState<string | null>(null);

  const docAbortRef = useRef<AbortController | null>(null);
  const parseSeqRef = useRef(0);

  useEffect(() => {
    return () => {
      docAbortRef.current?.abort();
      docAbortRef.current = null;
    };
  }, []);

  const selectDocumentFile = useCallback(async (file: File) => {
    const seq = ++parseSeqRef.current;
    docAbortRef.current?.abort();
    docAbortRef.current = null;
    setIsTranslatingDoc(false);
    setIsParsingDoc(true);
    setDocParseError(null);
    setDocError(null);
    setDocOutput(null);
    setDocAppliedSettings(null);
    setDocProgress(null);

    try {
      const parsed = await parseDocumentFile(file);
      if (seq !== parseSeqRef.current) return;
      setParsedDoc(parsed);
    } catch (err) {
      if (seq !== parseSeqRef.current) return;
      setParsedDoc(null);
      setDocParseError(
        err instanceof Error ? err.message : messagesRef.current.document.parseErrorFallback,
      );
    } finally {
      if (seq === parseSeqRef.current) {
        setIsParsingDoc(false);
      }
    }
  }, []);

  const clearDocument = useCallback(() => {
    parseSeqRef.current += 1;
    docAbortRef.current?.abort();
    docAbortRef.current = null;
    setParsedDoc(null);
    setIsParsingDoc(false);
    setDocParseError(null);
    setDocError(null);
    setDocOutput(null);
    setDocAppliedSettings(null);
    setDocProgress(null);
    setIsTranslatingDoc(false);
  }, []);

  const stopDocumentTranslate = useCallback(() => {
    docAbortRef.current?.abort();
  }, []);

  const translateDocument = useCallback(
    async (overrideTone?: string, overrideInstruction?: string) => {
      if (!parsedDoc) return;
      if (!activeProvider) {
        setDocError(messagesRef.current.app.noProvidersTranslateError);
        return;
      }

      const toneToUse = normalizeTonePreset(overrideTone ?? selectedTone);
      const baseInstruction = (overrideInstruction ?? customInstruction).trim();
      const requestedModelId = selectedModel || activeProvider.default_model || "";
      const requestedSnapshot: TranslationSettingsSnapshot = {
        providerId: activeProvider.id,
        modelId: requestedModelId || undefined,
        modelName: selectedModelDisplayName || requestedModelId,
        sourceLang,
        targetLang,
        tone: toneToUse,
        customInstruction: baseInstruction,
      };
      let resolvedModelName = requestedSnapshot.modelName;

      docAbortRef.current?.abort();
      const controller = new AbortController();
      docAbortRef.current = controller;

      setIsTranslatingDoc(true);
      setDocError(null);
      setDocOutput(null);
      setDocAppliedSettings(null);

      try {
        const result = await translateParsedDocument({
          doc: parsedDoc,
          targetLang,
          signal: controller.signal,
          onProgress: (prog) => {
            if (!controller.signal.aborted) {
              setDocProgress(prog);
            }
          },
          translateChunk: async ({ text, extraInstruction, onDelta, signal }) => {
            const combinedInstruction = buildChunkCustomInstruction(
              baseInstruction,
              extraInstruction,
            );

            let localContent = "";
            let finalContent: string | null = null;
            let streamErr: string | null = null;

            await api.streamTranslate(
              {
                provider_id: activeProvider.id,
                model: selectedModel || activeProvider.default_model,
                source_text: text,
                source_lang: sourceLang,
                target_lang: targetLang,
                tone: toneToUse,
                custom_instruction: combinedInstruction,
                previous_translation: "",
              },
              (event) => {
                if (signal?.aborted) return;
                switch (event.type) {
                  case "promote_to_reasoning":
                    localContent = "";
                    onDelta?.("");
                    break;
                  case "content":
                    localContent += event.delta;
                    onDelta?.(localContent);
                    break;
                  case "done":
                    finalContent = event.result.translated_text;
                    if (event.result.model_name) {
                      resolvedModelName = event.result.model_name;
                    }
                    break;
                  case "error":
                    streamErr = event.message;
                    break;
                }
              },
              signal,
            );

            if (streamErr) {
              throw new Error(streamErr);
            }
            return (finalContent ?? localContent).trim();
          },
        });

        if (!controller.signal.aborted) {
          setDocOutput(result);
          setDocAppliedSettings({
            ...requestedSnapshot,
            modelName: resolvedModelName || requestedSnapshot.modelName,
          });
        }
      } catch (err) {
        if (
          !controller.signal.aborted &&
          !(err instanceof DOMException && err.name === "AbortError")
        ) {
          setDocError(
            err instanceof Error
              ? err.message
              : messagesRef.current.document.translateErrorFallback,
          );
        }
      } finally {
        if (docAbortRef.current === controller) {
          docAbortRef.current = null;
          setIsTranslatingDoc(false);
        }
      }
    },
    [
      parsedDoc,
      activeProvider,
      selectedTone,
      customInstruction,
      targetLang,
      selectedModel,
      selectedModelDisplayName,
      sourceLang,
    ],
  );

  return {
    parsedDoc,
    isParsingDoc,
    docParseError,
    isTranslatingDoc,
    docProgress,
    docOutput,
    docAppliedSettings,
    docError,
    selectDocumentFile,
    clearDocument,
    translateDocument,
    stopDocumentTranslate,
  };
}
