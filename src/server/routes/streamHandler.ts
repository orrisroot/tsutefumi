/**
 * Shared SSE streaming handler for translation, follow-up Q&A, and Markdown formatting routes.
 */

import type { Context } from "hono";
import { type SSEStreamingApi, streamSSE } from "hono/streaming";
import type {
  ApiErrorCode,
  ConsolidatePreferencesStreamEvent,
  ExtractPreferencesStreamEvent,
  FormatStreamEvent,
  ImageTranscribeStreamEvent,
  ModelModality,
  QAStreamEvent,
  TranslateStreamEvent,
} from "../../shared/types.ts";
import type { StreamChatCompletionParams, StreamEvent, TokenUsage } from "../services/llmClient.ts";
import { LLMClientError } from "../services/llmErrors.ts";
import type { LogFields, StructuredLogger } from "../services/logger.ts";
import {
  buildRateLimitMessage,
  MODELS_DISCOVERY_RATE_LIMIT_SCOPE,
  type ModelDiscoveryCache,
  redactProviderModelIds,
  redactRealModelId,
} from "../services/modelDiscoveryCache.ts";
import { isOpaqueModelId, resolveModelIdSecret } from "../services/opaqueModelIds.ts";
import { derivePromptCacheKey } from "../services/promptCache.ts";
import type { ChatMessage } from "../services/prompts.ts";
import type { ProviderConfig } from "../services/providerConfig.ts";
import {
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

export type StreamKind = "translate" | "qa" | "format" | "extract" | "consolidate" | "transcribe";
export type EmptyResponseKind =
  "translation" | "qa" | "format" | "extract" | "consolidate" | "transcription";
export type AnyStreamEvent =
  | TranslateStreamEvent
  | QAStreamEvent
  | FormatStreamEvent
  | ExtractPreferencesStreamEvent
  | ConsolidatePreferencesStreamEvent
  | ImageTranscribeStreamEvent;

export interface StreamEndpointSpec<TData, TEvent extends AnyStreamEvent> {
  kind: StreamKind;
  emptyKind: EmptyResponseKind;
  unexpectedErrorMessage: string;
  /** Set false for structured endpoints that parse the final output on the server. */
  emitContentDeltas?: boolean;
  validate: (raw: unknown) => ValidationResult<TData>;
  /** Optional capability gate checked after model resolution (e.g. vision support). */
  validateTarget?: (
    target: ResolvedProviderModel,
  ) => { code: ApiErrorCode; message: string } | null;
  getProviderSelection: (data: TData) => { providerId: string; model: string };
  buildMessages: (data: TData) => ChatMessage[];
  /**
   * Stable key material for the upstream prompt cache key: identical for every
   * request that shares the reusable prompt prefix (one history's turns), and
   * different across histories. The handler HMACs it with the server secret
   * (plus the client identity) before sending, unless the provider opted out
   * with `prompt_cache_key: false`.
   */
  getPromptCacheKeyMaterial?: (data: TData) => string | null | undefined;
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
export function destroyConnection(c: Context): void {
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
  transcription: {
    lengthWithReasoning:
      "The model reached the token limit while reasoning before transcribing the image. Increase or clear max_tokens in providers.json, or try another model.",
    lengthWithoutReasoning:
      "The model reached the token limit before transcribing the image. Increase or clear max_tokens in providers.json, or try another model.",
    reasoningOnly:
      "The model only returned reasoning output without a transcription. Please retry or try another model.",
    empty: "The model returned no text for this image. The image may not contain readable text.",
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
    if (typeof msg.content === "string") {
      total += estimateTokenCount(msg.content) + 4;
    } else {
      // Text parts by length; each image part is a rough fixed allowance.
      for (const part of msg.content) {
        total += part.type === "text" ? estimateTokenCount(part.text) + 4 : 1000;
      }
    }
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
   * gone (<= 0 disables). This frees the concurrency slot of a client that keeps the connection
   * open without reading.
   */
  streamWriteStallMs: number;
  shutdownSignal?: AbortSignal;
  isShuttingDown: () => boolean;
  getClientKey: (c: ApiContext) => string;
}

/** Milliseconds since `startedAt`, to one decimal place, as logs and telemetry report them. */
function elapsedMs(startedAt: number): number {
  return Math.round((performance.now() - startedAt) * 10) / 10;
}

/** The provider and model a request names, discovering the provider's models when needed. */
async function resolveStreamTarget(
  deps: StreamHandlerDeps,
  providerId: string,
  requestedModel: string,
): Promise<ResolvedProviderModel> {
  const candidate = await requireProviderAsync(deps.registryOpts, providerId);

  let discoveredMap: ReadonlyMap<string, string> | null = null;
  let discoveredInputModalities: ReadonlyMap<string, readonly ModelModality[]> | null = null;
  if (candidate.discoverModels) {
    let cached = deps.discoveryCache.getCached(candidate);
    const trimmedModel = requestedModel.trim();
    const shouldSkipDiscovery =
      !trimmedModel ||
      !isOpaqueModelId(trimmedModel) ||
      trimmedModel === candidate.defaultPublicModelId ||
      candidate.modelVariants.some((variant) => variant.publicModelId === trimmedModel);

    if (!cached && !shouldSkipDiscovery) {
      // A provider that asked us to wait is not asked again for every unknown model ID.
      const blocked = await deps.rateLimitGuard.check(candidate, MODELS_DISCOVERY_RATE_LIMIT_SCOPE);
      if (blocked) {
        throw new LLMClientError(
          buildRateLimitMessage(candidate, blocked),
          429,
          "upstream_http",
          blocked.retryAfterSeconds,
        );
      }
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
    discoveredInputModalities = cached?.inputModalitiesByPublicId ?? null;
  }

  return resolveModelForProvider(
    candidate,
    requestedModel,
    discoveredMap,
    discoveredInputModalities,
  );
}

/** A stream request that passed every check before streaming. */
interface AdmittedStream<TData> {
  data: TData;
  target: ResolvedProviderModel;
  /** Frees the client's concurrency slot. */
  releaseSlot: () => void;
}

/**
 * Everything checked before a stream starts: shutdown (again, as it may have begun while the
 * body was uploading), the body, the provider and model, the provider's cooldown and the
 * client's concurrency slot. Returns the response that refuses the request, or what the stream
 * needs.
 */
async function admitStreamRequest<TData, TEvent extends AnyStreamEvent>(
  c: ApiContext,
  deps: StreamHandlerDeps,
  spec: StreamEndpointSpec<TData, TEvent>,
): Promise<Response | AdmittedStream<TData>> {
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
  let target: ResolvedProviderModel;
  try {
    target = await resolveStreamTarget(deps, selection.providerId, selection.model);
  } catch (err) {
    if (err instanceof ProviderResolutionError) {
      return c.json(apiError(err.code, err.message), 400);
    }
    if (err instanceof LLMClientError) {
      return c.json(apiError(llmErrorCode(err), err.message), 502);
    }
    throw err;
  }

  const { provider, model } = target;
  const targetError = spec.validateTarget?.(target);
  if (targetError) {
    return c.json(apiError(targetError.code, targetError.message), 400);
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
    return c.json(apiError("provider_rate_limited", buildRateLimitMessage(provider, blocked)), 429);
  }

  const releaseSlot = await deps.concurrencyLimiter.acquire(deps.getClientKey(c));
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

  return { data, target, releaseSlot };
}

/** Fields every log line about one stream starts with. */
interface StreamLogFields extends LogFields {
  request_id: string;
  kind: StreamKind;
  provider_id: string;
  model: string;
}

/** One client's SSE connection, as the relay sees it. */
interface SseChannel {
  /** Ends the upstream request; aborted when the client leaves or stalls, or the server stops. */
  readonly upstreamSignal: AbortSignal;
  /** Ends the upstream request from this side (the output went over the limit). */
  stopUpstream(): void;
  /** Sends one event; heartbeats wait while it is written. */
  send(event: AnyStreamEvent): Promise<void>;
  /** The client left or stalled, or the server is stopping: nothing more is relayed. */
  isStopped(): boolean;
  /** The server is stopping and the client is still there to be told so. */
  shouldTellShutdown(): boolean;
  /** Ends heartbeats and stops listening for server shutdown. */
  close(): void;
}

/**
 * Wraps an SSE stream with what keeps it healthy: heartbeats while the model is quiet, a stall
 * limit on each write and an end to the upstream request on server shutdown. `onClientGone`
 * runs when the client disconnects.
 */
function openSseChannel(
  c: ApiContext,
  stream: SSEStreamingApi,
  deps: StreamHandlerDeps,
  logFields: StreamLogFields,
  onClientGone: () => void,
): SseChannel {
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
    if (deps.sseHeartbeatIntervalMs <= 0 || stream.aborted || abortController.signal.aborted) {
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
      ...logFields,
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
    onClientGone();
  });

  return {
    upstreamSignal: abortController.signal,
    stopUpstream: () => abortController.abort(),
    send: async (payload) => {
      clearHeartbeat();
      await guardWrite(stream.writeSSE({ data: JSON.stringify(payload) }));
      scheduleHeartbeat();
    },
    isStopped: () => stream.aborted || abortController.signal.aborted,
    shouldTellShutdown: () => shutdownRequested && !stream.aborted,
    close: () => {
      clearHeartbeat();
      deps.shutdownSignal?.removeEventListener("abort", onServerShutdown);
    },
  };
}

/** What the relay and its reports share about one stream. */
interface StreamRun<TData, TEvent extends AnyStreamEvent> {
  readonly deps: StreamHandlerDeps;
  readonly spec: StreamEndpointSpec<TData, TEvent>;
  readonly data: TData;
  readonly target: ResolvedProviderModel;
  readonly messages: ChatMessage[];
  /**
   * HMAC-derived `prompt_cache_key` for this history, or null when the provider
   * opted out or the endpoint has no cache-key material.
   */
  readonly promptCacheKey: string | null;
  readonly temperature: number;
  readonly maxTokens: number | null;
  readonly logFields: StreamLogFields;
  readonly startedAt: number;
  ttftMs: number | null;
  reportedUsage: TokenUsage | null;
  outcomeRecorded: boolean;
}

type StreamOutcomeInput = Parameters<TelemetryCollector["recordStreamOutcome"]>[0];

/** Records the stream's outcome in telemetry, once; false when one was already recorded. */
function recordOutcomeOnce<TData, TEvent extends AnyStreamEvent>(
  run: StreamRun<TData, TEvent>,
  outcome: Omit<
    StreamOutcomeInput,
    "providerId" | "providerName" | "model" | "ttftMs" | "reportedUsage"
  >,
): boolean {
  if (run.outcomeRecorded) return false;
  run.outcomeRecorded = true;
  run.deps.telemetry.recordStreamOutcome({
    providerId: run.target.provider.id,
    providerName: run.target.provider.name,
    model: run.target.publicModel,
    ttftMs: run.ttftMs,
    reportedUsage: run.reportedUsage,
    ...outcome,
  });
  return true;
}

/**
 * Ends a stream the client left or the server stopped. Every stream ends with a done or error
 * event, so clients never mistake a cut-off response for a finished one; a client that went
 * away gets nothing.
 */
async function finishAborted<TData, TEvent extends AnyStreamEvent>(
  run: StreamRun<TData, TEvent>,
  channel: SseChannel,
): Promise<void> {
  const durationMs = elapsedMs(run.startedAt);
  if (recordOutcomeOnce(run, { outcome: "aborted", durationMs })) {
    run.deps.logger.info("llm.stream.aborted", { ...run.logFields, duration_ms: durationMs });
  }
  if (channel.shouldTellShutdown()) {
    await channel
      .send({
        type: "error",
        message: SERVER_SHUTDOWN_MESSAGE,
        code: "server_shutting_down",
        status: 503,
      })
      .catch(() => {});
  }
}

interface RelayedOutput {
  content: string;
  reasoning: string;
  finishReason: string | null;
}

/**
 * Relays the model's output to the client as it arrives and collects it. Returns the collected
 * output, or null when the stream has already ended: the client left, the server is stopping,
 * or the output went over the limit.
 */
async function relayUpstream<TData, TEvent extends AnyStreamEvent>(
  run: StreamRun<TData, TEvent>,
  channel: SseChannel,
): Promise<RelayedOutput | null> {
  const { deps, spec } = run;
  const { provider, model, settings } = run.target;
  const contentParts: string[] = [];
  const reasoningParts: string[] = [];
  let accumulatedChars = 0;
  let finishReason: string | null = null;

  for await (const evt of deps.streamChatFn({
    baseUrl: provider.baseUrl,
    model,
    messages: run.messages,
    apiKey: provider.apiKey,
    temperature: run.temperature,
    maxTokens: run.maxTokens,
    reasoningEffort: settings?.reasoningEffort,
    promptCacheKey: run.promptCacheKey,
    // Usage is requested by default; a provider opts out with include_usage: false.
    includeUsage: provider.includeUsage,
    extraBody: settings?.extraBody,
    timeoutSeconds: provider.timeoutSeconds,
    extraHeaders: provider.extraHeaders,
    providerLabel: provider.name,
    signal: channel.upstreamSignal,
  })) {
    if (channel.isStopped()) {
      await finishAborted(run, channel);
      return null;
    }
    if (evt.kind === "usage") {
      run.reportedUsage = evt.usage;
      continue;
    }
    if (evt.kind === "finish") {
      finishReason = evt.finishReason;
      continue;
    }

    if (run.ttftMs === null) {
      run.ttftMs = elapsedMs(run.startedAt);
    }
    accumulatedChars += evt.text.length;
    if (accumulatedChars > deps.maxStreamOutputChars) {
      channel.stopUpstream();
      const durationMs = elapsedMs(run.startedAt);
      recordOutcomeOnce(run, { outcome: "error", durationMs, errorKind: "output_limit" });
      deps.logger.warn("llm.stream.error", {
        ...run.logFields,
        error_kind: "output_limit",
        duration_ms: durationMs,
      });
      await channel.send({
        type: "error",
        message: "The model response exceeded the maximum allowed length.",
        code: "output_too_long",
      });
      return null;
    }

    if (evt.kind === "reasoning") {
      reasoningParts.push(evt.text);
      await channel.send({ type: "reasoning", delta: evt.text });
    } else if (evt.kind === "promote_to_reasoning") {
      // Content so far turned out to be reasoning: move what was collected as content
      const promotedBuffered = contentParts.length > 0 ? contentParts.join("") : "";
      if (promotedBuffered) {
        reasoningParts.push(promotedBuffered);
        contentParts.length = 0;
      }
      if (evt.text) {
        reasoningParts.push(evt.text);
      }
      if (spec.emitContentDeltas === false) {
        // Structured endpoints sent no content deltas, so send the promoted text as reasoning
        const fullPromoted = promotedBuffered + evt.text;
        if (fullPromoted) {
          await channel.send({ type: "reasoning", delta: fullPromoted });
        }
      } else {
        await channel.send({ type: "promote_to_reasoning", delta: evt.text });
      }
    } else {
      contentParts.push(evt.text);
      if (spec.emitContentDeltas !== false) {
        await channel.send({ type: "content", delta: evt.text });
      }
    }
  }

  if (channel.isStopped()) {
    await finishAborted(run, channel);
    return null;
  }
  return {
    content: contentParts.join("").trim(),
    reasoning: reasoningParts.join("").trim(),
    finishReason,
  };
}

/** Sends the done event, or the error for an empty or unusable answer, and records the outcome. */
async function finishStream<TData, TEvent extends AnyStreamEvent>(
  run: StreamRun<TData, TEvent>,
  channel: SseChannel,
  { content: outputText, reasoning: reasoningText, finishReason }: RelayedOutput,
): Promise<void> {
  const { deps, spec, data } = run;
  const durationMs = elapsedMs(run.startedAt);
  const promptEst = estimatePromptTokens(run.messages);
  const completionEst = estimateTokenCount(outputText) + estimateTokenCount(reasoningText);
  const estimatedUsage: TokenUsage = {
    promptTokens: promptEst,
    completionTokens: completionEst,
    totalTokens: promptEst + completionEst,
    cachedPromptTokens: null,
  };

  if (!outputText) {
    recordOutcomeOnce(run, {
      outcome: "empty",
      durationMs,
      errorKind: finishReason ?? "empty_response",
      estimatedUsage,
    });
    deps.logger.warn("llm.stream.empty", {
      ...run.logFields,
      ...(spec.getEmptyLogFields?.(data) ?? {}),
      finish_reason: finishReason ?? "unknown",
      reasoning_chars: reasoningText.length,
      max_tokens: run.maxTokens ?? "unset",
      duration_ms: durationMs,
    });
    await channel.send({
      type: "error",
      ...buildEmptyResponseError(spec.emptyKind, finishReason, Boolean(reasoningText)),
    });
    return;
  }

  const finalEvent = spec.buildDoneEvent({
    provider: run.target.provider,
    model: run.target.displayName,
    content: outputText,
    reasoning: reasoningText,
    data,
  });

  // Structured endpoints turn output they cannot parse into an error event
  if (finalEvent.type === "error") {
    recordOutcomeOnce(run, { outcome: "error", durationMs, errorKind: "parse", estimatedUsage });
    deps.logger.warn("llm.stream.error", {
      ...run.logFields,
      error_kind: "parse",
      output_chars: outputText.length,
      duration_ms: durationMs,
    });
    await channel.send(finalEvent);
    return;
  }

  recordOutcomeOnce(run, { outcome: "completed", durationMs, estimatedUsage });
  const activeTokens = run.reportedUsage ?? estimatedUsage;
  deps.logger.info("llm.stream.completed", {
    ...run.logFields,
    ...spec.getCompletedLogFields(data),
    output_chars: outputText.length,
    reasoning_chars: reasoningText.length,
    finish_reason: finishReason ?? "stop",
    duration_ms: durationMs,
    ttft_ms: run.ttftMs ?? durationMs,
    prompt_tokens: activeTokens.promptTokens,
    completion_tokens: activeTokens.completionTokens,
    total_tokens: activeTokens.totalTokens,
    ...(activeTokens.cachedPromptTokens !== null
      ? { cached_prompt_tokens: activeTokens.cachedPromptTokens }
      : {}),
    token_source: run.reportedUsage ? "upstream" : "estimated",
  });

  await channel.send(finalEvent);
}

/**
 * Reports a stream that failed: a provider error with its code (and, for a rate limit, the wait
 * the provider asked for), anything else as an unexpected error.
 */
async function reportStreamError<TData, TEvent extends AnyStreamEvent>(
  run: StreamRun<TData, TEvent>,
  channel: SseChannel,
  err: unknown,
): Promise<void> {
  if (run.outcomeRecorded) {
    return;
  }
  const { deps, spec } = run;
  const { provider, model, displayName } = run.target;
  const durationMs = elapsedMs(run.startedAt);
  if (channel.isStopped()) {
    await finishAborted(run, channel);
    return;
  }
  const errorKind = err instanceof LLMClientError ? err.errorKind : "unexpected";
  recordOutcomeOnce(run, { outcome: "error", durationMs, errorKind });

  if (!(err instanceof LLMClientError)) {
    deps.logger.error("llm.stream.error", {
      ...run.logFields,
      error_kind: errorKind,
      duration_ms: durationMs,
      error: err,
    });
    await channel.send({
      type: "error",
      message: spec.unexpectedErrorMessage,
      code: "internal_error",
    });
    return;
  }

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
        request_id: run.logFields.request_id,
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
    ...run.logFields,
    error_kind: errorKind,
    status_code: err.statusCode ?? undefined,
    retry_after_seconds: err.retryAfterSeconds ?? undefined,
    duration_ms: durationMs,
  });
  // A rate limit hit after the stream started still tells the client to wait and retry,
  // as the HTTP 429 response before a stream does.
  await channel.send(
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
}

export function createLlmStreamHandler<TData, TEvent extends AnyStreamEvent>(
  deps: StreamHandlerDeps,
  spec: StreamEndpointSpec<TData, TEvent>,
) {
  // The route admits the request (shutdown and rate-limit checks) before the body is read.
  return async (c: ApiContext): Promise<Response> => {
    const admitted = await admitStreamRequest(c, deps, spec);
    if (admitted instanceof Response) {
      return admitted;
    }
    const { data, target, releaseSlot } = admitted;
    let releaseActiveStream: () => void = () => {};
    // From here on every exit frees the slot, including a failure while the prompt is built.
    try {
      const { provider } = target;
      const requestId = c.get("requestId") ?? "";
      const messages = spec.buildMessages(data);
      const temperature = spec.getTemperature(provider);
      const maxTokens = spec.getMaxTokens(provider);
      // The prompt cache key is sent by default; a provider opts out with
      // `prompt_cache_key: false` in providers.json (no automatic retry without
      // it — strict providers need the explicit opt-out). The client identity
      // is mixed in (inside the HMAC) so one client's histories do not share a
      // routing/accounting bucket with another's.
      const cacheKeyMaterial = provider.promptCacheKey
        ? spec.getPromptCacheKeyMaterial?.(data)
        : undefined;
      const promptCacheKey = cacheKeyMaterial
        ? derivePromptCacheKey(
            resolveModelIdSecret(provider.modelIdSecret),
            `${deps.getClientKey(c)}\0${cacheKeyMaterial}`,
          ) || null
        : null;

      c.header("X-Accel-Buffering", "no");
      c.header("Cache-Control", "no-cache");

      releaseActiveStream = deps.telemetry.recordStreamStart();
      return streamSSE(c, async (stream) => {
        const run: StreamRun<TData, TEvent> = {
          deps,
          spec,
          data,
          target,
          messages,
          promptCacheKey,
          temperature,
          maxTokens,
          logFields: {
            request_id: requestId,
            kind: spec.kind,
            provider_id: provider.id,
            model: target.model,
          },
          startedAt: performance.now(),
          ttftMs: null,
          reportedUsage: null,
          outcomeRecorded: false,
        };
        const channel = openSseChannel(c, stream, deps, run.logFields, () => {
          releaseSlot();
          releaseActiveStream();
        });

        try {
          await channel.send({
            type: "start",
            provider_id: provider.id,
            provider_name: provider.name,
            model: target.displayName,
          });
          const output = await relayUpstream(run, channel);
          if (output) {
            await finishStream(run, channel, output);
          }
        } catch (err) {
          await reportStreamError(run, channel, err);
        } finally {
          channel.close();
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
