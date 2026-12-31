import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  BROWSER_ID_HEADER,
  BROWSER_ID_PATTERN,
  DEFAULT_APP_META,
  MAX_API_BODY_BYTES,
  MAX_AUDIO_BODY_BYTES,
  MAX_IMAGE_BODY_BYTES,
  MAX_QA_CONTEXT_MESSAGES,
  MAX_STREAM_OUTPUT_CHARS,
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
import {
  type ClientIpOptions,
  type ConcurrencyLimitOptions,
  getClientIp,
  isJsonContentType,
  isSameOriginOrAllowed,
  type OriginCheck,
  type RateLimitOptions,
  SlidingWindowRateLimiter,
  StreamConcurrencyLimiter,
} from "../security.ts";
import {
  fetchModels as defaultFetchModels,
  streamChatCompletion as defaultStreamChatCompletion,
  type FetchModelsParams,
  type StreamChatCompletionParams,
  type StreamEvent,
} from "../services/llmClient.ts";
import { LLMClientError } from "../services/llmErrors.ts";
import { createLogger, type StructuredLogger } from "../services/logger.ts";
import {
  buildRateLimitMessage,
  MODELS_DISCOVERY_RATE_LIMIT_SCOPE,
  ModelDiscoveryCache,
  redactProviderModelIds,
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
  type ProviderRegistryOptions,
  toPublicMetricsModelName,
  toPublicModelId,
  toPublicProvider,
} from "../services/providerRegistry.ts";
import {
  openSynthesizedSpeechStream as defaultOpenSynthesizedSpeechStream,
  synthesizeSpeech as defaultSynthesizeSpeech,
  transcribeAudio as defaultTranscribeAudio,
  type SynthesizedSpeech,
  type SynthesizedSpeechStream,
  type SynthesizeSpeechParams,
  type SynthesizeSpeechStreamParams,
  type TranscribeAudioParams,
  type TranscribeAudioResult,
} from "../services/speechClient.ts";
import { TelemetryCollector, type TelemetryRouteKind } from "../services/telemetry.ts";
import {
  type AuthProvider,
  type ConcurrencyLimitStore,
  type CooldownStore,
  hashPrincipalId,
  type RateLimitStore,
} from "../stores/interfaces.ts";
import {
  validateConsolidatePreferencesRequest,
  validateExtractPreferencesRequest,
  validateFormatRequest,
  validateImageTranscribeRequest,
  validateQaRequest,
  validateTranslateRequest,
} from "../validation.ts";
import { apiError, llmErrorCode, methodNotAllowed } from "./apiErrors.ts";
import { CLIENT_CLOSED_REQUEST_STATUS, registerSpeechRoutes } from "./speechRoutes.ts";
import {
  type ApiBindings,
  type ApiContext,
  createLlmStreamHandler,
  type StreamHandlerDeps,
} from "./streamHandler.ts";

const DEFAULT_SSE_HEARTBEAT_INTERVAL_MS = 15_000;
const DEFAULT_STREAM_WRITE_STALL_MS = 30_000;
/** Browsers send audio continuously, silence included, so a quiet socket means a lost client. */
const DEFAULT_REALTIME_IDLE_TIMEOUT_MS = 30_000;
/** Ends a live transcription session whose microphone was left on. */
const DEFAULT_REALTIME_MAX_SESSION_MS = 30 * 60_000;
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
  /** Path the routes are mounted under, BASE_PATH included (default "/api"). */
  apiPrefix?: string;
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

/** `apiPrefix` is matched exactly: a BASE_PATH may itself contain "/api" (such as /api-tools). */
function classifyApiRoute(pathname: string, apiPrefix: string): TelemetryRouteKind {
  const rel = pathname.startsWith(`${apiPrefix}/`) ? pathname.slice(apiPrefix.length) : pathname;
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

export function createApiRoutes(deps: ApiDeps): Hono<ApiBindings> {
  const api = new Hono<ApiBindings>();
  const apiPrefix = deps.apiPrefix ?? "/api";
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

  // Large uploads have slots too, taken before the body is read: the stream slots are only taken
  // once a body has been parsed, so without these one client could make the server hold a whole
  // rate-limit window of 24 MB bodies at once.
  const uploadConcurrencyLimiter: ConcurrencyLimitStore =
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
    const route = classifyApiRoute(c.req.path, apiPrefix);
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
      if (classifyApiRoute(c.req.path, apiPrefix) === "health") {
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

  const checkOrigin = (c: ApiContext): OriginCheck =>
    isSameOriginOrAllowed(c, {
      corsAllowedOrigins,
      corsAllowAllOrigins,
      trustProxy,
      trustedProxyIps,
      socketIp,
    });

  const enforcePostGuards: MiddlewareHandler<ApiBindings> = async (c, next) => {
    const originCheck = checkOrigin(c);
    if (!originCheck.allowed) {
      return c.json({ detail: originCheck.reason }, 403);
    }

    if (!isJsonContentType(c.req.header("content-type"))) {
      return c.json({ detail: "Content-Type must be application/json." }, 415);
    }

    const browserId = c.req.header(BROWSER_ID_HEADER);
    if (metricsEnabled && browserId && BROWSER_ID_PATTERN.test(browserId)) {
      telemetry.recordBrowserActivity(browserId);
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

  /** Holds an upload slot while a large body is read and its request is handled. */
  const limitUploads: MiddlewareHandler<ApiBindings> = async (c, next) => {
    const releaseUpload = await uploadConcurrencyLimiter.acquire(`upload:${getClientKey(c)}`);
    if (!releaseUpload) {
      c.set("concurrencyRejected", true);
      c.header("Retry-After", "5");
      return c.json(
        apiError(
          "too_many_streams",
          "Too many concurrent uploads. Please wait a moment and try again.",
        ),
        429,
      );
    }
    try {
      await next();
    } finally {
      releaseUpload();
    }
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

  api.get("/meta", (c) => c.json({ ...DEFAULT_APP_META, count_browsers: metricsEnabled }));
  api.all("/meta", (c) => methodNotAllowed(c, "GET, HEAD"));

  api.get("/providers", async (c) => {
    const providers = (await loadProvidersAsync(registryOpts)).map(toPublicProvider);
    return c.json(providers);
  });
  api.all("/providers", (c) => methodNotAllowed(c, "GET, HEAD"));

  api.get("/providers/:providerId/models", async (c) => {
    const originCheck = checkOrigin(c);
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
    limitUploads,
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

  registerSpeechRoutes(api, {
    registryOpts,
    transcribeAudioFn,
    synthesizeSpeechFn,
    streamSpeechFn,
    rateLimitGuard,
    speechConcurrencyLimiter,
    logger,
    shutdownSignal: deps.shutdownSignal,
    isShuttingDown,
    getClientKey,
    sseHeartbeatIntervalMs,
    streamWriteStallMs,
    realtimeIdleTimeoutMs,
    realtimeMaxSessionMs,
    guards: {
      checkOrigin,
      checkRateLimit,
      enforcePostGuards,
      admitStreamRequest,
      limitUploads,
      enforceBodyLimit,
      enforceAudioBodyLimit,
    },
  });

  // Return JSON 404 for unmatched /api/* routes
  api.all("*", (c) => c.json({ detail: "Not Found" }, 404));

  return api;
}
