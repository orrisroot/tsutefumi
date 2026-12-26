import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MAX_CUSTOM_INSTRUCTION_CHARS } from "../../shared/constants.ts";
import { api } from "../api/client";
import {
  isAbortError,
  releaseAbortController,
  replaceAbortController,
  runLlmStream,
} from "../api/llmStream";
import { useI18n } from "../i18n";
import {
  buildDocumentFingerprint,
  checkpointStoreFor,
  type DocumentCheckpoint,
  documentCheckpointStore,
} from "../storage/documentCheckpointStore";
import type {
  LLMProvider,
  PromptGlossaryEntry,
  PromptPreferenceRule,
  TranslateStreamResult,
} from "../types";
import {
  type DocumentTranslationOutput,
  type DocumentTranslationProgress,
  type ParsedDocument,
  parseDocumentFile,
  translateParsedDocument,
} from "../utils/documents";
import { buildPersonalizationSignature } from "../utils/personalizationPrompt";
import { createRafBatcher } from "../utils/rafBatch";
import {
  normalizeTonePreset,
  type TranslationSettingsSnapshot,
} from "../utils/translationSettings";
import { usePrivateModeTracker } from "./usePrivateModeTracker";

interface PersonalizationResolverParams {
  sourceLang: string;
  targetLang: string;
  sourceText: string;
  tone: string;
}

type PreferenceResolver = (params: PersonalizationResolverParams) => PromptPreferenceRule[];
type GlossaryResolver = (params: PersonalizationResolverParams) => PromptGlossaryEntry[];

export interface UseDocumentTranslationParams {
  activeProvider: LLMProvider | null;
  selectedModel: string;
  selectedModelDisplayName: string;
  sourceLang: string;
  targetLang: string;
  selectedTone: string;
  customInstruction: string;
  resolvePreferences?: PreferenceResolver;
  resolveGlossary?: GlossaryResolver;
  privateMode?: boolean;
}

export function extractDocumentFullSourceText(doc: ParsedDocument): string {
  return doc.chunks
    .map((chunk) => (chunk.kind === "text" ? chunk.text : chunk.segments.join("\n")))
    .join("\n");
}

/**
 * Resolve the document-wide preferences and the personalization signature (rules plus
 * glossary terms matched anywhere in the document). Single source of truth for the
 * checkpoint fingerprint, the stale-settings snapshot, and translation requests.
 */
function resolveDocumentPersonalization(
  doc: ParsedDocument,
  fullDocText: string,
  settings: { sourceLang: string; targetLang: string; tone: string },
  resolvePreferences?: PreferenceResolver,
  resolveGlossary?: GlossaryResolver,
): { preferences: PromptPreferenceRule[]; signature: string } {
  const preferences = resolvePreferences
    ? resolvePreferences({ ...settings, sourceText: doc.sourcePreview })
    : [];
  const glossary = resolveGlossary ? resolveGlossary({ ...settings, sourceText: fullDocText }) : [];
  return { preferences, signature: buildPersonalizationSignature(preferences, glossary) };
}

function computeDocumentFingerprint(
  doc: ParsedDocument,
  sourceLang: string,
  targetLang: string,
  tone: string,
  customInstruction: string,
  personalizationSignature: string,
): string {
  return buildDocumentFingerprint({
    fileName: doc.filename,
    fileSizeBytes: doc.fileSizeBytes,
    format: doc.format,
    sourceLang,
    targetLang,
    tone,
    customInstruction,
    personalizationSignature,
    chunkTexts: doc.chunks.map((c) => (c.kind === "text" ? c.text : c.segments.join("\u001e"))),
  });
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
  resolvePreferences,
  resolveGlossary,
  privateMode = false,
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
  const [docOutputIsPrivate, setDocOutputIsPrivate] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  const [resumableCheckpoint, setResumableCheckpoint] = useState<DocumentCheckpoint | null>(null);
  /** The document a fresh start was asked for while its progress is saved, until confirmed. */
  const [restartPendingFor, setRestartPendingFor] = useState<ParsedDocument | null>(null);

  const docAbortRef = useRef<AbortController | null>(null);
  const parseSeqRef = useRef(0);
  const currentFingerprintRef = useRef<string | null>(null);
  const { isPrivateNow, startPrivateWork } = usePrivateModeTracker(privateMode);

  const normalizedTone = normalizeTonePreset(selectedTone);
  const fullDocText = useMemo(
    () => (parsedDoc ? extractDocumentFullSourceText(parsedDoc) : ""),
    [parsedDoc],
  );
  const currentPersonalizationSignature = useMemo(
    () =>
      parsedDoc
        ? resolveDocumentPersonalization(
            parsedDoc,
            fullDocText,
            { sourceLang, targetLang, tone: normalizedTone },
            resolvePreferences,
            resolveGlossary,
          ).signature
        : "",
    [
      parsedDoc,
      fullDocText,
      sourceLang,
      targetLang,
      normalizedTone,
      resolvePreferences,
      resolveGlossary,
    ],
  );
  const currentFingerprint = useMemo(() => {
    if (!parsedDoc) return null;
    return computeDocumentFingerprint(
      parsedDoc,
      sourceLang,
      targetLang,
      normalizedTone,
      customInstruction.trim(),
      currentPersonalizationSignature,
    );
  }, [
    parsedDoc,
    sourceLang,
    targetLang,
    normalizedTone,
    customInstruction,
    currentPersonalizationSignature,
  ]);

  currentFingerprintRef.current = currentFingerprint;

  useEffect(() => {
    setResumableCheckpoint(
      currentFingerprint ? checkpointStoreFor(privateMode).load(currentFingerprint) : null,
    );
  }, [privateMode, currentFingerprint]);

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
    setResumableCheckpoint(null);
    setIsTranslatingDoc(false);
  }, []);

  const discardCheckpoint = useCallback(() => {
    if (currentFingerprint) {
      documentCheckpointStore.clear(currentFingerprint);
    }
    setResumableCheckpoint(null);
  }, [currentFingerprint]);

  const stopDocumentTranslate = useCallback(() => {
    docAbortRef.current?.abort();
  }, []);

  const translateDocument = useCallback(
    async (overrideTone?: string, overrideInstruction?: string, options?: { resume?: boolean }) => {
      if (!parsedDoc) return;
      if (!activeProvider) {
        setDocError(messagesRef.current.app.noProvidersTranslateError);
        return;
      }

      const toneToUse = normalizeTonePreset(overrideTone ?? selectedTone);
      const baseInstruction = (overrideInstruction ?? customInstruction).trim();
      const { preferences: resolvedPreferences, signature: personalizationSignature } =
        resolveDocumentPersonalization(
          parsedDoc,
          fullDocText,
          { sourceLang, targetLang, tone: toneToUse },
          resolvePreferences,
          resolveGlossary,
        );
      const requestedModelId = selectedModel || activeProvider.default_model || "";
      const requestedSnapshot: TranslationSettingsSnapshot = {
        providerId: activeProvider.id,
        modelId: requestedModelId || undefined,
        modelName: selectedModelDisplayName || requestedModelId,
        sourceLang,
        targetLang,
        tone: toneToUse,
        customInstruction: baseInstruction,
        personalizationSignature,
      };
      let resolvedModelName = requestedSnapshot.modelName;

      const activeFingerprint = computeDocumentFingerprint(
        parsedDoc,
        sourceLang,
        targetLang,
        toneToUse,
        baseInstruction,
        personalizationSignature,
      );

      // A run that started in private mode is never checkpointed, even after private mode is
      // switched off, nor is one where private mode was switched on part-way.
      const keepPrivate = startPrivateWork();
      let initialCompletedChunks: ReadonlyArray<string | string[]> | undefined;
      if (options?.resume) {
        const saved = checkpointStoreFor(keepPrivate()).load(activeFingerprint);
        if (saved && saved.completedChunks.length > 0) {
          initialCompletedChunks = saved.completedChunks;
        }
      } else {
        documentCheckpointStore.clear(activeFingerprint);
        setResumableCheckpoint(null);
      }

      const controller = replaceAbortController(docAbortRef);

      setIsTranslatingDoc(true);
      setDocError(null);
      setDocOutput(null);
      setDocAppliedSettings(null);

      const progressBatcher = createRafBatcher<DocumentTranslationProgress>((prog) => {
        if (!controller.signal.aborted) {
          setDocProgress(prog);
        }
      });

      try {
        const result = await translateParsedDocument({
          doc: parsedDoc,
          targetLang,
          signal: controller.signal,
          initialCompletedChunks,
          onChunkCompleted: (completedChunks) => {
            if (controller.signal.aborted) return;
            checkpointStoreFor(keepPrivate()).save({
              fingerprint: activeFingerprint,
              fileName: parsedDoc.filename,
              totalChunks: parsedDoc.chunks.length,
              completedChunks: completedChunks.map((entry) =>
                Array.isArray(entry) ? [...entry] : entry,
              ),
            });
          },
          onProgress: (prog) => {
            if (controller.signal.aborted) return;
            progressBatcher.schedule(prog);
            if (!prog.activeChunkStreamingText) {
              progressBatcher.flush();
            }
          },
          translateChunk: async ({ text, extraInstruction, onDelta, signal }) => {
            const combinedInstruction = buildChunkCustomInstruction(
              baseInstruction,
              extraInstruction,
            );
            const chunkGlossary = resolveGlossary
              ? resolveGlossary({
                  sourceLang,
                  targetLang,
                  sourceText: text,
                  tone: toneToUse,
                })
              : [];

            const outcome = await runLlmStream<TranslateStreamResult>({
              request: (onEvent, streamSignal) =>
                api.streamTranslate(
                  {
                    provider_id: activeProvider.id,
                    model: selectedModel || activeProvider.default_model,
                    source_text: text,
                    source_lang: sourceLang,
                    target_lang: targetLang,
                    tone: toneToUse,
                    custom_instruction: combinedInstruction,
                    previous_translation: "",
                    ...(resolvedPreferences.length > 0
                      ? { user_preferences: resolvedPreferences }
                      : {}),
                    ...(chunkGlossary.length > 0 ? { glossary_terms: chunkGlossary } : {}),
                  },
                  onEvent,
                  streamSignal,
                ),
              signal,
              // Only the translation is previewed; reasoning stays hidden in document mode
              onProgress: ({ content }) => onDelta?.(content),
              fallbackMessage: messagesRef.current.document.translateErrorFallback,
              errorMessages: messagesRef.current.apiErrors,
            });

            if (outcome.status === "aborted") {
              throw new DOMException("Document translation aborted.", "AbortError");
            }
            // An error keeps its rate-limit status, so the chunk is retried after the wait
            if (outcome.status === "error") throw outcome.error;
            if (outcome.result.model_name) {
              resolvedModelName = outcome.result.model_name;
            }
            return outcome.result.translated_text.trim();
          },
        });

        if (!controller.signal.aborted) {
          progressBatcher.flush();
          documentCheckpointStore.clear(activeFingerprint);
          setResumableCheckpoint(null);
          setDocOutput(result);
          setDocOutputIsPrivate(keepPrivate());
          setDocAppliedSettings({
            ...requestedSnapshot,
            modelName: resolvedModelName || requestedSnapshot.modelName,
          });
        }
      } catch (err) {
        if (!isAbortError(err, controller.signal)) {
          setDocError(
            err instanceof Error
              ? err.message
              : messagesRef.current.document.translateErrorFallback,
          );
        }
      } finally {
        progressBatcher.cancel();
        const fingerprintNow = currentFingerprintRef.current;
        setResumableCheckpoint(
          fingerprintNow ? checkpointStoreFor(isPrivateNow()).load(fingerprintNow) : null,
        );
        if (releaseAbortController(docAbortRef, controller)) {
          setIsTranslatingDoc(false);
        }
      }
    },
    [
      parsedDoc,
      activeProvider,
      selectedTone,
      customInstruction,
      resolvePreferences,
      resolveGlossary,
      fullDocText,
      targetLang,
      selectedModel,
      selectedModelDisplayName,
      sourceLang,
      startPrivateWork,
      isPrivateNow,
    ],
  );

  const resumeDocument = useCallback(() => {
    void translateDocument(undefined, undefined, { resume: true });
  }, [translateDocument]);

  // Progress the user can resume (the banner shows it) would be thrown away by a fresh start
  const hasResumableProgress =
    (resumableCheckpoint?.completedChunks.length ?? 0) > 0 && !docOutput && !isTranslatingDoc;
  const restartPending =
    hasResumableProgress && parsedDoc !== null && restartPendingFor === parsedDoc;

  // The question lapses with the progress it is about
  useEffect(() => {
    if (!hasResumableProgress) setRestartPendingFor(null);
  }, [hasResumableProgress]);

  /** Translates the document from the start, asking first when that would discard progress. */
  const startDocumentTranslation = useCallback(() => {
    if (hasResumableProgress) {
      setRestartPendingFor(parsedDoc);
      return;
    }
    void translateDocument();
  }, [hasResumableProgress, parsedDoc, translateDocument]);

  const confirmRestart = useCallback(() => {
    setRestartPendingFor(null);
    void translateDocument();
  }, [translateDocument]);

  const cancelRestart = useCallback(() => {
    setRestartPendingFor(null);
  }, []);

  return {
    parsedDoc,
    isParsingDoc,
    docParseError,
    isTranslatingDoc,
    docProgress,
    docOutput,
    docAppliedSettings,
    /** The output was made in Private Mode, so it stays out of the history even afterwards. */
    docOutputIsPrivate,
    docError,
    /** Personalization signature for the current document and settings ("" without a document). */
    personalizationSignature: currentPersonalizationSignature,
    resumableChunks: resumableCheckpoint?.completedChunks.length ?? 0,
    selectDocumentFile,
    clearDocument,
    translateDocument,
    startDocumentTranslation,
    /** A fresh start waits for the user to confirm discarding the saved progress. */
    restartPending,
    confirmRestart,
    cancelRestart,
    resumeDocument,
    discardCheckpoint,
    stopDocumentTranslate,
  };
}
