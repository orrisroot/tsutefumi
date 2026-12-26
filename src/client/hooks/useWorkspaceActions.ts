import { useCallback, useRef } from "react";
import { MAX_SOURCE_TEXT_CHARS } from "../../shared/constants.ts";
import type { QAPanelHandle } from "../components/QAPanel";
import { useI18n } from "../i18n";
import type { WorkspaceAction, WorkspaceState } from "../state/workspaceState";
import { documentCheckpointStore } from "../storage/documentCheckpointStore";
import { historyStore, isPrivateHistoryId } from "../storage/historyStore";
import { historyWriterFor } from "../storage/historyWriter";
import { personalizationStore } from "../storage/personalizationStore";
import type { HistorySummaryRecord, LLMProvider } from "../types";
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
  workspace: WorkspaceState;
  dispatch: React.Dispatch<WorkspaceAction>;
  privateMode: boolean;
  providers: LLMProvider[];
  activeProvider: LLMProvider | null;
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
  /** The document was translated in Private Mode. */
  docOutputIsPrivate: boolean;
  isTranslatingDoc: boolean;
  /** Starts a document translation from the start, asking first if it would discard progress. */
  startDocumentTranslation: () => void;
  setQaError: (err: string | null) => void;
  resetQaState: () => void;
  sendQuestion: (question: string) => Promise<void>;
  qaPanelRef: React.RefObject<QAPanelHandle | null>;
  setHistories: React.Dispatch<React.SetStateAction<HistorySummaryRecord[]>>;
  onlyFavorites: boolean;
  loadHistories: () => Promise<void>;
  setSidebarOpen: (open: boolean) => void;
}

export function useWorkspaceActions({
  workspace,
  dispatch,
  privateMode,
  providers,
  activeProvider,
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
  docOutputIsPrivate,
  isTranslatingDoc,
  startDocumentTranslation,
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
  const {
    mode: workspaceMode,
    sourceLang,
    targetLang,
    sourceText,
    translatedText,
    currentHistory,
  } = workspace;
  // Bumped whenever the workspace is replaced, so a slower history load that finishes later
  // (click A, then B; or click A, then New) cannot overwrite the newer content.
  const historyLoadSeqRef = useRef(0);

  const handleSubmitCustomInstruction = useCallback(() => {
    if (workspaceMode === "document") {
      if (!parsedDoc || isTranslatingDoc) return;
      startDocumentTranslation();
      return;
    }

    if (!sourceText.trim() || isTranslating) return;
    void executeTranslation({ usePreviousTranslation: false });
  }, [
    workspaceMode,
    parsedDoc,
    isTranslatingDoc,
    startDocumentTranslation,
    sourceText,
    isTranslating,
    executeTranslation,
  ]);

  const handleSendDocumentToTextWorkspace = useCallback(async () => {
    if (!parsedDoc || !docOutput) return;
    const loadSeq = ++historyLoadSeqRef.current;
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
    dispatch({
      type: "documentSentToText",
      sourceText: nextSource,
      translatedText: nextTranslated,
      appliedSettings: transferredSettings,
    });
    setTranslateError(null);
    setQaError(null);

    const historyWriter = historyWriterFor(privateMode || docOutputIsPrivate);
    try {
      const saved = await historyWriter.saveTranslation({
        existing: null,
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
      // Opening another record (or starting anew) while this one was saved wins
      if (loadSeq === historyLoadSeqRef.current) {
        dispatch({
          type: historyWriter.persistent ? "historyRecorded" : "historyKeptInMemory",
          record: saved,
        });
      }
      if (historyWriter.persistent) void loadHistories();
    } catch {
      // Fall back gracefully without blocking mode switch
    }

    dispatch({ type: "modeChanged", mode: "text" });
    qaPanelRef.current?.focusInput();
  }, [
    parsedDoc,
    docOutput,
    resetBackTranslation,
    docAppliedSettings,
    docOutputIsPrivate,
    currentTranslationSettings,
    providers,
    activeProvider,
    markAutoTranslated,
    sourceLang,
    targetLang,
    dispatch,
    setTranslateError,
    setQaError,
    privateMode,
    loadHistories,
    qaPanelRef,
  ]);

  const handleSwapLanguages = useCallback(() => {
    if (isTranslating) return;
    resetBackTranslation();
    markAutoTranslated();
    dispatch({ type: "languagesSwapped" });
    // The translation becomes the source text; its Q&A is cleared
    if (translatedText.trim()) {
      resetQaState();
    }
  }, [
    isTranslating,
    resetBackTranslation,
    markAutoTranslated,
    dispatch,
    translatedText,
    resetQaState,
  ]);

  const handleNewTranslation = useCallback(() => {
    historyLoadSeqRef.current += 1;
    abortTranslation();
    resetBackTranslation();
    markAutoTranslated();
    dispatch({ type: "cleared" });
    setTranslateError(null);
    resetQaState();
  }, [
    abortTranslation,
    resetBackTranslation,
    markAutoTranslated,
    dispatch,
    setTranslateError,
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
        const personalizationSignature = computePersonalizationSignature?.({
          sourceLang: detail.source_lang,
          targetLang: detail.target_lang,
          sourceText: detail.source_text,
          tone: normalizeTonePreset(detail.tone),
        });
        dispatch({ type: "historyOpened", record: detail, personalizationSignature });
        resetQaState();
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
      dispatch,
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
        dispatch({ type: "favoriteChanged", id, isFavorite: updated.is_favorite });
        if (onlyFavorites && !nextValue) {
          void loadHistories();
        }
      } catch {
        // ignore
      }
    },
    [setHistories, dispatch, onlyFavorites, loadHistories],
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
