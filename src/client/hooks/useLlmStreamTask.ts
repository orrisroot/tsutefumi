import { useCallback, useEffect, useRef, useState } from "react";
import {
  type RunLlmStreamOptions,
  releaseAbortController,
  replaceAbortController,
  runLlmStream,
} from "../api/llmStream";
import { useI18n } from "../i18n";

export interface LlmStreamTaskState<R> {
  isRunning: boolean;
  /** The reasoning streamed so far, then the result's. */
  reasoning: string;
  /** The last run's result; null while running, after an error, or once cleared. */
  result: R | null;
  error: string | null;
}

const IDLE: LlmStreamTaskState<never> = {
  isRunning: false,
  reasoning: "",
  result: null,
  error: null,
};

/**
 * One LLM request whose result the user reviews, such as candidates extracted from Q&A: its
 * progress, result or error, and the request itself, which a new run or `clear` cancels.
 */
export function useLlmStreamTask<R extends { reasoning_text: string }>() {
  const { messages } = useI18n();
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const [state, setState] = useState<LlmStreamTaskState<R>>(IDLE);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const clear = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setState(IDLE);
  }, []);

  const run = useCallback(
    async (request: RunLlmStreamOptions<R>["request"], fallbackMessage: string): Promise<void> => {
      const controller = replaceAbortController(abortRef);
      setState({ ...IDLE, isRunning: true });

      const outcome = await runLlmStream<R>({
        request,
        signal: controller.signal,
        onProgress: ({ reasoning }) => setState((prev) => ({ ...prev, reasoning })),
        fallbackMessage,
        errorMessages: messagesRef.current.apiErrors,
      });

      // A newer run or `clear` owns the state once it has replaced this request
      if (!releaseAbortController(abortRef, controller)) return;
      setState((prev) => {
        if (outcome.status === "done") {
          return { ...IDLE, reasoning: outcome.result.reasoning_text, result: outcome.result };
        }
        if (outcome.status === "error") {
          return { ...prev, isRunning: false, error: outcome.error.message };
        }
        return { ...prev, isRunning: false };
      });
    },
    [],
  );

  return { ...state, run, clear };
}
