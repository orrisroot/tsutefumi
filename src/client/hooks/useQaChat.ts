import { useCallback, useRef, useState } from "react";
import { MAX_QA_CONTEXT_MESSAGES } from "../../shared/constants.ts";
import { api } from "../api/client";
import { useI18n } from "../i18n";
import { generateHistoryId, historyStore } from "../storage/historyStore";
import type { LLMProvider, QAMessage, QAStreamResult, TranslationHistoryRecord } from "../types";
import { createStreamAccumulator } from "../utils/streamAccumulator";

export interface UseQaChatParams {
  currentHistory: TranslationHistoryRecord | null;
  currentHistoryIdRef: React.RefObject<string | null>;
  activeProvider: LLMProvider | null;
  selectedModel: string;
  onUpdateCurrentHistory: (record: TranslationHistoryRecord) => void;
  onRefreshHistories: () => void;
}

export function useQaChat({
  currentHistory,
  currentHistoryIdRef,
  activeProvider,
  selectedModel,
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

  const stopQaStreaming = useCallback(() => {
    qaAbortRef.current?.abort();
  }, []);

  const resetQaState = useCallback((nextMessages: QAMessage[] = []) => {
    qaAbortRef.current?.abort();
    setQaMessages(nextMessages);
    setQaError(null);
  }, []);

  const sendQuestion = useCallback(
    async (question: string) => {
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

      const accumulator = createStreamAccumulator();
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
              case "promote_to_reasoning":
              case "content": {
                const next = accumulator.applyDelta(event);
                setQaStreamingReasoning(next.reasoning);
                setQaStreamingAnswer(next.content);
                break;
              }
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

          try {
            const updatedHistory = await historyStore.appendQAExchange(
              targetHistory.id,
              userMessage,
              assistantMessage,
            );
            if (currentHistoryIdRef.current === targetHistory.id) {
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
            if (currentHistoryIdRef.current === targetHistory.id) {
              setQaMessages((prev) => [...prev, assistantMessage]);
            }
          }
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
    },
    [
      currentHistory,
      isQaStreaming,
      qaMessages,
      activeProvider,
      selectedModel,
      locale,
      currentHistoryIdRef,
      onUpdateCurrentHistory,
      onRefreshHistories,
    ],
  );

  const clearQA = useCallback(async () => {
    if (!currentHistory) return;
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
  }, [currentHistory, onUpdateCurrentHistory, onRefreshHistories]);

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
