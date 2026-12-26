/** Speech routes: recorded and live transcription, and reading text aloud. */

import { upgradeWebSocket } from "@hono/node-server";
import type { Hono, MiddlewareHandler } from "hono";
import { VALID_SOURCE_LANGS } from "../../shared/constants.ts";
import type { ApiErrorCode } from "../../shared/types.ts";
import { encodePcm16Wav } from "../../shared/wav.ts";
import type { OriginCheck } from "../security.ts";
import { LLMClientError } from "../services/llmErrors.ts";
import type { StructuredLogger } from "../services/logger.ts";
import { buildRateLimitMessage, redactRealModelId } from "../services/modelDiscoveryCache.ts";
import {
  loadSpeechConfigAsync,
  type ProviderRegistryOptions,
} from "../services/providerRegistry.ts";
import {
  REALTIME_MAX_MESSAGE_BYTES,
  REALTIME_SAMPLE_RATE,
  RealtimeBacklogError,
  RealtimeTranscriptionSession,
} from "../services/realtimeTranscription.ts";
import type {
  SynthesizedSpeech,
  SynthesizedSpeechStream,
  SynthesizeSpeechParams,
  SynthesizeSpeechStreamParams,
  TranscribeAudioParams,
  TranscribeAudioResult,
} from "../services/speechClient.ts";
import {
  resolveInstructions,
  resolveVoice,
  type SpeechServiceConfig,
  toPublicSpeech,
} from "../services/speechConfig.ts";
import { formatTtsLanguage } from "../services/speechLanguage.ts";
import type { ConcurrencyLimitStore, CooldownStore } from "../stores/interfaces.ts";
import {
  parseAudioDataUrl,
  validateAudioTranscribeRequest,
  validateSpeechSynthesisRequest,
} from "../validation.ts";
import { apiError, llmErrorCode, methodNotAllowed } from "./apiErrors.ts";
import { type ApiBindings, type ApiContext, destroyConnection } from "./streamHandler.ts";

/** Nginx's "client closed request": the client stopped waiting, which is not a server error. */
export const CLIENT_CLOSED_REQUEST_STATUS = 499;
const NO_STT_MESSAGE = 'Voice input is not configured. Set "speech.stt" in providers.json.';
const NO_TTS_MESSAGE = 'Reading aloud is not configured. Set "speech.tts" in providers.json.';
const TOO_MANY_SPEECH_REQUESTS_MESSAGE =
  "Too many concurrent speech requests. Please wait a moment and try again.";

export interface SpeechRouteDeps {
  registryOpts: ProviderRegistryOptions;
  transcribeAudioFn: (params: TranscribeAudioParams) => Promise<TranscribeAudioResult>;
  synthesizeSpeechFn: (params: SynthesizeSpeechParams) => Promise<SynthesizedSpeech>;
  streamSpeechFn: (params: SynthesizeSpeechStreamParams) => Promise<SynthesizedSpeechStream>;
  rateLimitGuard: CooldownStore;
  speechConcurrencyLimiter: ConcurrencyLimitStore;
  logger: StructuredLogger;
  shutdownSignal?: AbortSignal;
  isShuttingDown: () => boolean;
  getClientKey: (c: ApiContext) => string;
  sseHeartbeatIntervalMs: number;
  streamWriteStallMs: number;
  realtimeIdleTimeoutMs: number;
  realtimeMaxSessionMs: number;
  /** The checks every API route shares, built once in api.ts so no route can drift from them. */
  guards: {
    checkOrigin: (c: ApiContext) => OriginCheck;
    checkRateLimit: (c: ApiContext) => Promise<Response | null>;
    enforcePostGuards: MiddlewareHandler<ApiBindings>;
    admitStreamRequest: MiddlewareHandler<ApiBindings>;
    limitUploads: MiddlewareHandler<ApiBindings>;
    enforceBodyLimit: MiddlewareHandler<ApiBindings>;
    enforceAudioBodyLimit: MiddlewareHandler<ApiBindings>;
  };
}

export function registerSpeechRoutes(api: Hono<ApiBindings>, deps: SpeechRouteDeps): void {
  const {
    registryOpts,
    transcribeAudioFn,
    synthesizeSpeechFn,
    streamSpeechFn,
    rateLimitGuard,
    speechConcurrencyLimiter,
    logger,
    isShuttingDown,
    getClientKey,
    sseHeartbeatIntervalMs,
    streamWriteStallMs,
    realtimeIdleTimeoutMs,
    realtimeMaxSessionMs,
  } = deps;
  const {
    checkOrigin,
    checkRateLimit,
    enforcePostGuards,
    admitStreamRequest,
    limitUploads,
    enforceBodyLimit,
    enforceAudioBodyLimit,
  } = deps.guards;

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

  api.get("/speech", async (c) => c.json(toPublicSpeech(await loadSpeech())));
  api.all("/speech", (c) => methodNotAllowed(c, "GET, HEAD"));

  api.post(
    "/audio/transcribe",
    enforcePostGuards,
    admitStreamRequest,
    limitUploads,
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
      const originCheck = checkOrigin(c);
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
}
