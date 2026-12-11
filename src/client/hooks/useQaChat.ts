import { useCallback, useEffect, useRef, useState } from "react";
import {
  MAX_QA_CONTEXT_MESSAGES,
  MAX_QA_PAST_MESSAGE_CHARS,
  MAX_QA_PAST_MESSAGES_TOTAL_CHARS,
  MAX_SOURCE_TEXT_CHARS,
  MAX_TRANSLATED_TEXT_CHARS,
} from "../../shared/constants.ts";
import { api } from "../api/client";
import { useI18n } from "../i18n";
import { generateHistoryId, historyStore, isPrivateHistoryId } from "../storage/historyStore";
import type {
  LLMProvider,
  PromptGlossaryEntry,
  PromptPreferenceRule,
  QAMessage,
  QAPastMessage,
  QAStreamResult,
  TranslationHistoryRecord,
} from "../types";
import { createRafBatcher } from "../utils/rafBatch";
import { createStreamAccumulator } from "../utils/streamAccumulator";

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
  // Private mode can be switched on while an answer streams: read the live value on completion.
  const privateModeRef = useRef(privateMode);
  privateModeRef.current = privateMode;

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
      const pastMessages = buildValidPastMessages(qaMessages);

      qaAbortRef.current?.abort();
      const controller = new AbortController();
      qaAbortRef.current = controller;

      setIsQaStreaming(true);
      setQaStreamingAnswer("");
      setQaStreamingReasoning("");
      setQaError(null);

      const accumulator = createStreamAccumulator();
      const streamBatcher = createRafBatcher<{ content: string; reasoning: string }>((next) => {
        if (controller.signal.aborted) return;
        setQaStreamingReasoning(next.reasoning);
        setQaStreamingAnswer(next.content);
      });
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
          (event) => {
            if (controller.signal.aborted) return;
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
              case "promote_to_reasoning":
              case "content": {
                const next = accumulator.applyDelta(event);
                streamBatcher.schedule(next);
                break;
              }
              case "done":
                streamBatcher.cancel();
                completedResult = event.result;
                break;
              case "error":
                streamBatcher.cancel();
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

          // Private mode on at the start, or switched on while the answer streamed: keep it in memory.
          if (privateMode || privateModeRef.current || isPrivateHistoryId(targetHistory.id)) {
            if (!controller.signal.aborted && currentHistoryIdRef.current === targetHistory.id) {
              const nextMessages = [...targetHistory.qa_messages, userMessage, assistantMessage];
              const updatedRecord: TranslationHistoryRecord = {
                ...targetHistory,
                qa_messages: nextMessages,
                updated_at: new Date().toISOString(),
              };
              onUpdateCurrentHistory(updatedRecord);
              setQaMessages(nextMessages);
            }
          } else {
            try {
              const updatedHistory = await historyStore.appendQAExchange(
                targetHistory.id,
                userMessage,
                assistantMessage,
              );
              if (!controller.signal.aborted && currentHistoryIdRef.current === targetHistory.id) {
                if (updatedHistory) {
                  onUpdateCurrentHistory(updatedHistory);
                  setQaMessages(updatedHistory.qa_messages);
                } else {
                  setQaMessages((prev) => [...prev, assistantMessage]);
                }
              }
              onRefreshHistories();
            } catch {
              // Keep the Q&A reply visible in UI even if browser storage persistence fails
              if (!controller.signal.aborted && currentHistoryIdRef.current === targetHistory.id) {
                setQaMessages((prev) => [...prev, assistantMessage]);
              }
            }
          }
        } else {
          rollbackPendingUserMessage();
        }
      } catch (err) {
        rollbackPendingUserMessage();
        if (
          !controller.signal.aborted &&
          !(err instanceof DOMException && err.name === "AbortError")
        ) {
          setQaError(err instanceof Error ? err.message : messagesRef.current.app.qaErrorFallback);
        }
      } finally {
        streamBatcher.cancel();
        if (qaAbortRef.current === controller) {
          qaAbortRef.current = null;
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
      privateMode,
      locale,
      currentHistoryIdRef,
      onUpdateCurrentHistory,
      onRefreshHistories,
    ],
  );

  const clearQA = useCallback(async () => {
    if (!currentHistory) return;
    if (privateMode || isPrivateHistoryId(currentHistory.id)) {
      onUpdateCurrentHistory({ ...currentHistory, qa_messages: [] });
      setQaMessages([]);
      setQaError(null);
      return;
    }
    try {
      const updated = await historyStore.clearQA(currentHistory.id);
      if (updated) {
        onUpdateCurrentHistory(updated);
      }
      setQaMessages([]);
      setQaError(null);
      onRefreshHistories();
    } catch {
      // ignore
    }
  }, [currentHistory, privateMode, onUpdateCurrentHistory, onRefreshHistories]);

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
