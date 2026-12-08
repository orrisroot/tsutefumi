import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import {
  DEFAULT_APP_META,
  MAX_API_BODY_BYTES,
  MAX_QA_CONTEXT_MESSAGES,
  MAX_STREAM_OUTPUT_CHARS,
} from "../../shared/constants.ts";
import type {
  FormatStreamEvent,
  ModelInfo,
  QAStreamEvent,
  TranslateStreamEvent,
} from "../../shared/types.ts";
import {
  type ConcurrencyLimitOptions,
  FixedWindowRateLimiter,
  getClientIp,
  isJsonContentType,
  isSameOriginOrAllowed,
  type RateLimitOptions,
  StreamConcurrencyLimiter,
} from "../security.ts";
import {
  fetchModels as defaultFetchModels,
  streamChatCompletion as defaultStreamChatCompletion,
  type FetchModelsParams,
  LLMClientError,
  type StreamChatCompletionParams,
  type StreamEvent,
  type TokenUsage,
} from "../services/llmClient.ts";
import { createLogger, type LogFields, type StructuredLogger } from "../services/logger.ts";
import {
  buildMarkdownFormatMessages,
  buildQaMessages,
  buildTranslationMessages,
  type ChatMessage,
} from "../services/prompts.ts";
import { ProviderRateLimitGuard, type RateLimitBlock } from "../services/providerRateLimitGuard.ts";
import {
  getProvider,
  isOpaqueModelId,
  loadProviders,
  type ModelRequestSettings,
  type ProviderConfig,
  type ProviderRegistryOptions,
  ProviderResolutionError,
  type ResolvedProviderModel,
  resolveProviderAndModel,
  toPublicMetricsModelName,
  toPublicModelId,
  toPublicModelLabel,
  toPublicProvider,
} from "../services/providerRegistry.ts";
import {
  estimateTokenCount,
  TelemetryCollector,
  type TelemetryRouteKind,
} from "../services/telemetry.ts";
import {
  type ValidationResult,
  validateFormatRequest,
  validateQaRequest,
  validateTranslateRequest,
} from "../validation.ts";

type ApiBindings = {
  Variables: {
    requestId: string;
    rateLimited?: boolean;
    concurrencyRejected?: boolean;
  };
};

type ApiContext = Context<ApiBindings>;

type StreamKind = "translate" | "qa" | "format";
type EmptyResponseKind = "translation" | "qa" | "format";

type AnyStreamEvent = TranslateStreamEvent | QAStreamEvent | FormatStreamEvent;

const DISCOVERED_MODELS_TTL_MS = 5 * 60 * 1000;
const MAX_DISCOVERED_CACHE_ENTRIES = 128;

export interface ApiSecurityOptions {
  maxBodyBytes?: number;
  maxStreamOutputChars?: number;
  trustProxy?: boolean;
  trustedProxyHops?: number;
  corsAllowedOrigins?: readonly string[];
  corsAllowAllOrigins?: boolean;
  rateLimit?: Partial<RateLimitOptions>;
  concurrencyLimit?: Partial<ConcurrencyLimitOptions>;
}

export interface ApiMetricsOptions {
  enabled?: boolean;
  authToken?: string;
}

export interface ApiDeps {
  registry: ProviderRegistryOptions;
  fetchModels?: (params: FetchModelsParams) => Promise<ModelInfo[]>;
  streamChatCompletion?: (params: StreamChatCompletionParams) => AsyncGenerator<StreamEvent>;
  security?: ApiSecurityOptions;
  logger?: StructuredLogger;
  telemetry?: TelemetryCollector;
  metrics?: ApiMetricsOptions;
  /** Optional injectable guard for tests; a process-local guard is created by default. */
  rateLimitGuard?: ProviderRateLimitGuard;
}

interface StreamEndpointSpec<TData, TEvent extends AnyStreamEvent> {
  kind: StreamKind;
  emptyKind: EmptyResponseKind;
  unexpectedErrorMessage: string;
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
  }) => TEvent;
}

function classifyApiRoute(pathname: string): TelemetryRouteKind {
  const normalized = pathname.replace(/\/+$/, "");
  if (normalized.endsWith("/translate/stream")) return "translate";
  if (normalized.endsWith("/qa/stream")) return "qa";
  if (normalized.endsWith("/format/stream")) return "format";
  if (normalized.includes("/providers/") && normalized.endsWith("/models")) return "models";
  if (normalized.endsWith("/meta")) return "meta";
  if (normalized.endsWith("/health")) return "health";
  return "other";
}

function estimatePromptTokens(messages: readonly ChatMessage[]): number {
  let total = 0;
  for (const msg of messages) {
    total += estimateTokenCount(msg.content) + 4;
  }
  return total;
}

function verifyBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader || !expectedToken) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match?.[1]) return false;
  // Hash both tokens before constant-time comparison to avoid leaking expected token length.
  const actualHash = createHash("sha256").update(match[1], "utf-8").digest();
  const expectedHash = createHash("sha256").update(expectedToken, "utf-8").digest();
  return timingSafeEqual(actualHash, expectedHash);
}

function wantsPrometheusResponse(c: ApiContext): boolean {
  const format = (c.req.query("format") ?? "").trim().toLowerCase();
  if (format === "prometheus" || format === "prom" || format === "text") {
    return true;
  }
  if (format === "json") {
    return false;
  }
  const accept = (c.req.header("accept") ?? "").toLowerCase();
  if (accept.includes("application/openmetrics-text")) {
    return true;
  }
  return accept.includes("text/plain") && !accept.includes("application/json");
}

async function parseJsonBody(req: Request): Promise<{ ok: true; data: unknown } | { ok: false }> {
  try {
    const data: unknown = await req.json();
    return { ok: true, data };
  } catch {
    return { ok: false };
  }
}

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
};

function buildEmptyResponseMessage(
  kind: EmptyResponseKind,
  finishReason: string | null,
  hasReasoning: boolean,
): string {
  const normalizedReason = (finishReason ?? "").trim().toLowerCase();
  const table = EMPTY_RESPONSE_MESSAGES[kind];
  if (normalizedReason === "length" || normalizedReason === "max_tokens") {
    return hasReasoning ? table.lengthWithReasoning : table.lengthWithoutReasoning;
  }
  if (normalizedReason === "content_filter") {
    return "The response was blocked by the model's content filter.";
  }
  return hasReasoning ? table.reasoningOnly : table.empty;
}

function buildRateLimitMessage(provider: ProviderConfig, block: RateLimitBlock): string {
  return `Provider "${provider.name}" is temporarily rate-limited. Please try again in ${block.retryAfterSeconds} seconds.`;
}

function redactRealModelId(text: string, realModelId: string, replacement: string): string {
  if (!realModelId || realModelId === replacement) {
    return text;
  }
  return text.split(realModelId).join(replacement);
}

function redactProviderModelIds(
  provider: ProviderConfig,
  text: string,
  skipRealModelId?: string,
): string {
  let redacted = text;
  const realModelIds = [...provider.models]
    .filter((realModelId) => realModelId && realModelId !== skipRealModelId)
    .sort((a, b) => b.length - a.length);
  for (const realModelId of realModelIds) {
    redacted = redactRealModelId(redacted, realModelId, toPublicModelLabel(provider, realModelId));
  }
  return redacted;
}

function methodNotAllowed(c: ApiContext, allowHeader: string): Response {
  c.header("Allow", allowHeader);
  return c.json({ detail: "Method Not Allowed" }, 405);
}

export function createApiRoutes(deps: ApiDeps): Hono<ApiBindings> {
  const api = new Hono<ApiBindings>({ strict: false });
  const fetchModelsFn = deps.fetchModels ?? defaultFetchModels;
  const streamChatFn = deps.streamChatCompletion ?? defaultStreamChatCompletion;
  const logger = deps.logger ?? createLogger({ level: "warn" });
  const telemetry = deps.telemetry ?? new TelemetryCollector();
  const rateLimitGuard = deps.rateLimitGuard ?? new ProviderRateLimitGuard();
  const metricsEnabled = deps.metrics?.enabled ?? false;
  const metricsAuthToken = (deps.metrics?.authToken ?? "").trim();

  const sec = deps.security ?? {};
  const maxBodyBytes = sec.maxBodyBytes ?? MAX_API_BODY_BYTES;
  const maxStreamOutputChars = Math.max(100, sec.maxStreamOutputChars ?? MAX_STREAM_OUTPUT_CHARS);
  const trustProxy = sec.trustProxy ?? false;
  const trustedProxyHops = Math.max(1, sec.trustedProxyHops ?? 1);
  const corsAllowedOrigins = sec.corsAllowedOrigins ?? [];
  const corsAllowAllOrigins = sec.corsAllowAllOrigins ?? false;

  const rateLimiter = new FixedWindowRateLimiter({
    windowSeconds: sec.rateLimit?.windowSeconds ?? 60,
    maxRequests: sec.rateLimit?.maxRequests ?? 60,
    now: sec.rateLimit?.now,
  });

  const concurrencyLimiter = new StreamConcurrencyLimiter({
    maxGlobal: sec.concurrencyLimit?.maxGlobal ?? 10,
    maxPerIp: sec.concurrencyLimit?.maxPerIp ?? 3,
  });

  // Short-TTL cache of discovered upstream models keyed by provider id + baseUrl
  // so hot-reloading base_url immediately invalidates stale model lists.
  const discoveredModelsCache = new Map<string, { ids: Set<string>; expiresAt: number }>();
  const inFlightModelFetches = new Map<string, Promise<ModelInfo[]>>();

  const modelCacheKey = (provider: ProviderConfig): string => `${provider.id}\0${provider.baseUrl}`;

  const getCachedDiscoveredModels = (provider: ProviderConfig): ReadonlySet<string> | null => {
    const key = modelCacheKey(provider);
    const cached = discoveredModelsCache.get(key);
    if (!cached) return null;
    if (Date.now() >= cached.expiresAt) {
      discoveredModelsCache.delete(key);
      return null;
    }
    return cached.ids;
  };

  const cacheDiscoveredModels = (
    provider: ProviderConfig,
    models: readonly ModelInfo[],
  ): Set<string> => {
    const key = modelCacheKey(provider);
    if (
      !discoveredModelsCache.has(key) &&
      discoveredModelsCache.size >= MAX_DISCOVERED_CACHE_ENTRIES
    ) {
      const oldestKey = discoveredModelsCache.keys().next().value;
      if (oldestKey !== undefined) {
        discoveredModelsCache.delete(oldestKey);
      }
    }
    const ids = new Set(models.map((item) => item.id).filter(Boolean));
    discoveredModelsCache.set(key, {
      ids,
      expiresAt: Date.now() + DISCOVERED_MODELS_TTL_MS,
    });
    return ids;
  };

  const discoverProviderModels = (
    provider: ProviderConfig,
    timeoutCapSeconds: number,
  ): Promise<ModelInfo[]> => {
    const key = modelCacheKey(provider);
    const existing = inFlightModelFetches.get(key);
    if (existing) {
      return existing;
    }

    const discoveryStartedAt = performance.now();
    const pending = fetchModelsFn({
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      extraHeaders: provider.extraHeaders,
      timeoutSeconds: Math.min(provider.timeoutSeconds, timeoutCapSeconds),
      providerLabel: provider.name,
    })
      .then((discovered) => {
        cacheDiscoveredModels(provider, discovered);
        const discoveryMs = Math.round((performance.now() - discoveryStartedAt) * 10) / 10;
        telemetry.recordModelDiscovery({
          providerId: provider.id,
          providerName: provider.name,
          durationMs: discoveryMs,
          ok: true,
        });
        logger.info("llm.models.fetched", {
          provider_id: provider.id,
          model_count: discovered.length,
          duration_ms: discoveryMs,
        });
        return discovered;
      })
      .catch((err) => {
        const discoveryMs = Math.round((performance.now() - discoveryStartedAt) * 10) / 10;
        const errorKind = err instanceof LLMClientError ? err.errorKind : "unexpected";
        if (err instanceof LLMClientError && err.statusCode === 429) {
          const block = rateLimitGuard.record(provider, err.retryAfterSeconds);
          if (block) {
            logger.warn("llm.provider.rate_limited", {
              provider_id: provider.id,
              provider_name: provider.name,
              retry_after_seconds: block.retryAfterSeconds,
              reason: block.reason,
              source: "models",
            });
          }
        }
        telemetry.recordModelDiscovery({
          providerId: provider.id,
          providerName: provider.name,
          durationMs: discoveryMs,
          ok: false,
          errorKind,
        });
        logger.warn("llm.models.failed", {
          provider_id: provider.id,
          error_kind: errorKind,
          duration_ms: discoveryMs,
        });
        throw err;
      })
      .finally(() => {
        inFlightModelFetches.delete(key);
      });

    inFlightModelFetches.set(key, pending);
    return pending;
  };

  // Track request latency, status distribution, and structured access logs
  api.use("*", async (c, next) => {
    const requestId = randomUUID().slice(0, 8);
    const startedAt = performance.now();
    c.set("requestId", requestId);
    c.header("X-Request-Id", requestId);

    await next();

    const durationMs = Math.round((performance.now() - startedAt) * 10) / 10;
    const status = c.res.status;
    const route = classifyApiRoute(c.req.path);
    const rateLimited = c.get("rateLimited") === true;
    const concurrencyRejected = c.get("concurrencyRejected") === true;

    telemetry.recordHttpRequest({
      route,
      status,
      durationMs,
      rateLimited,
      concurrencyRejected,
    });

    const fields = {
      request_id: requestId,
      method: c.req.method,
      path: c.req.path,
      route,
      status,
      duration_ms: durationMs,
    };

    if (status >= 500) {
      logger.error("http.request", fields);
    } else if (status >= 400) {
      logger.warn("http.request", fields);
    } else if (route === "health") {
      logger.debug("http.request", fields);
    } else {
      logger.info("http.request", fields);
    }
  });

  const enforceBodyLimit = bodyLimit({
    maxSize: maxBodyBytes,
    onError: (c) => c.json({ detail: "Request body is too large." }, 413),
  });

  const enforcePostGuards: MiddlewareHandler<ApiBindings> = async (c, next) => {
    const originCheck = isSameOriginOrAllowed(c, {
      corsAllowedOrigins,
      corsAllowAllOrigins,
      trustProxy,
    });
    if (!originCheck.allowed) {
      return c.json({ detail: originCheck.reason }, 403);
    }

    if (!isJsonContentType(c.req.header("content-type"))) {
      return c.json({ detail: "Content-Type must be application/json." }, 415);
    }

    await next();
  };

  const checkRateLimit = (c: ApiContext): Response | null => {
    const clientIp = getClientIp(c, trustProxy, trustedProxyHops);
    const result = rateLimiter.consume(clientIp);
    if (!result.allowed) {
      c.set("rateLimited", true);
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ detail: "Rate limit exceeded. Please try again later." }, 429);
    }
    return null;
  };

  const resolveStreamProviderAndModel = async (
    providerId: string,
    requestedModel: string,
  ): Promise<ResolvedProviderModel> => {
    const candidate = getProvider(deps.registry, providerId || null);
    let discoveredIds: ReadonlySet<string> | null = null;

    if (candidate?.discoverModels) {
      discoveredIds = getCachedDiscoveredModels(candidate);
      const trimmedModel = requestedModel.trim();
      const shouldSkipDiscovery =
        !trimmedModel ||
        !isOpaqueModelId(trimmedModel) ||
        trimmedModel === candidate.defaultPublicModelId ||
        candidate.modelVariants.some((variant) => variant.publicModelId === trimmedModel);

      // Lazily populate discovered model allowlist with singleflight deduplication
      if (!discoveredIds && !shouldSkipDiscovery) {
        const discovered = await discoverProviderModels(candidate, 15);
        discoveredIds = new Set(discovered.map((item) => item.id).filter(Boolean));
      }
    }

    return resolveProviderAndModel(deps.registry, providerId, requestedModel, discoveredIds);
  };

  const handleLlmStream = <TData, TEvent extends AnyStreamEvent>(
    spec: StreamEndpointSpec<TData, TEvent>,
  ) => {
    return async (c: ApiContext): Promise<Response> => {
      const limited = checkRateLimit(c);
      if (limited) return limited;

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
          return c.json({ detail: err.message }, 400);
        }
        if (err instanceof LLMClientError) {
          return c.json({ detail: err.message }, 502);
        }
        throw err;
      }

      const blocked = rateLimitGuard.check(provider);
      if (blocked) {
        logger.warn("llm.provider.rate_limited", {
          request_id: c.get("requestId") ?? "",
          provider_id: provider.id,
          provider_name: provider.name,
          retry_after_seconds: blocked.retryAfterSeconds,
          reason: blocked.reason,
          source: "stream",
        });
        c.header("Retry-After", String(blocked.retryAfterSeconds));
        return c.json({ detail: buildRateLimitMessage(provider, blocked) }, 429);
      }

      const clientIp = getClientIp(c, trustProxy, trustedProxyHops);
      const releaseSlot = concurrencyLimiter.acquire(clientIp);
      if (!releaseSlot) {
        c.set("concurrencyRejected", true);
        c.header("Retry-After", "5");
        return c.json(
          {
            detail: "Too many concurrent streaming requests. Please wait a moment and try again.",
          },
          429,
        );
      }

      const requestId = c.get("requestId") ?? "";
      const messages = spec.buildMessages(data);
      const temperature = spec.getTemperature(provider);
      const maxTokens = spec.getMaxTokens(provider);

      c.header("X-Accel-Buffering", "no");
      c.header("Cache-Control", "no-cache");

      const releaseActiveStream = telemetry.recordStreamStart();
      try {
        return streamSSE(c, async (stream) => {
          const streamStartedAt = performance.now();
          let ttftMs: number | null = null;
          let reportedUsage: TokenUsage | null = null;
          const abortController = new AbortController();

          stream.onAbort(() => {
            abortController.abort();
            releaseSlot();
            releaseActiveStream();
          });

          const sendEvent = async (payload: AnyStreamEvent) => {
            await stream.writeSSE({ data: JSON.stringify(payload) });
          };

          let outcomeRecorded = false;
          const recordOutcomeOnce = (
            input: Parameters<TelemetryCollector["recordStreamOutcome"]>[0],
          ): boolean => {
            if (outcomeRecorded) return false;
            outcomeRecorded = true;
            telemetry.recordStreamOutcome(input);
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
            logger.info("llm.stream.aborted", {
              request_id: requestId,
              kind: spec.kind,
              provider_id: provider.id,
              model,
              duration_ms: durationMs,
            });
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

            for await (const evt of streamChatFn({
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
                recordAborted();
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
                if (accumulatedChars > maxStreamOutputChars) {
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
                  logger.warn("llm.stream.error", {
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
                  });
                  return;
                }
                if (evt.kind === "reasoning") {
                  reasoningParts.push(evt.text);
                  await sendEvent({ type: "reasoning", delta: evt.text });
                } else if (evt.kind === "promote_to_reasoning") {
                  if (contentParts.length > 0) {
                    reasoningParts.push(...contentParts);
                    contentParts.length = 0;
                  }
                  if (evt.text) {
                    reasoningParts.push(evt.text);
                  }
                  await sendEvent({ type: "promote_to_reasoning", delta: evt.text });
                } else {
                  contentParts.push(evt.text);
                  await sendEvent({ type: "content", delta: evt.text });
                }
              }
            }

            if (stream.aborted || abortController.signal.aborted) {
              recordAborted();
              return;
            }

            const outputText = contentParts.join("").trim();
            const reasoningText = reasoningParts.join("").trim();
            const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
            const promptEst = estimatePromptTokens(messages);
            const completionEst =
              estimateTokenCount(outputText) + estimateTokenCount(reasoningText);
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
              logger.warn("llm.stream.empty", {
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
                message: buildEmptyResponseMessage(
                  spec.emptyKind,
                  finishReason,
                  Boolean(reasoningText),
                ),
              });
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
            logger.info("llm.stream.completed", {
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

            await sendEvent(
              spec.buildDoneEvent({
                provider,
                model: displayName,
                content: outputText,
                reasoning: reasoningText,
              }),
            );
          } catch (err) {
            if (outcomeRecorded) {
              return;
            }
            const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
            if (stream.aborted || abortController.signal.aborted) {
              recordAborted();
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
              message = redactProviderModelIds(provider, message, model);
              if (err.statusCode === 429) {
                const block = rateLimitGuard.record(provider, err.retryAfterSeconds);
                if (block) {
                  message = buildRateLimitMessage(provider, block);
                  logger.warn("llm.provider.rate_limited", {
                    request_id: requestId,
                    provider_id: provider.id,
                    provider_name: provider.name,
                    retry_after_seconds: block.retryAfterSeconds,
                    reason: block.reason,
                    source: "stream",
                  });
                }
              }
              logger.warn("llm.stream.error", {
                request_id: requestId,
                kind: spec.kind,
                provider_id: provider.id,
                model,
                error_kind: errorKind,
                status_code: err.statusCode ?? undefined,
                retry_after_seconds: err.retryAfterSeconds ?? undefined,
                duration_ms: durationMs,
              });
              await sendEvent({ type: "error", message });
            } else {
              logger.error("llm.stream.error", {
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
              });
            }
          } finally {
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
  };

  api.get("/health", (c) => c.json({ status: "ok" }));
  api.all("/health", (c) => methodNotAllowed(c, "GET, HEAD"));

  api.get("/metrics", (c) => {
    if (!metricsEnabled) {
      return c.json({ detail: "Not Found" }, 404);
    }
    const limited = checkRateLimit(c);
    if (limited) return limited;
    if (metricsAuthToken && !verifyBearerToken(c.req.header("authorization"), metricsAuthToken)) {
      c.header("WWW-Authenticate", "Bearer");
      return c.json({ detail: "Unauthorized" }, 401);
    }

    const configuredProviders = loadProviders(deps.registry);
    const knownProviders = configuredProviders.map((p) => ({ id: p.id, name: p.name }));
    c.header("Cache-Control", "no-store");

    if (wantsPrometheusResponse(c)) {
      return c.text(telemetry.toPrometheusText(knownProviders), 200, {
        "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
      });
    }

    const snapshot = telemetry.getSnapshot(knownProviders);
    for (const providerSnapshot of snapshot.providers) {
      const config = configuredProviders.find((p) => p.id === providerSnapshot.provider_id);
      if (!config) {
        providerSnapshot.models = {};
        continue;
      }
      const aliasedModels: typeof providerSnapshot.models = {};
      for (const [recordedModelKey, stats] of Object.entries(providerSnapshot.models)) {
        const publicModelName = toPublicMetricsModelName(config, recordedModelKey);
        const existing = aliasedModels[publicModelName];
        if (existing) {
          existing.requests += stats.requests;
          existing.reported_tokens += stats.reported_tokens;
          existing.estimated_tokens += stats.estimated_tokens;
        } else {
          aliasedModels[publicModelName] = { ...stats };
        }
      }
      providerSnapshot.models = aliasedModels;
    }

    return c.json(snapshot);
  });
  api.all("/metrics", (c) => {
    if (!metricsEnabled) {
      return c.json({ detail: "Not Found" }, 404);
    }
    return methodNotAllowed(c, "GET, HEAD");
  });

  api.get("/meta", (c) => c.json(DEFAULT_APP_META));
  api.all("/meta", (c) => methodNotAllowed(c, "GET, HEAD"));

  api.get("/providers", (c) => {
    const providers = loadProviders(deps.registry).map(toPublicProvider);
    return c.json(providers);
  });
  api.all("/providers", (c) => methodNotAllowed(c, "GET, HEAD"));

  api.get("/providers/:providerId/models", async (c) => {
    const limited = checkRateLimit(c);
    if (limited) return limited;

    const providerId = c.req.param("providerId");
    const provider = getProvider(deps.registry, providerId);
    if (!provider) {
      return c.json({ detail: "The specified LLM provider was not found." }, 404);
    }

    const staticModels: ModelInfo[] = provider.modelVariants.map((variant) => ({
      id: variant.publicModelId,
      name: variant.displayName,
      owned_by: "",
    }));
    if (!provider.discoverModels) {
      return c.json({ models: staticModels });
    }

    const blocked = rateLimitGuard.check(provider);
    if (blocked) {
      if (staticModels.length > 0) {
        return c.json({ models: staticModels, warning: buildRateLimitMessage(provider, blocked) });
      }
      c.header("Retry-After", String(blocked.retryAfterSeconds));
      return c.json({ detail: buildRateLimitMessage(provider, blocked) }, 429);
    }

    let discovered: ModelInfo[];
    try {
      discovered = await discoverProviderModels(provider, 30);
    } catch (err) {
      if (err instanceof LLMClientError) {
        const message = redactProviderModelIds(provider, err.message);
        if (staticModels.length > 0) {
          return c.json({ models: staticModels, warning: message });
        }
        return c.json({ detail: message }, 502);
      }
      return c.json({ detail: "An unexpected error occurred while fetching models." }, 502);
    }

    const configuredRealModels = new Set(
      provider.modelVariants.map((variant) => variant.realModelId),
    );
    const configuredPublicModels = new Set(
      provider.modelVariants.map((variant) => variant.publicModelId),
    );
    const publicDiscovered: ModelInfo[] = discovered
      .filter((item) => !configuredRealModels.has(item.id) && !configuredPublicModels.has(item.id))
      .map((item) => {
        const publicId = toPublicModelId(provider, item.id);
        return {
          id: publicId,
          name: publicId,
          owned_by: item.owned_by,
        };
      });

    const merged: ModelInfo[] = [];
    const seen = new Set<string>();
    for (const item of [...staticModels, ...publicDiscovered]) {
      if (item.id && !seen.has(item.id)) {
        seen.add(item.id);
        merged.push(item);
      }
    }

    return c.json({ models: merged });
  });
  api.all("/providers/:providerId/models", (c) => methodNotAllowed(c, "GET, HEAD"));

  api.post(
    "/translate/stream",
    enforcePostGuards,
    enforceBodyLimit,
    handleLlmStream({
      kind: "translate",
      emptyKind: "translation",
      unexpectedErrorMessage: "An unexpected error occurred while generating the translation.",
      validate: validateTranslateRequest,
      getProviderSelection: (data) => ({ providerId: data.provider_id, model: data.model }),
      buildMessages: (data) =>
        buildTranslationMessages({
          sourceText: data.source_text,
          sourceLang: data.source_lang,
          targetLang: data.target_lang,
          tone: data.tone,
          customInstruction: data.custom_instruction,
          previousTranslation: data.previous_translation,
        }),
      getTemperature: (provider) => provider.temperature,
      getMaxTokens: (provider) => provider.maxTokens,
      getCompletedLogFields: (data) => ({
        source_lang: data.source_lang,
        target_lang: data.target_lang,
        tone: data.tone,
        source_chars: data.source_text.length,
      }),
      buildDoneEvent: ({ provider, model, content, reasoning }): TranslateStreamEvent => ({
        type: "done",
        result: {
          provider_id: provider.id,
          provider_name: provider.name,
          model_name: model,
          translated_text: content,
          reasoning_text: reasoning,
        },
      }),
    }),
  );
  api.all("/translate/stream", (c) => methodNotAllowed(c, "POST"));

  api.post(
    "/qa/stream",
    enforcePostGuards,
    enforceBodyLimit,
    handleLlmStream({
      kind: "qa",
      emptyKind: "qa",
      unexpectedErrorMessage: "An unexpected error occurred while generating the Q&A response.",
      validate: validateQaRequest,
      getProviderSelection: (data) => ({ providerId: data.provider_id, model: data.model }),
      buildMessages: (data) =>
        buildQaMessages({
          sourceText: data.source_text,
          translatedText: data.translated_text,
          sourceLang: data.source_lang,
          targetLang: data.target_lang,
          tone: data.tone,
          customInstruction: data.custom_instruction,
          pastMessages: data.past_messages.slice(-MAX_QA_CONTEXT_MESSAGES),
          question: data.question,
          uiLang: data.ui_lang,
        }),
      getTemperature: (provider) => Math.min(Math.max(provider.temperature, 0.2), 0.8),
      getMaxTokens: (provider) => provider.qaMaxTokens ?? provider.maxTokens,
      getCompletedLogFields: (data) => ({
        question_chars: data.question.length,
        past_message_count: Math.min(data.past_messages.length, MAX_QA_CONTEXT_MESSAGES),
      }),
      buildDoneEvent: ({ provider, model, content, reasoning }): QAStreamEvent => ({
        type: "done",
        result: {
          provider_id: provider.id,
          provider_name: provider.name,
          model_name: model,
          content,
          reasoning_text: reasoning,
        },
      }),
    }),
  );
  api.all("/qa/stream", (c) => methodNotAllowed(c, "POST"));

  api.post(
    "/format/stream",
    enforcePostGuards,
    enforceBodyLimit,
    handleLlmStream({
      kind: "format",
      emptyKind: "format",
      unexpectedErrorMessage: "An unexpected error occurred while formatting Markdown.",
      validate: validateFormatRequest,
      getProviderSelection: (data) => ({ providerId: data.provider_id, model: data.model }),
      buildMessages: (data) =>
        buildMarkdownFormatMessages({
          sourceText: data.source_text,
          translatedText: data.translated_text,
          sourceLang: data.source_lang,
          targetLang: data.target_lang,
          template: data.template,
          customInstruction: data.custom_instruction,
          uiLang: data.ui_lang,
        }),
      getTemperature: (provider) => Math.min(Math.max(provider.temperature, 0.1), 0.5),
      getMaxTokens: (provider) => provider.maxTokens,
      getEmptyLogFields: (data) => ({ template: data.template }),
      getCompletedLogFields: (data) => ({
        template: data.template,
        input_chars: data.translated_text.length,
      }),
      buildDoneEvent: ({ provider, model, content, reasoning }): FormatStreamEvent => ({
        type: "done",
        result: {
          provider_id: provider.id,
          provider_name: provider.name,
          model_name: model,
          formatted_text: content,
          reasoning_text: reasoning,
        },
      }),
    }),
  );
  api.all("/format/stream", (c) => methodNotAllowed(c, "POST"));

  // Return JSON 404 for unmatched /api/* routes
  api.all("*", (c) => c.json({ detail: "Not Found" }, 404));

  return api;
}
