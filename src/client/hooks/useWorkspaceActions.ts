import { useCallback, useRef } from "react";
import { MAX_SOURCE_TEXT_CHARS } from "../../shared/constants.ts";
import type { QAPanelHandle } from "../components/QAPanel";
import type { WorkspaceMode } from "../components/TranslatorWorkspace";
import { useI18n } from "../i18n";
import { documentCheckpointStore } from "../storage/documentCheckpointStore";
import {
  generateHistoryId,
  historyStore,
  isPrivateHistoryId,
  PRIVATE_HISTORY_ID_PREFIX,
} from "../storage/historyStore";
import { personalizationStore } from "../storage/personalizationStore";
import type {
  HistorySummaryRecord,
  LLMProvider,
  QAMessage,
  TranslationHistoryRecord,
} from "../types";
import type { DocumentTranslationOutput, ParsedDocument } from "../utils/documents";
import {
  normalizeTonePreset,
  type TranslationSettingsSnapshot,
} from "../utils/translationSettings";
import type { ExecuteTranslationOptions } from "./useTextTranslation";

/**
 * Rules and glossary entries keep only their own text once the history they were taken from is
 * deleted: the excerpt and ids pointing at it go too. Failure leaves them as they were.
 */
function forgetDeletedHistories(historyIds: readonly string[]): void {
  if (historyIds.length === 0) return;
  void personalizationStore.forgetHistories(historyIds).catch(() => {});
}

export interface UseWorkspaceActionsParams {
  workspaceMode: WorkspaceMode;
  setWorkspaceMode: (mode: WorkspaceMode) => void;
  privateMode: boolean;
  providers: LLMProvider[];
  activeProvider: LLMProvider | null;
  sourceLang: string;
  setSourceLang: (lang: string) => void;
  targetLang: string;
  setTargetLang: (lang: string) => void;
  sourceText: string;
  setSourceText: (text: string) => void;
  translatedText: string;
  setTranslatedText: (text: string) => void;
  setReasoningText: (text: string) => void;
  setSelectedTone: (tone: string) => void;
  setCustomInstruction: (instruction: string) => void;
  currentHistory: TranslationHistoryRecord | null;
  setCurrentHistory: React.Dispatch<React.SetStateAction<TranslationHistoryRecord | null>>;
  setTextAppliedSettings: (snapshot: TranslationSettingsSnapshot | null) => void;
  currentTranslationSettings: TranslationSettingsSnapshot;
  computePersonalizationSignature?: (params: {
    sourceLang: string;
    targetLang: string;
    sourceText: string;
    tone: string;
  }) => string | undefined;
  isTranslating: boolean;
  setTranslateError: (err: string | null) => void;
  executeTranslation: (options?: ExecuteTranslationOptions) => Promise<void>;
  abortTranslation: () => void;
  markAutoTranslated: (params?: {
    sourceLang: string;
    targetLang: string;
    sourceText: string;
  }) => void;
  resetBackTranslation: () => void;
  parsedDoc: ParsedDocument | null;
  docOutput: DocumentTranslationOutput | null;
  docAppliedSettings: TranslationSettingsSnapshot | null;
  isTranslatingDoc: boolean;
  translateDocument: () => Promise<void>;
  setQaMessages: (messages: QAMessage[]) => void;
  setQaError: (err: string | null) => void;
  resetQaState: (nextMessages?: QAMessage[]) => void;
  sendQuestion: (question: string) => Promise<void>;
  qaPanelRef: React.RefObject<QAPanelHandle | null>;
  setHistories: React.Dispatch<React.SetStateAction<HistorySummaryRecord[]>>;
  onlyFavorites: boolean;
  loadHistories: () => Promise<void>;
  setSidebarOpen: (open: boolean) => void;
}

export function useWorkspaceActions({
  workspaceMode,
  setWorkspaceMode,
  privateMode,
  providers,
  activeProvider,
  sourceLang,
  setSourceLang,
  targetLang,
  setTargetLang,
  sourceText,
  setSourceText,
  translatedText,
  setTranslatedText,
  setReasoningText,
  setSelectedTone,
  setCustomInstruction,
  currentHistory,
  setCurrentHistory,
  setTextAppliedSettings,
  currentTranslationSettings,
  computePersonalizationSignature,
  isTranslating,
  setTranslateError,
  executeTranslation,
  abortTranslation,
  markAutoTranslated,
  resetBackTranslation,
  parsedDoc,
  docOutput,
  docAppliedSettings,
  isTranslatingDoc,
  translateDocument,
  setQaMessages,
  setQaError,
  resetQaState,
  sendQuestion,
  qaPanelRef,
  setHistories,
  onlyFavorites,
  loadHistories,
  setSidebarOpen,
}: UseWorkspaceActionsParams) {
  const { messages } = useI18n();
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  // Bumped whenever the workspace is replaced, so a slower history load that finishes later
  // (click A, then B; or click A, then New) cannot overwrite the newer content.
  const historyLoadSeqRef = useRef(0);

  const handleSelectTone = useCallback(
    (toneId: string) => {
      setSelectedTone(normalizeTonePreset(toneId));
    },
    [setSelectedTone],
  );

  const handleSubmitCustomInstruction = useCallback(() => {
    if (workspaceMode === "document") {
      if (!parsedDoc || isTranslatingDoc) return;
      void translateDocument();
      return;
    }

    if (!sourceText.trim() || isTranslating) return;
    void executeTranslation({ usePreviousTranslation: false });
  }, [
    workspaceMode,
    parsedDoc,
    isTranslatingDoc,
    translateDocument,
    sourceText,
    isTranslating,
    executeTranslation,
  ]);

  const handleSendDocumentToTextWorkspace = useCallback(async () => {
    if (!parsedDoc || !docOutput) return;
    historyLoadSeqRef.current += 1;
    resetBackTranslation();
    const nextSource = parsedDoc.sourcePreview.slice(0, MAX_SOURCE_TEXT_CHARS);
    const nextTranslated = docOutput.previewText;
    const transferredSettings: TranslationSettingsSnapshot =
      docAppliedSettings ?? currentTranslationSettings;
    const transferredProviderName =
      providers.find((p) => p.id === transferredSettings.providerId)?.name ??
      activeProvider?.name ??
      "";
    markAutoTranslated({
      sourceLang,
      targetLang,
      sourceText: nextSource,
    });
    setSourceText(nextSource);
    setTranslatedText(nextTranslated);
    setReasoningText("");
    setTextAppliedSettings(transferredSettings);
    setTranslateError(null);
    setQaError(null);

    if (privateMode) {
      const nowIso = new Date().toISOString();
      const ephemeral: TranslationHistoryRecord = {
        id: `${PRIVATE_HISTORY_ID_PREFIX}${generateHistoryId()}`,
        provider_id: transferredSettings.providerId,
        provider_name: transferredProviderName,
        model_name: transferredSettings.modelName,
        source_lang: transferredSettings.sourceLang,
        target_lang: transferredSettings.targetLang,
        source_text: nextSource,
        translated_text: nextTranslated,
        reasoning_text: "",
        tone: transferredSettings.tone,
        custom_instruction: transferredSettings.customInstruction,
        is_favorite: false,
        qa_messages: [],
        created_at: nowIso,
        updated_at: nowIso,
      };
      setCurrentHistory(ephemeral);
      setQaMessages([]);
    } else {
      try {
        const saved = await historyStore.upsertTranslation({
          saveAsNew: true,
          provider_id: transferredSettings.providerId,
          provider_name: transferredProviderName,
          model_name: transferredSettings.modelName,
          source_lang: transferredSettings.sourceLang,
          target_lang: transferredSettings.targetLang,
          source_text: nextSource,
          translated_text: nextTranslated,
          reasoning_text: "",
          tone: transferredSettings.tone,
          custom_instruction: transferredSettings.customInstruction,
        });
        setCurrentHistory(saved);
        setQaMessages(saved.qa_messages);
        void loadHistories();
      } catch {
        // Fall back gracefully without blocking mode switch
      }
    }

    setWorkspaceMode("text");
    qaPanelRef.current?.focusInput();
  }, [
    parsedDoc,
    docOutput,
    resetBackTranslation,
    docAppliedSettings,
    currentTranslationSettings,
    providers,
    activeProvider,
    markAutoTranslated,
    sourceLang,
    targetLang,
    setSourceText,
    setTranslatedText,
    setReasoningText,
    setTextAppliedSettings,
    setTranslateError,
    setQaError,
    privateMode,
    setCurrentHistory,
    setQaMessages,
    loadHistories,
    setWorkspaceMode,
    qaPanelRef,
  ]);

  const handleSwapLanguages = useCallback(() => {
    if (isTranslating) return;
    resetBackTranslation();
    markAutoTranslated();
    const prevSource = sourceLang;
    const prevTarget = targetLang;
    const nextSource = prevTarget;
    const nextTarget = prevSource === "auto" ? (prevTarget === "ja" ? "en" : "ja") : prevSource;

    setSourceLang(nextSource);
    setTargetLang(nextTarget);

    if (translatedText.trim()) {
      setSourceText(translatedText.slice(0, MAX_SOURCE_TEXT_CHARS));
      setTranslatedText("");
      setReasoningText("");
      setCurrentHistory(null);
      setTextAppliedSettings(null);
      resetQaState([]);
    }
  }, [
    isTranslating,
    resetBackTranslation,
    markAutoTranslated,
    sourceLang,
    targetLang,
    setSourceLang,
    setTargetLang,
    translatedText,
    setSourceText,
    setTranslatedText,
    setReasoningText,
    setCurrentHistory,
    setTextAppliedSettings,
    resetQaState,
  ]);

  const handleNewTranslation = useCallback(() => {
    historyLoadSeqRef.current += 1;
    abortTranslation();
    resetBackTranslation();
    markAutoTranslated();
    setSourceText("");
    setTranslatedText("");
    setReasoningText("");
    setSelectedTone("standard");
    setCustomInstruction("");
    setTranslateError(null);
    setCurrentHistory(null);
    setTextAppliedSettings(null);
    resetQaState([]);
  }, [
    abortTranslation,
    resetBackTranslation,
    markAutoTranslated,
    setSourceText,
    setTranslatedText,
    setReasoningText,
    setSelectedTone,
    setCustomInstruction,
    setTranslateError,
    setCurrentHistory,
    setTextAppliedSettings,
    resetQaState,
  ]);

  const handleSelectHistory = useCallback(
    async (id: string) => {
      const loadSeq = ++historyLoadSeqRef.current;
      abortTranslation();
      resetBackTranslation();
      setTranslateError(null);
      setQaError(null);
      try {
        const detail = await historyStore.get(id);
        if (loadSeq !== historyLoadSeqRef.current) return;
        if (!detail) {
          setTranslateError(messagesRef.current.app.historyNotFound);
          void loadHistories();
          return;
        }
        markAutoTranslated({
          sourceLang: detail.source_lang,
          targetLang: detail.target_lang,
          sourceText: detail.source_text,
        });
        const normalizedTone = normalizeTonePreset(detail.tone);
        setCurrentHistory(detail);
        setWorkspaceMode("text");
        setSourceLang(detail.source_lang);
        setTargetLang(detail.target_lang);
        setSourceText(detail.source_text);
        setTranslatedText(detail.translated_text);
        setReasoningText(detail.reasoning_text || "");
        setSelectedTone(normalizedTone);
        setCustomInstruction(detail.custom_instruction || "");
        const loadedPersonalizationSignature = computePersonalizationSignature
          ? computePersonalizationSignature({
              sourceLang: detail.source_lang,
              targetLang: detail.target_lang,
              sourceText: detail.source_text,
              tone: normalizedTone,
            })
          : undefined;
        setTextAppliedSettings({
          providerId: detail.provider_id,
          modelName: detail.model_name,
          sourceLang: detail.source_lang,
          targetLang: detail.target_lang,
          tone: normalizedTone,
          customInstruction: detail.custom_instruction || "",
          ...(loadedPersonalizationSignature !== undefined
            ? { personalizationSignature: loadedPersonalizationSignature }
            : {}),
        });
        resetQaState(detail.qa_messages || []);
        if (window.innerWidth < 1024) {
          setSidebarOpen(false);
        }
      } catch (err) {
        if (loadSeq !== historyLoadSeqRef.current) return;
        setTranslateError(
          err instanceof Error ? err.message : messagesRef.current.app.historyLoadFailed,
        );
      }
    },
    [
      abortTranslation,
      resetBackTranslation,
      setTranslateError,
      setQaError,
      loadHistories,
      markAutoTranslated,
      setCurrentHistory,
      setWorkspaceMode,
      setSourceLang,
      setTargetLang,
      setSourceText,
      setTranslatedText,
      setReasoningText,
      setSelectedTone,
      setCustomInstruction,
      setTextAppliedSettings,
      computePersonalizationSignature,
      resetQaState,
      setSidebarOpen,
    ],
  );

  const handleToggleFavorite = useCallback(
    async (id: string, nextValue: boolean) => {
      if (isPrivateHistoryId(id)) return;
      try {
        const updated = await historyStore.toggleFavorite(id, nextValue);
        if (!updated) return;
        setHistories((prev) =>
          prev.map((h) => (h.id === id ? { ...h, is_favorite: updated.is_favorite } : h)),
        );
        if (currentHistory?.id === id) {
          setCurrentHistory((prev) =>
            prev ? { ...prev, is_favorite: updated.is_favorite } : null,
          );
        }
        if (onlyFavorites && !nextValue) {
          void loadHistories();
        }
      } catch {
        // ignore
      }
    },
    [setHistories, currentHistory?.id, setCurrentHistory, onlyFavorites, loadHistories],
  );

  const handleDeleteHistory = useCallback(
    async (id: string) => {
      try {
        await historyStore.delete(id);
        forgetDeletedHistories([id]);
        if (currentHistory?.id === id) {
          handleNewTranslation();
        }
        void loadHistories();
      } catch {
        // ignore
      }
    },
    [currentHistory?.id, handleNewTranslation, loadHistories],
  );

  const handleClearHistories = useCallback(
    async (keepFavorites: boolean) => {
      try {
        const { deletedIds } = await historyStore.clear(keepFavorites);
        forgetDeletedHistories(deletedIds);
        // Saved progress of unfinished document translations holds document text too
        documentCheckpointStore.clearAll();
        if (
          currentHistory &&
          !isPrivateHistoryId(currentHistory.id) &&
          (!keepFavorites || !currentHistory.is_favorite)
        ) {
          handleNewTranslation();
        }
        void loadHistories();
      } catch {
        // ignore
      }
    },
    [currentHistory, handleNewTranslation, loadHistories],
  );

  const handleFocusQA = useCallback(() => {
    qaPanelRef.current?.focusInput();
  }, [qaPanelRef]);

  const handleAskSelection = useCallback(
    (question: string) => {
      void sendQuestion(question);
      qaPanelRef.current?.scrollIntoView();
    },
    [sendQuestion, qaPanelRef],
  );

  return {
    handleSelectTone,
    handleSubmitCustomInstruction,
    handleSendDocumentToTextWorkspace,
    handleSwapLanguages,
    handleNewTranslation,
    handleSelectHistory,
    handleToggleFavorite,
    handleDeleteHistory,
    handleClearHistories,
    handleFocusQA,
    handleAskSelection,
  };
}
