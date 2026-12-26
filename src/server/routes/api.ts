import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { upgradeWebSocket } from "@hono/node-server";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  DEFAULT_APP_META,
  MAX_API_BODY_BYTES,
  MAX_AUDIO_BODY_BYTES,
  MAX_IMAGE_BODY_BYTES,
  MAX_QA_CONTEXT_MESSAGES,
  MAX_STREAM_OUTPUT_CHARS,
  VALID_SOURCE_LANGS,
} from "../../shared/constants.ts";
import type {
  ApiErrorCode,
  ConsolidatePreferencesStreamEvent,
  ExtractPreferencesStreamEvent,
  FormatStreamEvent,
  ImageTranscribeStreamEvent,
  ModelInfo,
  ModelListResponse,
  ModelModality,
  QAStreamEvent,
  TranslateStreamEvent,
} from "../../shared/types.ts";
import { encodePcm16Wav } from "../../shared/wav.ts";
import {
  type ClientIpOptions,
  type ConcurrencyLimitOptions,
  getClientIp,
  isJsonContentType,
  isSameOriginOrAllowed,
  type RateLimitOptions,
  SlidingWindowRateLimiter,
  StreamConcurrencyLimiter,
} from "../security.ts";
import {
  fetchModels as defaultFetchModels,
  openSynthesizedSpeechStream as defaultOpenSynthesizedSpeechStream,
  streamChatCompletion as defaultStreamChatCompletion,
  synthesizeSpeech as defaultSynthesizeSpeech,
  transcribeAudio as defaultTranscribeAudio,
  type FetchModelsParams,
  type StreamChatCompletionParams,
  type StreamEvent,
  type SynthesizedSpeech,
  type SynthesizedSpeechStream,
  type SynthesizeSpeechParams,
  type SynthesizeSpeechStreamParams,
  type TranscribeAudioParams,
  type TranscribeAudioResult,
} from "../services/llmClient.ts";
import { LLMClientError } from "../services/llmErrors.ts";
import { createLogger, type StructuredLogger } from "../services/logger.ts";
import {
  buildRateLimitMessage,
  MODELS_DISCOVERY_RATE_LIMIT_SCOPE,
  ModelDiscoveryCache,
  redactProviderModelIds,
  redactRealModelId,
} from "../services/modelDiscoveryCache.ts";
import { resolveModelIdSecret } from "../services/opaqueModelIds.ts";
import {
  parseConsolidatedRuleGroups,
  parseExtractedRuleCandidates,
} from "../services/preferenceExtractor.ts";
import {
  buildImageTranscriptionMessages,
  buildMarkdownFormatMessages,
  buildPreferenceConsolidationMessages,
  buildPreferenceExtractionMessages,
  buildQaMessages,
  buildTranslationMessages,
} from "../services/prompts.ts";
import { ProviderRateLimitGuard } from "../services/providerRateLimitGuard.ts";
import {
  getProviderAsync,
  loadProvidersAsync,
  loadSpeechConfigAsync,
  type ProviderRegistryOptions,
  toPublicMetricsModelName,
  toPublicModelId,
  toPublicProvider,
} from "../services/providerRegistry.ts";
import {
  REALTIME_MAX_MESSAGE_BYTES,
  REALTIME_SAMPLE_RATE,
  RealtimeBacklogError,
  RealtimeTranscriptionSession,
} from "../services/realtimeTranscription.ts";
import {
  resolveInstructions,
  resolveVoice,
  type SpeechServiceConfig,
  toPublicSpeech,
} from "../services/speechConfig.ts";
import { formatTtsLanguage } from "../services/speechLanguage.ts";
import { TelemetryCollector, type TelemetryRouteKind } from "../services/telemetry.ts";
import {
  type AuthProvider,
  type ConcurrencyLimitStore,
  type CooldownStore,
  hashPrincipalId,
  type RateLimitStore,
} from "../stores/interfaces.ts";
import {
  parseAudioDataUrl,
  validateAudioTranscribeRequest,
  validateConsolidatePreferencesRequest,
  validateExtractPreferencesRequest,
  validateFormatRequest,
  validateImageTranscribeRequest,
  validateQaRequest,
  validateSpeechSynthesisRequest,
  validateTranslateRequest,
} from "../validation.ts";
import { apiError, llmErrorCode } from "./apiErrors.ts";
import {
  type ApiBindings,
  type ApiContext,
  createLlmStreamHandler,
  destroyConnection,
  type StreamHandlerDeps,
} from "./streamHandler.ts";

const DEFAULT_SSE_HEARTBEAT_INTERVAL_MS = 15_000;
const DEFAULT_STREAM_WRITE_STALL_MS = 30_000;
/** Browsers send audio continuously, silence included, so a quiet socket means a lost client. */
const DEFAULT_REALTIME_IDLE_TIMEOUT_MS = 30_000;
/** Ends a live transcription session whose microphone was left on. */
const DEFAULT_REALTIME_MAX_SESSION_MS = 30 * 60_000;
/** Nginx's "client closed request": the client stopped waiting, which is not a server error. */
const CLIENT_CLOSED_REQUEST_STATUS = 499;
const NO_STT_MESSAGE = 'Voice input is not configured. Set "speech.stt" in providers.json.';
const NO_TTS_MESSAGE = 'Reading aloud is not configured. Set "speech.tts" in providers.json.';
const TOO_MANY_SPEECH_REQUESTS_MESSAGE =
  "Too many concurrent speech requests. Please wait a moment and try again.";
const MODELS_ROUTE_RE = /^\/providers\/[^/]+\/models$/;

export interface ApiSecurityOptions {
  maxBodyBytes?: number;
  maxStreamOutputChars?: number;
  trustProxy?: boolean;
  trustedProxyHops?: number;
  trustedProxyIps?: readonly string[];
  socketIp?: string | null;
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
  transcribeAudio?: (params: TranscribeAudioParams) => Promise<TranscribeAudioResult>;
  synthesizeSpeech?: (params: SynthesizeSpeechParams) => Promise<SynthesizedSpeech>;
  streamSynthesizeSpeech?: (
    params: SynthesizeSpeechStreamParams,
  ) => Promise<SynthesizedSpeechStream>;
  security?: ApiSecurityOptions;
  logger?: StructuredLogger;
  telemetry?: TelemetryCollector;
  metrics?: ApiMetricsOptions;
  /** Optional pluggable rate-limit store (defaults to in-memory SlidingWindowRateLimiter). */
  rateLimiter?: RateLimitStore;
  /** Optional pluggable stream concurrency store (defaults to in-memory StreamConcurrencyLimiter). */
  concurrencyLimiter?: ConcurrencyLimitStore;
  /** Optional pluggable 429 cooldown store (defaults to in-memory ProviderRateLimitGuard). */
  rateLimitGuard?: CooldownStore;
  /** Optional pluggable authentication provider (e.g. reverse-proxy identity header or SSO). */
  authProvider?: AuthProvider;
  /** Optional signal aborted when the server begins graceful shutdown. */
  shutdownSignal?: AbortSignal;
  /** Optional readiness callback returning true while draining during shutdown. */
  isShuttingDown?: () => boolean;
  /** Periodic SSE keepalive comment interval in ms (<= 0 disables; default 15000). */
  sseHeartbeatIntervalMs?: number;
  /** Longest wait for a client to read one SSE write before dropping it (<= 0 disables; default 30000). */
  streamWriteStallMs?: number;
  /** How long a live transcription socket may send nothing before it is closed. */
  realtimeIdleTimeoutMs?: number;
  /** Longest live transcription session; the transcript so far is finalized when it ends. */
  realtimeMaxSessionMs?: number;
}

function classifyApiRoute(pathname: string): TelemetryRouteKind {
  const apiIdx = pathname.indexOf("/api");
  const rel = apiIdx >= 0 ? pathname.slice(apiIdx + 4) : pathname;
  if (rel === "/translate/stream") return "translate";
  if (rel === "/translate/image/stream") return "transcribe";
  if (rel === "/audio/transcribe") return "transcribe";
  if (rel === "/audio/realtime") return "transcribe";
  if (rel === "/audio/speech") return "speech";
  if (rel === "/qa/stream") return "qa";
  if (rel === "/format/stream") return "format";
  if (rel === "/preferences/extract/stream") return "extract";
  if (rel === "/preferences/consolidate/stream") return "consolidate";
  if (MODELS_ROUTE_RE.test(rel)) return "models";
  if (rel === "/meta") return "meta";
  if (rel === "/health") return "health";
  return "other";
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
  if (format === "prometheus") return true;
  if (format === "json") return false;
  const accept = (c.req.header("accept") ?? "").toLowerCase();
  if (accept.includes("application/openmetrics-text")) return true;
  return accept.includes("text/plain") && !accept.includes("application/json");
}

function methodNotAllowed(c: ApiContext, allowHeader: string): Response {
  c.header("Allow", allowHeader);
  return c.json({ detail: "Method Not Allowed" }, 405);
}

export function createApiRoutes(deps: ApiDeps): Hono<ApiBindings> {
  const api = new Hono<ApiBindings>();
  const fetchModelsFn = deps.fetchModels ?? defaultFetchModels;
  const streamChatFn = deps.streamChatCompletion ?? defaultStreamChatCompletion;
  const transcribeAudioFn = deps.transcribeAudio ?? defaultTranscribeAudio;
  const synthesizeSpeechFn = deps.synthesizeSpeech ?? defaultSynthesizeSpeech;
  const streamSpeechFn = deps.streamSynthesizeSpeech ?? defaultOpenSynthesizedSpeechStream;
  const logger = deps.logger ?? createLogger({ level: "warn" });
  const telemetry = deps.telemetry ?? new TelemetryCollector();
  const rateLimitGuard: CooldownStore = deps.rateLimitGuard ?? new ProviderRateLimitGuard();
  const metricsEnabled = deps.metrics?.enabled ?? false;
  const metricsAuthToken = (deps.metrics?.authToken ?? "").trim();
  const isShuttingDown = deps.isShuttingDown ?? (() => Boolean(deps.shutdownSignal?.aborted));
  const sseHeartbeatIntervalMs = deps.sseHeartbeatIntervalMs ?? DEFAULT_SSE_HEARTBEAT_INTERVAL_MS;
  const streamWriteStallMs = deps.streamWriteStallMs ?? DEFAULT_STREAM_WRITE_STALL_MS;
  const realtimeIdleTimeoutMs = deps.realtimeIdleTimeoutMs ?? DEFAULT_REALTIME_IDLE_TIMEOUT_MS;
  const realtimeMaxSessionMs = deps.realtimeMaxSessionMs ?? DEFAULT_REALTIME_MAX_SESSION_MS;
  const registryOpts: ProviderRegistryOptions = {
    ...deps.registry,
    logger: deps.registry.logger ?? logger,
  };
  // Server secret for deterministic prompt delimiter nonces: identical prompts
  // for identical blocks let upstream prefix/KV caches hit across turns, while
  // the secret keeps the tags unpredictable to untrusted-content authors.
  const promptNonceSecret = resolveModelIdSecret(registryOpts.modelIdSecret);

  const sec = deps.security ?? {};
  const maxBodyBytes = sec.maxBodyBytes ?? MAX_API_BODY_BYTES;
  const maxStreamOutputChars = Math.max(100, sec.maxStreamOutputChars ?? MAX_STREAM_OUTPUT_CHARS);
  const trustProxy = sec.trustProxy ?? false;
  const trustedProxyHops = Math.max(1, sec.trustedProxyHops ?? 1);
  const trustedProxyIps = sec.trustedProxyIps;
  const socketIp = sec.socketIp;
  const corsAllowedOrigins = sec.corsAllowedOrigins ?? [];
  const corsAllowAllOrigins = sec.corsAllowAllOrigins ?? false;
  const clientIpOptions: ClientIpOptions = {
    trustProxy,
    trustedProxyHops,
    trustedProxyIps,
    socketIp,
  };

  const rateLimiter: RateLimitStore =
    deps.rateLimiter ??
    new SlidingWindowRateLimiter({
      windowSeconds: sec.rateLimit?.windowSeconds ?? 60,
      maxRequests: sec.rateLimit?.maxRequests ?? 60,
      now: sec.rateLimit?.now,
    });

  const concurrencyLimits = {
    maxGlobal: sec.concurrencyLimit?.maxGlobal ?? 10,
    maxPerIp: sec.concurrencyLimit?.maxPerIp ?? 3,
  };
  const concurrencyLimiter: ConcurrencyLimitStore =
    deps.concurrencyLimiter ?? new StreamConcurrencyLimiter(concurrencyLimits);
  // Speech has slots of its own, so dictating or reading aloud does not use up a client's
  // translation streams. An injected store keeps them apart by key.
  const speechConcurrencyLimiter: ConcurrencyLimitStore =
    deps.concurrencyLimiter ?? new StreamConcurrencyLimiter(concurrencyLimits);

  const discoveryCache = new ModelDiscoveryCache({
    fetchModels: fetchModelsFn,
    rateLimitGuard,
    telemetry,
    logger,
  });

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
    const principal = c.get("principal");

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
      ...(principal ? { user_hash: hashPrincipalId(principal.id) } : {}),
    };

    if (status >= 500) {
      logger.error("http.request", fields);
    } else if (status >= 400 && status !== CLIENT_CLOSED_REQUEST_STATUS) {
      logger.warn("http.request", fields);
    } else if (route === "health") {
      logger.debug("http.request", fields);
    } else {
      logger.info("http.request", fields);
    }
  });

  // Optional pluggable authentication hook (skips /api/health so probes remain functional)
  if (deps.authProvider) {
    const authProvider = deps.authProvider;
    api.use("*", async (c, next) => {
      if (classifyApiRoute(c.req.path) === "health") {
        await next();
        return;
      }
      const principal = await authProvider.authenticate(c);
      c.set("principal", principal);
      if (!principal && authProvider.required) {
        return c.json({ detail: "Unauthorized" }, 401);
      }
      await next();
    });
  }

  const enforceBodyLimit = bodyLimit({
    maxSize: maxBodyBytes,
    onError: (c) => c.json(apiError("request_too_large", "Request body is too large."), 413),
  });

  // Image transcription carries a base64 image in the JSON body, far larger than text requests.
  const enforceImageBodyLimit = bodyLimit({
    maxSize: MAX_IMAGE_BODY_BYTES,
    onError: (c) => c.json(apiError("request_too_large", "Request body is too large."), 413),
  });
  const enforceAudioBodyLimit = bodyLimit({
    maxSize: MAX_AUDIO_BODY_BYTES,
    onError: (c) => c.json(apiError("request_too_large", "Request body is too large."), 413),
  });

  const enforcePostGuards: MiddlewareHandler<ApiBindings> = async (c, next) => {
    const originCheck = isSameOriginOrAllowed(c, {
      corsAllowedOrigins,
      corsAllowAllOrigins,
      trustProxy,
      trustedProxyIps,
      socketIp,
    });
    if (!originCheck.allowed) {
      return c.json({ detail: originCheck.reason }, 403);
    }

    if (!isJsonContentType(c.req.header("content-type"))) {
      return c.json({ detail: "Content-Type must be application/json." }, 415);
    }

    await next();
  };

  const getClientKey = (c: ApiContext): string => {
    const principal = c.get("principal");
    if (principal?.id) {
      return `user:${hashPrincipalId(principal.id)}`;
    }
    return getClientIp(c, clientIpOptions);
  };

  const checkRateLimit = async (c: ApiContext): Promise<Response | null> => {
    const clientKey = getClientKey(c);
    const result = await rateLimiter.consume(clientKey);
    if (!result.allowed) {
      c.set("rateLimited", true);
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json(apiError("rate_limited", "Rate limit exceeded. Please try again later."), 429);
    }
    return null;
  };

  // Runs before enforceBodyLimit: bodyLimit buffers a chunked body (no Content-Length) up to
  // maxBodyBytes before the handler runs, so refusing over-limit clients here keeps them from
  // making the server read their uploads first.
  const admitStreamRequest: MiddlewareHandler<ApiBindings> = async (c, next) => {
    if (isShuttingDown()) {
      c.header("Retry-After", "5");
      return c.json(
        apiError("server_shutting_down", "Server is shutting down. Please retry shortly."),
        503,
      );
    }
    const limited = await checkRateLimit(c);
    if (limited) return limited;
    await next();
  };

  const streamDeps: StreamHandlerDeps = {
    registryOpts,
    discoveryCache,
    streamChatFn,
    rateLimitGuard,
    concurrencyLimiter,
    telemetry,
    logger,
    maxStreamOutputChars,
    sseHeartbeatIntervalMs,
    streamWriteStallMs,
    shutdownSignal: deps.shutdownSignal,
    isShuttingDown,
    getClientKey,
  };

  const acquireSpeechSlot = (c: ApiContext) =>
    speechConcurrencyLimiter.acquire(`speech:${getClientKey(c)}`);

  const tooManySpeechRequests = (c: ApiContext): Response => {
    c.set("concurrencyRejected", true);
    c.header("Retry-After", "5");
    return c.json(apiError("too_many_streams", TOO_MANY_SPEECH_REQUESTS_MESSAGE), 429);
  };

  /** Ends an upstream speech request when the client leaves or the server stops. */
  const speechRequestSignal = (c: ApiContext): AbortSignal =>
    deps.shutdownSignal
      ? AbortSignal.any([c.req.raw.signal, deps.shutdownSignal])
      : c.req.raw.signal;

  /** Upstream errors often quote the model ID; users see the service's name instead. */
  const redactSpeechError = (service: SpeechServiceConfig, message: string): string =>
    service.name.includes(service.model)
      ? message
      : redactRealModelId(message, service.model, service.name);

  const speechErrorPayload = async (
    service: SpeechServiceConfig,
    err: unknown,
  ): Promise<{
    type: "error";
    code: ApiErrorCode;
    message: string;
    retry_after_seconds?: number;
  }> => {
    if (err instanceof RealtimeBacklogError) {
      return { type: "error", code: "upstream_timeout", message: err.message };
    }
    if (!(err instanceof LLMClientError)) {
      return {
        type: "error",
        code: "internal_error",
        message: "An unexpected error occurred while transcribing the audio.",
      };
    }
    // Only read the cooldown here: the session records the service's own 429 when it happens, and
    // recording the refusals made during a cooldown would keep extending it.
    const block =
      err.statusCode === 429 ? await rateLimitGuard.check(service, service.model) : null;
    const retryAfterSeconds = block?.retryAfterSeconds ?? err.retryAfterSeconds ?? undefined;
    return {
      type: "error",
      code: llmErrorCode(err),
      message: block
        ? buildRateLimitMessage(service, block)
        : redactSpeechError(service, err.message),
      ...(retryAfterSeconds !== undefined ? { retry_after_seconds: retryAfterSeconds } : {}),
    };
  };

  const toWhisperLanguage = (sourceLang: string): string | undefined => {
    const code = sourceLang.trim();
    if (!code || code === "auto") return undefined;
    if (code === "zh-Hans" || code === "zh-Hant") return "zh";
    return code;
  };

  const loadSpeech = () => loadSpeechConfigAsync(registryOpts);

  const checkSpeechCooldown = async (
    c: ApiContext,
    service: SpeechServiceConfig,
    source: string,
  ): Promise<Response | null> => {
    const blocked = await rateLimitGuard.check(service, service.model);
    if (!blocked) return null;
    logger.warn("llm.provider.rate_limited", {
      request_id: c.get("requestId") ?? "",
      provider_id: service.id,
      provider_name: service.name,
      model: service.model,
      retry_after_seconds: blocked.retryAfterSeconds,
      reason: blocked.reason,
      source,
    });
    c.header("Retry-After", String(blocked.retryAfterSeconds));
    return c.json(apiError("provider_rate_limited", buildRateLimitMessage(service, blocked)), 429);
  };

  const speechUpstreamErrorResponse = async (
    c: ApiContext,
    service: SpeechServiceConfig,
    err: unknown,
    logEvent: string,
    unexpectedMessage: string,
  ): Promise<Response> => {
    const requestId = c.get("requestId") ?? "";
    if (deps.shutdownSignal?.aborted) {
      c.header("Retry-After", "5");
      return c.json(
        apiError("server_shutting_down", "Server is shutting down. Please retry shortly."),
        503,
      );
    }
    if (c.req.raw.signal.aborted) {
      logger.info("llm.audio.cancelled", {
        request_id: requestId,
        provider_id: service.id,
        provider_name: service.name,
        model: service.model,
        source: logEvent,
      });
      return new Response(null, { status: CLIENT_CLOSED_REQUEST_STATUS });
    }
    if (!(err instanceof LLMClientError)) {
      logger.error(logEvent, {
        request_id: requestId,
        provider_id: service.id,
        provider_name: service.name,
        model: service.model,
        error: err,
      });
      return c.json(apiError("internal_error", unexpectedMessage), 500);
    }

    let message = redactSpeechError(service, err.message);
    let retryAfterSeconds = err.retryAfterSeconds ?? undefined;
    if (err.statusCode === 429) {
      const block = await rateLimitGuard.record(
        service,
        err.retryAfterSeconds,
        undefined,
        service.model,
      );
      if (block) {
        message = buildRateLimitMessage(service, block);
        retryAfterSeconds = block.retryAfterSeconds;
        logger.warn("llm.provider.rate_limited", {
          request_id: requestId,
          provider_id: service.id,
          provider_name: service.name,
          model: service.model,
          retry_after_seconds: block.retryAfterSeconds,
          reason: block.reason,
          source: logEvent,
        });
      }
      if (retryAfterSeconds !== undefined) {
        c.header("Retry-After", String(retryAfterSeconds));
      }
      logger.warn(logEvent, {
        request_id: requestId,
        provider_id: service.id,
        model: service.model,
        error_kind: err.errorKind,
        status_code: err.statusCode,
        retry_after_seconds: retryAfterSeconds,
      });
      return c.json(apiError("provider_rate_limited", message), 429);
    }

    logger.warn(logEvent, {
      request_id: requestId,
      provider_id: service.id,
      model: service.model,
      error_kind: err.errorKind,
      status_code: err.statusCode ?? undefined,
      retry_after_seconds: err.retryAfterSeconds ?? undefined,
    });
    return c.json(apiError(llmErrorCode(err), message), 502);
  };

  api.get("/health", (c) => {
    if (isShuttingDown()) {
      c.header("Cache-Control", "no-store");
      return c.json({ status: "shutting_down" }, 503);
    }
    return c.json({ status: "ok" });
  });
  api.all("/health", (c) => methodNotAllowed(c, "GET, HEAD"));

  api.get("/metrics", async (c) => {
    if (!metricsEnabled) {
      return c.json({ detail: "Not Found" }, 404);
    }
    const limited = await checkRateLimit(c);
    if (limited) return limited;
    if (metricsAuthToken && !verifyBearerToken(c.req.header("authorization"), metricsAuthToken)) {
      c.header("WWW-Authenticate", "Bearer");
      return c.json({ detail: "Unauthorized" }, 401);
    }

    const configuredProviders = await loadProvidersAsync(registryOpts);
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

  api.get("/providers", async (c) => {
    const providers = (await loadProvidersAsync(registryOpts)).map(toPublicProvider);
    return c.json(providers);
  });
  api.all("/providers", (c) => methodNotAllowed(c, "GET, HEAD"));

  api.get("/speech", async (c) => c.json(toPublicSpeech(await loadSpeech())));
  api.all("/speech", (c) => methodNotAllowed(c, "GET, HEAD"));

  api.get("/providers/:providerId/models", async (c) => {
    const originCheck = isSameOriginOrAllowed(c, {
      corsAllowedOrigins,
      corsAllowAllOrigins,
      trustProxy,
      trustedProxyIps,
      socketIp,
    });
    if (!originCheck.allowed) {
      return c.json({ detail: originCheck.reason }, 403);
    }

    const limited = await checkRateLimit(c);
    if (limited) return limited;

    const providerId = c.req.param("providerId");
    if (!providerId.trim()) {
      return c.json(
        apiError("provider_not_found", "The specified LLM provider was not found."),
        404,
      );
    }
    const provider = await getProviderAsync(registryOpts, providerId);
    if (!provider) {
      return c.json(
        apiError("provider_not_found", "The specified LLM provider was not found."),
        404,
      );
    }

    const staticModels: ModelInfo[] = provider.modelVariants.map((variant) => ({
      id: variant.publicModelId,
      name: variant.displayName,
      owned_by: "",
      input: [...variant.inputModalities],
      output: [...variant.outputModalities],
    }));
    if (!provider.discoverModels) {
      return c.json<ModelListResponse>({ models: staticModels });
    }

    const blocked = await rateLimitGuard.check(provider, MODELS_DISCOVERY_RATE_LIMIT_SCOPE);
    if (blocked) {
      if (staticModels.length > 0) {
        return c.json<ModelListResponse>({
          models: staticModels,
          warning: buildRateLimitMessage(provider, blocked),
          warning_code: "provider_rate_limited",
          retry_after_seconds: blocked.retryAfterSeconds,
        });
      }
      c.header("Retry-After", String(blocked.retryAfterSeconds));
      return c.json(
        apiError("provider_rate_limited", buildRateLimitMessage(provider, blocked)),
        429,
      );
    }

    let discovered: ModelInfo[];
    try {
      // Serve the cached list for 5 minutes so page loads do not each hit the provider;
      // `?refresh=1` (the model picker's refresh button) asks for a fresh list.
      discovered = await discoveryCache.discoverCached(provider, 30, {
        refresh: c.req.query("refresh") === "1",
      });
    } catch (err) {
      if (err instanceof LLMClientError) {
        const message = redactProviderModelIds(
          provider,
          err.message,
          undefined,
          discoveryCache.getCached(provider)?.ids,
        );
        if (staticModels.length > 0) {
          return c.json<ModelListResponse>({
            models: staticModels,
            warning: message,
            warning_code: llmErrorCode(err),
            ...(err.retryAfterSeconds ? { retry_after_seconds: err.retryAfterSeconds } : {}),
          });
        }
        return c.json(apiError(llmErrorCode(err), message), 502);
      }
      return c.json(
        apiError("internal_error", "An unexpected error occurred while fetching models."),
        502,
      );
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
          // Keep upstream vendor/organization names backend-only alongside real model IDs.
          owned_by: "",
          ...(item.input !== undefined ? { input: item.input } : {}),
          ...(item.output !== undefined ? { output: item.output } : {}),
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

    return c.json<ModelListResponse>({ models: merged });
  });
  api.all("/providers/:providerId/models", (c) => methodNotAllowed(c, "GET, HEAD"));

  /**
   * Text routes need both text input (the prompt) and text output (the answer),
   * so audio- or image-only models are rejected before any upstream request.
   */
  const requireTextTarget = (target: {
    inputModalities: readonly ModelModality[];
    outputModalities: readonly ModelModality[];
  }): { code: ApiErrorCode; message: string } | null => {
    if (target.inputModalities.includes("text") && target.outputModalities.includes("text")) {
      return null;
    }
    return {
      code: "model_not_text_capable",
      message:
        'The selected model does not accept text input and output. Select a text-capable model, or add "text" to its input and output in providers.json.',
    };
  };

  api.post(
    "/translate/stream",
    enforcePostGuards,
    admitStreamRequest,
    enforceBodyLimit,
    createLlmStreamHandler(streamDeps, {
      kind: "translate",
      emptyKind: "translation",
      unexpectedErrorMessage: "An unexpected error occurred while generating the translation.",
      validate: validateTranslateRequest,
      validateTarget: requireTextTarget,
      getProviderSelection: (data) => ({ providerId: data.provider_id, model: data.model }),
      buildMessages: (data) =>
        buildTranslationMessages({
          sourceText: data.source_text,
          sourceLang: data.source_lang,
          targetLang: data.target_lang,
          tone: data.tone,
          customInstruction: data.custom_instruction,
          previousTranslation: data.previous_translation,
          userPreferences: data.user_preferences,
          glossaryTerms: data.glossary_terms,
          nonceSecret: promptNonceSecret,
        }),
      // Re-translating/refining the same source shares its prompt prefix.
      getPromptCacheKeyMaterial: (data) =>
        ["translate", data.source_lang, data.target_lang, data.tone, data.source_text].join("\0"),
      getTemperature: (provider) => provider.temperature,
      getMaxTokens: (provider) => provider.maxTokens,
      getCompletedLogFields: (data) => ({
        source_lang: data.source_lang,
        target_lang: data.target_lang,
        tone: data.tone,
        source_chars: data.source_text.length,
        user_preferences_count: data.user_preferences.length,
        glossary_terms_count: data.glossary_terms.length,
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
    "/translate/image/stream",
    enforcePostGuards,
    admitStreamRequest,
    enforceImageBodyLimit,
    createLlmStreamHandler(streamDeps, {
      kind: "transcribe",
      emptyKind: "transcription",
      unexpectedErrorMessage: "An unexpected error occurred while transcribing the image.",
      validate: validateImageTranscribeRequest,
      validateTarget: (target) => {
        if (!target.inputModalities.includes("image")) {
          return {
            code: "model_not_vision_capable",
            message:
              'The selected model does not accept image input. Select a vision-capable model, or add "image" to its input in providers.json.',
          };
        }
        return target.outputModalities.includes("text")
          ? null
          : {
              code: "model_not_text_capable",
              message: "The selected model does not produce text output.",
            };
      },
      getProviderSelection: (data) => ({ providerId: data.provider_id, model: data.model }),
      buildMessages: (data) =>
        buildImageTranscriptionMessages({ imageDataUrl: data.image_data_url }),
      getTemperature: (provider) => Math.min(provider.temperature, 0.3),
      getMaxTokens: (provider) => provider.maxTokens,
      getCompletedLogFields: (data) => ({
        image_media_type: /^data:([^;]+);/.exec(data.image_data_url)?.[1] ?? "unknown",
        image_data_url_chars: data.image_data_url.length,
      }),
      buildDoneEvent: ({ provider, model, content, reasoning }): ImageTranscribeStreamEvent => ({
        type: "done",
        result: {
          provider_id: provider.id,
          provider_name: provider.name,
          model_name: model,
          transcribed_text: content,
          reasoning_text: reasoning,
        },
      }),
    }),
  );
  api.all("/translate/image/stream", (c) => methodNotAllowed(c, "POST"));

  api.post(
    "/audio/transcribe",
    enforcePostGuards,
    admitStreamRequest,
    enforceAudioBodyLimit,
    async (c) => {
      let rawBody: unknown;
      try {
        rawBody = await c.req.json();
      } catch {
        return c.json({ detail: "Invalid JSON request body." }, 400);
      }
      const validated = validateAudioTranscribeRequest(rawBody);
      if (!validated.ok) {
        return c.json(validated.errors, 400);
      }
      const data = validated.data;
      const { stt } = await loadSpeech();
      if (!stt) return c.json(apiError("speech_to_text_not_configured", NO_STT_MESSAGE), 400);

      const blocked = await checkSpeechCooldown(c, stt, "transcribe");
      if (blocked) return blocked;

      const audio = parseAudioDataUrl(data.audio_data_url);
      if (!audio) {
        return c.json({ audio_data_url: ["Audio must be a valid base64 data URL."] }, 400);
      }
      const releaseSlot = await acquireSpeechSlot(c);
      if (!releaseSlot) return tooManySpeechRequests(c);

      const requestId = c.get("requestId") ?? "";
      const startedAt = performance.now();
      try {
        const result = await transcribeAudioFn({
          baseUrl: stt.baseUrl,
          model: stt.model,
          audioData: audio.data,
          mimeType: audio.mimeType,
          language: toWhisperLanguage(data.source_lang),
          apiKey: stt.apiKey,
          extraHeaders: stt.extraHeaders,
          timeoutSeconds: stt.timeoutSeconds,
          providerLabel: stt.name,
          signal: speechRequestSignal(c),
        });
        const text = result.text.trim();
        const durationMs = Math.round((performance.now() - startedAt) * 10) / 10;
        if (!text) {
          logger.warn("llm.audio.transcribed", {
            request_id: requestId,
            provider_id: stt.id,
            provider_name: stt.name,
            model: stt.model,
            audio_bytes: audio.data.byteLength,
            text_chars: 0,
            duration_ms: durationMs,
            empty: true,
          });
          return c.json(
            apiError("empty_response", "The speech-to-text model returned no text."),
            502,
          );
        }
        logger.info("llm.audio.transcribed", {
          request_id: requestId,
          provider_id: stt.id,
          provider_name: stt.name,
          model: stt.model,
          audio_bytes: audio.data.byteLength,
          text_chars: text.length,
          duration_ms: durationMs,
        });
        return c.json({ transcribed_text: text });
      } catch (err) {
        return speechUpstreamErrorResponse(
          c,
          stt,
          err,
          "llm.audio.transcribe_error",
          "An unexpected error occurred while transcribing the audio.",
        );
      } finally {
        releaseSlot();
      }
    },
  );
  api.all("/audio/transcribe", (c) => methodNotAllowed(c, "POST"));

  api.post("/audio/speech", enforcePostGuards, admitStreamRequest, enforceBodyLimit, async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ detail: "Invalid JSON request body." }, 400);
    }
    const validated = validateSpeechSynthesisRequest(rawBody);
    if (!validated.ok) {
      return c.json(validated.errors, 400);
    }
    const data = validated.data;
    const { tts } = await loadSpeech();
    if (!tts) return c.json(apiError("text_to_speech_not_configured", NO_TTS_MESSAGE), 400);

    const blocked = await checkSpeechCooldown(c, tts, "speech");
    if (blocked) return blocked;

    const requestId = c.get("requestId") ?? "";
    const startedAt = performance.now();
    const voice = resolveVoice(tts, data.voice);
    const language = formatTtsLanguage(data.language, tts.languageFormat);
    const instructions = resolveInstructions(tts, voice);

    if (data.stream) {
      if (!tts.streaming) {
        return c.json(
          apiError(
            "text_to_speech_not_configured",
            'Streaming text-to-speech is not configured. Set "streaming": true in "speech.tts" of providers.json.',
          ),
          400,
        );
      }
      const releaseSlot = await acquireSpeechSlot(c);
      if (!releaseSlot) return tooManySpeechRequests(c);
      const upstreamSignal = speechRequestSignal(c);
      try {
        const result = await streamSpeechFn({
          baseUrl: tts.baseUrl,
          model: tts.model,
          input: data.text,
          voice,
          language,
          instructions,
          apiKey: tts.apiKey,
          extraHeaders: tts.extraHeaders,
          timeoutSeconds: tts.timeoutSeconds,
          providerLabel: tts.name,
          signal: upstreamSignal,
        });
        const reader = result.stream.getReader();
        let bytesSent = 0;
        let ended = false;
        let stallTimer: ReturnType<typeof setTimeout> | undefined;
        /** Frees the client's slot; false when the stream had already ended. */
        const endStream = (): boolean => {
          if (ended) return false;
          ended = true;
          clearTimeout(stallTimer);
          releaseSlot();
          return true;
        };
        const logStreamEnded = (event: string) => {
          logger.info(event, {
            request_id: requestId,
            provider_id: tts.id,
            provider_name: tts.name,
            model: tts.model,
            audio_bytes: bytesSent,
            duration_ms: Math.round((performance.now() - startedAt) * 10) / 10,
          });
        };
        // A client that stops reading would otherwise hold its slot and the upstream request.
        const watchForStall = (controller: ReadableStreamDefaultController<Uint8Array>) => {
          if (streamWriteStallMs <= 0) return;
          stallTimer = setTimeout(() => {
            if (!endStream()) return;
            logStreamEnded("llm.audio.speech_client_stalled");
            void reader.cancel().catch(() => {});
            controller.error(new Error("The client stopped reading the speech stream."));
            destroyConnection(c);
          }, streamWriteStallMs);
          stallTimer.unref?.();
        };
        const logStreamError = (err: unknown) => {
          const durationMs = Math.round((performance.now() - startedAt) * 10) / 10;
          if (upstreamSignal.aborted) {
            logStreamEnded("llm.audio.speech_stream_cancelled");
          } else if (err instanceof LLMClientError) {
            logger.warn("llm.audio.speech_error", {
              request_id: requestId,
              provider_id: tts.id,
              provider_name: tts.name,
              model: tts.model,
              error_kind: err.errorKind,
              status_code: err.statusCode ?? undefined,
              duration_ms: durationMs,
              audio_bytes: bytesSent,
              streamed: true,
            });
          } else {
            logger.error("llm.audio.speech_error", {
              request_id: requestId,
              provider_id: tts.id,
              provider_name: tts.name,
              model: tts.model,
              duration_ms: durationMs,
              audio_bytes: bytesSent,
              streamed: true,
              error: err,
            });
          }
        };
        const bodyStream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            clearTimeout(stallTimer);
            try {
              const { value, done } = await reader.read();
              if (ended) return;
              if (done) {
                endStream();
                logger.info("llm.audio.synthesized", {
                  request_id: requestId,
                  provider_id: tts.id,
                  provider_name: tts.name,
                  model: tts.model,
                  text_chars: data.text.length,
                  audio_bytes: bytesSent,
                  content_type: result.contentType,
                  duration_ms: Math.round((performance.now() - startedAt) * 10) / 10,
                  streamed: true,
                });
                controller.close();
                return;
              }
              bytesSent += value.byteLength;
              controller.enqueue(value);
              watchForStall(controller);
            } catch (err) {
              if (!endStream()) return;
              logStreamError(err);
              controller.error(err);
            }
          },
          async cancel() {
            if (!endStream()) return;
            logStreamEnded("llm.audio.speech_stream_cancelled");
            await reader.cancel().catch(() => {});
          },
        });
        return new Response(bodyStream, {
          status: 200,
          headers: {
            "Content-Type": result.contentType,
            "X-Audio-Sample-Rate": String(result.sampleRate),
            "X-Audio-Channels": String(result.channels),
            "X-Tts-Streaming": "1",
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no",
          },
        });
      } catch (err) {
        releaseSlot();
        return speechUpstreamErrorResponse(
          c,
          tts,
          err,
          "llm.audio.speech_error",
          "An unexpected error occurred while synthesizing speech.",
        );
      }
    }

    const releaseSlot = await acquireSpeechSlot(c);
    if (!releaseSlot) return tooManySpeechRequests(c);
    try {
      const result = await synthesizeSpeechFn({
        baseUrl: tts.baseUrl,
        model: tts.model,
        input: data.text,
        voice,
        language,
        instructions,
        apiKey: tts.apiKey,
        extraHeaders: tts.extraHeaders,
        timeoutSeconds: tts.timeoutSeconds,
        providerLabel: tts.name,
        signal: speechRequestSignal(c),
      });
      const durationMs = Math.round((performance.now() - startedAt) * 10) / 10;
      logger.info("llm.audio.synthesized", {
        request_id: requestId,
        provider_id: tts.id,
        provider_name: tts.name,
        model: tts.model,
        text_chars: data.text.length,
        audio_bytes: result.audio.byteLength,
        content_type: result.contentType,
        duration_ms: durationMs,
      });
      const audioBytes = new Uint8Array(result.audio.byteLength);
      audioBytes.set(result.audio);
      return c.body(audioBytes, 200, {
        "Content-Type": result.contentType || "audio/mpeg",
        "Content-Length": String(result.audio.byteLength),
        "Cache-Control": "no-store",
      });
    } catch (err) {
      return speechUpstreamErrorResponse(
        c,
        tts,
        err,
        "llm.audio.speech_error",
        "An unexpected error occurred while synthesizing speech.",
      );
    } finally {
      releaseSlot();
    }
  });
  api.all("/audio/speech", (c) => methodNotAllowed(c, "POST"));

  api.get(
    "/audio/realtime",
    async (c, next) => {
      if (isShuttingDown()) {
        c.header("Retry-After", "5");
        return c.json(
          apiError("server_shutting_down", "Server is shutting down. Please retry shortly."),
          503,
        );
      }
      const originCheck = isSameOriginOrAllowed(c, {
        corsAllowedOrigins,
        corsAllowAllOrigins,
        trustProxy,
        trustedProxyIps,
        socketIp,
      });
      if (!originCheck.allowed) {
        return c.json({ detail: originCheck.reason }, 403);
      }
      const limited = await checkRateLimit(c);
      if (limited) return limited;
      await next();
    },
    upgradeWebSocket(async (c) => {
      const sourceLang = (c.req.query("source_lang") ?? "auto").trim() || "auto";
      let stt: SpeechServiceConfig | null = null;
      let startupError: { code?: ApiErrorCode; message: string } | null = null;

      if (!VALID_SOURCE_LANGS.has(sourceLang)) {
        startupError = { message: "Unsupported source language." };
      } else {
        try {
          stt = (await loadSpeech()).stt;
          if (!stt) {
            startupError = { code: "speech_to_text_not_configured", message: NO_STT_MESSAGE };
          }
        } catch (err) {
          logger.error("llm.audio.realtime_setup_error", { error: err });
          startupError = {
            code: "internal_error",
            message: "An unexpected error occurred while starting speech recognition.",
          };
        }
      }

      interface Socket {
        readonly readyState: number;
        send(data: string): void;
        close(code?: number, reason?: string): void;
      }
      let session: RealtimeTranscriptionSession | null = null;
      let releaseSlot: (() => void) | null = null;
      let disposed = false;
      let stopping = false;
      let finalCount = 0;
      let errorCount = 0;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      let sessionTimer: ReturnType<typeof setTimeout> | undefined;
      let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
      // Error events are prepared asynchronously; "done" waits for them so none is lost.
      let pendingErrors: Promise<void> = Promise.resolve();
      const startedAt = performance.now();

      const sendJson = (ws: Socket, payload: unknown) => {
        if (ws.readyState !== 1) return;
        try {
          ws.send(JSON.stringify(payload));
        } catch {
          // The socket may have closed while sending
        }
      };

      /** Stops all work and frees the client's slot; safe to call more than once. */
      const dispose = () => {
        disposed = true;
        clearTimeout(idleTimer);
        clearTimeout(sessionTimer);
        clearInterval(heartbeatTimer);
        session?.close();
        session = null;
        releaseSlot?.();
        releaseSlot = null;
      };

      const closeSocket = (ws: Socket, code: number, reason: string) => {
        ws.close(code, reason);
        dispose();
      };

      const restartIdleTimer = (ws: Socket, requestId: string) => {
        clearTimeout(idleTimer);
        if (stopping || disposed) return;
        idleTimer = setTimeout(() => {
          logger.warn("llm.audio.realtime_idle", {
            request_id: requestId,
            idle_ms: realtimeIdleTimeoutMs,
          });
          closeSocket(ws, 1001, "idle");
        }, realtimeIdleTimeoutMs);
        idleTimer.unref?.();
      };

      /** Finalizes the speech received so far, then ends the session. */
      const finishSession = (ws: Socket) => {
        if (!session || stopping) return;
        stopping = true;
        clearTimeout(idleTimer);
        clearTimeout(sessionTimer);
        void session
          .finish()
          .then(() => pendingErrors)
          .then(() => {
            sendJson(ws, { type: "done" });
            closeSocket(ws, 1000, "done");
          })
          .catch(() => {
            sendJson(ws, {
              type: "error",
              code: "internal_error",
              message: "An unexpected error occurred while finishing transcription.",
            });
            closeSocket(ws, 1011, "finish_failed");
          });
      };

      const transcribeUtterance = async (
        service: SpeechServiceConfig,
        pcm: Uint8Array,
        signal: AbortSignal,
      ): Promise<string> => {
        const blocked = await rateLimitGuard.check(service, service.model);
        if (blocked) {
          throw new LLMClientError(
            buildRateLimitMessage(service, blocked),
            429,
            "upstream_http",
            blocked.retryAfterSeconds,
          );
        }
        try {
          const result = await transcribeAudioFn({
            baseUrl: service.baseUrl,
            model: service.model,
            audioData: encodePcm16Wav(pcm, REALTIME_SAMPLE_RATE),
            mimeType: "audio/wav",
            filename: "speech.wav",
            language: toWhisperLanguage(sourceLang),
            apiKey: service.apiKey,
            extraHeaders: service.extraHeaders,
            timeoutSeconds: service.timeoutSeconds,
            providerLabel: service.name,
            signal,
          });
          return result.text;
        } catch (err) {
          if (err instanceof LLMClientError && err.statusCode === 429) {
            await rateLimitGuard.record(service, err.retryAfterSeconds, undefined, service.model);
          }
          throw err;
        }
      };

      const startSession = async (ws: Socket, service: SpeechServiceConfig) => {
        const requestId = c.get("requestId") ?? "";
        const slot = await acquireSpeechSlot(c);
        if (disposed) {
          // The client left while waiting for the slot
          slot?.();
          return;
        }
        if (!slot) {
          logger.warn("llm.audio.realtime_rejected", {
            request_id: requestId,
            provider_id: service.id,
            reason: "too_many_streams",
          });
          sendJson(ws, {
            type: "error",
            code: "too_many_streams",
            message: TOO_MANY_SPEECH_REQUESTS_MESSAGE,
          });
          closeSocket(ws, 1013, "too_many_streams");
          return;
        }
        releaseSlot = slot;
        session = new RealtimeTranscriptionSession({
          transcribe: (pcm, signal) => transcribeUtterance(service, pcm, signal),
          onEvent: (event) => {
            if (event.type === "partial") {
              sendJson(ws, {
                type: "partial",
                text: event.text,
                utterance_id: event.utteranceId,
              });
            } else if (event.type === "final") {
              finalCount += 1;
              sendJson(ws, {
                type: "final",
                text: event.text,
                utterance_id: event.utteranceId,
              });
            } else if (event.type === "error") {
              errorCount += 1;
              logger.warn("llm.audio.realtime_error", {
                request_id: requestId,
                provider_id: service.id,
                provider_name: service.name,
                error_kind:
                  event.error instanceof LLMClientError
                    ? event.error.errorKind
                    : event.error instanceof RealtimeBacklogError
                      ? "backlog"
                      : "unexpected",
              });
              const { error, utteranceId } = event;
              pendingErrors = pendingErrors
                .then(() => speechErrorPayload(service, error))
                .then((payload) => sendJson(ws, { ...payload, utterance_id: utteranceId }))
                .catch((err) => logger.error("llm.audio.realtime_error", { error: err }));
            } else {
              sendJson(ws, { type: event.type });
            }
          },
        });
        restartIdleTimer(ws, requestId);
        sessionTimer = setTimeout(() => {
          logger.info("llm.audio.realtime_session_limit", {
            request_id: requestId,
            provider_id: service.id,
            max_session_ms: realtimeMaxSessionMs,
          });
          finishSession(ws);
        }, realtimeMaxSessionMs);
        sessionTimer.unref?.();
        if (sseHeartbeatIntervalMs > 0) {
          // Keeps proxies from closing a quiet socket, and tells a client waiting for its last
          // transcript that the server is still working on it.
          heartbeatTimer = setInterval(
            () => sendJson(ws, { type: "heartbeat" }),
            sseHeartbeatIntervalMs,
          );
          heartbeatTimer.unref?.();
        }
        sendJson(ws, { type: "ready" });
        logger.info("llm.audio.realtime_started", {
          request_id: requestId,
          provider_id: service.id,
          provider_name: service.name,
          model: service.model,
          source_lang: sourceLang,
        });
      };

      return {
        onOpen(_event, ws) {
          if (startupError || !stt) {
            sendJson(ws, {
              type: "error",
              ...(startupError ?? { message: "Speech recognition setup failed." }),
            });
            closeSocket(ws, 1008, "configuration_error");
            return;
          }
          startSession(ws, stt).catch((err) => {
            logger.error("llm.audio.realtime_setup_error", { error: err });
            sendJson(ws, {
              type: "error",
              code: "internal_error",
              message: "An unexpected error occurred while starting speech recognition.",
            });
            closeSocket(ws, 1011, "setup_failed");
          });
        },
        onMessage(event, ws) {
          if (!session) return;
          const { data } = event;
          if (typeof data === "string") {
            let message: unknown;
            try {
              message = JSON.parse(data);
            } catch {
              return;
            }
            if (
              message &&
              typeof message === "object" &&
              (message as Record<string, unknown>).type === "stop"
            ) {
              finishSession(ws);
            }
            return;
          }
          // The Node adapter delivers binary messages as ArrayBuffer
          if (!(data instanceof ArrayBuffer)) return;
          if (data.byteLength > REALTIME_MAX_MESSAGE_BYTES) {
            closeSocket(ws, 1009, "message_too_large");
            return;
          }
          restartIdleTimer(ws, c.get("requestId") ?? "");
          session.appendPcm(new Uint8Array(data));
        },
        onClose() {
          dispose();
          if (stt) {
            logger.info("llm.audio.realtime_closed", {
              request_id: c.get("requestId") ?? "",
              provider_id: stt.id,
              model: stt.model,
              duration_ms: Math.round((performance.now() - startedAt) * 10) / 10,
              final_count: finalCount,
              error_count: errorCount,
            });
          }
        },
        onError(error) {
          logger.warn("llm.audio.realtime_socket_error", {
            request_id: c.get("requestId") ?? "",
            error_kind: error instanceof Error ? error.name : "unknown",
          });
          dispose();
        },
      };
    }),
  );
  api.all("/audio/realtime", (c) => methodNotAllowed(c, "GET, HEAD"));

  api.post(
    "/qa/stream",
    enforcePostGuards,
    admitStreamRequest,
    enforceBodyLimit,
    createLlmStreamHandler(streamDeps, {
      kind: "qa",
      emptyKind: "qa",
      unexpectedErrorMessage: "An unexpected error occurred while generating the Q&A response.",
      validate: validateQaRequest,
      validateTarget: requireTextTarget,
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
          userPreferences: data.user_preferences,
          glossaryTerms: data.glossary_terms,
          nonceSecret: promptNonceSecret,
        }),
      // Every turn of one history shares source + translation, hence one cache key.
      // ui_lang is included because it appears in the system prompt.
      getPromptCacheKeyMaterial: (data) =>
        [
          "qa",
          data.source_lang,
          data.target_lang,
          data.tone,
          data.ui_lang,
          data.source_text,
          data.translated_text,
        ].join("\0"),
      getTemperature: (provider) => Math.min(Math.max(provider.temperature, 0.2), 0.8),
      getMaxTokens: (provider) => provider.qaMaxTokens ?? provider.maxTokens,
      getCompletedLogFields: (data) => ({
        question_chars: data.question.length,
        past_message_count: Math.min(data.past_messages.length, MAX_QA_CONTEXT_MESSAGES),
        user_preferences_count: data.user_preferences.length,
        glossary_terms_count: data.glossary_terms.length,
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
    admitStreamRequest,
    enforceBodyLimit,
    createLlmStreamHandler(streamDeps, {
      kind: "format",
      emptyKind: "format",
      unexpectedErrorMessage: "An unexpected error occurred while formatting Markdown.",
      validate: validateFormatRequest,
      validateTarget: requireTextTarget,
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
          nonceSecret: promptNonceSecret,
        }),
      getPromptCacheKeyMaterial: (data) =>
        [
          "format",
          data.source_lang,
          data.target_lang,
          data.template,
          data.ui_lang,
          data.source_text,
          data.translated_text,
        ].join("\0"),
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

  api.post(
    "/preferences/extract/stream",
    enforcePostGuards,
    admitStreamRequest,
    enforceBodyLimit,
    createLlmStreamHandler(streamDeps, {
      kind: "extract",
      emptyKind: "extract",
      emitContentDeltas: false,
      unexpectedErrorMessage:
        "An unexpected error occurred while extracting preferences from the Q&A conversation.",
      validate: validateExtractPreferencesRequest,
      validateTarget: requireTextTarget,
      getProviderSelection: (data) => ({ providerId: data.provider_id, model: data.model }),
      buildMessages: (data) =>
        buildPreferenceExtractionMessages({
          sourceText: data.source_text,
          translatedText: data.translated_text,
          sourceLang: data.source_lang,
          targetLang: data.target_lang,
          tone: data.tone,
          customInstruction: data.custom_instruction,
          qaMessages: data.qa_messages.slice(-MAX_QA_CONTEXT_MESSAGES),
          existingPreferences: data.existing_preferences,
          existingGlossary: data.existing_glossary,
          includeGlossary: data.include_glossary,
          uiLang: data.ui_lang,
          nonceSecret: promptNonceSecret,
        }),
      // Extraction runs over the same history as its Q&A turns (auto-suggest after
      // each turn), so it shares the history's prefix identity; the kind prefix
      // keeps it in a distinct bucket from the translate/QA system prompts.
      // ui_lang and include_glossary both shape the extraction system prompt.
      getPromptCacheKeyMaterial: (data) =>
        [
          "extract",
          data.source_lang,
          data.target_lang,
          data.tone,
          data.ui_lang,
          String(data.include_glossary),
          data.source_text,
          data.translated_text,
        ].join("\0"),
      getTemperature: (provider) => Math.min(Math.max(provider.temperature, 0.0), 0.2),
      getMaxTokens: (provider) => provider.qaMaxTokens ?? provider.maxTokens,
      getCompletedLogFields: (data) => ({
        qa_message_count: Math.min(data.qa_messages.length, MAX_QA_CONTEXT_MESSAGES),
        existing_preferences_count: data.existing_preferences.length,
        existing_glossary_count: data.existing_glossary.length,
        include_glossary: data.include_glossary,
      }),
      buildDoneEvent: ({
        provider,
        model,
        content,
        reasoning,
        data,
      }): ExtractPreferencesStreamEvent => {
        const parsed = parseExtractedRuleCandidates(content, {
          includeGlossary: data.include_glossary,
          existingPreferences: data.existing_preferences,
          existingGlossary: data.existing_glossary,
          defaultTargetLang: data.target_lang,
        });
        if (!parsed.ok) {
          return { type: "error", message: parsed.error, code: "unexpected_format" };
        }
        return {
          type: "done",
          result: {
            provider_id: provider.id,
            provider_name: provider.name,
            model_name: model,
            candidates: parsed.candidates,
            reasoning_text: reasoning,
          },
        };
      },
    }),
  );
  api.all("/preferences/extract/stream", (c) => methodNotAllowed(c, "POST"));

  api.post(
    "/preferences/consolidate/stream",
    enforcePostGuards,
    admitStreamRequest,
    enforceBodyLimit,
    createLlmStreamHandler(streamDeps, {
      kind: "consolidate",
      emptyKind: "consolidate",
      emitContentDeltas: false,
      unexpectedErrorMessage: "An unexpected error occurred while consolidating preference rules.",
      validate: validateConsolidatePreferencesRequest,
      validateTarget: requireTextTarget,
      getProviderSelection: (data) => ({ providerId: data.provider_id, model: data.model }),
      buildMessages: (data) =>
        buildPreferenceConsolidationMessages({
          rules: data.rules,
          uiLang: data.ui_lang,
          nonceSecret: promptNonceSecret,
        }),
      // Consolidation has no history; its reusable prefix is just the system prompt.
      getPromptCacheKeyMaterial: (data) => ["consolidate", data.ui_lang].join("\0"),
      getTemperature: (provider) => Math.min(Math.max(provider.temperature, 0.0), 0.2),
      getMaxTokens: (provider) => provider.qaMaxTokens ?? provider.maxTokens,
      getCompletedLogFields: (data) => ({
        input_rule_count: data.rules.length,
      }),
      buildDoneEvent: ({
        provider,
        model,
        content,
        reasoning,
        data,
      }): ConsolidatePreferencesStreamEvent => {
        const parsed = parseConsolidatedRuleGroups(content, data.rules);
        if (!parsed.ok) {
          return { type: "error", message: parsed.error, code: "unexpected_format" };
        }
        return {
          type: "done",
          result: {
            provider_id: provider.id,
            provider_name: provider.name,
            model_name: model,
            groups: parsed.groups,
            reasoning_text: reasoning,
          },
        };
      },
    }),
  );
  api.all("/preferences/consolidate/stream", (c) => methodNotAllowed(c, "POST"));

  // Return JSON 404 for unmatched /api/* routes
  api.all("*", (c) => c.json({ detail: "Not Found" }, 404));

  return api;
}
