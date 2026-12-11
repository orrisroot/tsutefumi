/**
 * Shared SSE streaming handler for translation, follow-up Q&A, and Markdown formatting routes.
 */

import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import type {
  ApiErrorCode,
  ConsolidatePreferencesStreamEvent,
  ExtractPreferencesStreamEvent,
  FormatStreamEvent,
  QAStreamEvent,
  TranslateStreamEvent,
} from "../../shared/types.ts";
import {
  LLMClientError,
  type StreamChatCompletionParams,
  type StreamEvent,
  type TokenUsage,
} from "../services/llmClient.ts";
import type { LogFields, StructuredLogger } from "../services/logger.ts";
import {
  buildRateLimitMessage,
  type ModelDiscoveryCache,
  redactProviderModelIds,
  redactRealModelId,
} from "../services/modelDiscoveryCache.ts";
import type { ChatMessage } from "../services/prompts.ts";
import {
  isOpaqueModelId,
  type ModelRequestSettings,
  type ProviderConfig,
  type ProviderRegistryOptions,
  ProviderResolutionError,
  type ResolvedProviderModel,
  requireProviderAsync,
  resolveModelForProvider,
} from "../services/providerRegistry.ts";
import { estimateTokenCount, type TelemetryCollector } from "../services/telemetry.ts";
import type { AuthPrincipal, ConcurrencyLimitStore, CooldownStore } from "../stores/interfaces.ts";
import type { ValidationResult } from "../validation.ts";
import { apiError, llmErrorCode } from "./apiErrors.ts";

export type ApiBindings = {
  Variables: {
    requestId: string;
    rateLimited?: boolean;
    concurrencyRejected?: boolean;
    principal?: AuthPrincipal | null;
  };
};

export type ApiContext = Context<ApiBindings>;

export type StreamKind = "translate" | "qa" | "format" | "extract" | "consolidate";
export type EmptyResponseKind = "translation" | "qa" | "format" | "extract" | "consolidate";
export type AnyStreamEvent =
  | TranslateStreamEvent
  | QAStreamEvent
  | FormatStreamEvent
  | ExtractPreferencesStreamEvent
  | ConsolidatePreferencesStreamEvent;

export interface StreamEndpointSpec<TData, TEvent extends AnyStreamEvent> {
  kind: StreamKind;
  emptyKind: EmptyResponseKind;
  unexpectedErrorMessage: string;
  /** Set false for structured endpoints that parse final output on the server instead of streaming raw content tokens. */
  emitContentDeltas?: boolean;
  validate: (raw: unknown) => ValidationResult<TData>;
  getProviderSelection: (data: TData) => { providerId: string; model: string };
  buildMessages: (data: TData) => ChatMessage[];
  getTemperature: (provider: ProviderConfig) => number;
  getMaxTokens: (provider: ProviderConfig) => number | null;
  getEmptyLogFields?: (data: TData) => LogFields;
  getCompletedLogFields: (data: TData) => LogFields;
  buildDoneEvent: (params: {
    provider: ProviderConfig;
    model: string;
    content: string;
    reasoning: string;
    data: TData;
  }) => TEvent;
}

/**
 * Drop the client's TCP connection when the Node adapter exposes it (`c.env.outgoing`), so a
 * client that stopped reading does not keep a socket and its buffered output alive. Other
 * runtimes rely on the stream abort alone.
 */
function destroyConnection(c: Context): void {
  const env = c.env as { outgoing?: { destroy?: () => void } } | undefined;
  try {
    env?.outgoing?.destroy?.();
  } catch {
    // The connection may already be closed.
  }
}

/** Sent to streams still open when the server stops, so clients do not keep a cut-off answer. */
const SERVER_SHUTDOWN_MESSAGE =
  "The server is shutting down, so the response was cut off. Please try again shortly.";

const EMPTY_RESPONSE_MESSAGES: Record<
  EmptyResponseKind,
  {
    lengthWithReasoning: string;
    lengthWithoutReasoning: string;
    reasoningOnly: string;
    empty: string;
  }
> = {
  qa: {
    lengthWithReasoning:
      "The model reached the token limit while reasoning before generating an answer. Increase or clear qa_max_tokens / max_tokens in providers.json, or try another model.",
    lengthWithoutReasoning:
      "The model reached the token limit before generating an answer. Increase or clear qa_max_tokens / max_tokens in providers.json, or try another model.",
    reasoningOnly:
      "The model only returned reasoning output without a final answer. Please retry or try another model.",
    empty: "The model returned an empty response.",
  },
  format: {
    lengthWithReasoning:
      "The model reached the token limit while reasoning before generating formatted Markdown. Increase or clear max_tokens in providers.json, or try another model.",
    lengthWithoutReasoning:
      "The model reached the token limit before generating formatted Markdown. Increase or clear max_tokens in providers.json, or try another model.",
    reasoningOnly:
      "The model only returned reasoning output without formatted Markdown. Please retry or try another model.",
    empty: "The model returned empty Markdown output. Please retry or try another model.",
  },
  translation: {
    lengthWithReasoning:
      "The model reached the token limit while reasoning before generating a translation. Increase or clear max_tokens in providers.json, or try another model.",
    lengthWithoutReasoning:
      "The model reached the token limit before generating a translation. Increase or clear max_tokens in providers.json, or try another model.",
    reasoningOnly:
      "The model only returned reasoning output without a translation. Please retry or try another model.",
    empty:
      "The model returned an empty translation. Please select another model or check your input.",
  },
  extract: {
    lengthWithReasoning:
      "The model reached the token limit while reasoning before extracting preferences. Increase or clear qa_max_tokens / max_tokens in providers.json, or try another model.",
    lengthWithoutReasoning:
      "The model reached the token limit before extracting preferences. Increase or clear qa_max_tokens / max_tokens in providers.json, or try another model.",
    reasoningOnly:
      "The model only returned reasoning output without extracted preferences. Please retry or try another model.",
    empty: "The model returned an empty response while extracting preferences.",
  },
  consolidate: {
    lengthWithReasoning:
      "The model reached the token limit while reasoning before consolidating rules. Increase or clear qa_max_tokens / max_tokens in providers.json, or try another model.",
    lengthWithoutReasoning:
      "The model reached the token limit before consolidating rules. Increase or clear qa_max_tokens / max_tokens in providers.json, or try another model.",
    reasoningOnly:
      "The model only returned reasoning output without consolidated rules. Please retry or try another model.",
    empty: "The model returned an empty response while consolidating rules.",
  },
};

function buildEmptyResponseError(
  kind: EmptyResponseKind,
  finishReason: string | null,
  hasReasoning: boolean,
): { message: string; code: ApiErrorCode } {
  const normalizedReason = (finishReason ?? "").trim().toLowerCase();
  const table = EMPTY_RESPONSE_MESSAGES[kind];
  if (normalizedReason === "length" || normalizedReason === "max_tokens") {
    return {
      message: hasReasoning ? table.lengthWithReasoning : table.lengthWithoutReasoning,
      code: "output_token_limit",
    };
  }
  if (normalizedReason === "content_filter") {
    return {
      message: "The response was blocked by the model's content filter.",
      code: "content_filter",
    };
  }
  return hasReasoning
    ? { message: table.reasoningOnly, code: "reasoning_only" }
    : { message: table.empty, code: "empty_response" };
}

function estimatePromptTokens(messages: readonly ChatMessage[]): number {
  let total = 0;
  for (const msg of messages) {
    total += estimateTokenCount(msg.content) + 4;
  }
  return total;
}

async function parseJsonBody(req: Request): Promise<{ ok: true; data: unknown } | { ok: false }> {
  try {
    const data: unknown = await req.json();
    return { ok: true, data };
  } catch {
    return { ok: false };
  }
}

export interface StreamHandlerDeps {
  registryOpts: ProviderRegistryOptions;
  discoveryCache: ModelDiscoveryCache;
  streamChatFn: (params: StreamChatCompletionParams) => AsyncGenerator<StreamEvent>;
  rateLimitGuard: CooldownStore;
  concurrencyLimiter: ConcurrencyLimitStore;
  telemetry: TelemetryCollector;
  logger: StructuredLogger;
  maxStreamOutputChars: number;
  sseHeartbeatIntervalMs: number;
  /**
   * How long one SSE write may wait for the client to read before the client is treated as
   * gone (<= 0 disables). Without it, a client that keeps the connection open but never reads
   * holds a concurrency slot forever, because the server waits for the socket to drain.
   */
  streamWriteStallMs: number;
  shutdownSignal?: AbortSignal;
  isShuttingDown: () => boolean;
  getClientKey: (c: ApiContext) => string;
}

export function createLlmStreamHandler<TData, TEvent extends AnyStreamEvent>(
  deps: StreamHandlerDeps,
  spec: StreamEndpointSpec<TData, TEvent>,
) {
  const resolveStreamProviderAndModel = async (
    providerId: string,
    requestedModel: string,
  ): Promise<ResolvedProviderModel> => {
    const candidate = await requireProviderAsync(deps.registryOpts, providerId);

    let discoveredMap: ReadonlyMap<string, string> | null = null;
    if (candidate.discoverModels) {
      let cached = deps.discoveryCache.getCached(candidate);
      const trimmedModel = requestedModel.trim();
      const shouldSkipDiscovery =
        !trimmedModel ||
        !isOpaqueModelId(trimmedModel) ||
        trimmedModel === candidate.defaultPublicModelId ||
        candidate.modelVariants.some((variant) => variant.publicModelId === trimmedModel);

      if (!cached && !shouldSkipDiscovery) {
        try {
          const discovered = await deps.discoveryCache.discover(candidate, 15);
          cached =
            deps.discoveryCache.getCached(candidate) ??
            deps.discoveryCache.setCached(candidate, discovered);
        } catch (err) {
          if (err instanceof LLMClientError) {
            const safeMessage = redactProviderModelIds(
              candidate,
              err.message,
              undefined,
              deps.discoveryCache.getCached(candidate)?.ids,
            );
            throw new LLMClientError(
              safeMessage,
              err.statusCode,
              err.errorKind,
              err.retryAfterSeconds,
            );
          }
          throw err;
        }
      }
      discoveredMap = cached?.publicToReal ?? null;
    }

    return resolveModelForProvider(candidate, requestedModel, discoveredMap);
  };

  // The route admits the request (shutdown and rate-limit checks) before the body is read.
  return async (c: ApiContext): Promise<Response> => {
    // Checked again: shutdown may have begun while the body was uploading.
    if (deps.isShuttingDown()) {
      c.header("Retry-After", "5");
      return c.json(
        apiError("server_shutting_down", "Server is shutting down. Please retry shortly."),
        503,
      );
    }

    const parsedBody = await parseJsonBody(c.req.raw);
    if (!parsedBody.ok) {
      return c.json({ detail: "Invalid JSON request body." }, 400);
    }

    const validated = spec.validate(parsedBody.data);
    if (!validated.ok) {
      return c.json(validated.errors, 400);
    }

    const data = validated.data;
    const selection = spec.getProviderSelection(data);
    let provider: ProviderConfig;
    let model: string;
    let publicModel: string;
    let displayName: string;
    let modelSettings: ModelRequestSettings;
    try {
      ({
        provider,
        model,
        publicModel,
        displayName,
        settings: modelSettings,
      } = await resolveStreamProviderAndModel(selection.providerId, selection.model));
    } catch (err) {
      if (err instanceof ProviderResolutionError) {
        return c.json(apiError(err.code, err.message), 400);
      }
      if (err instanceof LLMClientError) {
        return c.json(apiError(llmErrorCode(err), err.message), 502);
      }
      throw err;
    }

    const blocked = await deps.rateLimitGuard.check(provider, model);
    if (blocked) {
      deps.logger.warn("llm.provider.rate_limited", {
        request_id: c.get("requestId") ?? "",
        provider_id: provider.id,
        provider_name: provider.name,
        model,
        retry_after_seconds: blocked.retryAfterSeconds,
        reason: blocked.reason,
        source: "stream",
      });
      c.header("Retry-After", String(blocked.retryAfterSeconds));
      return c.json(
        apiError("provider_rate_limited", buildRateLimitMessage(provider, blocked)),
        429,
      );
    }

    const clientKey = deps.getClientKey(c);
    const releaseSlot = await deps.concurrencyLimiter.acquire(clientKey);
    if (!releaseSlot) {
      c.set("concurrencyRejected", true);
      c.header("Retry-After", "5");
      return c.json(
        apiError(
          "too_many_streams",
          "Too many concurrent streaming requests. Please wait a moment and try again.",
        ),
        429,
      );
    }

    const requestId = c.get("requestId") ?? "";
    const messages = spec.buildMessages(data);
    const temperature = spec.getTemperature(provider);
    const maxTokens = spec.getMaxTokens(provider);

    c.header("X-Accel-Buffering", "no");
    c.header("Cache-Control", "no-cache");

    const releaseActiveStream = deps.telemetry.recordStreamStart();
    try {
      return streamSSE(c, async (stream) => {
        const streamStartedAt = performance.now();
        let ttftMs: number | null = null;
        let reportedUsage: TokenUsage | null = null;
        const abortController = new AbortController();
        let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;

        const clearHeartbeat = () => {
          if (heartbeatTimer !== null) {
            clearTimeout(heartbeatTimer);
            heartbeatTimer = null;
          }
        };

        const scheduleHeartbeat = () => {
          clearHeartbeat();
          if (
            deps.sseHeartbeatIntervalMs <= 0 ||
            stream.aborted ||
            abortController.signal.aborted
          ) {
            return;
          }
          heartbeatTimer = setTimeout(() => {
            heartbeatTimer = null;
            if (stream.aborted || abortController.signal.aborted) {
              return;
            }
            void guardWrite(stream.write(": keepalive\n\n"))
              .then(() => {
                scheduleHeartbeat();
              })
              .catch(() => {
                clearHeartbeat();
              });
          }, deps.sseHeartbeatIntervalMs);
          heartbeatTimer.unref?.();
        };

        // A write that cannot finish within streamWriteStallMs means the client stopped reading:
        // stop the upstream request, abort the stream (Hono then cancels its internal reader, so
        // the blocked write settles and the slot is released) and drop the connection.
        const onClientStalled = () => {
          if (stream.aborted) return;
          deps.logger.warn("llm.stream.client_stalled", {
            request_id: requestId,
            kind: spec.kind,
            provider_id: provider.id,
            model,
            stall_ms: deps.streamWriteStallMs,
          });
          clearHeartbeat();
          abortController.abort();
          stream.abort();
          destroyConnection(c);
        };
        const guardWrite = async (write: Promise<unknown>): Promise<void> => {
          if (deps.streamWriteStallMs <= 0) {
            await write;
            return;
          }
          let stallTimer: ReturnType<typeof setTimeout> | undefined;
          const stalled = new Promise<void>((resolve) => {
            stallTimer = setTimeout(() => {
              onClientStalled();
              resolve();
            }, deps.streamWriteStallMs);
            stallTimer.unref?.();
          });
          try {
            await Promise.race([write, stalled]);
          } finally {
            clearTimeout(stallTimer);
          }
        };

        let shutdownRequested = false;
        const onServerShutdown = () => {
          shutdownRequested = true;
          clearHeartbeat();
          abortController.abort(new Error("Server shutting down"));
        };
        if (deps.shutdownSignal) {
          if (deps.shutdownSignal.aborted) {
            onServerShutdown();
          } else {
            deps.shutdownSignal.addEventListener("abort", onServerShutdown, { once: true });
          }
        }

        stream.onAbort(() => {
          clearHeartbeat();
          abortController.abort();
          releaseSlot();
          releaseActiveStream();
        });

        const sendEvent = async (payload: AnyStreamEvent) => {
          clearHeartbeat();
          await guardWrite(stream.writeSSE({ data: JSON.stringify(payload) }));
          scheduleHeartbeat();
        };

        let outcomeRecorded = false;
        const recordOutcomeOnce = (
          input: Parameters<TelemetryCollector["recordStreamOutcome"]>[0],
        ): boolean => {
          if (outcomeRecorded) return false;
          outcomeRecorded = true;
          deps.telemetry.recordStreamOutcome(input);
          return true;
        };

        const recordAborted = () => {
          const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
          if (
            !recordOutcomeOnce({
              providerId: provider.id,
              providerName: provider.name,
              model: publicModel,
              outcome: "aborted",
              durationMs,
              ttftMs,
              reportedUsage,
            })
          ) {
            return;
          }
          deps.logger.info("llm.stream.aborted", {
            request_id: requestId,
            kind: spec.kind,
            provider_id: provider.id,
            model,
            duration_ms: durationMs,
          });
        };

        // Every stream ends with a done or error event, so clients never mistake a cut-off
        // response for a finished one. A client that went away gets nothing.
        const finishAborted = async () => {
          recordAborted();
          if (shutdownRequested && !stream.aborted) {
            await sendEvent({
              type: "error",
              message: SERVER_SHUTDOWN_MESSAGE,
              code: "server_shutting_down",
              status: 503,
            }).catch(() => {});
          }
        };

        const contentParts: string[] = [];
        const reasoningParts: string[] = [];
        let accumulatedChars = 0;
        let finishReason: string | null = null;

        try {
          await sendEvent({
            type: "start",
            provider_id: provider.id,
            provider_name: provider.name,
            model: displayName,
          });

          for await (const evt of deps.streamChatFn({
            baseUrl: provider.baseUrl,
            model,
            messages,
            apiKey: provider.apiKey,
            temperature,
            maxTokens,
            reasoningEffort: modelSettings?.reasoningEffort,
            extraBody: modelSettings?.extraBody,
            timeoutSeconds: provider.timeoutSeconds,
            extraHeaders: provider.extraHeaders,
            providerLabel: provider.name,
            signal: abortController.signal,
          })) {
            if (stream.aborted || abortController.signal.aborted) {
              await finishAborted();
              return;
            }
            if (evt.kind === "usage") {
              reportedUsage = evt.usage;
            } else if (evt.kind === "finish") {
              finishReason = evt.finishReason;
            } else {
              if (ttftMs === null) {
                ttftMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
              }
              accumulatedChars += evt.text.length;
              if (accumulatedChars > deps.maxStreamOutputChars) {
                abortController.abort();
                const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
                recordOutcomeOnce({
                  providerId: provider.id,
                  providerName: provider.name,
                  model: publicModel,
                  outcome: "error",
                  durationMs,
                  ttftMs,
                  errorKind: "output_limit",
                  reportedUsage,
                });
                deps.logger.warn("llm.stream.error", {
                  request_id: requestId,
                  kind: spec.kind,
                  provider_id: provider.id,
                  model,
                  error_kind: "output_limit",
                  duration_ms: durationMs,
                });
                await sendEvent({
                  type: "error",
                  message: "The model response exceeded the maximum allowed length.",
                  code: "output_too_long",
                });
                return;
              }
              if (evt.kind === "reasoning") {
                reasoningParts.push(evt.text);
                await sendEvent({ type: "reasoning", delta: evt.text });
              } else if (evt.kind === "promote_to_reasoning") {
                const promotedBuffered = contentParts.length > 0 ? contentParts.join("") : "";
                if (promotedBuffered) {
                  reasoningParts.push(promotedBuffered);
                  contentParts.length = 0;
                }
                if (evt.text) {
                  reasoningParts.push(evt.text);
                }
                if (spec.emitContentDeltas === false) {
                  const fullPromoted = promotedBuffered + evt.text;
                  if (fullPromoted) {
                    await sendEvent({ type: "reasoning", delta: fullPromoted });
                  }
                } else {
                  await sendEvent({ type: "promote_to_reasoning", delta: evt.text });
                }
              } else {
                contentParts.push(evt.text);
                if (spec.emitContentDeltas !== false) {
                  await sendEvent({ type: "content", delta: evt.text });
                }
              }
            }
          }

          if (stream.aborted || abortController.signal.aborted) {
            await finishAborted();
            return;
          }

          const outputText = contentParts.join("").trim();
          const reasoningText = reasoningParts.join("").trim();
          const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
          const promptEst = estimatePromptTokens(messages);
          const completionEst = estimateTokenCount(outputText) + estimateTokenCount(reasoningText);
          const estimatedUsage: TokenUsage = {
            promptTokens: promptEst,
            completionTokens: completionEst,
            totalTokens: promptEst + completionEst,
          };

          if (!outputText) {
            recordOutcomeOnce({
              providerId: provider.id,
              providerName: provider.name,
              model: publicModel,
              outcome: "empty",
              durationMs,
              ttftMs,
              errorKind: finishReason ?? "empty_response",
              reportedUsage,
              estimatedUsage,
            });
            deps.logger.warn("llm.stream.empty", {
              request_id: requestId,
              kind: spec.kind,
              provider_id: provider.id,
              model,
              ...(spec.getEmptyLogFields?.(data) ?? {}),
              finish_reason: finishReason ?? "unknown",
              reasoning_chars: reasoningText.length,
              max_tokens: maxTokens ?? "unset",
              duration_ms: durationMs,
            });
            await sendEvent({
              type: "error",
              ...buildEmptyResponseError(spec.emptyKind, finishReason, Boolean(reasoningText)),
            });
            return;
          }

          const finalEvent = spec.buildDoneEvent({
            provider,
            model: displayName,
            content: outputText,
            reasoning: reasoningText,
            data,
          });

          if (finalEvent.type === "error") {
            recordOutcomeOnce({
              providerId: provider.id,
              providerName: provider.name,
              model: publicModel,
              outcome: "error",
              durationMs,
              ttftMs,
              errorKind: "parse",
              reportedUsage,
              estimatedUsage,
            });
            deps.logger.warn("llm.stream.error", {
              request_id: requestId,
              kind: spec.kind,
              provider_id: provider.id,
              model,
              error_kind: "parse",
              output_chars: outputText.length,
              duration_ms: durationMs,
            });
            await sendEvent(finalEvent);
            return;
          }

          recordOutcomeOnce({
            providerId: provider.id,
            providerName: provider.name,
            model: publicModel,
            outcome: "completed",
            durationMs,
            ttftMs,
            reportedUsage,
            estimatedUsage,
          });
          const activeTokens = reportedUsage ?? estimatedUsage;
          deps.logger.info("llm.stream.completed", {
            request_id: requestId,
            kind: spec.kind,
            provider_id: provider.id,
            model,
            ...spec.getCompletedLogFields(data),
            output_chars: outputText.length,
            reasoning_chars: reasoningText.length,
            finish_reason: finishReason ?? "stop",
            duration_ms: durationMs,
            ttft_ms: ttftMs ?? durationMs,
            prompt_tokens: activeTokens.promptTokens,
            completion_tokens: activeTokens.completionTokens,
            total_tokens: activeTokens.totalTokens,
            token_source: reportedUsage ? "upstream" : "estimated",
          });

          await sendEvent(finalEvent);
        } catch (err) {
          if (outcomeRecorded) {
            return;
          }
          const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
          if (stream.aborted || abortController.signal.aborted) {
            await finishAborted();
            return;
          }
          const errorKind = err instanceof LLMClientError ? err.errorKind : "unexpected";
          recordOutcomeOnce({
            providerId: provider.id,
            providerName: provider.name,
            model: publicModel,
            outcome: "error",
            durationMs,
            ttftMs,
            errorKind,
            reportedUsage,
          });
          if (err instanceof LLMClientError) {
            let message = redactRealModelId(err.message, model, displayName);
            message = redactProviderModelIds(
              provider,
              message,
              model,
              deps.discoveryCache.getCached(provider)?.ids,
            );
            let retryAfterSeconds = err.retryAfterSeconds ?? undefined;
            if (err.statusCode === 429) {
              const block = await deps.rateLimitGuard.record(
                provider,
                err.retryAfterSeconds,
                undefined,
                model,
              );
              if (block) {
                message = buildRateLimitMessage(provider, block);
                retryAfterSeconds = block.retryAfterSeconds;
                deps.logger.warn("llm.provider.rate_limited", {
                  request_id: requestId,
                  provider_id: provider.id,
                  provider_name: provider.name,
                  model,
                  retry_after_seconds: block.retryAfterSeconds,
                  reason: block.reason,
                  source: "stream",
                });
              }
            }
            deps.logger.warn("llm.stream.error", {
              request_id: requestId,
              kind: spec.kind,
              provider_id: provider.id,
              model,
              error_kind: errorKind,
              status_code: err.statusCode ?? undefined,
              retry_after_seconds: err.retryAfterSeconds ?? undefined,
              duration_ms: durationMs,
            });
            // A rate limit hit after the stream started still tells the client to wait and retry,
            // as the HTTP 429 response before a stream does.
            await sendEvent(
              err.statusCode === 429
                ? {
                    type: "error",
                    message,
                    code: "provider_rate_limited",
                    status: 429,
                    ...(retryAfterSeconds ? { retry_after_seconds: retryAfterSeconds } : {}),
                  }
                : { type: "error", message, code: llmErrorCode(err) },
            );
          } else {
            deps.logger.error("llm.stream.error", {
              request_id: requestId,
              kind: spec.kind,
              provider_id: provider.id,
              model,
              error_kind: errorKind,
              duration_ms: durationMs,
              error: err,
            });
            await sendEvent({
              type: "error",
              message: spec.unexpectedErrorMessage,
              code: "internal_error",
            });
          }
        } finally {
          clearHeartbeat();
          deps.shutdownSignal?.removeEventListener("abort", onServerShutdown);
          releaseSlot();
          releaseActiveStream();
        }
      });
    } catch (err) {
      releaseSlot();
      releaseActiveStream();
      throw err;
    }
  };
}
