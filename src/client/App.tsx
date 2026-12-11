import { AlertCircle, Server } from "lucide-react";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DisclaimerModal } from "./components/DisclaimerModal";
import { ModalErrorBoundary } from "./components/ErrorBoundary";
import { Footer } from "./components/Footer";
import { Header } from "./components/Header";
import { HistorySidebar } from "./components/HistorySidebar";
import { preloadMarkdownPreview } from "./components/LazyMarkdownPreview";
import { QAPanel, type QAPanelHandle, type QAPersonalizationProps } from "./components/QAPanel";
import { TranslatorWorkspace, type WorkspaceMode } from "./components/TranslatorWorkspace";
import { useBackTranslation } from "./hooks/useBackTranslation";
import { useDocumentTranslation } from "./hooks/useDocumentTranslation";
import { useHistoryManager } from "./hooks/useHistoryManager";
import { usePersonalization } from "./hooks/usePersonalization";
import { usePersonalizationModalState } from "./hooks/usePersonalizationModalState";
import { useProviders } from "./hooks/useProviders";
import { useQaAutoSuggest } from "./hooks/useQaAutoSuggest";
import { useQaChat } from "./hooks/useQaChat";
import { useTextTranslation } from "./hooks/useTextTranslation";
import { useWorkspaceActions } from "./hooks/useWorkspaceActions";
import { useI18n } from "./i18n";
import { documentCheckpointStore } from "./storage/documentCheckpointStore";
import { isPrivateHistoryId } from "./storage/historyStore";
import type {
  ExtractedRuleCandidate,
  PromptGlossaryEntry,
  PromptPreferenceRule,
  TranslationHistoryRecord,
} from "./types";
import { lazyWithPreload, runWhenIdle } from "./utils/lazyWithPreload";
import {
  buildPersonalizationSignature,
  containsGlossaryTerm,
  selectApplicablePreferenceRules,
  selectMatchingGlossaryTerms,
} from "./utils/personalizationPrompt";
import {
  loadCustomInstructionPreference,
  loadPrivateModePreference,
  loadSidebarOpenPreference,
  loadSourceLangPreference,
  loadTargetLangPreference,
  loadThemePreference,
  loadTonePreference,
  loadWorkspaceModePreference,
  STORAGE_KEYS,
  saveCustomInstructionPreference,
  savePrivateModePreference,
  saveSidebarOpenPreference,
  saveSourceLangPreference,
  saveTargetLangPreference,
  saveThemePreference,
  saveTonePreference,
  saveWorkspaceModePreference,
} from "./utils/preferences";
import {
  getStaleTranslationSettings,
  normalizeTonePreset,
  type TranslationSettingsSnapshot,
} from "./utils/translationSettings";

// Modals opened on demand are split out of the initial bundle and fetched once idle.
const personalizationModalChunk = lazyWithPreload(() =>
  import("./components/PersonalizationModal").then((m) => m.PersonalizationModal),
);
const saveMarkdownModalChunk = lazyWithPreload(() =>
  import("./components/SaveMarkdownModal").then((m) => m.SaveMarkdownModal),
);
const PersonalizationModal = personalizationModalChunk.Component;
const SaveMarkdownModal = saveMarkdownModalChunk.Component;

const EMPTY_PROMPT_PREFERENCES: PromptPreferenceRule[] = [];
const EMPTY_PROMPT_GLOSSARY: PromptGlossaryEntry[] = [];

export function App() {
  const { messages, localizeLanguage, localizeTone } = useI18n();

  // App theme, privacy & layout
  const [darkMode, setDarkMode] = useState<boolean>(() => loadThemePreference());
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => loadSidebarOpenPreference());
  const [privateMode, setPrivateMode] = useState<boolean>(() => loadPrivateModePreference());
  const privateModeRef = useRef(privateMode);
  privateModeRef.current = privateMode;

  // Providers & backend metadata
  const {
    meta,
    backendError,
    initialized,
    providers,
    activeProvider,
    selectedModel,
    availableModels,
    loadingModels,
    modelNotice,
    selectProvider,
    selectModel,
    refreshModels,
  } = useProviders();

  const selectedModelDisplayName = useMemo(() => {
    const activeId = selectedModel || activeProvider?.default_model || "";
    if (!activeId) return "";
    const matched =
      availableModels.find((m) => m.id === activeId) ??
      activeProvider?.models.find((m) => m.id === activeId);
    return matched?.name || matched?.id || activeId;
  }, [availableModels, activeProvider, selectedModel]);

  // Sidebar histories (lightweight summaries persisted in browser IndexedDB)
  const {
    histories,
    setHistories,
    historyTotal,
    usingMemoryFallback,
    loadingHistories,
    searchQuery,
    setSearchQuery,
    onlyFavorites,
    setOnlyFavorites,
    loadHistories,
    fetchFullHistoriesForExport,
  } = useHistoryManager();

  // Shared workspace state read across text, back-translation, document, and Q&A hooks
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>(() =>
    loadWorkspaceModePreference(),
  );
  const [sourceLang, setSourceLang] = useState(() => loadSourceLangPreference());
  const [targetLang, setTargetLang] = useState(() => loadTargetLangPreference());
  const [sourceText, setSourceText] = useState("");
  const [translatedText, setTranslatedText] = useState("");
  const [reasoningText, setReasoningText] = useState("");
  const [selectedTone, setSelectedTone] = useState(() => loadTonePreference());
  const [customInstruction, setCustomInstruction] = useState(() =>
    loadCustomInstructionPreference(),
  );
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [disclaimerModalOpen, setDisclaimerModalOpen] = useState(false);
  const personalizationModal = usePersonalizationModalState();
  const [extractSavedNotice, setExtractSavedNotice] = useState<{
    historyId: string | null;
    count: number;
  } | null>(null);
  const [currentHistory, setCurrentHistory] = useState<TranslationHistoryRecord | null>(null);
  const [textAppliedSettings, setTextAppliedSettings] =
    useState<TranslationSettingsSnapshot | null>(null);

  const qaPanelRef = useRef<QAPanelHandle | null>(null);

  // Fetch on-demand chunks after the first paint: later opens are instant, and an open
  // tab is unlikely to request chunks that a newer deployment has already removed.
  useEffect(
    () =>
      runWhenIdle(() => {
        void preloadMarkdownPreview();
        void personalizationModalChunk.preload();
        void saveMarkdownModalChunk.preload();
      }),
    [],
  );
  const currentHistoryIdRef = useRef<string | null>(null);

  useEffect(() => {
    currentHistoryIdRef.current = currentHistory?.id ?? null;
  }, [currentHistory]);

  // Theme sync
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
    saveThemePreference(darkMode);
  }, [darkMode]);

  // Persist layout & workspace preferences in localStorage
  useEffect(() => {
    saveSidebarOpenPreference(sidebarOpen);
  }, [sidebarOpen]);

  useEffect(() => {
    savePrivateModePreference(privateMode);
    if (privateMode) {
      documentCheckpointStore.clearAll();
    }
  }, [privateMode]);

  // Private mode is one setting for the whole browser: follow changes made in other tabs, so a
  // tab left open does not keep saving history after private mode was turned on elsewhere.
  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEYS.privateMode || event.key === null) {
        setPrivateMode(loadPrivateModePreference());
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  useEffect(() => {
    saveWorkspaceModePreference(workspaceMode);
  }, [workspaceMode]);

  useEffect(() => {
    saveSourceLangPreference(sourceLang);
  }, [sourceLang]);

  useEffect(() => {
    saveTargetLangPreference(targetLang);
  }, [targetLang]);

  useEffect(() => {
    saveTonePreference(selectedTone);
  }, [selectedTone]);

  // Saves only edits made outside private mode: reading the mode through a ref keeps text typed
  // during private mode from being saved when private mode is turned off.
  useEffect(() => {
    if (!privateModeRef.current) {
      saveCustomInstructionPreference(customInstruction);
    }
  }, [customInstruction]);

  const handleToggleSidebar = useCallback(() => {
    setSidebarOpen((prev) => !prev);
  }, []);

  const handleToggleDarkMode = useCallback(() => {
    setDarkMode((prev) => !prev);
  }, []);

  const handleTogglePrivateMode = useCallback(() => {
    setPrivateMode((prev) => !prev);
  }, []);

  const handleCloseSidebar = useCallback(() => {
    setSidebarOpen(false);
  }, []);

  const handleOpenDisclaimer = useCallback(() => {
    setDisclaimerModalOpen(true);
  }, []);

  const handleCloseSaveModal = useCallback(() => setSaveModalOpen(false), []);

  const handleCloseDisclaimer = useCallback(() => {
    setDisclaimerModalOpen(false);
  }, []);

  // Personalization rules, glossaries, profiles, extraction & consolidation (IndexedDB v2)
  const {
    profiles,
    activeProfileIds,
    preferenceRules,
    glossaryEntries,
    autoSuggestEnabled,
    dismissedSuggestions,
    loadingRules,
    usingMemoryFallback: personalizationMemoryFallback,
    personalizationEnabled,
    togglePersonalizationEnabled,
    profileActions,
    ruleActions,
    glossaryActions,
    backupActions,
    consolidation,
    setAutoSuggestEnabled,
    dismissAutoSuggestKey,
    saveExtractedCandidates,
    isExtracting,
    extractReasoning,
    extractCandidates,
    extractError,
    extractCompleted,
    runExtraction,
    stopExtraction,
    clearExtraction,
  } = usePersonalization({
    activeProvider,
    selectedModel,
    privateMode,
    currentHistoryId: currentHistory?.id ?? null,
  });

  const activeHistoryId = currentHistory?.id ?? null;
  const extractSavedNoticeCount =
    !privateMode && extractSavedNotice && extractSavedNotice.historyId === activeHistoryId
      ? extractSavedNotice.count
      : 0;

  // Clear saved banner when navigating away from the history item where it was created
  const prevHistoryIdForNoticeRef = useRef<string | null>(activeHistoryId);
  useEffect(() => {
    if (prevHistoryIdForNoticeRef.current !== activeHistoryId) {
      prevHistoryIdForNoticeRef.current = activeHistoryId;
      setExtractSavedNotice(null);
    }
  }, [activeHistoryId]);

  const resolveTranslatePreferences = useCallback(
    (params: { sourceLang: string; targetLang: string; sourceText: string; tone: string }) =>
      selectApplicablePreferenceRules({
        rules: preferenceRules,
        activeProfileIds,
        target: "translate",
        sourceLang: params.sourceLang,
        targetLang: params.targetLang,
        sourceText: params.sourceText,
        tone: params.tone,
        enabled: personalizationEnabled,
        privateMode,
      }),
    [preferenceRules, activeProfileIds, personalizationEnabled, privateMode],
  );

  const resolveTranslateGlossary = useCallback(
    (params: { sourceLang: string; targetLang: string; sourceText: string; tone: string }) =>
      selectMatchingGlossaryTerms({
        entries: glossaryEntries,
        activeProfileIds,
        sourceLang: params.sourceLang,
        targetLang: params.targetLang,
        sourceText: params.sourceText,
        tone: params.tone,
        enabled: personalizationEnabled,
        privateMode,
      }),
    [glossaryEntries, activeProfileIds, personalizationEnabled, privateMode],
  );

  const computeTranslatePersonalizationSignature = useCallback(
    (params: { sourceLang: string; targetLang: string; sourceText: string; tone: string }) =>
      buildPersonalizationSignature(
        resolveTranslatePreferences(params),
        resolveTranslateGlossary(params),
      ),
    [resolveTranslatePreferences, resolveTranslateGlossary],
  );

  const computeHistoryPersonalizationSignature = useCallback(
    (params: { sourceLang: string; targetLang: string; sourceText: string; tone: string }) =>
      loadingRules ? undefined : computeTranslatePersonalizationSignature(params),
    [loadingRules, computeTranslatePersonalizationSignature],
  );

  // Derive Q&A preferences & glossary strictly from currentHistory so typing in sourceText never
  // invalidates QAPanel's React.memo boundary.
  const activeQaPreferences = useMemo(() => {
    if (!currentHistory) return EMPTY_PROMPT_PREFERENCES;
    return selectApplicablePreferenceRules({
      rules: preferenceRules,
      activeProfileIds,
      target: "qa",
      sourceLang: currentHistory.source_lang,
      targetLang: currentHistory.target_lang,
      sourceText: currentHistory.source_text,
      tone: currentHistory.tone,
      enabled: personalizationEnabled,
      privateMode,
    });
  }, [currentHistory, preferenceRules, activeProfileIds, personalizationEnabled, privateMode]);

  const activeQaGlossary = useMemo(() => {
    if (!currentHistory) return EMPTY_PROMPT_GLOSSARY;
    return selectMatchingGlossaryTerms({
      entries: glossaryEntries,
      activeProfileIds,
      sourceLang: currentHistory.source_lang,
      targetLang: currentHistory.target_lang,
      sourceText: currentHistory.source_text,
      tone: currentHistory.tone,
      enabled: personalizationEnabled,
      privateMode,
    });
  }, [currentHistory, glossaryEntries, activeProfileIds, personalizationEnabled, privateMode]);

  const enabledPersonalizationItemCount = useMemo(() => {
    const activeSet = new Set(activeProfileIds);
    const activeRules = preferenceRules.filter(
      (r) => r.enabled && activeSet.has(r.profile_id),
    ).length;
    const activeGlossary = glossaryEntries.filter(
      (g) => g.enabled && activeSet.has(g.profile_id),
    ).length;
    return activeRules + activeGlossary;
  }, [preferenceRules, glossaryEntries, activeProfileIds]);

  // Auxiliary back-translation verification
  const {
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
  } = useBackTranslation({
    activeProvider,
    selectedModel,
    sourceLang,
    targetLang,
    sourceText,
    translatedText,
  });

  // Document translation workflow (with resumable session checkpoints when not in Private Mode)
  const {
    parsedDoc,
    isParsingDoc,
    docParseError,
    isTranslatingDoc,
    docProgress,
    docOutput,
    docAppliedSettings,
    docError,
    personalizationSignature: docPersonalizationSignature,
    resumableChunks,
    selectDocumentFile,
    clearDocument,
    translateDocument,
    resumeDocument,
    discardCheckpoint,
    stopDocumentTranslate,
  } = useDocumentTranslation({
    activeProvider,
    selectedModel,
    selectedModelDisplayName,
    sourceLang,
    targetLang,
    selectedTone,
    customInstruction,
    resolvePreferences: resolveTranslatePreferences,
    resolveGlossary: resolveTranslateGlossary,
    privateMode,
  });

  // Scoped follow-up Q&A chat
  const refreshHistoriesSync = useCallback(() => {
    void loadHistories();
  }, [loadHistories]);

  const {
    qaMessages,
    setQaMessages,
    isQaStreaming,
    qaStreamingAnswer,
    qaStreamingReasoning,
    qaError,
    setQaError,
    qaDraftQuestion,
    sendQuestion,
    stopQaStreaming,
    clearQA,
    prefillDraftQuestion,
    resetQaState,
  } = useQaChat({
    currentHistory,
    currentHistoryIdRef,
    activeProvider,
    selectedModel,
    activePreferences: activeQaPreferences,
    activeGlossary: activeQaGlossary,
    privateMode,
    onUpdateCurrentHistory: setCurrentHistory,
    onRefreshHistories: refreshHistoriesSync,
  });

  // Primary text translation streaming & debounced auto-translate
  const {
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
  } = useTextTranslation({
    workspaceMode,
    activeProvider,
    selectedModel,
    sourceLang,
    targetLang,
    sourceText,
    translatedText,
    selectedTone,
    customInstruction,
    resolvePreferences: resolveTranslatePreferences,
    resolveGlossary: resolveTranslateGlossary,
    privateMode,
    currentHistory,
    onSetTranslatedText: setTranslatedText,
    onSetReasoningText: setReasoningText,
    onSetCurrentHistory: setCurrentHistory,
    onSetAppliedSettings: setTextAppliedSettings,
    onSetQaMessages: setQaMessages,
    onResetBackTranslation: resetBackTranslation,
    onResetQaState: resetQaState,
    onRefreshHistories: refreshHistoriesSync,
  });

  const currentModelId = selectedModel || activeProvider?.default_model || "";

  // Use the displayed translation's source text for stale-settings comparison so editing
  // live source text under sourceLang="auto" never falsely triggers a personalization notice.
  const staleReferenceSourceText = currentHistory?.source_text ?? sourceText;
  const textPersonalizationSignature = useMemo(
    () =>
      computeTranslatePersonalizationSignature({
        sourceLang,
        targetLang,
        sourceText: staleReferenceSourceText,
        tone: normalizeTonePreset(selectedTone),
      }),
    [
      computeTranslatePersonalizationSignature,
      sourceLang,
      targetLang,
      staleReferenceSourceText,
      selectedTone,
    ],
  );

  const currentTranslationSettings = useMemo<TranslationSettingsSnapshot>(
    () => ({
      providerId: activeProvider?.id ?? "",
      modelId: currentModelId || undefined,
      modelName: selectedModelDisplayName,
      sourceLang,
      targetLang,
      tone: normalizeTonePreset(selectedTone),
      customInstruction,
      personalizationSignature: textPersonalizationSignature,
    }),
    [
      activeProvider?.id,
      currentModelId,
      selectedModelDisplayName,
      sourceLang,
      targetLang,
      selectedTone,
      customInstruction,
      textPersonalizationSignature,
    ],
  );

  const currentDocTranslationSettings = useMemo<TranslationSettingsSnapshot>(
    () => ({
      ...currentTranslationSettings,
      personalizationSignature: docPersonalizationSignature,
    }),
    [currentTranslationSettings, docPersonalizationSignature],
  );

  const textStaleSettings = useMemo(
    () =>
      translatedText && !isTranslating && !isAutoTranslatePending
        ? getStaleTranslationSettings(textAppliedSettings, currentTranslationSettings)
        : [],
    [
      translatedText,
      isTranslating,
      isAutoTranslatePending,
      textAppliedSettings,
      currentTranslationSettings,
    ],
  );

  const docStaleSettings = useMemo(
    () =>
      docOutput && !isTranslatingDoc
        ? getStaleTranslationSettings(docAppliedSettings, currentDocTranslationSettings)
        : [],
    [docOutput, isTranslatingDoc, docAppliedSettings, currentDocTranslationSettings],
  );

  const {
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
  } = useWorkspaceActions({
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
    computePersonalizationSignature: computeHistoryPersonalizationSignature,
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
  });

  const localizedSourceLanguages = useMemo(
    () => meta.source_languages.map(localizeLanguage),
    [meta.source_languages, localizeLanguage],
  );
  const localizedTargetLanguages = useMemo(
    () => meta.target_languages.map(localizeLanguage),
    [meta.target_languages, localizeLanguage],
  );
  const localizedTones = useMemo(() => meta.tones.map(localizeTone), [meta.tones, localizeTone]);
  const localizedQaSuggestions = useMemo(
    () =>
      messages.qa.suggestions.length > 0 ? messages.qa.suggestions : meta.quick_qa_suggestions,
    [messages.qa.suggestions, meta.quick_qa_suggestions],
  );

  const activeModelLabel = currentHistory?.model_name
    ? `${currentHistory.provider_name ? `${currentHistory.provider_name} / ` : ""}${currentHistory.model_name}`
    : activeProvider
      ? `${activeProvider.name}${selectedModelDisplayName ? ` / ${selectedModelDisplayName}` : ""}`
      : "";

  const activeSourceLangLabel =
    localizedSourceLanguages.find((l) => l.code === sourceLang)?.label ?? sourceLang;
  const activeTargetLangLabel =
    localizedTargetLanguages.find((l) => l.code === targetLang)?.label ?? targetLang;
  const activeToneLabel = localizedTones.find((t) => t.id === selectedTone)?.label ?? selectedTone;

  const canFavoriteCurrent = currentHistory !== null && !isPrivateHistoryId(currentHistory.id);

  const handleSelectHistorySync = useCallback(
    (id: string) => {
      void handleSelectHistory(id);
    },
    [handleSelectHistory],
  );

  const handleToggleFavoriteSync = useCallback(
    (id: string, val: boolean) => {
      void handleToggleFavorite(id, val);
    },
    [handleToggleFavorite],
  );

  const handleDeleteHistorySync = useCallback(
    (id: string) => {
      void handleDeleteHistory(id);
    },
    [handleDeleteHistory],
  );

  const handleClearHistoriesSync = useCallback(
    (keepFav: boolean) => {
      void handleClearHistories(keepFav);
    },
    [handleClearHistories],
  );

  const handleSendQuestionSync = useCallback(
    (q: string) => {
      void sendQuestion(q);
    },
    [sendQuestion],
  );

  const handleClearQaSync = useCallback(() => {
    clearExtraction();
    setExtractSavedNotice(null);
    void clearQA();
  }, [clearQA, clearExtraction]);

  const startExtraction = useCallback(
    (origin: "qa_extract" | "qa_auto") => {
      setExtractSavedNotice(null);
      void runExtraction(currentHistory, qaMessages, { origin });
    },
    [runExtraction, currentHistory, qaMessages],
  );

  const handleExtractPreferencesSync = useCallback(
    () => startExtraction("qa_extract"),
    [startExtraction],
  );

  const handleStartAutoExtraction = useCallback(
    () => startExtraction("qa_auto"),
    [startExtraction],
  );

  const handleSaveExtractedPreferences = useCallback(
    async (selected: ExtractedRuleCandidate[], profileId?: string): Promise<number> => {
      const historyId = currentHistory?.id ?? null;
      const saved = await saveExtractedCandidates(selected, { historyId, profileId });
      if (saved.totalSaved > 0) {
        setExtractSavedNotice({ historyId, count: saved.totalSaved });
      }
      return saved.totalSaved;
    },
    [saveExtractedCandidates, currentHistory?.id],
  );

  const handleDismissSavedNotice = useCallback(() => {
    setExtractSavedNotice(null);
  }, []);

  const openPersonalizationModal = personalizationModal.open;

  const handleRememberSelection = useCallback(
    (excerpt: string) => {
      if (privateMode || isPrivateHistoryId(currentHistory?.id)) return;
      const refSource = currentHistory?.source_text ?? sourceText;
      const normalizedRef = refSource.normalize("NFKC");
      const appearsInSource = containsGlossaryTerm(
        normalizedRef,
        normalizedRef.toLowerCase(),
        excerpt,
        false,
      );
      const effectiveSourceLang =
        (currentHistory?.source_lang ?? sourceLang) === "auto"
          ? null
          : (currentHistory?.source_lang ?? sourceLang);
      const effectiveTargetLang = currentHistory?.target_lang ?? targetLang;
      const safeHistoryId =
        currentHistory?.id && !isPrivateHistoryId(currentHistory.id) ? currentHistory.id : null;

      openPersonalizationModal(true, {
        tab: "glossary",
        glossaryPrefill: {
          sourceTerm: appearsInSource ? excerpt : "",
          targetTerm: appearsInSource ? "" : excerpt,
          doNotTranslate: appearsInSource,
          sourceLang: effectiveSourceLang,
          targetLang: effectiveTargetLang,
          origin: "selection",
          provenance: {
            ...(safeHistoryId ? { history_id: safeHistoryId } : {}),
            snippet: excerpt,
          },
        },
      });
    },
    [privateMode, currentHistory, sourceText, sourceLang, targetLang, openPersonalizationModal],
  );

  // Opt-in auto-suggest banner for the latest completed Q&A exchange
  const autoSuggest = useQaAutoSuggest({
    enabled: autoSuggestEnabled,
    privateMode,
    history: currentHistory,
    qaMessages,
    busy:
      isQaStreaming ||
      isExtracting ||
      extractCompleted ||
      Boolean(extractError) ||
      extractSavedNoticeCount > 0,
    dismissedKeys: dismissedSuggestions,
    dismissKey: dismissAutoSuggestKey,
    setEnabled: setAutoSuggestEnabled,
    startExtraction: handleStartAutoExtraction,
  });

  const qaPersonalizationProps = useMemo<QAPersonalizationProps>(
    () => ({
      privateMode,
      isExtracting,
      extractReasoning,
      extractCandidates,
      extractError,
      extractCompleted,
      savedNoticeCount: extractSavedNoticeCount,
      showAutoSuggestBanner: autoSuggest.showBanner,
      profiles,
      activeProfileIds,
      languages: localizedTargetLanguages,
      tones: localizedTones,
      onExtract: handleExtractPreferencesSync,
      onAcceptAutoSuggest: autoSuggest.accept,
      onDismissAutoSuggest: autoSuggest.dismiss,
      onDisableAutoSuggest: autoSuggest.disable,
      onStopExtract: stopExtraction,
      onDismissExtract: clearExtraction,
      onSaveExtracted: handleSaveExtractedPreferences,
      onDismissSavedNotice: handleDismissSavedNotice,
      onOpenManage: openPersonalizationModal,
    }),
    [
      privateMode,
      isExtracting,
      extractReasoning,
      extractCandidates,
      extractError,
      extractCompleted,
      extractSavedNoticeCount,
      autoSuggest.showBanner,
      autoSuggest.accept,
      autoSuggest.dismiss,
      autoSuggest.disable,
      profiles,
      activeProfileIds,
      localizedTargetLanguages,
      localizedTones,
      handleExtractPreferencesSync,
      stopExtraction,
      clearExtraction,
      handleSaveExtractedPreferences,
      handleDismissSavedNotice,
      openPersonalizationModal,
    ],
  );

  return (
    <div className="relative min-h-screen text-slate-900 dark:text-slate-100">
      <div aria-hidden="true" className="app-backdrop" />
      <div className="relative z-10">
        <Header
          providers={providers}
          activeProvider={activeProvider}
          selectedModel={selectedModel}
          availableModels={availableModels}
          loadingModels={loadingModels}
          sidebarOpen={sidebarOpen}
          darkMode={darkMode}
          privateMode={privateMode}
          personalizationEnabled={personalizationEnabled}
          personalizationActiveCount={enabledPersonalizationItemCount}
          onToggleSidebar={handleToggleSidebar}
          onToggleDarkMode={handleToggleDarkMode}
          onTogglePrivateMode={handleTogglePrivateMode}
          onOpenPersonalization={personalizationModal.openDefault}
          onSelectProvider={selectProvider}
          onSelectModel={selectModel}
          onRefreshModels={refreshModels}
        />

        <div className="flex w-full">
          <HistorySidebar
            open={sidebarOpen}
            histories={histories}
            total={historyTotal}
            loading={loadingHistories}
            selectedHistoryId={currentHistory?.id ?? null}
            searchQuery={searchQuery}
            onlyFavorites={onlyFavorites}
            privateMode={privateMode}
            usingMemoryFallback={usingMemoryFallback}
            languages={localizedSourceLanguages}
            tones={localizedTones}
            onClose={handleCloseSidebar}
            onSearchChange={setSearchQuery}
            onOnlyFavoritesChange={setOnlyFavorites}
            onSelectHistory={handleSelectHistorySync}
            onNewTranslation={handleNewTranslation}
            onToggleFavorite={handleToggleFavoriteSync}
            onDeleteHistory={handleDeleteHistorySync}
            onClearHistories={handleClearHistoriesSync}
            onFetchFullHistories={fetchFullHistoriesForExport}
          />

          <main className="flex min-h-[calc(100vh-3rem)] min-w-0 flex-1 flex-col px-4 pt-3 pb-4 sm:px-6 lg:px-8 2xl:px-10">
            <div className="w-full flex-1 space-y-4">
              {/* Backend connection error banner */}
              {backendError && (
                <div className="flex items-start gap-2.5 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <p className="font-semibold">{messages.app.backendErrorTitle}</p>
                    <p className="mt-0.5">{backendError}</p>
                  </div>
                </div>
              )}

              {/* Empty providers notice (managed on backend) */}
              {initialized && !backendError && providers.length === 0 && (
                <div className="flex items-start gap-3 rounded-2xl border border-amber-200/80 bg-amber-50/80 px-4 py-3.5 dark:border-amber-900/60 dark:bg-amber-950/30">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-white">
                    <Server className="h-4 w-4" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-amber-950 dark:text-amber-200">
                      {messages.app.noProvidersTitle}
                    </p>
                    <p className="mt-0.5 text-xs text-amber-800 dark:text-amber-300/90">
                      {messages.app.noProvidersBodyBeforeFile}
                      <code className="rounded bg-amber-200/60 px-1 py-0.5 dark:bg-amber-900/60">
                        providers.json
                      </code>
                      {messages.app.noProvidersBodyBetween}
                      <code className="rounded bg-amber-200/60 px-1 py-0.5 dark:bg-amber-900/60">
                        LLM_PROVIDERS_JSON
                      </code>
                      {messages.app.noProvidersBodyAfterEnv}
                    </p>
                  </div>
                </div>
              )}

              {/* Subtle warning when model discovery fails for selected provider */}
              {modelNotice && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-200/80 bg-amber-50/70 px-3.5 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">
                  <span className="flex items-center gap-2">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span>{modelNotice}</span>
                  </span>
                  {activeProvider?.discover_models && (
                    <button
                      type="button"
                      onClick={refreshModels}
                      className="shrink-0 font-semibold underline-offset-2 hover:underline"
                    >
                      {messages.app.retry}
                    </button>
                  )}
                </div>
              )}

              {/* Main Translation Card (Translate + Document + Tone Adjustment) */}
              <TranslatorWorkspace
                workspaceMode={workspaceMode}
                onWorkspaceModeChange={setWorkspaceMode}
                languages={{
                  sourceOptions: localizedSourceLanguages,
                  targetOptions: localizedTargetLanguages,
                  sourceLang,
                  targetLang,
                  onSourceChange: setSourceLang,
                  onTargetChange: setTargetLang,
                  onSwap: handleSwapLanguages,
                }}
                translation={{
                  sourceText,
                  translatedText,
                  reasoningText,
                  isStreaming: isTranslating,
                  autoTranslate,
                  isAutoTranslatePending,
                  isFavorite: Boolean(currentHistory?.is_favorite),
                  hasHistory: currentHistory !== null,
                  canFavorite: canFavoriteCurrent,
                  activeModelLabel,
                  staleSettings: textStaleSettings,
                  error: translateError,
                  onSourceTextChange: setSourceText,
                  onClearSource: handleNewTranslation,
                  onTranslate: () => void executeTranslation({ usePreviousTranslation: false }),
                  onStopTranslate: stopTranslate,
                  onToggleAutoTranslate: toggleAutoTranslate,
                  onSourceCompositionChange: setIsSourceComposing,
                  onToggleFavorite: () => {
                    if (currentHistory && canFavoriteCurrent) {
                      void handleToggleFavorite(currentHistory.id, !currentHistory.is_favorite);
                    }
                  },
                  onFocusQA: handleFocusQA,
                  onOpenSaveModal: () => setSaveModalOpen(true),
                  onAskSelection: handleAskSelection,
                  onPrefillSelectionQA: prefillDraftQuestion,
                  onRememberSelection:
                    !privateMode && !isPrivateHistoryId(currentHistory?.id)
                      ? handleRememberSelection
                      : undefined,
                }}
                style={{
                  tones: localizedTones,
                  selectedTone,
                  customInstruction,
                  onSelectTone: handleSelectTone,
                  onCustomInstructionChange: setCustomInstruction,
                  onSubmitCustomInstruction: handleSubmitCustomInstruction,
                }}
                backTranslation={{
                  open: backTranslateOpen,
                  lang: backTranslateLang,
                  text: backTranslatedText,
                  reasoning: backTranslateReasoning,
                  isStreaming: isBackTranslating,
                  error: backTranslateError,
                  onToggle: toggleBackTranslate,
                  onChangeLang: changeBackTranslateLang,
                  onRun: () => void executeBackTranslation(backTranslateLang),
                  onStop: stopBackTranslation,
                  onClose: resetBackTranslation,
                }}
                document={{
                  parsedDoc,
                  isParsing: isParsingDoc,
                  parseError: docParseError,
                  isTranslating: isTranslatingDoc,
                  progress: docProgress,
                  output: docOutput,
                  resumableChunks,
                  staleSettings: docStaleSettings,
                  error: docError,
                  onSelectFile: (file) => void selectDocumentFile(file),
                  onClear: clearDocument,
                  onTranslate: () => void translateDocument(),
                  onResume: resumeDocument,
                  onDiscardCheckpoint: discardCheckpoint,
                  onStop: stopDocumentTranslate,
                  onSendToTextWorkspace: () => void handleSendDocumentToTextWorkspace(),
                }}
              />

              {/* Follow-up Q&A Panel */}
              <QAPanel
                ref={qaPanelRef}
                historyId={currentHistory?.id ?? null}
                sourceText={currentHistory?.source_text ?? ""}
                messages={qaMessages}
                suggestions={localizedQaSuggestions}
                isStreaming={isQaStreaming}
                streamingAnswer={qaStreamingAnswer}
                streamingReasoning={qaStreamingReasoning}
                error={qaError}
                draftQuestion={qaDraftQuestion}
                personalization={qaPersonalizationProps}
                onSendQuestion={handleSendQuestionSync}
                onStopStreaming={stopQaStreaming}
                onClearQA={handleClearQaSync}
              />
            </div>

            <Footer className="mt-6 w-full" onOpenDisclaimer={handleOpenDisclaimer} />
          </main>
        </div>
      </div>

      {/* Modals below are fetched on demand; each boundary keeps a failed chunk fetch
          from taking down the whole app. */}
      {saveModalOpen && translatedText && (
        <ModalErrorBoundary
          onClose={handleCloseSaveModal}
          onError={saveMarkdownModalChunk.resetAfterError}
        >
          <Suspense fallback={null}>
            <SaveMarkdownModal
              sourceText={sourceText}
              translatedText={translatedText}
              sourceLang={sourceLang}
              targetLang={targetLang}
              sourceLangLabel={activeSourceLangLabel}
              targetLangLabel={activeTargetLangLabel}
              toneLabel={activeToneLabel}
              activeProviderId={activeProvider?.id ?? null}
              activeModel={selectedModel || activeProvider?.default_model || ""}
              activeModelLabel={activeModelLabel}
              hasProvider={Boolean(activeProvider)}
              onClose={handleCloseSaveModal}
            />
          </Suspense>
        </ModalErrorBoundary>
      )}

      {personalizationModal.isOpen && (
        <ModalErrorBoundary
          onClose={personalizationModal.close}
          onError={personalizationModalChunk.resetAfterError}
        >
          <Suspense fallback={null}>
            <PersonalizationModal
              data={{
                profiles,
                activeProfileIds,
                rules: preferenceRules,
                glossaryEntries,
              }}
              status={{
                personalizationEnabled,
                autoSuggestEnabled,
                privateMode,
                usingMemoryFallback: personalizationMemoryFallback,
                hasProvider: Boolean(activeProvider),
              }}
              display={{
                languages: localizedTargetLanguages,
                tones: localizedTones,
                defaultTargetLang: targetLang,
              }}
              initialView={personalizationModal.initialView ?? undefined}
              actions={{
                toggleEnabled: togglePersonalizationEnabled,
                toggleAutoSuggest: setAutoSuggestEnabled,
                profiles: profileActions,
                rules: ruleActions,
                glossary: glossaryActions,
                backup: backupActions,
              }}
              consolidation={consolidation}
              onClose={personalizationModal.close}
            />
          </Suspense>
        </ModalErrorBoundary>
      )}

      {disclaimerModalOpen && <DisclaimerModal onClose={handleCloseDisclaimer} />}
    </div>
  );
}

export default App;
