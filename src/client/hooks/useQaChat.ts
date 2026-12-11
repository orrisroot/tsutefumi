import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MAX_QA_CONTEXT_MESSAGES,
  MAX_QA_PAST_MESSAGE_CHARS,
  MAX_QA_PAST_MESSAGES_TOTAL_CHARS,
  MAX_SOURCE_TEXT_CHARS,
  MAX_TRANSLATED_TEXT_CHARS,
} from "../../shared/constants.ts";
import { api } from "../api/client";
import { releaseAbortController, replaceAbortController, runLlmStream } from "../api/llmStream";
import { useI18n } from "../i18n";
import type { WorkspaceAction } from "../state/workspaceState";
import { generateHistoryId } from "../storage/historyStore";
import { historyWriterFor } from "../storage/historyWriter";
import type {
  LLMProvider,
  PromptGlossaryEntry,
  PromptPreferenceRule,
  QAMessage,
  QAPastMessage,
  QAStreamResult,
  TranslationHistoryRecord,
} from "../types";
import { usePrivateModeTracker } from "./usePrivateModeTracker";

const NO_QA_MESSAGES: QAMessage[] = [];

function clampPastMessageContent(content: string): string {
  if (content.length <= MAX_QA_PAST_MESSAGE_CHARS) {
    return content;
  }
  const truncated = content.slice(0, MAX_QA_PAST_MESSAGE_CHARS - 1).trimEnd();
  return truncated ? `${truncated}…` : content.slice(0, MAX_QA_PAST_MESSAGE_CHARS);
}

/**
 * Extract valid alternating (user, assistant) history pairs capped to
 * MAX_QA_CONTEXT_MESSAGES, MAX_QA_PAST_MESSAGE_CHARS per message, and
 * MAX_QA_PAST_MESSAGES_TOTAL_CHARS combined so requests always satisfy server limits.
 */
export function buildValidPastMessages(messages: readonly QAMessage[]): QAPastMessage[] {
  const pairs: QAPastMessage[] = [];
  for (let i = 0; i < messages.length; i++) {
    const current = messages[i];
    if (!current?.content.trim()) continue;
    const boundedContent = clampPastMessageContent(current.content);
    if (pairs.length % 2 === 0) {
      if (current.role === "user") {
        pairs.push({ role: "user", content: boundedContent });
      }
    } else if (current.role === "assistant") {
      pairs.push({ role: "assistant", content: boundedContent });
    } else if (current.role === "user") {
      // Replace an unpaired trailing user message with the latest user turn
      pairs[pairs.length - 1] = { role: "user", content: boundedContent };
    }
  }
  if (pairs.length % 2 !== 0) {
    pairs.pop();
  }
  const maxPairs = Math.floor(MAX_QA_CONTEXT_MESSAGES / 2) * 2;
  const recent = pairs.slice(-maxPairs);

  // Keep as many most-recent complete (user, assistant) pairs as fit within the total char budget.
  const withinBudget: QAPastMessage[] = [];
  let totalChars = 0;
  for (let i = recent.length - 2; i >= 0; i -= 2) {
    const userMsg = recent[i];
    const assistantMsg = recent[i + 1];
    if (!userMsg || !assistantMsg) continue;
    const pairChars = userMsg.content.length + assistantMsg.content.length;
    if (totalChars + pairChars > MAX_QA_PAST_MESSAGES_TOTAL_CHARS) {
      break;
    }
    withinBudget.unshift(userMsg, assistantMsg);
    totalChars += pairChars;
  }

  return withinBudget;
}

/** A question sent about a record, shown until its answer is kept in the record. */
export interface PendingQuestion {
  historyId: string;
  message: QAMessage;
}

/**
 * The conversation shown for `history`: its kept Q&A, then the question being answered about it.
 * Keeps the record's own array when nothing is pending, so the panel does not re-render.
 */
export function shownQaMessages(
  history: TranslationHistoryRecord | null,
  pending: PendingQuestion | null,
): QAMessage[] {
  const kept = history?.qa_messages ?? NO_QA_MESSAGES;
  return pending && history && pending.historyId === history.id ? [...kept, pending.message] : kept;
}

export interface UseQaChatParams {
  /** The record the questions are about; its Q&A is the conversation shown. */
  currentHistory: TranslationHistoryRecord | null;
  dispatch: React.Dispatch<WorkspaceAction>;
  activeProvider: LLMProvider | null;
  selectedModel: string;
  activePreferences?: PromptPreferenceRule[];
  activeGlossary?: PromptGlossaryEntry[];
  privateMode?: boolean;
  onRefreshHistories: () => void;
}

export function useQaChat({
  currentHistory,
  dispatch,
  activeProvider,
  selectedModel,
  activePreferences = [],
  activeGlossary = [],
  privateMode = false,
  onRefreshHistories,
}: UseQaChatParams) {
  const { locale, messages } = useI18n();
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  // The question being answered, shown after the record's messages until the exchange is kept in
  // the record: the record is the only place the conversation is held
  const [pendingQuestion, setPendingQuestion] = useState<PendingQuestion | null>(null);
  const [isQaStreaming, setIsQaStreaming] = useState(false);
  const [qaStreamingAnswer, setQaStreamingAnswer] = useState("");
  const [qaStreamingReasoning, setQaStreamingReasoning] = useState("");
  const [qaError, setQaError] = useState<string | null>(null);
  const [qaDraftQuestion, setQaDraftQuestion] = useState<{ id: number; text: string } | null>(null);

  const qaAbortRef = useRef<AbortController | null>(null);
  const { isPrivateNow, startPrivateWork } = usePrivateModeTracker(privateMode);

  const qaMessages = useMemo(
    () => shownQaMessages(currentHistory, pendingQuestion),
    [currentHistory, pendingQuestion],
  );

  useEffect(() => {
    return () => {
      qaAbortRef.current?.abort();
      qaAbortRef.current = null;
    };
  }, []);

  const stopQaStreaming = useCallback(() => {
    qaAbortRef.current?.abort();
  }, []);

  /** Drops the Q&A in progress, for when the workspace shows another record (or none). */
  const resetQaState = useCallback(() => {
    qaAbortRef.current?.abort();
    qaAbortRef.current = null;
    setIsQaStreaming(false);
    setQaStreamingAnswer("");
    setQaStreamingReasoning("");
    setPendingQuestion(null);
    setQaError(null);
  }, []);

  const sendQuestion = useCallback(
    async (question: string) => {
      if (!currentHistory || isQaStreaming) return;

      const targetHistory = currentHistory;
      const keepPrivate = startPrivateWork();
      const pastMessages = buildValidPastMessages(targetHistory.qa_messages);

      const controller = replaceAbortController(qaAbortRef);

      setIsQaStreaming(true);
      setQaStreamingAnswer("");
      setQaStreamingReasoning("");
      setQaError(null);

      // Set when the server accepts the question; control-flow analysis does not see that
      let pendingUserMessage = null as QAMessage | null;

      const clearPendingQuestion = (messageId: string) => {
        setPendingQuestion((prev) => (prev?.message.id === messageId ? null : prev));
      };
      const rollbackPendingUserMessage = () => {
        if (!pendingUserMessage) return;
        clearPendingQuestion(pendingUserMessage.id);
        pendingUserMessage = null;
      };

      const outcome = await runLlmStream<QAStreamResult>({
        request: (onEvent, signal) =>
          api.streamQA(
            {
              source_text: targetHistory.source_text.slice(0, MAX_SOURCE_TEXT_CHARS),
              translated_text: targetHistory.translated_text.slice(0, MAX_TRANSLATED_TEXT_CHARS),
              source_lang: targetHistory.source_lang,
              target_lang: targetHistory.target_lang,
              tone: targetHistory.tone,
              custom_instruction: targetHistory.custom_instruction,
              past_messages: pastMessages,
              question,
              provider_id: activeProvider?.id || targetHistory.provider_id || null,
              model: selectedModel || activeProvider?.default_model || "",
              ui_lang: locale,
              ...(activePreferences.length > 0 ? { user_preferences: activePreferences } : {}),
              ...(activeGlossary.length > 0 ? { glossary_terms: activeGlossary } : {}),
            },
            onEvent,
            signal,
          ),
        signal: controller.signal,
        // The question joins the thread once the server has accepted it
        onStart: (event) => {
          const userMessage: QAMessage = {
            id: generateHistoryId(),
            role: "user",
            content: question,
            reasoning_text: "",
            model_name: event.model,
            created_at: new Date().toISOString(),
          };
          pendingUserMessage = userMessage;
          setPendingQuestion({ historyId: targetHistory.id, message: userMessage });
        },
        onProgress: ({ content, reasoning }) => {
          setQaStreamingReasoning(reasoning);
          setQaStreamingAnswer(content);
        },
        fallbackMessage: messagesRef.current.app.qaErrorFallback,
        errorMessages: messagesRef.current.apiErrors,
      });

      try {
        if (outcome.status === "done" && pendingUserMessage) {
          const result = outcome.result;
          const userMessage = pendingUserMessage;
          const assistantMessage: QAMessage = {
            id: generateHistoryId(),
            role: "assistant",
            content: result.content,
            reasoning_text: result.reasoning_text,
            model_name: result.model_name,
            created_at: new Date().toISOString(),
          };

          // Private mode keeps the exchange in memory if it was on when the question was sent or
          // was switched on while the answer streamed; so does a record made in private mode.
          const historyWriter = historyWriterFor(keepPrivate(), targetHistory);
          let storedHistory: TranslationHistoryRecord | null = null;
          try {
            storedHistory = await historyWriter.appendQaExchange(
              targetHistory,
              userMessage,
              assistantMessage,
            );
            if (historyWriter.persistent) onRefreshHistories();
          } catch {
            // Keep the reply visible even if browser storage persistence fails
          }
          if (!controller.signal.aborted) {
            // Without a stored copy the exchange is added to the record as shown now, not to
            // `targetHistory`: a translation may have updated the record while the answer streamed.
            // Either update is dropped if the workspace has moved on to another record.
            dispatch(
              storedHistory
                ? { type: "historyUpdated", record: storedHistory }
                : {
                    type: "qaExchangeAdded",
                    historyId: targetHistory.id,
                    question: userMessage,
                    answer: assistantMessage,
                    updatedAt: new Date().toISOString(),
                  },
            );
          }
          clearPendingQuestion(userMessage.id);
        } else {
          rollbackPendingUserMessage();
          if (outcome.status === "error") setQaError(outcome.error.message);
        }
      } finally {
        if (releaseAbortController(qaAbortRef, controller)) {
          setIsQaStreaming(false);
          setQaStreamingAnswer("");
          setQaStreamingReasoning("");
        }
      }
    },
    [
      currentHistory,
      isQaStreaming,
      activeProvider,
      selectedModel,
      activePreferences,
      activeGlossary,
      startPrivateWork,
      locale,
      dispatch,
      onRefreshHistories,
    ],
  );

  const clearQA = useCallback(async () => {
    if (!currentHistory) return;
    const historyWriter = historyWriterFor(isPrivateNow(), currentHistory);
    try {
      const stored = await historyWriter.clearQa(currentHistory);
      dispatch(
        stored
          ? { type: "historyUpdated", record: stored }
          : { type: "qaCleared", historyId: currentHistory.id },
      );
      setQaError(null);
      if (historyWriter.persistent) onRefreshHistories();
    } catch {
      // ignore
    }
  }, [currentHistory, isPrivateNow, dispatch, onRefreshHistories]);

  const prefillDraftQuestion = useCallback((prefix: string) => {
    setQaDraftQuestion({ id: Date.now(), text: prefix });
  }, []);

  return {
    qaMessages,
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
  };
}
