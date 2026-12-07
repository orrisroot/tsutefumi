import { AlertCircle, Cpu, RefreshCw, Server } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_APP_META,
  MAX_CUSTOM_INSTRUCTION_CHARS,
  MAX_QA_CONTEXT_MESSAGES,
} from "../shared/constants.ts";
import { api } from "./api/client";
import { Footer } from "./components/Footer";
import { Header } from "./components/Header";
import { HistorySidebar } from "./components/HistorySidebar";
import { QAPanel } from "./components/QAPanel";
import { SaveMarkdownModal } from "./components/SaveMarkdownModal";
import { TranslatorWorkspace, type WorkspaceMode } from "./components/TranslatorWorkspace";
import { interpolate, useI18n } from "./i18n";
import { generateHistoryId, historyStore } from "./storage/historyStore";
import type {
  AppMeta,
  LLMProvider,
  ModelInfo,
  QAMessage,
  QAStreamResult,
  TranslateStreamResult,
  TranslationHistoryRecord,
} from "./types";
import {
  AUTO_TRANSLATE_DEBOUNCE_MS,
  buildAutoTranslateSignature,
  loadAutoTranslatePreference,
  saveAutoTranslatePreference,
  shouldScheduleAutoTranslate,
} from "./utils/autoTranslate";
import {
  type DocumentTranslationOutput,
  type DocumentTranslationProgress,
  type ParsedDocument,
  parseDocumentFile,
  translateParsedDocument,
} from "./utils/documents";
import { resolveBackTranslationTargetLang } from "./utils/languageDetect";

const STORAGE_PROVIDER_KEY = "translate_selected_provider_id";
const STORAGE_MODEL_PREFIX = "translate_selected_model:";

function getSavedModel(providerId: string): string {
  if (typeof window === "undefined") return "";
  return localStorage.getItem(`${STORAGE_MODEL_PREFIX}${providerId}`) || "";
}

function saveSelectedModel(providerId: string, model: string): void {
  if (typeof window === "undefined") return;
  if (model) {
    localStorage.setItem(`${STORAGE_MODEL_PREFIX}${providerId}`, model);
  }
}

export function App() {
  const { locale, messages, localizeLanguage, localizeTone } = useI18n();
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  // App theme & layout
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return localStorage.getItem("translate_theme") === "dark";
  });
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // Metadata & backend health
  const [meta, setMeta] = useState<AppMeta>(DEFAULT_APP_META);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(false);

  // Backend-managed providers & user's current selection
  const [providers, setProviders] = useState<LLMProvider[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState<string>("");
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [availableModels, setAvailableModels] = useState<ModelInfo[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelNotice, setModelNotice] = useState<string | null>(null);

  // Translation state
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

  // Document translation state
  const [parsedDoc, setParsedDoc] = useState<ParsedDocument | null>(null);
  const [isParsingDoc, setIsParsingDoc] = useState(false);
  const [docParseError, setDocParseError] = useState<string | null>(null);
  const [isTranslatingDoc, setIsTranslatingDoc] = useState(false);
  const [docProgress, setDocProgress] = useState<DocumentTranslationProgress | null>(null);
  const [docOutput, setDocOutput] = useState<DocumentTranslationOutput | null>(null);
  const [docError, setDocError] = useState<string | null>(null);

  // Auxiliary back-translation verification state (not saved to history)
  const [backTranslateOpen, setBackTranslateOpen] = useState(false);
  const [backTranslateLang, setBackTranslateLang] = useState("ja");
  const [backTranslatedText, setBackTranslatedText] = useState("");
  const [backTranslateReasoning, setBackTranslateReasoning] = useState("");
  const [isBackTranslating, setIsBackTranslating] = useState(false);
  const [backTranslateError, setBackTranslateError] = useState<string | null>(null);
  const [saveModalOpen, setSaveModalOpen] = useState(false);

  // Current history & Q&A state
  const [currentHistory, setCurrentHistory] = useState<TranslationHistoryRecord | null>(null);
  const [qaMessages, setQaMessages] = useState<QAMessage[]>([]);
  const [isQaStreaming, setIsQaStreaming] = useState(false);
  const [qaStreamingAnswer, setQaStreamingAnswer] = useState("");
  const [qaStreamingReasoning, setQaStreamingReasoning] = useState("");
  const [qaError, setQaError] = useState<string | null>(null);
  const [qaDraftQuestion, setQaDraftQuestion] = useState<{ id: number; text: string } | null>(null);

  // Sidebar histories (persisted in browser IndexedDB)
  const [histories, setHistories] = useState<TranslationHistoryRecord[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [loadingHistories, setLoadingHistories] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [onlyFavorites, setOnlyFavorites] = useState(false);

  const translateAbortRef = useRef<AbortController | null>(null);
  const docAbortRef = useRef<AbortController | null>(null);
  const backTranslateAbortRef = useRef<AbortController | null>(null);
  const qaAbortRef = useRef<AbortController | null>(null);
  const qaInputRef = useRef<HTMLTextAreaElement | null>(null);
  const modelFetchSeqRef = useRef(0);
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
      localStorage.setItem("translate_theme", "dark");
    } else {
      root.classList.remove("dark");
      localStorage.setItem("translate_theme", "light");
    }
  }, [darkMode]);

  const activeProvider = useMemo(
    () => providers.find((p) => p.id === selectedProviderId) || providers[0] || null,
    [providers, selectedProviderId],
  );

  const loadModelsForProvider = useCallback(async (provider: LLMProvider | null) => {
    const seq = ++modelFetchSeqRef.current;
    setModelNotice(null);

    if (!provider) {
      setAvailableModels([]);
      setSelectedModel("");
      return;
    }

    const saved = getSavedModel(provider.id);
    const staticModels = provider.models || [];
    setAvailableModels(staticModels);

    const pickModel = (candidates: ModelInfo[]) => {
      const candidateIds = new Set(candidates.map((m) => m.id));
      if (
        saved &&
        (candidateIds.size === 0 || candidateIds.has(saved) || provider.allow_custom_model)
      ) {
        return saved;
      }
      if (provider.default_model) return provider.default_model;
      return candidates[0]?.id || "";
    };

    setSelectedModel(pickModel(staticModels));

    if (!provider.discover_models) {
      return;
    }

    setLoadingModels(true);
    try {
      const res = await api.getProviderModels(provider.id);
      if (seq !== modelFetchSeqRef.current) return;
      setAvailableModels(res.models);
      const chosen = pickModel(res.models);
      setSelectedModel(chosen);
      if (chosen) {
        saveSelectedModel(provider.id, chosen);
      }
      if (res.warning) {
        setModelNotice(res.warning);
      }
    } catch (err) {
      if (seq !== modelFetchSeqRef.current) return;
      setModelNotice(err instanceof Error ? err.message : messagesRef.current.app.modelFetchFailed);
    } finally {
      if (seq === modelFetchSeqRef.current) {
        setLoadingModels(false);
      }
    }
  }, []);

  const loadProviders = useCallback(async () => {
    const list = await api.listProviders();
    setProviders(list);

    const savedProviderId =
      typeof window !== "undefined" ? localStorage.getItem(STORAGE_PROVIDER_KEY) : null;
    const chosen =
      (savedProviderId ? list.find((p) => p.id === savedProviderId) : null) ||
      list.find((p) => p.is_default) ||
      list[0] ||
      null;

    setSelectedProviderId(chosen?.id || "");
    void loadModelsForProvider(chosen);
  }, [loadModelsForProvider]);

  const fetchHistories = useCallback(async (q: string, fav: boolean) => {
    setLoadingHistories(true);
    try {
      const res = await historyStore.list({ q: q.trim() || undefined, favorite: fav });
      setHistories(res.results);
      setHistoryTotal(res.total);
    } catch {
      // Ignore unexpected browser storage errors
    } finally {
      setLoadingHistories(false);
    }
  }, []);

  const loadHistories = useCallback(
    () => fetchHistories(searchQuery, onlyFavorites),
    [fetchHistories, searchQuery, onlyFavorites],
  );

  // Initial backend metadata/providers load (independent from local browser history)
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [metaRes] = await Promise.all([api.getMeta(), loadProviders()]);
        if (active) {
          setMeta(metaRes);
          setBackendError(null);
        }
      } catch (err) {
        if (active) {
          setBackendError(
            err instanceof Error
              ? interpolate(messagesRef.current.app.backendErrorWithDetail, { detail: err.message })
              : messagesRef.current.app.backendErrorFallback,
          );
        }
      } finally {
        if (active) {
          setInitialized(true);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [loadProviders]);

  // Initial & debounced local history filter reload
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchHistories(searchQuery, onlyFavorites);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [searchQuery, onlyFavorites, fetchHistories]);

  // Sync histories across tabs in the same browser
  useEffect(() => {
    return historyStore.subscribe(() => {
      void loadHistories();
    });
  }, [loadHistories]);

  const handleSelectProvider = (providerId: string) => {
    const chosen = providers.find((p) => p.id === providerId) || null;
    setSelectedProviderId(providerId);
    if (typeof window !== "undefined") {
      localStorage.setItem(STORAGE_PROVIDER_KEY, providerId);
    }
    void loadModelsForProvider(chosen);
  };

  const handleSelectModel = (model: string) => {
    setSelectedModel(model);
    if (activeProvider) {
      saveSelectedModel(activeProvider.id, model);
    }
  };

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
      backTranslateAbortRef.current?.abort();
      const controller = new AbortController();
      translateAbortRef.current = controller;

      setIsTranslating(true);
      setTranslateError(null);
      setTranslatedText("");
      setReasoningText("");
      setBackTranslateOpen(false);
      setBackTranslatedText("");
      setBackTranslateReasoning("");
      setBackTranslateError(null);
      setIsBackTranslating(false);

      const shouldReuseHistory =
        !options?.saveAsNew &&
        currentHistory !== null &&
        currentHistory.source_text === sourceText &&
        currentHistory.source_lang === sourceLang &&
        currentHistory.target_lang === targetLang;
      const reuseHistoryId = shouldReuseHistory ? currentHistory.id : null;

      if (!shouldReuseHistory) {
        setCurrentHistory(null);
        setQaMessages([]);
        setQaError(null);
      }

      let localContent = "";
      let localReasoning = "";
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
                localReasoning += event.delta;
                setReasoningText(localReasoning);
                break;
              case "promote_to_reasoning":
                localReasoning += localContent + event.delta;
                localContent = "";
                setReasoningText(localReasoning);
                setTranslatedText("");
                break;
              case "content":
                localContent += event.delta;
                setTranslatedText(localContent);
                break;
              case "done":
                completedResult = event.result;
                setTranslatedText(event.result.translated_text);
                setReasoningText(event.result.reasoning_text);
                break;
              case "error":
                setTranslateError(event.message);
                break;
            }
          },
          controller.signal,
        );

        if (completedResult && !controller.signal.aborted) {
          const result: TranslateStreamResult = completedResult;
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
          setTranslatedText(saved.translated_text);
          setReasoningText(saved.reasoning_text);
          setQaMessages(saved.qa_messages);
          void loadHistories();
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          // User canceled streaming
        } else {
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
      void handleTranslateDocument(nextTone, customInstruction);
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

  const handleSelectDocumentFile = async (file: File) => {
    docAbortRef.current?.abort();
    setIsParsingDoc(true);
    setDocParseError(null);
    setDocError(null);
    setDocOutput(null);
    setDocProgress(null);

    try {
      const parsed = await parseDocumentFile(file);
      setParsedDoc(parsed);
    } catch (err) {
      setParsedDoc(null);
      setDocParseError(
        err instanceof Error ? err.message : messagesRef.current.document.parseErrorFallback,
      );
    } finally {
      setIsParsingDoc(false);
    }
  };

  const handleClearDocument = () => {
    docAbortRef.current?.abort();
    setParsedDoc(null);
    setDocParseError(null);
    setDocError(null);
    setDocOutput(null);
    setDocProgress(null);
    setIsTranslatingDoc(false);
  };

  const handleTranslateDocument = useCallback(
    async (overrideTone?: string, overrideInstruction?: string) => {
      if (!parsedDoc) return;
      if (!activeProvider) {
        setDocError(messagesRef.current.app.noProvidersTranslateError);
        return;
      }

      const toneToUse = overrideTone ?? selectedTone;
      const baseInstruction = (overrideInstruction ?? customInstruction).trim();

      docAbortRef.current?.abort();
      const controller = new AbortController();
      docAbortRef.current = controller;

      setIsTranslatingDoc(true);
      setDocError(null);
      setDocOutput(null);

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
            const combinedInstruction = [baseInstruction, extraInstruction]
              .filter(Boolean)
              .join(" ")
              .slice(0, MAX_CUSTOM_INSTRUCTION_CHARS);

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
        }
      } catch (err) {
        if (!(err instanceof DOMException && err.name === "AbortError")) {
          setDocError(
            err instanceof Error
              ? err.message
              : messagesRef.current.document.translateErrorFallback,
          );
        }
      } finally {
        setIsTranslatingDoc(false);
        if (docAbortRef.current === controller) {
          docAbortRef.current = null;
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
      sourceLang,
    ],
  );

  const handleSendDocumentToTextWorkspace = async () => {
    if (!parsedDoc || !docOutput) return;
    resetBackTranslation();
    const nextSource = parsedDoc.sourcePreview;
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

  const resetBackTranslation = useCallback(() => {
    backTranslateAbortRef.current?.abort();
    backTranslateAbortRef.current = null;
    setBackTranslateOpen(false);
    setBackTranslatedText("");
    setBackTranslateReasoning("");
    setBackTranslateError(null);
    setIsBackTranslating(false);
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

      backTranslateAbortRef.current?.abort();
      const controller = new AbortController();
      backTranslateAbortRef.current = controller;

      setIsBackTranslating(true);
      setBackTranslateError(null);
      setBackTranslatedText("");
      setBackTranslateReasoning("");

      let localContent = "";
      let localReasoning = "";

      try {
        await api.streamTranslate(
          {
            provider_id: activeProvider.id,
            model: selectedModel || activeProvider.default_model,
            source_text: translatedText,
            source_lang: targetLang,
            target_lang: langToUse,
            tone: "standard",
            custom_instruction: "",
            previous_translation: "",
          },
          (event) => {
            switch (event.type) {
              case "reasoning":
                localReasoning += event.delta;
                setBackTranslateReasoning(localReasoning);
                break;
              case "promote_to_reasoning":
                localReasoning += localContent + event.delta;
                localContent = "";
                setBackTranslateReasoning(localReasoning);
                setBackTranslatedText("");
                break;
              case "content":
                localContent += event.delta;
                setBackTranslatedText(localContent);
                break;
              case "done":
                setBackTranslatedText(event.result.translated_text);
                setBackTranslateReasoning(event.result.reasoning_text);
                break;
              case "error":
                setBackTranslateError(event.message);
                break;
            }
          },
          controller.signal,
        );
      } catch (err) {
        if (!(err instanceof DOMException && err.name === "AbortError")) {
          setBackTranslateError(
            err instanceof Error
              ? err.message
              : messagesRef.current.workspace.backTranslateErrorFallback,
          );
        }
      } finally {
        setIsBackTranslating(false);
        if (backTranslateAbortRef.current === controller) {
          backTranslateAbortRef.current = null;
        }
      }
    },
    [translatedText, sourceLang, targetLang, sourceText, locale, activeProvider, selectedModel],
  );

  const handleToggleBackTranslate = () => {
    if (backTranslateOpen) {
      backTranslateAbortRef.current?.abort();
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
  };

  const handleBackTranslateLangChange = (nextLang: string) => {
    setBackTranslateLang(nextLang);
    if (translatedText.trim()) {
      void executeBackTranslation(nextLang);
    }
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
      setSourceText(translatedText);
      setTranslatedText("");
      setReasoningText("");
      setCurrentHistory(null);
      setQaMessages([]);
      setQaError(null);
    }
  };

  const handleNewTranslation = () => {
    translateAbortRef.current?.abort();
    qaAbortRef.current?.abort();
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
    setQaMessages([]);
    setQaError(null);
  };

  const handleSelectHistory = async (id: string) => {
    translateAbortRef.current?.abort();
    qaAbortRef.current?.abort();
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
      setQaMessages(detail.qa_messages || []);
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

  const handleSendQuestion = async (question: string) => {
    if (!currentHistory || isQaStreaming) return;

    const targetHistory = currentHistory;
    const pastMessages = qaMessages
      .slice(-MAX_QA_CONTEXT_MESSAGES)
      .map((m) => ({ role: m.role, content: m.content }));

    qaAbortRef.current?.abort();
    const controller = new AbortController();
    qaAbortRef.current = controller;

    setIsQaStreaming(true);
    setQaStreamingAnswer("");
    setQaStreamingReasoning("");
    setQaError(null);

    let localAnswer = "";
    let localReasoning = "";
    let pendingUserMessage: QAMessage | null = null;
    let completedResult: QAStreamResult | null = null;

    const rollbackPendingUserMessage = () => {
      if (!pendingUserMessage) return;
      const removeId = pendingUserMessage.id;
      pendingUserMessage = null;
      setQaMessages((prev) => prev.filter((m) => m.id !== removeId));
    };

    try {
      await api.streamQA(
        {
          source_text: targetHistory.source_text,
          translated_text: targetHistory.translated_text,
          source_lang: targetHistory.source_lang,
          target_lang: targetHistory.target_lang,
          tone: targetHistory.tone,
          custom_instruction: targetHistory.custom_instruction,
          past_messages: pastMessages,
          question,
          provider_id: activeProvider?.id || targetHistory.provider_id || null,
          model: selectedModel || activeProvider?.default_model || targetHistory.model_name || "",
          ui_lang: locale,
        },
        (event) => {
          switch (event.type) {
            case "start": {
              const userMessage: QAMessage = {
                id: generateHistoryId(),
                role: "user",
                content: question,
                reasoning_text: "",
                model_name: event.model,
                created_at: new Date().toISOString(),
              };
              pendingUserMessage = userMessage;
              setQaMessages((prev) => [...prev, userMessage]);
              break;
            }
            case "reasoning":
              localReasoning += event.delta;
              setQaStreamingReasoning(localReasoning);
              break;
            case "promote_to_reasoning":
              localReasoning += localAnswer + event.delta;
              localAnswer = "";
              setQaStreamingReasoning(localReasoning);
              setQaStreamingAnswer("");
              break;
            case "content":
              localAnswer += event.delta;
              setQaStreamingAnswer(localAnswer);
              break;
            case "done":
              completedResult = event.result;
              break;
            case "error":
              rollbackPendingUserMessage();
              setQaError(event.message);
              break;
          }
        },
        controller.signal,
      );

      if (completedResult && pendingUserMessage && !controller.signal.aborted) {
        const result: QAStreamResult = completedResult;
        const userMessage: QAMessage = pendingUserMessage;
        const assistantMessage: QAMessage = {
          id: generateHistoryId(),
          role: "assistant",
          content: result.content,
          reasoning_text: result.reasoning_text,
          model_name: result.model_name,
          created_at: new Date().toISOString(),
        };

        const updatedHistory = await historyStore.appendQAExchange(
          targetHistory.id,
          userMessage,
          assistantMessage,
        );
        if (currentHistoryIdRef.current === targetHistory.id) {
          if (updatedHistory) {
            setCurrentHistory(updatedHistory);
            setQaMessages(updatedHistory.qa_messages);
          } else {
            setQaMessages((prev) => [...prev, assistantMessage]);
          }
        }
        void loadHistories();
      } else {
        rollbackPendingUserMessage();
      }
    } catch (err) {
      rollbackPendingUserMessage();
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        setQaError(err instanceof Error ? err.message : messagesRef.current.app.qaErrorFallback);
      }
    } finally {
      setIsQaStreaming(false);
      setQaStreamingAnswer("");
      setQaStreamingReasoning("");
      if (qaAbortRef.current === controller) {
        qaAbortRef.current = null;
      }
    }
  };

  const handleClearQA = async () => {
    if (!currentHistory) return;
    try {
      const updated = await historyStore.clearQA(currentHistory.id);
      if (updated) {
        setCurrentHistory(updated);
      }
      setQaMessages([]);
      setQaError(null);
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
    void handleSendQuestion(question);
    window.setTimeout(() => {
      qaInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 80);
  };

  const handlePrefillSelectionQA = (prefix: string) => {
    setQaDraftQuestion({ id: Date.now(), text: prefix });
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

  const mobileModelOptions = availableModels.some((m) => m.id === selectedModel)
    ? availableModels
    : selectedModel
      ? [{ id: selectedModel, owned_by: "" }, ...availableModels]
      : availableModels;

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
          onSelectProvider={handleSelectProvider}
          onSelectModel={handleSelectModel}
          onRefreshModels={() => void loadModelsForProvider(activeProvider)}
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
                      onClick={() => void loadModelsForProvider(activeProvider)}
                      className="shrink-0 font-semibold underline-offset-2 hover:underline"
                    >
                      {messages.app.retry}
                    </button>
                  )}
                </div>
              )}

              {/* Mobile provider & model selector */}
              {providers.length > 0 && activeProvider && (
                <div className="flex flex-col gap-2 rounded-xl border border-slate-200/80 bg-white/85 p-3 text-xs backdrop-blur-md md:hidden dark:border-slate-800/85 dark:bg-slate-900/82">
                  <div className="flex items-center gap-2">
                    <Server className="h-3.5 w-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
                    <select
                      aria-label={messages.app.mobileSelectProviderAria}
                      value={activeProvider.id}
                      onChange={(e) => handleSelectProvider(e.target.value)}
                      className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                    >
                      {providers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex items-center gap-2">
                    <Cpu className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    {mobileModelOptions.length > 0 ? (
                      <select
                        aria-label={messages.app.mobileSelectModelAria}
                        value={selectedModel}
                        onChange={(e) => handleSelectModel(e.target.value)}
                        className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        {!selectedModel && (
                          <option value="">{messages.header.selectModelPlaceholder}</option>
                        )}
                        {mobileModelOptions.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.id}
                          </option>
                        ))}
                      </select>
                    ) : activeProvider.allow_custom_model ? (
                      <input
                        type="text"
                        value={selectedModel}
                        onChange={(e) => handleSelectModel(e.target.value)}
                        placeholder={messages.header.customModelPlaceholder}
                        className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                      />
                    ) : (
                      <span className="flex-1 text-slate-400">
                        {loadingModels
                          ? messages.header.loadingModels
                          : messages.app.noAvailableModels}
                      </span>
                    )}

                    {activeProvider.discover_models && (
                      <button
                        type="button"
                        onClick={() => void loadModelsForProvider(activeProvider)}
                        disabled={loadingModels}
                        title={messages.header.refreshModelsTitle}
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-300"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${loadingModels ? "animate-spin" : ""}`}
                        />
                      </button>
                    )}
                  </div>
                </div>
              )}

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
                onPrefillSelectionQA={handlePrefillSelectionQA}
                onToggleBackTranslate={handleToggleBackTranslate}
                onBackTranslateLangChange={handleBackTranslateLangChange}
                onRunBackTranslate={() => void executeBackTranslation(backTranslateLang)}
                onStopBackTranslate={() => backTranslateAbortRef.current?.abort()}
                onCloseBackTranslate={resetBackTranslation}
                onSelectDocumentFile={(file) => void handleSelectDocumentFile(file)}
                onClearDocument={handleClearDocument}
                onTranslateDocument={() => void handleTranslateDocument()}
                onStopDocumentTranslate={() => docAbortRef.current?.abort()}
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
                onSendQuestion={(q) => void handleSendQuestion(q)}
                onStopStreaming={() => qaAbortRef.current?.abort()}
                onClearQA={() => void handleClearQA()}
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
