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
import { createLogger, type StructuredLogger } from "../services/logger.ts";
import {
  buildMarkdownFormatMessages,
  buildQaMessages,
  buildTranslationMessages,
  type ChatMessage,
} from "../services/prompts.ts";
import {
  getProvider,
  loadProviders,
  type ProviderRegistryOptions,
  ProviderResolutionError,
  resolveProviderAndModel,
  toPublicProvider,
} from "../services/providerRegistry.ts";
import {
  estimateTokenCount,
  TelemetryCollector,
  type TelemetryRouteKind,
} from "../services/telemetry.ts";
import {
  validateFormatRequest,
  validateQaRequest,
  validateTranslateRequest,
} from "../validation.ts";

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

function wantsPrometheusResponse(c: Context): boolean {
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

function buildEmptyResponseMessage(
  kind: "translation" | "qa" | "format",
  finishReason: string | null,
  hasReasoning: boolean,
): string {
  const normalizedReason = (finishReason ?? "").trim().toLowerCase();
  if (normalizedReason === "length" || normalizedReason === "max_tokens") {
    if (hasReasoning) {
      if (kind === "qa") {
        return "The model reached the token limit while reasoning before generating an answer. Increase or clear qa_max_tokens / max_tokens in providers.json, or try another model.";
      }
      if (kind === "format") {
        return "The model reached the token limit while reasoning before generating formatted Markdown. Increase or clear max_tokens in providers.json, or try another model.";
      }
      return "The model reached the token limit while reasoning before generating a translation. Increase or clear max_tokens in providers.json, or try another model.";
    }
    if (kind === "qa") {
      return "The model reached the token limit before generating an answer. Increase or clear qa_max_tokens / max_tokens in providers.json, or try another model.";
    }
    if (kind === "format") {
      return "The model reached the token limit before generating formatted Markdown. Increase or clear max_tokens in providers.json, or try another model.";
    }
    return "The model reached the token limit before generating a translation. Increase or clear max_tokens in providers.json, or try another model.";
  }
  if (normalizedReason === "content_filter") {
    return "The response was blocked by the model's content filter.";
  }
  if (hasReasoning) {
    if (kind === "qa") {
      return "The model only returned reasoning output without a final answer. Please retry or try another model.";
    }
    if (kind === "format") {
      return "The model only returned reasoning output without formatted Markdown. Please retry or try another model.";
    }
    return "The model only returned reasoning output without a translation. Please retry or try another model.";
  }
  if (kind === "qa") {
    return "The model returned an empty response.";
  }
  if (kind === "format") {
    return "The model returned empty Markdown output. Please retry or try another model.";
  }
  return "The model returned an empty translation. Please select another model or check your input.";
}

export function createApiRoutes(deps: ApiDeps): Hono {
  const api = new Hono({ strict: false });
  const fetchModelsFn = deps.fetchModels ?? defaultFetchModels;
  const streamChatFn = deps.streamChatCompletion ?? defaultStreamChatCompletion;
  const logger = deps.logger ?? createLogger({ level: "warn" });
  const telemetry = deps.telemetry ?? new TelemetryCollector();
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

  // Track request latency, status distribution, and structured access logs
  api.use("*", async (c, next) => {
    const requestId = randomUUID().slice(0, 8);
    const startedAt = performance.now();
    c.set("requestId" as never, requestId as never);
    c.header("X-Request-Id", requestId);

    await next();

    const durationMs = Math.round((performance.now() - startedAt) * 10) / 10;
    const status = c.res.status;
    const route = classifyApiRoute(c.req.path);
    const rateLimited = c.get("rateLimited" as never) === true;
    const concurrencyRejected = c.get("concurrencyRejected" as never) === true;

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

  const enforcePostGuards: MiddlewareHandler = async (c, next) => {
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

  const checkRateLimit = (c: Context): Response | null => {
    const clientIp = getClientIp(c, trustProxy, trustedProxyHops);
    const result = rateLimiter.consume(clientIp);
    if (!result.allowed) {
      c.set("rateLimited" as never, true as never);
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ detail: "Rate limit exceeded. Please try again later." }, 429);
    }
    return null;
  };

  api.get("/health", (c) => c.json({ status: "ok" }));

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

    const knownProviders = loadProviders(deps.registry).map((p) => ({ id: p.id, name: p.name }));
    c.header("Cache-Control", "no-store");

    if (wantsPrometheusResponse(c)) {
      return c.text(telemetry.toPrometheusText(knownProviders), 200, {
        "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
      });
    }

    return c.json(telemetry.getSnapshot(knownProviders));
  });

  api.get("/meta", (c) => c.json(DEFAULT_APP_META));

  api.get("/providers", (c) => {
    const providers = loadProviders(deps.registry).map(toPublicProvider);
    return c.json(providers);
  });

  api.all("/providers", (c) => {
    c.header("Allow", "GET, HEAD");
    return c.json({ detail: "Method Not Allowed" }, 405);
  });

  api.get("/providers/:providerId/models", async (c) => {
    const limited = checkRateLimit(c);
    if (limited) return limited;

    const providerId = c.req.param("providerId");
    const provider = getProvider(deps.registry, providerId);
    if (!provider) {
      return c.json({ detail: "The specified LLM provider was not found." }, 404);
    }

    const staticModels: ModelInfo[] = provider.models.map((id) => ({ id, owned_by: "" }));
    if (!provider.discoverModels) {
      return c.json({ models: staticModels });
    }

    let discovered: ModelInfo[];
    const discoveryStartedAt = performance.now();
    try {
      discovered = await fetchModelsFn({
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        extraHeaders: provider.extraHeaders,
        timeoutSeconds: Math.min(provider.timeoutSeconds, 30),
        providerLabel: provider.name,
        signal: c.req.raw.signal,
      });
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
    } catch (err) {
      const discoveryMs = Math.round((performance.now() - discoveryStartedAt) * 10) / 10;
      const errorKind = err instanceof LLMClientError ? err.errorKind : "unexpected";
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
      if (err instanceof LLMClientError) {
        if (staticModels.length > 0) {
          return c.json({ models: staticModels, warning: err.message });
        }
        return c.json({ detail: err.message }, 502);
      }
      return c.json({ detail: "An unexpected error occurred while fetching models." }, 502);
    }

    const merged: ModelInfo[] = [];
    const seen = new Set<string>();
    for (const item of [...staticModels, ...discovered]) {
      if (item.id && !seen.has(item.id)) {
        seen.add(item.id);
        merged.push(item);
      }
    }

    return c.json({ models: merged });
  });

  api.post("/translate/stream", enforcePostGuards, enforceBodyLimit, async (c) => {
    const limited = checkRateLimit(c);
    if (limited) return limited;

    const parsedBody = await parseJsonBody(c.req.raw);
    if (!parsedBody.ok) {
      return c.json({ detail: "Invalid JSON request body." }, 400);
    }

    const validated = validateTranslateRequest(parsedBody.data);
    if (!validated.ok) {
      return c.json(validated.errors, 400);
    }

    const data = validated.data;
    let provider: ReturnType<typeof resolveProviderAndModel>["provider"];
    let model: string;
    try {
      ({ provider, model } = resolveProviderAndModel(deps.registry, data.provider_id, data.model));
    } catch (err) {
      if (err instanceof ProviderResolutionError) {
        return c.json({ detail: err.message }, 400);
      }
      throw err;
    }

    const clientIp = getClientIp(c, trustProxy, trustedProxyHops);
    const releaseSlot = concurrencyLimiter.acquire(clientIp);
    if (!releaseSlot) {
      c.set("concurrencyRejected" as never, true as never);
      c.header("Retry-After", "5");
      return c.json(
        {
          detail:
            "Too many concurrent translation or Q&A requests. Please wait a moment and try again.",
        },
        429,
      );
    }

    const requestId = String(c.get("requestId" as never) ?? "");
    const messages = buildTranslationMessages({
      sourceText: data.source_text,
      sourceLang: data.source_lang,
      targetLang: data.target_lang,
      tone: data.tone,
      customInstruction: data.custom_instruction,
      previousTranslation: data.previous_translation,
    });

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

        const sendEvent = async (payload: TranslateStreamEvent) => {
          await stream.writeSSE({ data: JSON.stringify(payload) });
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
            model,
          });

          for await (const evt of streamChatFn({
            baseUrl: provider.baseUrl,
            model,
            messages,
            apiKey: provider.apiKey,
            temperature: provider.temperature,
            maxTokens: provider.maxTokens,
            timeoutSeconds: provider.timeoutSeconds,
            extraHeaders: provider.extraHeaders,
            providerLabel: provider.name,
            signal: abortController.signal,
          })) {
            if (stream.aborted || abortController.signal.aborted) {
              const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
              telemetry.recordStreamOutcome({
                providerId: provider.id,
                providerName: provider.name,
                model,
                outcome: "aborted",
                durationMs,
                ttftMs,
                reportedUsage,
              });
              logger.info("llm.stream.aborted", {
                request_id: requestId,
                kind: "translate",
                provider_id: provider.id,
                model,
                duration_ms: durationMs,
              });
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
                telemetry.recordStreamOutcome({
                  providerId: provider.id,
                  providerName: provider.name,
                  model,
                  outcome: "error",
                  durationMs,
                  ttftMs,
                  errorKind: "output_limit",
                  reportedUsage,
                });
                logger.warn("llm.stream.error", {
                  request_id: requestId,
                  kind: "translate",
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
            const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
            telemetry.recordStreamOutcome({
              providerId: provider.id,
              providerName: provider.name,
              model,
              outcome: "aborted",
              durationMs,
              ttftMs,
              reportedUsage,
            });
            logger.info("llm.stream.aborted", {
              request_id: requestId,
              kind: "translate",
              provider_id: provider.id,
              model,
              duration_ms: durationMs,
            });
            return;
          }

          const translatedText = contentParts.join("").trim();
          const reasoningText = reasoningParts.join("").trim();
          const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
          const promptEst = estimatePromptTokens(messages);
          const completionEst =
            estimateTokenCount(translatedText) + estimateTokenCount(reasoningText);
          const estimatedUsage: TokenUsage = {
            promptTokens: promptEst,
            completionTokens: completionEst,
            totalTokens: promptEst + completionEst,
          };

          if (!translatedText) {
            telemetry.recordStreamOutcome({
              providerId: provider.id,
              providerName: provider.name,
              model,
              outcome: "empty",
              durationMs,
              ttftMs,
              errorKind: finishReason ?? "empty_response",
              reportedUsage,
              estimatedUsage,
            });
            logger.warn("llm.stream.empty", {
              request_id: requestId,
              kind: "translate",
              provider_id: provider.id,
              model,
              finish_reason: finishReason ?? "unknown",
              reasoning_chars: reasoningText.length,
              max_tokens: provider.maxTokens ?? "unset",
              duration_ms: durationMs,
            });
            await sendEvent({
              type: "error",
              message: buildEmptyResponseMessage(
                "translation",
                finishReason,
                Boolean(reasoningText),
              ),
            });
            return;
          }

          telemetry.recordStreamOutcome({
            providerId: provider.id,
            providerName: provider.name,
            model,
            outcome: "completed",
            durationMs,
            ttftMs,
            reportedUsage,
            estimatedUsage,
          });
          const activeTokens = reportedUsage ?? estimatedUsage;
          logger.info("llm.stream.completed", {
            request_id: requestId,
            kind: "translate",
            provider_id: provider.id,
            model,
            source_lang: data.source_lang,
            target_lang: data.target_lang,
            tone: data.tone,
            source_chars: data.source_text.length,
            output_chars: translatedText.length,
            reasoning_chars: reasoningText.length,
            finish_reason: finishReason ?? "stop",
            duration_ms: durationMs,
            ttft_ms: ttftMs ?? durationMs,
            prompt_tokens: activeTokens.promptTokens,
            completion_tokens: activeTokens.completionTokens,
            total_tokens: activeTokens.totalTokens,
            token_source: reportedUsage ? "upstream" : "estimated",
          });

          await sendEvent({
            type: "done",
            result: {
              provider_id: provider.id,
              provider_name: provider.name,
              model_name: model,
              translated_text: translatedText,
              reasoning_text: reasoningText,
            },
          });
        } catch (err) {
          const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
          if (stream.aborted || abortController.signal.aborted) {
            telemetry.recordStreamOutcome({
              providerId: provider.id,
              providerName: provider.name,
              model,
              outcome: "aborted",
              durationMs,
              ttftMs,
              reportedUsage,
            });
            return;
          }
          const errorKind = err instanceof LLMClientError ? err.errorKind : "unexpected";
          telemetry.recordStreamOutcome({
            providerId: provider.id,
            providerName: provider.name,
            model,
            outcome: "error",
            durationMs,
            ttftMs,
            errorKind,
            reportedUsage,
          });
          if (err instanceof LLMClientError) {
            logger.warn("llm.stream.error", {
              request_id: requestId,
              kind: "translate",
              provider_id: provider.id,
              model,
              error_kind: errorKind,
              status_code: err.statusCode ?? undefined,
              duration_ms: durationMs,
            });
            await sendEvent({ type: "error", message: err.message });
          } else {
            logger.error("llm.stream.error", {
              request_id: requestId,
              kind: "translate",
              provider_id: provider.id,
              model,
              error_kind: errorKind,
              duration_ms: durationMs,
              error: err,
            });
            await sendEvent({
              type: "error",
              message: "An unexpected error occurred while generating the translation.",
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
  });

  api.post("/qa/stream", enforcePostGuards, enforceBodyLimit, async (c) => {
    const limited = checkRateLimit(c);
    if (limited) return limited;

    const parsedBody = await parseJsonBody(c.req.raw);
    if (!parsedBody.ok) {
      return c.json({ detail: "Invalid JSON request body." }, 400);
    }

    const validated = validateQaRequest(parsedBody.data);
    if (!validated.ok) {
      return c.json(validated.errors, 400);
    }

    const data = validated.data;
    let provider: ReturnType<typeof resolveProviderAndModel>["provider"];
    let model: string;
    try {
      ({ provider, model } = resolveProviderAndModel(deps.registry, data.provider_id, data.model));
    } catch (err) {
      if (err instanceof ProviderResolutionError) {
        return c.json({ detail: err.message }, 400);
      }
      throw err;
    }

    const clientIp = getClientIp(c, trustProxy, trustedProxyHops);
    const releaseSlot = concurrencyLimiter.acquire(clientIp);
    if (!releaseSlot) {
      c.set("concurrencyRejected" as never, true as never);
      c.header("Retry-After", "5");
      return c.json(
        {
          detail:
            "Too many concurrent translation or Q&A requests. Please wait a moment and try again.",
        },
        429,
      );
    }

    const requestId = String(c.get("requestId" as never) ?? "");
    const pastMessages = data.past_messages.slice(-MAX_QA_CONTEXT_MESSAGES);
    const messages = buildQaMessages({
      sourceText: data.source_text,
      translatedText: data.translated_text,
      sourceLang: data.source_lang,
      targetLang: data.target_lang,
      tone: data.tone,
      customInstruction: data.custom_instruction,
      pastMessages,
      question: data.question,
      uiLang: data.ui_lang,
    });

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

        const sendEvent = async (payload: QAStreamEvent) => {
          await stream.writeSSE({ data: JSON.stringify(payload) });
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
            model,
          });

          const qaMaxTokens = provider.qaMaxTokens ?? provider.maxTokens;

          for await (const evt of streamChatFn({
            baseUrl: provider.baseUrl,
            model,
            messages,
            apiKey: provider.apiKey,
            temperature: Math.min(Math.max(provider.temperature, 0.2), 0.8),
            maxTokens: qaMaxTokens,
            timeoutSeconds: provider.timeoutSeconds,
            extraHeaders: provider.extraHeaders,
            providerLabel: provider.name,
            signal: abortController.signal,
          })) {
            if (stream.aborted || abortController.signal.aborted) {
              const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
              telemetry.recordStreamOutcome({
                providerId: provider.id,
                providerName: provider.name,
                model,
                outcome: "aborted",
                durationMs,
                ttftMs,
                reportedUsage,
              });
              logger.info("llm.stream.aborted", {
                request_id: requestId,
                kind: "qa",
                provider_id: provider.id,
                model,
                duration_ms: durationMs,
              });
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
                telemetry.recordStreamOutcome({
                  providerId: provider.id,
                  providerName: provider.name,
                  model,
                  outcome: "error",
                  durationMs,
                  ttftMs,
                  errorKind: "output_limit",
                  reportedUsage,
                });
                logger.warn("llm.stream.error", {
                  request_id: requestId,
                  kind: "qa",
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
            const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
            telemetry.recordStreamOutcome({
              providerId: provider.id,
              providerName: provider.name,
              model,
              outcome: "aborted",
              durationMs,
              ttftMs,
              reportedUsage,
            });
            logger.info("llm.stream.aborted", {
              request_id: requestId,
              kind: "qa",
              provider_id: provider.id,
              model,
              duration_ms: durationMs,
            });
            return;
          }

          const answerText = contentParts.join("").trim();
          const reasoningText = reasoningParts.join("").trim();
          const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
          const promptEst = estimatePromptTokens(messages);
          const completionEst = estimateTokenCount(answerText) + estimateTokenCount(reasoningText);
          const estimatedUsage: TokenUsage = {
            promptTokens: promptEst,
            completionTokens: completionEst,
            totalTokens: promptEst + completionEst,
          };

          if (!answerText) {
            telemetry.recordStreamOutcome({
              providerId: provider.id,
              providerName: provider.name,
              model,
              outcome: "empty",
              durationMs,
              ttftMs,
              errorKind: finishReason ?? "empty_response",
              reportedUsage,
              estimatedUsage,
            });
            logger.warn("llm.stream.empty", {
              request_id: requestId,
              kind: "qa",
              provider_id: provider.id,
              model,
              finish_reason: finishReason ?? "unknown",
              reasoning_chars: reasoningText.length,
              max_tokens: qaMaxTokens ?? "unset",
              duration_ms: durationMs,
            });
            await sendEvent({
              type: "error",
              message: buildEmptyResponseMessage("qa", finishReason, Boolean(reasoningText)),
            });
            return;
          }

          telemetry.recordStreamOutcome({
            providerId: provider.id,
            providerName: provider.name,
            model,
            outcome: "completed",
            durationMs,
            ttftMs,
            reportedUsage,
            estimatedUsage,
          });
          const activeTokens = reportedUsage ?? estimatedUsage;
          logger.info("llm.stream.completed", {
            request_id: requestId,
            kind: "qa",
            provider_id: provider.id,
            model,
            question_chars: data.question.length,
            past_message_count: pastMessages.length,
            output_chars: answerText.length,
            reasoning_chars: reasoningText.length,
            finish_reason: finishReason ?? "stop",
            duration_ms: durationMs,
            ttft_ms: ttftMs ?? durationMs,
            prompt_tokens: activeTokens.promptTokens,
            completion_tokens: activeTokens.completionTokens,
            total_tokens: activeTokens.totalTokens,
            token_source: reportedUsage ? "upstream" : "estimated",
          });

          await sendEvent({
            type: "done",
            result: {
              provider_id: provider.id,
              provider_name: provider.name,
              model_name: model,
              content: answerText,
              reasoning_text: reasoningText,
            },
          });
        } catch (err) {
          const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
          if (stream.aborted || abortController.signal.aborted) {
            telemetry.recordStreamOutcome({
              providerId: provider.id,
              providerName: provider.name,
              model,
              outcome: "aborted",
              durationMs,
              ttftMs,
              reportedUsage,
            });
            return;
          }
          const errorKind = err instanceof LLMClientError ? err.errorKind : "unexpected";
          telemetry.recordStreamOutcome({
            providerId: provider.id,
            providerName: provider.name,
            model,
            outcome: "error",
            durationMs,
            ttftMs,
            errorKind,
            reportedUsage,
          });
          if (err instanceof LLMClientError) {
            logger.warn("llm.stream.error", {
              request_id: requestId,
              kind: "qa",
              provider_id: provider.id,
              model,
              error_kind: errorKind,
              status_code: err.statusCode ?? undefined,
              duration_ms: durationMs,
            });
            await sendEvent({ type: "error", message: err.message });
          } else {
            logger.error("llm.stream.error", {
              request_id: requestId,
              kind: "qa",
              provider_id: provider.id,
              model,
              error_kind: errorKind,
              duration_ms: durationMs,
              error: err,
            });
            await sendEvent({
              type: "error",
              message: "An unexpected error occurred while generating the Q&A response.",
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
  });

  api.post("/format/stream", enforcePostGuards, enforceBodyLimit, async (c) => {
    const limited = checkRateLimit(c);
    if (limited) return limited;

    const parsedBody = await parseJsonBody(c.req.raw);
    if (!parsedBody.ok) {
      return c.json({ detail: "Invalid JSON request body." }, 400);
    }

    const validated = validateFormatRequest(parsedBody.data);
    if (!validated.ok) {
      return c.json(validated.errors, 400);
    }

    const data = validated.data;
    let provider: ReturnType<typeof resolveProviderAndModel>["provider"];
    let model: string;
    try {
      ({ provider, model } = resolveProviderAndModel(deps.registry, data.provider_id, data.model));
    } catch (err) {
      if (err instanceof ProviderResolutionError) {
        return c.json({ detail: err.message }, 400);
      }
      throw err;
    }

    const clientIp = getClientIp(c, trustProxy, trustedProxyHops);
    const releaseSlot = concurrencyLimiter.acquire(clientIp);
    if (!releaseSlot) {
      c.set("concurrencyRejected" as never, true as never);
      c.header("Retry-After", "5");
      return c.json(
        {
          detail:
            "Too many concurrent translation or Q&A requests. Please wait a moment and try again.",
        },
        429,
      );
    }

    const requestId = String(c.get("requestId" as never) ?? "");
    const messages = buildMarkdownFormatMessages({
      sourceText: data.source_text,
      translatedText: data.translated_text,
      sourceLang: data.source_lang,
      targetLang: data.target_lang,
      template: data.template,
      customInstruction: data.custom_instruction,
      uiLang: data.ui_lang,
    });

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

        const sendEvent = async (payload: FormatStreamEvent) => {
          await stream.writeSSE({ data: JSON.stringify(payload) });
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
            model,
          });

          for await (const evt of streamChatFn({
            baseUrl: provider.baseUrl,
            model,
            messages,
            apiKey: provider.apiKey,
            temperature: Math.min(Math.max(provider.temperature, 0.1), 0.5),
            maxTokens: provider.maxTokens,
            timeoutSeconds: provider.timeoutSeconds,
            extraHeaders: provider.extraHeaders,
            providerLabel: provider.name,
            signal: abortController.signal,
          })) {
            if (stream.aborted || abortController.signal.aborted) {
              const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
              telemetry.recordStreamOutcome({
                providerId: provider.id,
                providerName: provider.name,
                model,
                outcome: "aborted",
                durationMs,
                ttftMs,
                reportedUsage,
              });
              logger.info("llm.stream.aborted", {
                request_id: requestId,
                kind: "format",
                provider_id: provider.id,
                model,
                duration_ms: durationMs,
              });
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
                telemetry.recordStreamOutcome({
                  providerId: provider.id,
                  providerName: provider.name,
                  model,
                  outcome: "error",
                  durationMs,
                  ttftMs,
                  errorKind: "output_limit",
                  reportedUsage,
                });
                logger.warn("llm.stream.error", {
                  request_id: requestId,
                  kind: "format",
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
            const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
            telemetry.recordStreamOutcome({
              providerId: provider.id,
              providerName: provider.name,
              model,
              outcome: "aborted",
              durationMs,
              ttftMs,
              reportedUsage,
            });
            logger.info("llm.stream.aborted", {
              request_id: requestId,
              kind: "format",
              provider_id: provider.id,
              model,
              duration_ms: durationMs,
            });
            return;
          }

          const formattedText = contentParts.join("").trim();
          const reasoningText = reasoningParts.join("").trim();
          const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
          const promptEst = estimatePromptTokens(messages);
          const completionEst =
            estimateTokenCount(formattedText) + estimateTokenCount(reasoningText);
          const estimatedUsage: TokenUsage = {
            promptTokens: promptEst,
            completionTokens: completionEst,
            totalTokens: promptEst + completionEst,
          };

          if (!formattedText) {
            telemetry.recordStreamOutcome({
              providerId: provider.id,
              providerName: provider.name,
              model,
              outcome: "empty",
              durationMs,
              ttftMs,
              errorKind: finishReason ?? "empty_response",
              reportedUsage,
              estimatedUsage,
            });
            logger.warn("llm.stream.empty", {
              request_id: requestId,
              kind: "format",
              provider_id: provider.id,
              model,
              template: data.template,
              finish_reason: finishReason ?? "unknown",
              reasoning_chars: reasoningText.length,
              max_tokens: provider.maxTokens ?? "unset",
              duration_ms: durationMs,
            });
            await sendEvent({
              type: "error",
              message: buildEmptyResponseMessage("format", finishReason, Boolean(reasoningText)),
            });
            return;
          }

          telemetry.recordStreamOutcome({
            providerId: provider.id,
            providerName: provider.name,
            model,
            outcome: "completed",
            durationMs,
            ttftMs,
            reportedUsage,
            estimatedUsage,
          });
          const activeTokens = reportedUsage ?? estimatedUsage;
          logger.info("llm.stream.completed", {
            request_id: requestId,
            kind: "format",
            provider_id: provider.id,
            model,
            template: data.template,
            input_chars: data.translated_text.length,
            output_chars: formattedText.length,
            reasoning_chars: reasoningText.length,
            finish_reason: finishReason ?? "stop",
            duration_ms: durationMs,
            ttft_ms: ttftMs ?? durationMs,
            prompt_tokens: activeTokens.promptTokens,
            completion_tokens: activeTokens.completionTokens,
            total_tokens: activeTokens.totalTokens,
            token_source: reportedUsage ? "upstream" : "estimated",
          });

          await sendEvent({
            type: "done",
            result: {
              provider_id: provider.id,
              provider_name: provider.name,
              model_name: model,
              formatted_text: formattedText,
              reasoning_text: reasoningText,
            },
          });
        } catch (err) {
          const durationMs = Math.round((performance.now() - streamStartedAt) * 10) / 10;
          if (stream.aborted || abortController.signal.aborted) {
            telemetry.recordStreamOutcome({
              providerId: provider.id,
              providerName: provider.name,
              model,
              outcome: "aborted",
              durationMs,
              ttftMs,
              reportedUsage,
            });
            return;
          }
          const errorKind = err instanceof LLMClientError ? err.errorKind : "unexpected";
          telemetry.recordStreamOutcome({
            providerId: provider.id,
            providerName: provider.name,
            model,
            outcome: "error",
            durationMs,
            ttftMs,
            errorKind,
            reportedUsage,
          });
          if (err instanceof LLMClientError) {
            logger.warn("llm.stream.error", {
              request_id: requestId,
              kind: "format",
              provider_id: provider.id,
              model,
              error_kind: errorKind,
              status_code: err.statusCode ?? undefined,
              duration_ms: durationMs,
            });
            await sendEvent({ type: "error", message: err.message });
          } else {
            logger.error("llm.stream.error", {
              request_id: requestId,
              kind: "format",
              provider_id: provider.id,
              model,
              error_kind: errorKind,
              duration_ms: durationMs,
              error: err,
            });
            await sendEvent({
              type: "error",
              message: "An unexpected error occurred while formatting Markdown.",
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
  });

  // Return JSON 404 for unmatched /api/* routes
  api.all("*", (c) => c.json({ detail: "Not Found" }, 404));

  return api;
}
