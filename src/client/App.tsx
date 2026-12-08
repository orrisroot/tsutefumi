import { AlertCircle, Server } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MAX_SOURCE_TEXT_CHARS } from "../shared/constants.ts";
import { Footer } from "./components/Footer";
import { Header } from "./components/Header";
import { HistorySidebar } from "./components/HistorySidebar";
import { ProviderModelSelector } from "./components/ProviderModelSelector";
import { QAPanel, type QAPanelHandle } from "./components/QAPanel";
import { SaveMarkdownModal } from "./components/SaveMarkdownModal";
import { TranslatorWorkspace, type WorkspaceMode } from "./components/TranslatorWorkspace";
import { useBackTranslation } from "./hooks/useBackTranslation";
import { useDocumentTranslation } from "./hooks/useDocumentTranslation";
import { useHistoryManager } from "./hooks/useHistoryManager";
import { useProviders } from "./hooks/useProviders";
import { useQaChat } from "./hooks/useQaChat";
import { useTextTranslation } from "./hooks/useTextTranslation";
import { useI18n } from "./i18n";
import { historyStore } from "./storage/historyStore";
import type { TranslationHistoryRecord } from "./types";
import {
  loadCustomInstructionPreference,
  loadSidebarOpenPreference,
  loadSourceLangPreference,
  loadTargetLangPreference,
  loadThemePreference,
  loadTonePreference,
  loadWorkspaceModePreference,
  saveCustomInstructionPreference,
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

export function App() {
  const { messages, localizeLanguage, localizeTone } = useI18n();
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  // App theme & layout
  const [darkMode, setDarkMode] = useState<boolean>(() => loadThemePreference());
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => loadSidebarOpenPreference());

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

  // Sidebar histories (persisted in browser IndexedDB)
  const {
    histories,
    setHistories,
    historyTotal,
    loadingHistories,
    searchQuery,
    setSearchQuery,
    onlyFavorites,
    setOnlyFavorites,
    loadHistories,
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
  const [currentHistory, setCurrentHistory] = useState<TranslationHistoryRecord | null>(null);
  const [textAppliedSettings, setTextAppliedSettings] =
    useState<TranslationSettingsSnapshot | null>(null);

  const qaPanelRef = useRef<QAPanelHandle | null>(null);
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

  // Persist sidebar and workspace preferences in localStorage
  useEffect(() => {
    saveSidebarOpenPreference(sidebarOpen);
  }, [sidebarOpen]);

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

  useEffect(() => {
    saveCustomInstructionPreference(customInstruction);
  }, [customInstruction]);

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

  // Document translation workflow
  const {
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
  } = useDocumentTranslation({
    activeProvider,
    selectedModel,
    selectedModelDisplayName,
    sourceLang,
    targetLang,
    selectedTone,
    customInstruction,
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

  const currentTranslationSettings = useMemo<TranslationSettingsSnapshot>(
    () => ({
      providerId: activeProvider?.id ?? "",
      modelId: currentModelId || undefined,
      modelName: selectedModelDisplayName,
      sourceLang,
      targetLang,
      tone: normalizeTonePreset(selectedTone),
      customInstruction,
    }),
    [
      activeProvider?.id,
      currentModelId,
      selectedModelDisplayName,
      sourceLang,
      targetLang,
      selectedTone,
      customInstruction,
    ],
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
        ? getStaleTranslationSettings(docAppliedSettings, currentTranslationSettings)
        : [],
    [docOutput, isTranslatingDoc, docAppliedSettings, currentTranslationSettings],
  );

  const handleSelectTone = (toneId: string) => {
    setSelectedTone(normalizeTonePreset(toneId));
  };

  const handleSubmitCustomInstruction = () => {
    if (workspaceMode === "document") {
      if (!parsedDoc || isTranslatingDoc) return;
      void translateDocument();
      return;
    }

    if (!sourceText.trim() || isTranslating) return;
    void executeTranslation({ usePreviousTranslation: false });
  };

  const handleSendDocumentToTextWorkspace = async () => {
    if (!parsedDoc || !docOutput) return;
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

    setWorkspaceMode("text");
    qaPanelRef.current?.focusInput();
  };

  const handleSwapLanguages = () => {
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
  };

  const handleNewTranslation = () => {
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
  };

  const handleSelectHistory = async (id: string) => {
    abortTranslation();
    resetBackTranslation();
    setTranslateError(null);
    setQaError(null);
    try {
      const detail = await historyStore.get(id);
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
      setTextAppliedSettings({
        providerId: detail.provider_id,
        modelName: detail.model_name,
        sourceLang: detail.source_lang,
        targetLang: detail.target_lang,
        tone: normalizedTone,
        customInstruction: detail.custom_instruction || "",
      });
      resetQaState(detail.qa_messages || []);
      if (window.innerWidth < 1024) {
        setSidebarOpen(false);
      }
    } catch (err) {
      setTranslateError(
        err instanceof Error ? err.message : messagesRef.current.app.historyLoadFailed,
      );
    }
  };

  const handleToggleFavorite = async (id: string, nextValue: boolean) => {
    try {
      const updated = await historyStore.toggleFavorite(id, nextValue);
      if (!updated) return;
      setHistories((prev) =>
        prev.map((h) => (h.id === id ? { ...h, is_favorite: updated.is_favorite } : h)),
      );
      if (currentHistory?.id === id) {
        setCurrentHistory((prev) => (prev ? { ...prev, is_favorite: updated.is_favorite } : null));
      }
      if (onlyFavorites && !nextValue) {
        void loadHistories();
      }
    } catch {
      // ignore
    }
  };

  const handleDeleteHistory = async (id: string) => {
    try {
      await historyStore.delete(id);
      if (currentHistory?.id === id) {
        handleNewTranslation();
      }
      void loadHistories();
    } catch {
      // ignore
    }
  };

  const handleClearHistories = async (keepFavorites: boolean) => {
    try {
      await historyStore.clear(keepFavorites);
      if (currentHistory && (!keepFavorites || !currentHistory.is_favorite)) {
        handleNewTranslation();
      }
      void loadHistories();
    } catch {
      // ignore
    }
  };

  const handleFocusQA = () => {
    qaPanelRef.current?.focusInput();
  };

  const handleAskSelection = (question: string) => {
    void sendQuestion(question);
    qaPanelRef.current?.scrollIntoView();
  };

  const localizedSourceLanguages = useMemo(
    () => meta.source_languages.map(localizeLanguage),
    [meta.source_languages, localizeLanguage],
  );
  const localizedTargetLanguages = useMemo(
    () => meta.target_languages.map(localizeLanguage),
    [meta.target_languages, localizeLanguage],
  );
  const localizedTones = useMemo(() => meta.tones.map(localizeTone), [meta.tones, localizeTone]);
  const localizedQaSuggestions =
    messages.qa.suggestions.length > 0 ? messages.qa.suggestions : meta.quick_qa_suggestions;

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
          onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
          onToggleDarkMode={() => setDarkMode((prev) => !prev)}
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
            languages={localizedSourceLanguages}
            tones={localizedTones}
            onClose={() => setSidebarOpen(false)}
            onSearchChange={setSearchQuery}
            onOnlyFavoritesChange={setOnlyFavorites}
            onSelectHistory={(id) => void handleSelectHistory(id)}
            onNewTranslation={handleNewTranslation}
            onToggleFavorite={(id, val) => void handleToggleFavorite(id, val)}
            onDeleteHistory={(id) => void handleDeleteHistory(id)}
            onClearHistories={(keepFav) => void handleClearHistories(keepFav)}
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

              {/* Mobile provider & model selector */}
              <ProviderModelSelector
                variant="mobile"
                providers={providers}
                activeProvider={activeProvider}
                selectedModel={selectedModel}
                availableModels={availableModels}
                loadingModels={loadingModels}
                onSelectProvider={selectProvider}
                onSelectModel={selectModel}
                onRefreshModels={refreshModels}
              />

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
                    if (currentHistory) {
                      void handleToggleFavorite(currentHistory.id, !currentHistory.is_favorite);
                    }
                  },
                  onFocusQA: handleFocusQA,
                  onOpenSaveModal: () => setSaveModalOpen(true),
                  onAskSelection: handleAskSelection,
                  onPrefillSelectionQA: prefillDraftQuestion,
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
                  staleSettings: docStaleSettings,
                  error: docError,
                  onSelectFile: (file) => void selectDocumentFile(file),
                  onClear: clearDocument,
                  onTranslate: () => void translateDocument(),
                  onStop: stopDocumentTranslate,
                  onSendToTextWorkspace: () => void handleSendDocumentToTextWorkspace(),
                }}
              />

              {/* Follow-up Q&A Panel */}
              <QAPanel
                ref={qaPanelRef}
                historyId={currentHistory?.id ?? null}
                messages={qaMessages}
                suggestions={localizedQaSuggestions}
                isStreaming={isQaStreaming}
                streamingAnswer={qaStreamingAnswer}
                streamingReasoning={qaStreamingReasoning}
                error={qaError}
                draftQuestion={qaDraftQuestion}
                onSendQuestion={(q) => void sendQuestion(q)}
                onStopStreaming={stopQaStreaming}
                onClearQA={() => void clearQA()}
              />
            </div>

            <Footer className="mt-6 w-full" />
          </main>
        </div>
      </div>

      {saveModalOpen && translatedText && (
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
          onClose={() => setSaveModalOpen(false)}
        />
      )}
    </div>
  );
}

export default App;
