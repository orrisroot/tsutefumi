import { type ApiErrorMessages, localizeApiError } from "../i18n/apiErrors";
import type { StreamErrorEvent } from "../types";
import { createRafBatcher } from "../utils/rafBatch";
import {
  createStreamAccumulator,
  type StreamAccumulatorState,
  type StreamDeltaEvent,
} from "../utils/streamAccumulator";
import { streamErrorToException } from "./client";

/** The events every LLM stream endpoint sends; `R` is the endpoint's final result. */
export type LlmStreamEvent<R> =
  | { type: "start"; provider_id: string; provider_name: string; model: string }
  | StreamDeltaEvent
  | { type: "done"; result: R }
  | StreamErrorEvent;

/** How a stream ended. An error event and a failed request both end as `error`. */
export type LlmStreamOutcome<R> =
  | { status: "done"; result: R }
  | { status: "error"; error: Error }
  | { status: "aborted" };

export interface RunLlmStreamOptions<R> {
  /** Starts the request, e.g. `(onEvent, signal) => api.streamTranslate(payload, onEvent, signal)`. */
  request: (onEvent: (event: LlmStreamEvent<R>) => void, signal: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
  /** The text received so far, at most once per animation frame, never after an abort. */
  onProgress?: (progress: StreamAccumulatorState) => void;
  /** The server accepted the request: the first event of every stream. */
  onStart?: (event: { provider_id: string; provider_name: string; model: string }) => void;
  /** Message for a failure that is not an Error object. */
  fallbackMessage: string;
  /** Texts for API error codes, so failures reach the user in their language. */
  errorMessages: ApiErrorMessages;
}

/** Whether `err` comes from cancelling a request (or `signal` was aborted meanwhile). */
export function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || (err instanceof DOMException && err.name === "AbortError");
}

/**
 * Runs one LLM stream request and reports how it ended, so callers only handle the result.
 * Deltas are accumulated (reasoning, content, and content promoted to reasoning) and passed to
 * `onProgress` once per frame; an error event or a thrown error becomes an `error` outcome (an
 * ApiError keeps its status, so rate limits can be retried, and gets a localized message when
 * its code is known); an abort at any point, even after the done event, is `aborted`.
 * Never throws.
 */
export async function runLlmStream<R>({
  request,
  signal = new AbortController().signal,
  onProgress,
  onStart,
  fallbackMessage,
  errorMessages,
}: RunLlmStreamOptions<R>): Promise<LlmStreamOutcome<R>> {
  const accumulator = createStreamAccumulator();
  const batcher = createRafBatcher<StreamAccumulatorState>((progress) => {
    if (!signal.aborted) onProgress?.(progress);
  });
  // Set from the event callback, which control-flow analysis does not follow
  let ending = null as LlmStreamOutcome<R> | null;

  try {
    await request((event) => {
      // The first done or error event decides the outcome; nothing after it counts.
      if (signal.aborted || ending) return;
      switch (event.type) {
        case "start":
          onStart?.(event);
          break;
        case "reasoning":
        case "promote_to_reasoning":
        case "content":
          batcher.schedule(accumulator.applyDelta(event));
          break;
        case "done":
          batcher.cancel();
          ending = { status: "done", result: event.result };
          break;
        case "error":
          // Show what had arrived before the failure
          batcher.flush();
          ending = {
            status: "error",
            error: localizeApiError(streamErrorToException(event), errorMessages),
          };
          break;
      }
    }, signal);
  } catch (err) {
    if (isAbortError(err, signal)) return { status: "aborted" };
    return {
      status: "error",
      error:
        err instanceof Error ? localizeApiError(err, errorMessages) : new Error(fallbackMessage),
    };
  } finally {
    batcher.cancel();
  }

  if (signal.aborted) return { status: "aborted" };
  // streamPost fails a stream without a done or error event, so this only guards the contract
  return ending ?? { status: "error", error: new Error(fallbackMessage) };
}

/**
 * Aborts the request a ref holds and puts a new controller in its place: one request at a time
 * per ref. Pair with {@link releaseAbortController}.
 */
export function replaceAbortController(ref: { current: AbortController | null }): AbortController {
  ref.current?.abort();
  const controller = new AbortController();
  ref.current = controller;
  return controller;
}

/**
 * Clears the ref if `controller` is still the current request. Returns false when a newer
 * request has taken its place, which then owns the busy state.
 */
export function releaseAbortController(
  ref: { current: AbortController | null },
  controller: AbortController,
): boolean {
  if (ref.current !== controller) return false;
  ref.current = null;
  return true;
}
