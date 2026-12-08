import {
  Check,
  ClipboardList,
  Code2,
  Columns2,
  Copy,
  Download,
  Eye,
  FileDown,
  FileText,
  List,
  Loader2,
  RotateCcw,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import {
  type ComponentType,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  MAX_FORMAT_INSTRUCTION_CHARS,
  MAX_SOURCE_TEXT_CHARS,
  MAX_TRANSLATED_TEXT_CHARS,
} from "../../shared/constants.ts";
import { api } from "../api/client";
import { interpolate, useI18n } from "../i18n";
import type { MarkdownFormatTemplate } from "../types";
import {
  buildDirectMarkdown,
  type DirectSaveVariant,
  downloadMarkdownFile,
  normalizeMarkdownFilename,
  suggestMarkdownFilename,
  unwrapOuterMarkdownFence,
} from "../utils/markdownSave";
import { createRafBatcher } from "../utils/rafBatch";
import { createStreamAccumulator } from "../utils/streamAccumulator";
import { MarkdownPreview } from "./MarkdownPreview";
import { ThinkingDisclosure } from "./ThinkingDisclosure";

type SaveModalTab = "ai" | "direct";
type ViewMode = "preview" | "raw";

interface SaveMarkdownModalProps {
  sourceText: string;
  translatedText: string;
  sourceLang: string;
  targetLang: string;
  sourceLangLabel: string;
  targetLangLabel: string;
  toneLabel: string;
  activeProviderId: string | null;
  activeModel: string;
  activeModelLabel: string;
  hasProvider: boolean;
  onClose: () => void;
}

const TEMPLATE_ITEMS: Array<{
  id: MarkdownFormatTemplate;
  icon: ComponentType<{ className?: string }>;
}> = [
  { id: "document", icon: FileText },
  { id: "summary_bullets", icon: List },
  { id: "bilingual", icon: Columns2 },
  { id: "notes", icon: ClipboardList },
];

const DIRECT_VARIANTS: readonly DirectSaveVariant[] = ["translation", "bilingual", "detailed"];

export function SaveMarkdownModal({
  sourceText,
  translatedText,
  sourceLang,
  targetLang,
  sourceLangLabel,
  targetLangLabel,
  toneLabel,
  activeProviderId,
  activeModel,
  activeModelLabel,
  hasProvider,
  onClose,
}: SaveMarkdownModalProps) {
  const titleId = useId();
  const { locale, messages, formatNumber } = useI18n();
  const s = messages.saveModal;

  const hasSourceText = Boolean(sourceText.trim());
  const defaultFallbackFilename = useMemo(() => suggestMarkdownFilename("", "tsutefumi"), []);

  const [tab, setTab] = useState<SaveModalTab>(hasProvider ? "ai" : "direct");
  const [template, setTemplate] = useState<MarkdownFormatTemplate>("document");
  const [customInstruction, setCustomInstruction] = useState("");
  const [isComposingInstruction, setIsComposingInstruction] = useState(false);

  const [aiMarkdown, setAiMarkdown] = useState("");
  const [aiReasoning, setAiReasoning] = useState("");
  const [isFormatting, setIsFormatting] = useState(false);
  const [formatError, setFormatError] = useState<string | null>(null);

  const [directVariant, setDirectVariant] = useState<DirectSaveVariant>("translation");
  const buildDirectForVariant = useCallback(
    (variant: DirectSaveVariant) =>
      buildDirectMarkdown({
        variant,
        translatedText,
        sourceText,
        sourceLangLabel,
        targetLangLabel,
        toneLabel,
        modelLabel: activeModelLabel,
        labels: {
          docTitle: s.directDocTitle,
          translationHeading: s.directTranslationHeading,
          sourceHeading: s.directSourceHeading,
          metaLang: s.directMetaLang,
          metaTone: s.directMetaTone,
          metaModel: s.directMetaModel,
          metaSavedAt: s.directMetaSavedAt,
        },
      }),
    [
      translatedText,
      sourceText,
      sourceLangLabel,
      targetLangLabel,
      toneLabel,
      activeModelLabel,
      s.directDocTitle,
      s.directTranslationHeading,
      s.directSourceHeading,
      s.directMetaLang,
      s.directMetaTone,
      s.directMetaModel,
      s.directMetaSavedAt,
    ],
  );
  const [directMarkdown, setDirectMarkdown] = useState<string>(() =>
    buildDirectForVariant("translation"),
  );

  const [viewMode, setViewMode] = useState<ViewMode>("preview");
  const [filename, setFilename] = useState<string>(defaultFallbackFilename);
  const filenameEditedRef = useRef(false);
  const [copied, setCopied] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const handleClose = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    onClose();
  }, [onClose]);

  // Lock background scroll & close on Escape while modal is open
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        handleClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [handleClose]);

  const activeContent = tab === "ai" ? aiMarkdown : directMarkdown;
  const activeTrimmed = activeContent.trim();
  const canExport = Boolean(activeTrimmed) && !isFormatting;

  const handleSelectDirectVariant = (variant: DirectSaveVariant) => {
    setDirectVariant(variant);
    const next = buildDirectForVariant(variant);
    setDirectMarkdown(next);
    if (!filenameEditedRef.current) {
      setFilename(suggestMarkdownFilename(next, "tsutefumi"));
    }
  };

  const handleRunFormat = useCallback(
    async (overrideTemplate?: MarkdownFormatTemplate) => {
      const selectedTemplate = overrideTemplate ?? template;
      if (!hasProvider) {
        setFormatError(messages.app.noProvidersTranslateError);
        return;
      }
      if (selectedTemplate === "bilingual" && !hasSourceText) {
        setFormatError(s.bilingualRequiresSource);
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setIsFormatting(true);
      setFormatError(null);
      setAiMarkdown("");
      setAiReasoning("");
      setViewMode("preview");

      const accumulator = createStreamAccumulator();
      const streamBatcher = createRafBatcher<{ content: string; reasoning: string }>((next) => {
        if (controller.signal.aborted) return;
        setAiReasoning(next.reasoning);
        setAiMarkdown(next.content);
      });

      try {
        await api.streamFormat(
          {
            source_text: sourceText.slice(0, MAX_SOURCE_TEXT_CHARS),
            translated_text: translatedText.slice(0, MAX_TRANSLATED_TEXT_CHARS),
            source_lang: sourceLang,
            target_lang: targetLang,
            template: selectedTemplate,
            custom_instruction: customInstruction.trim().slice(0, MAX_FORMAT_INSTRUCTION_CHARS),
            provider_id: activeProviderId,
            model: activeModel,
            ui_lang: locale,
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
                const cleaned = unwrapOuterMarkdownFence(event.result.formatted_text);
                const next = accumulator.setFinal(cleaned, event.result.reasoning_text);
                setAiMarkdown(next.content);
                setAiReasoning(next.reasoning);
                if (!filenameEditedRef.current) {
                  setFilename(suggestMarkdownFilename(cleaned, "tsutefumi"));
                }
                break;
              }
              case "error":
                streamBatcher.flush();
                setFormatError(event.message);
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
          setFormatError(err instanceof Error ? err.message : s.formatErrorFallback);
        }
      } finally {
        streamBatcher.cancel();
        if (abortRef.current === controller) {
          abortRef.current = null;
          setIsFormatting(false);
        }
      }
    },
    [
      template,
      hasProvider,
      messages.app.noProvidersTranslateError,
      hasSourceText,
      s.bilingualRequiresSource,
      s.formatErrorFallback,
      sourceText,
      translatedText,
      sourceLang,
      targetLang,
      customInstruction,
      activeProviderId,
      activeModel,
      locale,
    ],
  );

  const handleCopyMarkdown = async () => {
    if (!canExport) return;
    try {
      await navigator.clipboard.writeText(activeContent);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleDownloadMarkdown = () => {
    if (!canExport) return;
    const finalName = normalizeMarkdownFilename(filename, defaultFallbackFilename);
    setFilename(finalName);
    downloadMarkdownFile(activeContent, finalName);
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 1800);
  };

  const templateCopy: Record<MarkdownFormatTemplate, { label: string; description: string }> = {
    document: { label: s.templateDocument, description: s.templateDocumentDesc },
    summary_bullets: { label: s.templateSummary, description: s.templateSummaryDesc },
    bilingual: { label: s.templateBilingual, description: s.templateBilingualDesc },
    notes: { label: s.templateNotes, description: s.templateNotesDesc },
  };

  const directCopy: Record<DirectSaveVariant, string> = {
    translation: s.directVariantTranslation,
    bilingual: s.directVariantBilingual,
    detailed: s.directVariantDetailed,
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      {/* Accessible backdrop dismiss layer */}
      <button
        type="button"
        aria-label={s.closeAria}
        onClick={handleClose}
        className="fixed inset-0 bg-slate-950/55 backdrop-blur-xs"
      />

      {/* Responsive Modal Container: Bottom-sheet on mobile, centered dialog on desktop */}
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative z-10 flex h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-slate-200/90 bg-white shadow-2xl sm:h-auto sm:max-h-[88dvh] sm:max-w-3xl sm:rounded-2xl sm:border dark:border-slate-700/80 dark:bg-slate-900"
      >
        {/* Mobile grab handle */}
        <div className="flex justify-center pt-2 pb-0.5 sm:hidden" aria-hidden="true">
          <span className="h-1 w-10 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>

        {/* Sticky Modal Header */}
        <div className="shrink-0 border-b border-slate-200/80 px-4 pt-2.5 pb-2.5 sm:px-5 sm:pt-3 dark:border-slate-800">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2
                id={titleId}
                className="flex items-center gap-2 text-sm font-semibold text-slate-900 sm:text-base dark:text-slate-100"
              >
                <FileDown className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span className="truncate">{s.title}</span>
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{s.subtitle}</p>
            </div>
            <button
              type="button"
              onClick={handleClose}
              aria-label={s.closeAria}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Mode Tabs */}
          <div
            role="tablist"
            aria-label={s.modeTabsAria}
            className="mt-2.5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100/90 p-0.5 sm:p-1 dark:bg-slate-800/80"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === "ai"}
              onClick={() => setTab("ai")}
              className={`inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all sm:min-h-8 sm:py-1 ${
                tab === "ai"
                  ? "bg-white text-emerald-700 shadow-2xs dark:bg-slate-900 dark:text-emerald-300"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
              }`}
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{s.tabAiFormat}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "direct"}
              onClick={() => setTab("direct")}
              className={`inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all sm:min-h-8 sm:py-1 ${
                tab === "direct"
                  ? "bg-white text-emerald-700 shadow-2xs dark:bg-slate-900 dark:text-emerald-300"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
              }`}
            >
              <FileText className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{s.tabDirectSave}</span>
            </button>
          </div>
        </div>

        {/* Scrollable Modal Body */}
        <div className="flex-1 space-y-3 overflow-y-auto overscroll-contain p-3.5 sm:p-4">
          {tab === "ai" ? (
            <div className="space-y-2.5">
              {/* Template Cards (2 cols on mobile, 4 cols on desktop) */}
              <div>
                <p className="mb-1 text-[11px] font-semibold tracking-wide text-slate-500 dark:text-slate-400">
                  {s.templateSectionLabel}
                </p>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                  {TEMPLATE_ITEMS.map(({ id, icon: Icon }) => {
                    const selected = template === id;
                    const disabled = isFormatting || (id === "bilingual" && !hasSourceText);
                    const info = templateCopy[id];
                    return (
                      <button
                        key={id}
                        type="button"
                        disabled={disabled}
                        onClick={() => setTemplate(id)}
                        title={
                          id === "bilingual" && !hasSourceText
                            ? s.bilingualRequiresSource
                            : info.description
                        }
                        className={`flex flex-col items-start rounded-xl border p-2 text-left transition-all disabled:cursor-not-allowed disabled:opacity-45 ${
                          selected
                            ? "border-emerald-400 bg-emerald-50/90 text-emerald-800 shadow-2xs dark:border-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-200"
                            : "border-slate-200/90 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700/80 dark:bg-slate-800/60 dark:text-slate-200 dark:hover:bg-slate-800"
                        }`}
                      >
                        <div className="flex items-center gap-1.5 text-xs font-semibold">
                          <Icon className="h-3.5 w-3.5 shrink-0" />
                          <span className="leading-snug">{info.label}</span>
                        </div>
                        <span className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                          {info.description}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Optional Custom Instruction + Generate / Stop Button */}
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  value={customInstruction}
                  onChange={(e) => setCustomInstruction(e.target.value)}
                  onCompositionStart={() => setIsComposingInstruction(true)}
                  onCompositionEnd={() => setIsComposingInstruction(false)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !isComposingInstruction && !isFormatting) {
                      e.preventDefault();
                      void handleRunFormat();
                    }
                  }}
                  disabled={isFormatting}
                  maxLength={MAX_FORMAT_INSTRUCTION_CHARS}
                  placeholder={s.customInstructionPlaceholder}
                  aria-label={s.customInstructionAria}
                  className="h-10 min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50/70 px-3 text-base text-slate-800 placeholder:text-slate-400 focus:border-emerald-400 focus:bg-white focus:outline-none disabled:opacity-60 sm:h-9 sm:text-xs dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-emerald-500 dark:focus:bg-slate-900"
                />

                {isFormatting ? (
                  <button
                    type="button"
                    onClick={() => abortRef.current?.abort()}
                    className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-4 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-rose-700 sm:h-9"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    <span>{s.stopButton}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleRunFormat()}
                    disabled={!hasProvider}
                    className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-45 sm:h-9 dark:bg-emerald-500 dark:hover:bg-emerald-600"
                  >
                    {aiMarkdown ? (
                      <>
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>{s.regenerateButton}</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>{s.generateButton}</span>
                      </>
                    )}
                  </button>
                )}
              </div>

              <ThinkingDisclosure
                reasoning={aiReasoning}
                isThinking={isFormatting && !aiMarkdown && Boolean(aiReasoning)}
                compact
              />

              {formatError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs leading-relaxed text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                  {formatError}
                </div>
              )}
            </div>
          ) : (
            /* Direct Save Variant Selector */
            <div className="flex flex-wrap items-center gap-2">
              {DIRECT_VARIANTS.map((variant) => {
                const disabled = variant === "bilingual" && !hasSourceText;
                const active = directVariant === variant;
                return (
                  <button
                    key={variant}
                    type="button"
                    disabled={disabled}
                    onClick={() => handleSelectDirectVariant(variant)}
                    className={`inline-flex min-h-9 items-center rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                      active
                        ? "border-emerald-400 bg-emerald-50 text-emerald-800 dark:border-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-200"
                        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-300 dark:hover:bg-slate-800"
                    }`}
                  >
                    {directCopy[variant]}
                  </button>
                );
              })}
            </div>
          )}

          {/* Preview / Editable Raw Markdown Panel */}
          <div className="flex flex-col overflow-hidden rounded-xl border border-slate-200/90 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-950/40">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-white/80 px-3 py-2 dark:border-slate-800 dark:bg-slate-900/80">
              <div className="inline-flex rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => setViewMode("preview")}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    viewMode === "preview"
                      ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-700 dark:text-slate-100"
                      : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                  }`}
                >
                  <Eye className="h-3 w-3" />
                  <span>{s.viewPreview}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("raw")}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    viewMode === "raw"
                      ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-700 dark:text-slate-100"
                      : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                  }`}
                >
                  <Code2 className="h-3 w-3" />
                  <span>{s.viewRawEdit}</span>
                </button>
              </div>

              <div className="flex items-center gap-2 text-[11px] text-slate-400 dark:text-slate-500">
                {activeModelLabel && tab === "ai" && (
                  <span className="hidden max-w-[160px] truncate rounded bg-slate-200/60 px-1.5 py-0.5 text-[10px] text-slate-600 sm:inline dark:bg-slate-800 dark:text-slate-400">
                    {activeModelLabel}
                  </span>
                )}
                {activeContent && (
                  <span className="tabular-nums">
                    {interpolate(messages.workspace.charCount, {
                      count: formatNumber(activeContent.length),
                    })}
                  </span>
                )}
              </div>
            </div>

            {tab === "ai" && !aiMarkdown && !isFormatting ? (
              <div className="flex min-h-[180px] flex-col items-center justify-center gap-2 px-4 py-6 text-center sm:min-h-[210px]">
                <Sparkles className="h-6 w-6 text-emerald-500/70" />
                <p className="max-w-sm text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                  {s.aiEmptyHint}
                </p>
                <button
                  type="button"
                  onClick={() => setTab("direct")}
                  className="text-xs font-medium text-emerald-700 underline underline-offset-2 hover:text-emerald-800 dark:text-emerald-400 dark:hover:text-emerald-300"
                >
                  {s.switchToDirectLink}
                </button>
              </div>
            ) : tab === "ai" && isFormatting && !aiMarkdown ? (
              <div className="flex min-h-[180px] items-center justify-center gap-2 px-4 py-6 text-xs text-slate-500 sm:min-h-[210px] dark:text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-emerald-500" />
                <span>
                  {aiReasoning ? messages.workspace.organizingThoughts : s.formattingStatus}
                </span>
              </div>
            ) : viewMode === "preview" ? (
              <div className="min-h-[180px] p-3.5 text-sm text-slate-800 sm:min-h-[210px] dark:text-slate-100">
                <MarkdownPreview content={activeContent} />
                {tab === "ai" && isFormatting && (
                  <span className="mt-1 inline-block h-4 w-1.5 animate-pulse rounded-xs bg-emerald-500 align-middle" />
                )}
              </div>
            ) : (
              <textarea
                value={activeContent}
                onChange={(e) => {
                  if (tab === "ai") {
                    setAiMarkdown(e.target.value);
                  } else {
                    setDirectMarkdown(e.target.value);
                  }
                }}
                readOnly={tab === "ai" && isFormatting}
                aria-label={s.rawTextareaAria}
                spellCheck={false}
                className="min-h-[190px] w-full resize-y bg-transparent p-3 font-mono text-base leading-relaxed text-slate-800 focus:outline-none sm:min-h-[220px] sm:text-xs dark:text-slate-100"
              />
            )}
          </div>
        </div>

        {/* Sticky Modal Footer: Editable Filename + Copy + Download (.md) */}
        <div className="shrink-0 border-t border-slate-200/80 bg-slate-50/90 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5 sm:py-3 dark:border-slate-800 dark:bg-slate-900/95">
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
            <div className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-1.5 dark:border-slate-700 dark:bg-slate-800/80">
              <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <input
                type="text"
                value={filename}
                onChange={(e) => {
                  setFilename(e.target.value);
                  filenameEditedRef.current = true;
                }}
                aria-label={s.filenameAria}
                placeholder={defaultFallbackFilename}
                className="min-w-0 flex-1 bg-transparent text-base text-slate-800 placeholder:text-slate-400 focus:outline-none sm:text-xs dark:text-slate-100"
              />
            </div>

            <div className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0 sm:items-center">
              <button
                type="button"
                onClick={() => void handleCopyMarkdown()}
                disabled={!canExport}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45 sm:h-9 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-teal-500" />
                    <span className="text-teal-600 dark:text-teal-400">{s.copiedButton}</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>{s.copyButton}</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleDownloadMarkdown}
                disabled={!canExport}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-45 sm:h-9 dark:bg-emerald-500 dark:hover:bg-emerald-600"
              >
                {savedNotice ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    <span>{s.savedButton}</span>
                  </>
                ) : (
                  <>
                    <Download className="h-3.5 w-3.5" />
                    <span>{s.downloadButton}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
