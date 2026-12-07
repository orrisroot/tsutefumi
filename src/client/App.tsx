import { AlertCircle, Server } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MAX_SOURCE_TEXT_CHARS } from "../shared/constants.ts";
import { api } from "./api/client";
import { Footer } from "./components/Footer";
import { Header } from "./components/Header";
import { HistorySidebar } from "./components/HistorySidebar";
import { ProviderModelSelector } from "./components/ProviderModelSelector";
import { QAPanel } from "./components/QAPanel";
import { SaveMarkdownModal } from "./components/SaveMarkdownModal";
import { TranslatorWorkspace, type WorkspaceMode } from "./components/TranslatorWorkspace";
import { useBackTranslation } from "./hooks/useBackTranslation";
import { useDocumentTranslation } from "./hooks/useDocumentTranslation";
import { useHistoryManager } from "./hooks/useHistoryManager";
import { useProviders } from "./hooks/useProviders";
import { useQaChat } from "./hooks/useQaChat";
import { useI18n } from "./i18n";
import { historyStore } from "./storage/historyStore";
import type { TranslateStreamResult, TranslationHistoryRecord } from "./types";
import {
  AUTO_TRANSLATE_DEBOUNCE_MS,
  buildAutoTranslateSignature,
  loadAutoTranslatePreference,
  saveAutoTranslatePreference,
  shouldScheduleAutoTranslate,
} from "./utils/autoTranslate";
import { safeGetStorageItem, safeSetStorageItem } from "./utils/safeStorage";
import { createStreamAccumulator } from "./utils/streamAccumulator";

export function App() {
  const { messages, localizeLanguage, localizeTone } = useI18n();
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  // App theme & layout
  const [darkMode, setDarkMode] = useState<boolean>(
    () => safeGetStorageItem("translate_theme") === "dark",
  );
  const [sidebarOpen, setSidebarOpen] = useState(false);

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

  // Core translation workspace state
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>("text");
  const [sourceLang, setSourceLang] = useState("auto");
  const [targetLang, setTargetLang] = useState("en");
  const [sourceText, setSourceText] = useState("");
  const [translatedText, setTranslatedText] = useState("");
  const [reasoningText, setReasoningText] = useState("");
  const [selectedTone, setSelectedTone] = useState("standard");
  const [customInstruction, setCustomInstruction] = useState("");
  const [isTranslating, setIsTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [autoTranslate, setAutoTranslate] = useState<boolean>(() => loadAutoTranslatePreference());
  const [isSourceComposing, setIsSourceComposing] = useState(false);
  const [isAutoTranslatePending, setIsAutoTranslatePending] = useState(false);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [currentHistory, setCurrentHistory] = useState<TranslationHistoryRecord | null>(null);

  const translateAbortRef = useRef<AbortController | null>(null);
  const qaInputRef = useRef<HTMLTextAreaElement | null>(null);
  const currentHistoryIdRef = useRef<string | null>(null);
  const lastAutoTranslatedSigRef = useRef("");

  useEffect(() => {
    currentHistoryIdRef.current = currentHistory?.id ?? null;
  }, [currentHistory]);

  // Theme sync
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add("dark");
      safeSetStorageItem("translate_theme", "dark");
    } else {
      root.classList.remove("dark");
      safeSetStorageItem("translate_theme", "light");
    }
  }, [darkMode]);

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
    docError,
    selectDocumentFile,
    clearDocument,
    translateDocument,
    stopDocumentTranslate,
  } = useDocumentTranslation({
    activeProvider,
    selectedModel,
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

  const executeTranslation = useCallback(
    async (options?: {
      tone?: string;
      customInstruction?: string;
      usePreviousTranslation?: boolean;
      saveAsNew?: boolean;
    }) => {
      const trimmedSource = sourceText.trim();
      if (!trimmedSource) return;

      if (!activeProvider) {
        setTranslateError(messagesRef.current.app.noProvidersTranslateError);
        return;
      }

      const toneToUse = options?.tone ?? selectedTone;
      const instructionToUse = options?.customInstruction ?? customInstruction;
      const prevTranslation = options?.usePreviousTranslation ? translatedText : "";

      lastAutoTranslatedSigRef.current = buildAutoTranslateSignature({
        sourceLang,
        targetLang,
        sourceText,
      });
      setIsAutoTranslatePending(false);

      translateAbortRef.current?.abort();
      resetBackTranslation();
      const controller = new AbortController();
      translateAbortRef.current = controller;

      setIsTranslating(true);
      setTranslateError(null);
      setTranslatedText("");
      setReasoningText("");

      const shouldReuseHistory =
        !options?.saveAsNew &&
        currentHistory !== null &&
        currentHistory.source_text === sourceText &&
        currentHistory.source_lang === sourceLang &&
        currentHistory.target_lang === targetLang;
      const reuseHistoryId = shouldReuseHistory ? currentHistory.id : null;

      if (!shouldReuseHistory) {
        setCurrentHistory(null);
        resetQaState([]);
      }

      const accumulator = createStreamAccumulator();
      let completedResult: TranslateStreamResult | null = null;

      try {
        await api.streamTranslate(
          {
            provider_id: activeProvider.id,
            model: selectedModel || activeProvider.default_model,
            source_text: sourceText,
            source_lang: sourceLang,
            target_lang: targetLang,
            tone: toneToUse,
            custom_instruction: instructionToUse,
            previous_translation: prevTranslation,
          },
          (event) => {
            switch (event.type) {
              case "reasoning":
              case "promote_to_reasoning":
              case "content": {
                const next = accumulator.applyDelta(event);
                setReasoningText(next.reasoning);
                setTranslatedText(next.content);
                break;
              }
              case "done": {
                completedResult = event.result;
                const next = accumulator.setFinal(
                  event.result.translated_text,
                  event.result.reasoning_text,
                );
                setTranslatedText(next.content);
                setReasoningText(next.reasoning);
                break;
              }
              case "error":
                setTranslateError(event.message);
                break;
            }
          },
          controller.signal,
        );

        if (completedResult && !controller.signal.aborted) {
          const result: TranslateStreamResult = completedResult;
          setTranslatedText(result.translated_text);
          setReasoningText(result.reasoning_text);
          try {
            const saved = await historyStore.upsertTranslation({
              existingId: reuseHistoryId,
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
            setCurrentHistory(saved);
            setQaMessages(saved.qa_messages);
            void loadHistories();
          } catch {
            // Do not overwrite a completed translation with an IndexedDB storage error
          }
        }
      } catch (err) {
        if (!(err instanceof DOMException && err.name === "AbortError")) {
          setTranslateError(
            err instanceof Error ? err.message : messagesRef.current.app.translateErrorFallback,
          );
        }
      } finally {
        setIsTranslating(false);
        if (translateAbortRef.current === controller) {
          translateAbortRef.current = null;
        }
      }
    },
    [
      sourceText,
      activeProvider,
      selectedTone,
      customInstruction,
      translatedText,
      currentHistory,
      sourceLang,
      targetLang,
      selectedModel,
      loadHistories,
      resetBackTranslation,
      resetQaState,
      setQaMessages,
    ],
  );

  const handleSelectTone = (toneId: string) => {
    setSelectedTone(toneId);
    if (workspaceMode === "text" && sourceText.trim() && translatedText.trim() && !isTranslating) {
      void executeTranslation({
        tone: toneId,
        customInstruction,
        usePreviousTranslation: true,
      });
    }
  };

  const handleApplyCustomInstruction = () => {
    if (workspaceMode === "document") {
      if (!parsedDoc || isTranslatingDoc) return;
      const nextTone =
        customInstruction.trim() && selectedTone === "standard" ? "custom" : selectedTone;
      if (nextTone !== selectedTone) {
        setSelectedTone(nextTone);
      }
      void translateDocument(nextTone, customInstruction);
      return;
    }

    if (!sourceText.trim() || isTranslating) return;
    const nextTone =
      customInstruction.trim() && selectedTone === "standard" ? "custom" : selectedTone;
    if (nextTone !== selectedTone) {
      setSelectedTone(nextTone);
    }
    void executeTranslation({
      tone: nextTone,
      customInstruction,
      usePreviousTranslation: Boolean(translatedText.trim()),
    });
  };

  const handleSendDocumentToTextWorkspace = async () => {
    if (!parsedDoc || !docOutput) return;
    resetBackTranslation();
    const nextSource = parsedDoc.sourcePreview.slice(0, MAX_SOURCE_TEXT_CHARS);
    const nextTranslated = docOutput.previewText;
    lastAutoTranslatedSigRef.current = buildAutoTranslateSignature({
      sourceLang,
      targetLang,
      sourceText: nextSource,
    });
    setSourceText(nextSource);
    setTranslatedText(nextTranslated);
    setReasoningText("");
    setTranslateError(null);
    setQaError(null);

    try {
      const saved = await historyStore.upsertTranslation({
        saveAsNew: true,
        provider_id: activeProvider?.id ?? "",
        provider_name: activeProvider?.name ?? "",
        model_name: selectedModel || activeProvider?.default_model || "",
        source_lang: sourceLang,
        target_lang: targetLang,
        source_text: nextSource,
        translated_text: nextTranslated,
        reasoning_text: "",
        tone: selectedTone,
        custom_instruction: customInstruction,
      });
      setCurrentHistory(saved);
      setQaMessages(saved.qa_messages);
      void loadHistories();
    } catch {
      // Fall back gracefully without blocking mode switch
    }

    setWorkspaceMode("text");
    window.setTimeout(() => {
      qaInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      qaInputRef.current?.focus();
    }, 180);
  };

  const handleToggleAutoTranslate = () => {
    setAutoTranslate((prev) => {
      const next = !prev;
      saveAutoTranslatePreference(next);
      if (!next) {
        setIsAutoTranslatePending(false);
      }
      return next;
    });
  };

  const handleStopTranslate = () => {
    lastAutoTranslatedSigRef.current = buildAutoTranslateSignature({
      sourceLang,
      targetLang,
      sourceText,
    });
    setIsAutoTranslatePending(false);
    translateAbortRef.current?.abort();
  };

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
      void executeTranslation({ usePreviousTranslation: false });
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
    executeTranslation,
  ]);

  const handleSwapLanguages = () => {
    if (isTranslating) return;
    resetBackTranslation();
    lastAutoTranslatedSigRef.current = "";
    setIsAutoTranslatePending(false);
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
      resetQaState([]);
    }
  };

  const handleNewTranslation = () => {
    translateAbortRef.current?.abort();
    resetBackTranslation();
    lastAutoTranslatedSigRef.current = "";
    setIsAutoTranslatePending(false);
    setSourceText("");
    setTranslatedText("");
    setReasoningText("");
    setSelectedTone("standard");
    setCustomInstruction("");
    setTranslateError(null);
    setCurrentHistory(null);
    resetQaState([]);
  };

  const handleSelectHistory = async (id: string) => {
    translateAbortRef.current?.abort();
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
      lastAutoTranslatedSigRef.current = buildAutoTranslateSignature({
        sourceLang: detail.source_lang,
        targetLang: detail.target_lang,
        sourceText: detail.source_text,
      });
      setIsAutoTranslatePending(false);
      setCurrentHistory(detail);
      setWorkspaceMode("text");
      setSourceLang(detail.source_lang);
      setTargetLang(detail.target_lang);
      setSourceText(detail.source_text);
      setTranslatedText(detail.translated_text);
      setReasoningText(detail.reasoning_text || "");
      setSelectedTone(detail.tone || "standard");
      setCustomInstruction(detail.custom_instruction || "");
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
    qaInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    window.setTimeout(() => qaInputRef.current?.focus(), 250);
  };

  const handleAskSelection = (question: string) => {
    void sendQuestion(question);
    window.setTimeout(() => {
      qaInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 80);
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
      ? `${activeProvider.name}${selectedModel ? ` / ${selectedModel}` : ""}`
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

        <div className="mx-auto flex max-w-[1440px]">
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

          <main
            className={`flex min-h-[calc(100vh-3.5rem)] min-w-0 flex-1 flex-col pt-5 pb-4 ${
              sidebarOpen ? "px-4 sm:px-6" : "px-4"
            }`}
          >
            <div className={`mx-auto w-full flex-1 space-y-5 ${sidebarOpen ? "max-w-5xl" : ""}`}>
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
                sourceLanguages={localizedSourceLanguages}
                targetLanguages={localizedTargetLanguages}
                tones={localizedTones}
                sourceLang={sourceLang}
                targetLang={targetLang}
                sourceText={sourceText}
                translatedText={translatedText}
                reasoningText={reasoningText}
                selectedTone={selectedTone}
                customInstruction={customInstruction}
                isStreaming={isTranslating}
                autoTranslate={autoTranslate}
                isAutoTranslatePending={isAutoTranslatePending}
                isFavorite={Boolean(currentHistory?.is_favorite)}
                hasHistory={currentHistory !== null}
                activeModelLabel={activeModelLabel}
                error={translateError}
                backTranslateOpen={backTranslateOpen}
                backTranslateLang={backTranslateLang}
                backTranslatedText={backTranslatedText}
                backTranslateReasoning={backTranslateReasoning}
                isBackTranslating={isBackTranslating}
                backTranslateError={backTranslateError}
                parsedDoc={parsedDoc}
                isParsingDoc={isParsingDoc}
                docParseError={docParseError}
                isTranslatingDoc={isTranslatingDoc}
                docProgress={docProgress}
                docOutput={docOutput}
                docError={docError}
                onWorkspaceModeChange={setWorkspaceMode}
                onSourceLangChange={setSourceLang}
                onTargetLangChange={setTargetLang}
                onSwapLanguages={handleSwapLanguages}
                onSourceTextChange={setSourceText}
                onClearSource={handleNewTranslation}
                onTranslate={() => void executeTranslation({ usePreviousTranslation: false })}
                onStopTranslate={handleStopTranslate}
                onRetranslate={() => void executeTranslation({ usePreviousTranslation: false })}
                onToggleAutoTranslate={handleToggleAutoTranslate}
                onSourceCompositionChange={setIsSourceComposing}
                onSelectTone={handleSelectTone}
                onCustomInstructionChange={setCustomInstruction}
                onApplyCustomInstruction={handleApplyCustomInstruction}
                onToggleFavorite={() => {
                  if (currentHistory) {
                    void handleToggleFavorite(currentHistory.id, !currentHistory.is_favorite);
                  }
                }}
                onFocusQA={handleFocusQA}
                onOpenSaveModal={() => setSaveModalOpen(true)}
                onAskSelection={handleAskSelection}
                onPrefillSelectionQA={prefillDraftQuestion}
                onToggleBackTranslate={toggleBackTranslate}
                onBackTranslateLangChange={changeBackTranslateLang}
                onRunBackTranslate={() => void executeBackTranslation(backTranslateLang)}
                onStopBackTranslate={stopBackTranslation}
                onCloseBackTranslate={resetBackTranslation}
                onSelectDocumentFile={(file) => void selectDocumentFile(file)}
                onClearDocument={clearDocument}
                onTranslateDocument={() => void translateDocument()}
                onStopDocumentTranslate={stopDocumentTranslate}
                onSendDocumentToTextWorkspace={() => void handleSendDocumentToTextWorkspace()}
              />

              {/* Follow-up Q&A Panel */}
              <QAPanel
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
                inputRef={qaInputRef}
              />
            </div>

            <Footer className={`mx-auto mt-8 w-full ${sidebarOpen ? "max-w-5xl" : ""}`} />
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
