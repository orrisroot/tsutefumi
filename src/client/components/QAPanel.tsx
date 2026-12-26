import {
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Loader2,
  MessageSquareText,
  SendHorizontal,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import { memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { MAX_QA_QUESTION_CHARS } from "../../shared/constants.ts";
import { interpolate, useI18n } from "../i18n";
import type {
  ExtractedRuleCandidate,
  LanguageOption,
  QAMessage,
  RuleProfileRecord,
  TonePreset,
} from "../types";
import { isImeKeyEvent } from "../utils/ime";
import {
  downloadMarkdownFile,
  suggestMarkdownFilename,
  unwrapOuterMarkdownFence,
} from "../utils/markdownSave";
import { LazyMarkdownPreview } from "./LazyMarkdownPreview";
import {
  AutoSuggestBanner,
  ExtractSavedBanner,
  PreferenceExtractPanel,
} from "./PreferenceExtractPanel";
import { ThinkingDisclosure } from "./ThinkingDisclosure";
import { ConfirmDeleteBox } from "./ui/ConfirmDeleteBox";
import { buttonClass, iconButtonClass } from "./ui/styles";

export interface QAPanelHandle {
  focusInput: () => void;
  scrollIntoView: () => void;
}

/** How far below the visible area the end of an answer may be and still be followed. */
const FOLLOW_MARGIN_PX = 24;

type PendingPanelAction = {
  id: number;
  type: "focus" | "focus-end" | "scroll";
};

export interface QAPersonalizationProps {
  /** Private Mode is on or the record was made in it: nothing is learned from the exchange. */
  isPrivate: boolean;
  isExtracting: boolean;
  extractReasoning: string;
  extractCandidates: readonly ExtractedRuleCandidate[];
  extractError: string | null;
  extractCompleted: boolean;
  savedNoticeCount: number;
  showAutoSuggestBanner?: boolean;
  profiles?: readonly RuleProfileRecord[];
  activeProfileIds?: readonly string[];
  languages: readonly LanguageOption[];
  tones: readonly TonePreset[];
  onExtract: () => void;
  onAcceptAutoSuggest?: () => void;
  onDismissAutoSuggest?: () => void;
  onDisableAutoSuggest?: () => void;
  onStopExtract: () => void;
  onDismissExtract: () => void;
  onSaveExtracted: (selected: ExtractedRuleCandidate[], profileId?: string) => Promise<number>;
  onDismissSavedNotice: () => void;
  onOpenManage: (openAddForm?: boolean) => void;
}

interface QAPanelProps {
  historyId: string | null;
  /** Source text of the translation the Q&A is about; its image URLs are kept on save. */
  sourceText?: string;
  messages: QAMessage[];
  suggestions: string[];
  isStreaming: boolean;
  streamingAnswer: string;
  streamingReasoning: string;
  error: string | null;
  draftQuestion?: { id: number; text: string } | null;
  personalization?: QAPersonalizationProps;
  onSendQuestion: (question: string) => void;
  onStopStreaming: () => void;
  onClearQA: () => void;
  ref?: React.Ref<QAPanelHandle>;
}

export const QAPanel = memo(function QAPanel({
  historyId,
  sourceText = "",
  messages,
  suggestions,
  isStreaming,
  streamingAnswer,
  streamingReasoning,
  error,
  draftQuestion,
  personalization,
  onSendQuestion,
  onStopStreaming,
  onClearQA,
  ref,
}: QAPanelProps) {
  const [question, setQuestion] = useState("");
  const [expanded, setExpanded] = useState(true);
  const [pendingAction, setPendingAction] = useState<PendingPanelAction | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  /** Clearing the Q&A waits for a confirmation; it applies only to the record shown when asked. */
  const [confirmingClear, setConfirmingClear] = useState(false);
  const sectionRef = useRef<HTMLElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const extractPanelRef = useRef<HTMLElement | null>(null);
  const lastDraftIdRef = useRef<number | null>(null);
  const nextActionIdRef = useRef(0);
  const { messages: i18nMessages, formatNumber } = useI18n();
  const qa = i18nMessages.qa;
  const w = i18nMessages.workspace;

  useImperativeHandle(
    ref,
    () => ({
      focusInput: () => {
        setExpanded(true);
        setPendingAction({ id: ++nextActionIdRef.current, type: "focus" });
      },
      scrollIntoView: () => {
        setExpanded(true);
        setPendingAction({ id: ++nextActionIdRef.current, type: "scroll" });
      },
    }),
    [],
  );

  useEffect(() => {
    if (isStreaming) {
      setExpanded(true);
      setConfirmingClear(false);
    }
  }, [isStreaming]);

  // A confirmation asked about one record never carries over to another
  const confirmHistoryIdRef = useRef(historyId);
  useEffect(() => {
    if (confirmHistoryIdRef.current !== historyId) {
      confirmHistoryIdRef.current = historyId;
      setConfirmingClear(false);
    }
  }, [historyId]);

  useEffect(() => {
    if (!draftQuestion || draftQuestion.id === lastDraftIdRef.current) return;
    lastDraftIdRef.current = draftQuestion.id;
    setExpanded(true);
    setQuestion(draftQuestion.text.slice(0, MAX_QA_QUESTION_CHARS));
    setPendingAction({ id: ++nextActionIdRef.current, type: "focus-end" });
  }, [draftQuestion]);

  // The page follows an answer while its end is in view; scrolling away to read something else
  // stops that, and scrolling back resumes it.
  const followAnswerRef = useRef(false);
  const wasStreamingRef = useRef(isStreaming);
  useEffect(() => {
    if (!isStreaming) return;
    const updateFollowing = () => {
      const log = logRef.current?.getBoundingClientRect();
      const end = bottomRef.current?.getBoundingClientRect();
      if (!log || !end) return;
      followAnswerRef.current =
        end.top <= Math.min(log.bottom, window.innerHeight) + FOLLOW_MARGIN_PX &&
        end.bottom >= Math.max(log.top, 0);
    };
    // Capturing, so that scrolling inside the log counts too
    document.addEventListener("scroll", updateFollowing, true);
    return () => document.removeEventListener("scroll", updateFollowing, true);
  }, [isStreaming]);

  // A layout effect, so no scroll event sees the longer answer before the page has followed it
  // biome-ignore lint/correctness/useExhaustiveDependencies: each of these can make the log longer
  useLayoutEffect(() => {
    const wasStreaming = wasStreamingRef.current;
    wasStreamingRef.current = isStreaming;
    if (isStreaming && !wasStreaming) followAnswerRef.current = true;
    if ((isStreaming || wasStreaming) && followAnswerRef.current) {
      bottomRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [isStreaming, streamingAnswer, messages.length, expanded]);

  // A record opens at its latest exchange, without moving the page away from the translation
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when another record is shown
  useLayoutEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [historyId]);

  // The candidates panel renders below the chat log, often off-screen, so bring it into
  // view when an extraction starts. Only the false -> true transition counts, so mounting
  // mid-extraction or later candidate updates do not move the page.
  const isExtracting = personalization?.isExtracting ?? false;
  const wasExtractingRef = useRef(isExtracting);
  useEffect(() => {
    const started = isExtracting && !wasExtractingRef.current;
    wasExtractingRef.current = isExtracting;
    if (started) {
      extractPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [isExtracting]);

  useEffect(() => {
    if (!pendingAction || !expanded) return;

    const input = textareaRef.current;
    if (input) {
      if (pendingAction.type === "focus" || pendingAction.type === "focus-end") {
        input.focus({ preventScroll: true });
        if (pendingAction.type === "focus-end") {
          const end = input.value.length;
          input.setSelectionRange(end, end);
        }
      }
      input.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }

    setPendingAction(null);
  }, [pendingAction, expanded]);

  const handleSubmit = () => {
    const trimmed = question.trim();
    if (!trimmed || !historyId || isStreaming) return;
    setQuestion("");
    setExpanded(true);
    onSendQuestion(trimmed);
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSaveMarkdown = async (id: string, text: string) => {
    const clean = unwrapOuterMarkdownFence(text);
    const filename = suggestMarkdownFilename(clean, "tsutefumi-qa");
    let content: string;
    try {
      // Loaded on demand to keep the Markdown parser out of the main bundle
      const { neutralizeRemoteImages } = await import("../utils/markdownImages");
      const userText = [
        sourceText,
        ...messages.filter((msg) => msg.role === "user").map((msg) => msg.content),
      ].join("\n");
      // Remote images the model added (not in the source or the questions) are saved as links
      content = neutralizeRemoteImages(clean, userText);
    } catch {
      return;
    }
    downloadMarkdownFile(`${content}\n`, filename);
    setSavedId(id);
    window.setTimeout(() => setSavedId((curr) => (curr === id ? null : curr)), 1800);
  };

  const exchangeCount = Math.ceil(messages.length / 2);
  const extractionBlockedByPrivacy = Boolean(personalization?.isPrivate);

  return (
    <section
      ref={sectionRef}
      className="overflow-hidden rounded-2xl border border-slate-200/75 bg-white/80 shadow-sm backdrop-blur-xs dark:border-slate-800/80 dark:bg-slate-900/80"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200/80 px-3.5 py-2 dark:border-slate-800">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="flex min-w-0 items-center gap-2 text-left"
        >
          <div className="flex h-6.5 w-6.5 shrink-0 items-center justify-center rounded-lg bg-teal-50 text-teal-600 dark:bg-teal-950/60 dark:text-teal-400">
            <MessageSquareText className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0 md:flex md:items-baseline md:gap-2.5">
            <div className="flex shrink-0 items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {qa.title}
              </h2>
              {messages.length > 0 && (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  {interpolate(exchangeCount === 1 ? qa.exchangeSingular : qa.exchangePlural, {
                    count: exchangeCount,
                  })}
                </span>
              )}
            </div>
            <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">{qa.subtitle}</p>
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {personalization && historyId && messages.length >= 2 && !isStreaming && (
            <button
              type="button"
              disabled={extractionBlockedByPrivacy || personalization.isExtracting}
              aria-label={
                extractionBlockedByPrivacy
                  ? qa.extractPreferencesPrivateTitle
                  : personalization.isExtracting
                    ? qa.extractingPreferences
                    : qa.extractPreferences
              }
              onClick={() => {
                setExpanded(true);
                personalization.onExtract();
              }}
              title={
                extractionBlockedByPrivacy
                  ? qa.extractPreferencesPrivateTitle
                  : qa.extractPreferencesTitle
              }
              className={buttonClass("ai", "sm")}
            >
              {personalization.isExtracting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <BookmarkPlus className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">
                {personalization.isExtracting ? qa.extractingPreferences : qa.extractPreferences}
              </span>
            </button>
          )}
          {messages.length > 0 && !isStreaming && (
            <button
              type="button"
              onClick={() => setConfirmingClear(true)}
              title={qa.clearHistoryTitle}
              className={buttonClass("ghostDanger", "sm")}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{qa.clearHistory}</span>
            </button>
          )}
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className={iconButtonClass("ghost", "sm")}
            aria-label={expanded ? qa.collapseAria : qa.expandAria}
          >
            {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {confirmingClear && messages.length > 0 && !isStreaming && (
        <div className={expanded ? "px-3 pt-3" : "p-3"}>
          <ConfirmDeleteBox
            message={interpolate(qa.clearConfirmMessage, {
              exchanges: interpolate(
                exchangeCount === 1 ? qa.exchangeSingular : qa.exchangePlural,
                { count: exchangeCount },
              ),
            })}
            confirmLabel={qa.clearConfirmButton}
            cancelLabel={qa.cancelButton}
            onConfirm={() => {
              setConfirmingClear(false);
              onClearQA();
              textareaRef.current?.focus();
            }}
            onCancel={() => setConfirmingClear(false)}
          />
        </div>
      )}

      {expanded && (
        <div className="p-3">
          {!historyId ? (
            <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 rounded-xl border border-dashed border-slate-200/80 bg-slate-50/40 px-3 py-2.5 text-center dark:border-slate-800 dark:bg-slate-950/25">
              <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                {qa.emptyTitle}
              </p>
              <span
                aria-hidden="true"
                className="hidden text-slate-300 sm:inline dark:text-slate-700"
              >
                —
              </span>
              <p className="text-[11px] text-slate-400 dark:text-slate-500">{qa.emptySubtitle}</p>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Quick suggestions */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-0.5 inline-flex items-center gap-1 text-[11px] font-medium text-slate-400">
                  <Sparkles className="h-3 w-3 text-teal-500" />
                  {qa.suggestionsLabel}
                </span>
                {suggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    disabled={isStreaming}
                    onClick={() => onSendQuestion(suggestion)}
                    className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-left text-[11px] text-slate-700 transition-colors hover:border-teal-300 hover:bg-teal-50/70 hover:text-teal-800 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:border-teal-700 dark:hover:bg-teal-950/40 dark:hover:text-teal-300"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>

              {/* Messages */}
              {(messages.length > 0 || isStreaming) && (
                <div
                  ref={logRef}
                  className="max-h-[460px] space-y-3 overflow-y-auto rounded-xl bg-slate-50/45 p-3.5 dark:bg-slate-950/30"
                >
                  {messages.map((msg) =>
                    msg.role === "user" ? (
                      <div key={msg.id} className="flex justify-end">
                        <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-emerald-600 px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap text-white shadow-2xs dark:bg-emerald-500">
                          {msg.content}
                        </div>
                      </div>
                    ) : (
                      <div key={msg.id} className="flex justify-start">
                        <div className="w-full max-w-[92%] rounded-2xl rounded-tl-sm border border-slate-200/80 bg-white px-4 py-3 text-sm text-slate-800 shadow-2xs dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100">
                          {msg.reasoning_text && (
                            <ThinkingDisclosure reasoning={msg.reasoning_text} compact />
                          )}
                          <LazyMarkdownPreview content={msg.content} className="text-sm" />
                          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-[11px] text-slate-400 dark:border-slate-800">
                            <span className="truncate">{msg.model_name}</span>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleSaveMarkdown(msg.id, msg.content)}
                                title={qa.saveMdTitle}
                                className={buttonClass("ghost", "xs")}
                              >
                                {savedId === msg.id ? (
                                  <>
                                    <Check className="h-3 w-3 text-teal-500" />
                                    <span className="text-teal-600 dark:text-teal-400">
                                      {qa.savedMdButton}
                                    </span>
                                  </>
                                ) : (
                                  <>
                                    <Download className="h-3 w-3" />
                                    <span>{qa.saveMdButton}</span>
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleCopy(msg.id, msg.content)}
                                className={buttonClass("ghost", "xs")}
                              >
                                {copiedId === msg.id ? (
                                  <>
                                    <Check className="h-3 w-3 text-teal-500" />
                                    <span className="text-teal-600 dark:text-teal-400">
                                      {w.copied}
                                    </span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3 w-3" />
                                    <span>{w.copy}</span>
                                  </>
                                )}
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    ),
                  )}

                  {isStreaming && (
                    <div className="flex justify-start">
                      <div className="w-full max-w-[92%] rounded-2xl rounded-tl-sm border border-emerald-200/80 bg-white px-4 py-3 text-sm text-slate-800 shadow-2xs dark:border-emerald-900/70 dark:bg-slate-900 dark:text-slate-100">
                        <ThinkingDisclosure
                          reasoning={streamingReasoning}
                          isThinking={!streamingAnswer}
                          compact
                        />
                        {streamingAnswer ? (
                          <div>
                            <LazyMarkdownPreview content={streamingAnswer} className="text-sm" />
                            <span className="mt-1 inline-block h-4 w-1.5 animate-pulse rounded-xs bg-emerald-500 align-middle" />
                          </div>
                        ) : !streamingReasoning ? (
                          <div className="flex items-center gap-2 text-xs text-slate-400">
                            <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
                            <span>{qa.generating}</span>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  )}

                  <div ref={bottomRef} />
                </div>
              )}

              {personalization?.showAutoSuggestBanner &&
                !extractionBlockedByPrivacy &&
                personalization.onAcceptAutoSuggest &&
                personalization.onDismissAutoSuggest &&
                personalization.onDisableAutoSuggest && (
                  <AutoSuggestBanner
                    onAccept={personalization.onAcceptAutoSuggest}
                    onDismiss={personalization.onDismissAutoSuggest}
                    onDisableAutoSuggest={personalization.onDisableAutoSuggest}
                  />
                )}

              {personalization &&
                (personalization.isExtracting ||
                  personalization.extractError ||
                  personalization.extractCompleted) && (
                  <PreferenceExtractPanel
                    ref={extractPanelRef}
                    isExtracting={personalization.isExtracting}
                    reasoning={personalization.extractReasoning}
                    candidates={personalization.extractCandidates}
                    error={personalization.extractError}
                    completed={personalization.extractCompleted}
                    profiles={personalization.profiles}
                    activeProfileIds={personalization.activeProfileIds}
                    languages={personalization.languages}
                    tones={personalization.tones}
                    readOnly={extractionBlockedByPrivacy}
                    onStop={personalization.onStopExtract}
                    onRetry={personalization.onExtract}
                    onClose={personalization.onDismissExtract}
                    onSaveSelected={personalization.onSaveExtracted}
                    onOpenManualAdd={() => personalization.onOpenManage(true)}
                  />
                )}

              {personalization && personalization.savedNoticeCount > 0 && (
                <ExtractSavedBanner
                  count={personalization.savedNoticeCount}
                  onOpenManage={() => personalization.onOpenManage(false)}
                  onDismiss={personalization.onDismissSavedNotice}
                />
              )}

              {error && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                  {error}
                </div>
              )}

              {/* Question input */}
              <div className="space-y-1.5">
                <div className="flex flex-col gap-2 min-[426px]:flex-row min-[426px]:items-end">
                  <textarea
                    ref={textareaRef}
                    rows={2}
                    maxLength={MAX_QA_QUESTION_CHARS}
                    value={question}
                    onChange={(e) => setQuestion(e.target.value.slice(0, MAX_QA_QUESTION_CHARS))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && !isImeKeyEvent(e.nativeEvent)) {
                        e.preventDefault();
                        handleSubmit();
                      }
                    }}
                    disabled={isStreaming}
                    placeholder={qa.inputPlaceholder}
                    className="min-h-[46px] w-full min-w-0 resize-none rounded-xl border border-slate-200/90 bg-white/65 px-3.5 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 focus:border-emerald-400 focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:outline-none disabled:opacity-60 min-[426px]:w-auto min-[426px]:flex-1 dark:border-slate-700 dark:bg-slate-800/55 dark:text-slate-100 dark:focus:bg-slate-900"
                  />

                  {isStreaming ? (
                    <button
                      type="button"
                      onClick={onStopStreaming}
                      className={`${buttonClass("danger", "lg")} shrink-0 self-end`}
                    >
                      <Square className="h-4 w-4 fill-current" />
                      <span>{qa.stop}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleSubmit}
                      disabled={!question.trim()}
                      className={`${buttonClass("primary", "lg")} shrink-0 self-end`}
                    >
                      <SendHorizontal className="h-4 w-4" />
                      <span>{qa.ask}</span>
                    </button>
                  )}
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-400 dark:text-slate-500">
                  <span>{qa.scopeHint}</span>
                  <span className="tabular-nums">
                    {interpolate(w.charCountRatio, {
                      current: formatNumber(question.length),
                      max: formatNumber(MAX_QA_QUESTION_CHARS),
                    })}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
});
