import { useCallback, useEffect, useRef, useState } from "react";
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

export interface UseQaChatParams {
  currentHistory: TranslationHistoryRecord | null;
  currentHistoryIdRef: React.RefObject<string | null>;
  activeProvider: LLMProvider | null;
  selectedModel: string;
  activePreferences?: PromptPreferenceRule[];
  activeGlossary?: PromptGlossaryEntry[];
  privateMode?: boolean;
  onUpdateCurrentHistory: (record: TranslationHistoryRecord) => void;
  onRefreshHistories: () => void;
}

export function useQaChat({
  currentHistory,
  currentHistoryIdRef,
  activeProvider,
  selectedModel,
  activePreferences = [],
  activeGlossary = [],
  privateMode = false,
  onUpdateCurrentHistory,
  onRefreshHistories,
}: UseQaChatParams) {
  const { locale, messages } = useI18n();
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const [qaMessages, setQaMessages] = useState<QAMessage[]>([]);
  const [isQaStreaming, setIsQaStreaming] = useState(false);
  const [qaStreamingAnswer, setQaStreamingAnswer] = useState("");
  const [qaStreamingReasoning, setQaStreamingReasoning] = useState("");
  const [qaError, setQaError] = useState<string | null>(null);
  const [qaDraftQuestion, setQaDraftQuestion] = useState<{ id: number; text: string } | null>(null);

  const qaAbortRef = useRef<AbortController | null>(null);
  const { isPrivateNow, startPrivateWork } = usePrivateModeTracker(privateMode);

  useEffect(() => {
    return () => {
      qaAbortRef.current?.abort();
      qaAbortRef.current = null;
    };
  }, []);

  const stopQaStreaming = useCallback(() => {
    qaAbortRef.current?.abort();
  }, []);

  const resetQaState = useCallback((nextMessages: QAMessage[] = []) => {
    qaAbortRef.current?.abort();
    qaAbortRef.current = null;
    setIsQaStreaming(false);
    setQaStreamingAnswer("");
    setQaStreamingReasoning("");
    setQaMessages(nextMessages);
    setQaError(null);
  }, []);

  const sendQuestion = useCallback(
    async (question: string) => {
      if (!currentHistory || isQaStreaming) return;

      const targetHistory = currentHistory;
      const keepPrivate = startPrivateWork();
      const pastMessages = buildValidPastMessages(qaMessages);

      const controller = replaceAbortController(qaAbortRef);

      setIsQaStreaming(true);
      setQaStreamingAnswer("");
      setQaStreamingReasoning("");
      setQaError(null);

      // Set when the server accepts the question; control-flow analysis does not see that
      let pendingUserMessage = null as QAMessage | null;

      const rollbackPendingUserMessage = () => {
        if (!pendingUserMessage) return;
        const removeId = pendingUserMessage.id;
        pendingUserMessage = null;
        setQaMessages((prev) => prev.filter((m) => m.id !== removeId));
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
          setQaMessages((prev) => [...prev, userMessage]);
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
          const stillShown = () =>
            !controller.signal.aborted && currentHistoryIdRef.current === targetHistory.id;
          try {
            const updatedHistory = await historyWriter.appendQaExchange(
              targetHistory,
              userMessage,
              assistantMessage,
            );
            if (stillShown()) {
              if (updatedHistory) {
                onUpdateCurrentHistory(updatedHistory);
                setQaMessages(updatedHistory.qa_messages);
              } else {
                setQaMessages((prev) => [...prev, assistantMessage]);
              }
            }
            if (historyWriter.persistent) onRefreshHistories();
          } catch {
            // Keep the Q&A reply visible in UI even if browser storage persistence fails
            if (stillShown()) {
              setQaMessages((prev) => [...prev, assistantMessage]);
            }
          }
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
      qaMessages,
      activeProvider,
      selectedModel,
      activePreferences,
      activeGlossary,
      startPrivateWork,
      locale,
      currentHistoryIdRef,
      onUpdateCurrentHistory,
      onRefreshHistories,
    ],
  );

  const clearQA = useCallback(async () => {
    if (!currentHistory) return;
    const historyWriter = historyWriterFor(isPrivateNow(), currentHistory);
    try {
      const updated = await historyWriter.clearQa(currentHistory);
      if (updated) {
        onUpdateCurrentHistory(updated);
      }
      setQaMessages([]);
      setQaError(null);
      if (historyWriter.persistent) onRefreshHistories();
    } catch {
      // ignore
    }
  }, [currentHistory, isPrivateNow, onUpdateCurrentHistory, onRefreshHistories]);

  const prefillDraftQuestion = useCallback((prefix: string) => {
    setQaDraftQuestion({ id: Date.now(), text: prefix });
  }, []);

  return {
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
  };
}
