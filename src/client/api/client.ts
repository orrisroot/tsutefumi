import { BROWSER_ID_HEADER } from "../../shared/constants.ts";
import type {
  ApiErrorCode,
  AppMeta,
  AudioTranscribeRequest,
  AudioTranscribeResult,
  ConsolidatePreferencesStreamEvent,
  ConsolidatePreferencesStreamRequest,
  ExtractPreferencesStreamEvent,
  ExtractPreferencesStreamRequest,
  FormatStreamEvent,
  FormatStreamRequest,
  ImageTranscribeStreamEvent,
  ImageTranscribeStreamRequest,
  LLMProvider,
  ModelListResponse,
  QAStreamEvent,
  QAStreamRequest,
  SpeechServices,
  SpeechSynthesisRequest,
  StreamErrorEvent,
  TranslateStreamEvent,
  TranslateStreamRequest,
} from "../types";
import { getBrowserId } from "../utils/browserId";
import { guardConsolidateResult, guardExtractResult } from "./resultGuards";
import { SseBufferParser } from "./sse";

export function resolveApiBase(
  viteApiBaseUrl = import.meta.env.VITE_API_BASE_URL,
  baseUrl = import.meta.env.BASE_URL,
): string {
  const explicit = viteApiBaseUrl?.trim();
  if (explicit) {
    return explicit.replace(/\/+$/, "");
  }
  const normalizedBase = (baseUrl || "./").trim();
  if (!normalizedBase || normalizedBase === "./") {
    return "./api";
  }
  return `${normalizedBase.replace(/\/+$/, "")}/api`;
}

const API_BASE = resolveApiBase();

/** Build a WebSocket URL for an API path, deriving ws/wss from the page or API base. */
export function resolveWebSocketUrl(
  path: string,
  options?: {
    apiBase?: string;
    locationHref?: string;
    query?: Record<string, string | null | undefined>;
  },
): string {
  const apiBase = (options?.apiBase ?? API_BASE).replace(/\/+$/, "");
  const locationHref =
    options?.locationHref ??
    (typeof window !== "undefined" ? window.location.href : "http://localhost/");
  const url = new URL(`${apiBase}${path}`, locationHref);
  url.protocol = url.protocol === "https:" || url.protocol === "wss:" ? "wss:" : "ws:";
  if (options?.query) {
    for (const [key, value] of Object.entries(options.query)) {
      if (value) url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

export function resolveAudioRealtimeUrl(
  params: { sourceLang?: string },
  options?: {
    apiBase?: string;
    locationHref?: string;
  },
): string {
  return resolveWebSocketUrl("/audio/realtime", {
    ...options,
    query: {
      source_lang: params.sourceLang ?? undefined,
    },
  });
}

/** Why the client itself could not finish a stream. */
export type ClientErrorCode = "stream_timeout" | "stream_incomplete" | "stream_unreadable";

/** Every code an ApiError can carry, from the server or from the client. */
export type ErrorCode = ApiErrorCode | ClientErrorCode;

export interface ApiErrorInit {
  status?: number;
  retryAfterSeconds?: number;
  code?: string;
}

/** A failure reported by the API: an HTTP error response or a stream's error event. */
export class ApiError extends Error {
  /** HTTP status; absent for a stream error event that carried none. */
  readonly status: number | undefined;
  readonly retryAfterSeconds: number | undefined;
  /** An {@link ErrorCode}; stored as a plain string so unknown codes pass through. */
  readonly code: string | undefined;
  constructor(message: string, { status, retryAfterSeconds, code }: ApiErrorInit = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
    this.code = code;
  }
}

/**
 * Turn a stream's error event into an exception. The status (such as 429 for a provider rate
 * limit hit after the stream started) lets callers retry exactly like the HTTP error response of
 * a stream that never started; the code lets the UI explain the failure in the user's language.
 */
export function streamErrorToException(event: StreamErrorEvent): ApiError {
  return new ApiError(event.message, {
    status: event.status,
    retryAfterSeconds: event.retry_after_seconds,
    code: event.code,
  });
}

function parseRetryAfterSeconds(res: Response): number | undefined {
  const raw = res.headers.get("retry-after")?.trim();
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return undefined;
}

function parseErrorBody(data: unknown): { message: string; code?: string } | null {
  if (typeof data === "string") return { message: data };
  if (typeof data !== "object" || data === null) return null;
  const body = data as Record<string, unknown>;
  const code = typeof body.code === "string" ? body.code : undefined;
  if (body.detail) return { message: String(body.detail), code };
  if (body.message) return { message: String(body.message), code };
  // Request validation errors: a list of problems per field
  const parts: string[] = [];
  for (const [key, val] of Object.entries(body)) {
    if (Array.isArray(val)) {
      parts.push(`${key}: ${val.join(", ")}`);
    } else if (typeof val === "string") {
      parts.push(val);
    }
  }
  return parts.length > 0 ? { message: parts.join(" / ") } : null;
}

async function errorFromResponse(res: Response): Promise<ApiError> {
  let parsed: { message: string; code?: string } | null = null;
  try {
    parsed = parseErrorBody(await res.json());
  } catch {
    // ignore JSON parse failure
  }
  return new ApiError(parsed?.message ?? `Request failed (HTTP ${res.status})`, {
    status: res.status,
    retryAfterSeconds: parseRetryAfterSeconds(res),
    code: parsed?.code,
  });
}

/** Set by the server's metadata: no browser ID is created or sent unless the server counts them. */
let sendBrowserId = false;

/** Headers for a JSON POST. A bodyless GET goes without them to avoid a needless CORS preflight. */
function jsonPostHeaders(): Record<string, string> {
  return {
    "Content-Type": "application/json",
    ...(sendBrowserId ? { [BROWSER_ID_HEADER]: getBrowserId() } : {}),
  };
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = init?.body !== undefined ? jsonPostHeaders() : {};

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      ...headers,
      ...(init?.headers || {}),
    },
  });

  if (!res.ok) {
    throw await errorFromResponse(res);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

async function requestBlob(path: string, body: unknown, signal?: AbortSignal): Promise<Blob> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: {
      ...jsonPostHeaders(),
      Accept: "audio/*, application/json",
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    throw await errorFromResponse(res);
  }
  return await res.blob();
}

export interface SpeechStreamFormat {
  sampleRate: number;
  channels: number;
}

export interface SpeechStreamHandlers {
  onAudio: (chunk: Uint8Array, format: SpeechStreamFormat) => void;
}

async function requestSpeechStream(
  payload: SpeechSynthesisRequest,
  handlers: SpeechStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`${API_BASE}/audio/speech`, {
    method: "POST",
    headers: {
      ...jsonPostHeaders(),
      Accept: "audio/pcm, application/json",
    },
    body: JSON.stringify({ ...payload, stream: true }),
    signal,
  });
  if (!res.ok) {
    throw await errorFromResponse(res);
  }

  const contentType = (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (contentType !== "audio/pcm") {
    throw new ApiError("Received an unexpected audio stream format.", {
      status: res.status,
      code: "unexpected_format",
    });
  }
  const sampleRate = Number.parseInt(res.headers.get("x-audio-sample-rate") ?? "", 10);
  const channels = Number.parseInt(res.headers.get("x-audio-channels") ?? "", 10);
  if (
    !Number.isFinite(sampleRate) ||
    sampleRate <= 0 ||
    !Number.isFinite(channels) ||
    channels <= 0
  ) {
    throw new ApiError("Received an invalid audio stream format.", {
      status: res.status,
      code: "unexpected_format",
    });
  }
  if (!res.body) {
    throw new ApiError("Unable to read streaming response.", {
      status: 500,
      code: "stream_unreadable",
    });
  }

  const format: SpeechStreamFormat = { sampleRate, channels };
  const reader = res.body.getReader();
  let released = false;
  let completed = false;
  const releaseReader = () => {
    if (released) return;
    released = true;
    try {
      reader.releaseLock();
    } catch {
      // Ignore release errors during cleanup
    }
  };
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        completed = true;
        break;
      }
      if (signal?.aborted) break;
      if (value && value.byteLength > 0) {
        handlers.onAudio(value, format);
      }
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (!completed) {
      await reader.cancel().catch(() => {});
    }
    releaseReader();
  }
}

export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 120_000;

function streamTimeoutError(): ApiError {
  return new ApiError("Stream timed out while waiting for server response.", {
    status: 504,
    code: "stream_timeout",
  });
}

/** Every server stream ends with one of these; without one, the response was cut off. */
const TERMINAL_STREAM_EVENT_TYPES: ReadonlySet<string> = new Set(["done", "error"]);

async function streamPost<TEvent extends { type: string }>(
  path: string,
  body: unknown,
  onEvent: (event: TEvent) => void,
  signal?: AbortSignal,
  idleTimeoutMs = DEFAULT_STREAM_IDLE_TIMEOUT_MS,
): Promise<void> {
  if (signal?.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }

  const streamController = new AbortController();
  let timedOut = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const resetIdleTimer = () => {
    clearIdleTimer();
    if (!Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0) return;
    idleTimer = setTimeout(() => {
      timedOut = true;
      streamController.abort();
      if (activeReader) {
        activeReader.cancel().catch(() => {});
      }
    }, idleTimeoutMs);
  };

  const onCallerAbort = () => {
    streamController.abort();
  };
  signal?.addEventListener("abort", onCallerAbort, { once: true });

  resetIdleTimer();
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      headers: {
        ...jsonPostHeaders(),
        Accept: "text/event-stream, application/json",
      },
      body: JSON.stringify(body),
      signal: streamController.signal,
    });

    resetIdleTimer();

    if (!res.ok) {
      throw await errorFromResponse(res);
    }

    if (!res.body) {
      throw new ApiError("Unable to read streaming response.", {
        status: 500,
        code: "stream_unreadable",
      });
    }

    const reader = res.body.getReader();
    activeReader = reader;
    const decoder = new TextDecoder("utf-8");
    const parser = new SseBufferParser<TEvent>();
    let terminated = false;
    const deliver = (evt: TEvent) => {
      if (TERMINAL_STREAM_EVENT_TYPES.has(evt.type)) terminated = true;
      onEvent(evt);
    };

    try {
      while (true) {
        resetIdleTimer();
        const { value, done } = await reader.read();
        if (timedOut) {
          throw streamTimeoutError();
        }
        if (done || signal?.aborted) break;
        const chunk = decoder.decode(value, { stream: true });
        for (const evt of parser.feed(chunk)) {
          if (signal?.aborted) return;
          deliver(evt);
        }
      }
      if (signal?.aborted) return;
      const tail = decoder.decode();
      if (tail) {
        for (const evt of parser.feed(tail)) {
          if (signal?.aborted) return;
          deliver(evt);
        }
      }
      for (const evt of parser.flush()) {
        if (signal?.aborted) return;
        deliver(evt);
      }
      if (!terminated) {
        // Server stopped, a proxy timed out, or the connection dropped mid-answer:
        // never let callers treat the partial text as a finished result.
        throw new ApiError("The response ended before it was complete. Please try again.", {
          status: 502,
          code: "stream_incomplete",
        });
      }
    } finally {
      activeReader = null;
      reader.releaseLock();
    }
  } catch (err) {
    if (timedOut) {
      throw streamTimeoutError();
    }
    throw err;
  } finally {
    clearIdleTimer();
    signal?.removeEventListener("abort", onCallerAbort);
  }
}

export const api = {
  async getMeta(): Promise<AppMeta> {
    const meta = await requestJson<AppMeta>("/meta");
    sendBrowserId = meta.count_browsers === true;
    return meta;
  },

  // Backend-managed providers (read-only selection for frontend users)
  listProviders(): Promise<LLMProvider[]> {
    return requestJson<LLMProvider[]>("/providers");
  },

  /** The speech services set up on the backend, independent of the providers. */
  getSpeechServices(): Promise<SpeechServices> {
    return requestJson<SpeechServices>("/speech");
  },

  /** Lists a provider's models; `refresh` bypasses the server's 5-minute discovery cache. */
  getProviderModels(
    providerId: string,
    signal?: AbortSignal,
    options?: { refresh?: boolean },
  ): Promise<ModelListResponse> {
    return requestJson<ModelListResponse>(
      `/providers/${encodeURIComponent(providerId)}/models${options?.refresh ? "?refresh=1" : ""}`,
      signal ? { signal } : undefined,
    );
  },

  // Stateless streaming endpoints
  streamTranslate(
    payload: TranslateStreamRequest,
    onEvent: (event: TranslateStreamEvent) => void,
    signal?: AbortSignal,
    idleTimeoutMs?: number,
  ): Promise<void> {
    return streamPost<TranslateStreamEvent>(
      "/translate/stream",
      payload,
      onEvent,
      signal,
      idleTimeoutMs,
    );
  },

  streamImageTranscribe(
    payload: ImageTranscribeStreamRequest,
    onEvent: (event: ImageTranscribeStreamEvent) => void,
    signal?: AbortSignal,
    idleTimeoutMs?: number,
  ): Promise<void> {
    return streamPost<ImageTranscribeStreamEvent>(
      "/translate/image/stream",
      payload,
      onEvent,
      signal,
      idleTimeoutMs,
    );
  },

  transcribeAudio(
    payload: AudioTranscribeRequest,
    signal?: AbortSignal,
  ): Promise<AudioTranscribeResult> {
    return requestJson<AudioTranscribeResult>(
      "/audio/transcribe",
      signal
        ? { method: "POST", body: JSON.stringify(payload), signal }
        : { method: "POST", body: JSON.stringify(payload) },
    );
  },

  synthesizeSpeech(payload: SpeechSynthesisRequest, signal?: AbortSignal): Promise<Blob> {
    return requestBlob("/audio/speech", payload, signal);
  },

  streamSpeech(
    payload: SpeechSynthesisRequest,
    handlers: SpeechStreamHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    return requestSpeechStream(payload, handlers, signal);
  },

  streamQA(
    payload: QAStreamRequest,
    onEvent: (event: QAStreamEvent) => void,
    signal?: AbortSignal,
    idleTimeoutMs?: number,
  ): Promise<void> {
    return streamPost<QAStreamEvent>("/qa/stream", payload, onEvent, signal, idleTimeoutMs);
  },

  streamFormat(
    payload: FormatStreamRequest,
    onEvent: (event: FormatStreamEvent) => void,
    signal?: AbortSignal,
    idleTimeoutMs?: number,
  ): Promise<void> {
    return streamPost<FormatStreamEvent>("/format/stream", payload, onEvent, signal, idleTimeoutMs);
  },

  streamExtractPreferences(
    payload: ExtractPreferencesStreamRequest,
    onEvent: (event: ExtractPreferencesStreamEvent) => void,
    signal?: AbortSignal,
    idleTimeoutMs?: number,
  ): Promise<void> {
    return streamPost<ExtractPreferencesStreamEvent>(
      "/preferences/extract/stream",
      payload,
      (event) =>
        onEvent(
          event.type === "done" ? { ...event, result: guardExtractResult(event.result) } : event,
        ),
      signal,
      idleTimeoutMs,
    );
  },

  streamConsolidatePreferences(
    payload: ConsolidatePreferencesStreamRequest,
    onEvent: (event: ConsolidatePreferencesStreamEvent) => void,
    signal?: AbortSignal,
    idleTimeoutMs?: number,
  ): Promise<void> {
    return streamPost<ConsolidatePreferencesStreamEvent>(
      "/preferences/consolidate/stream",
      payload,
      (event) =>
        onEvent(
          event.type === "done"
            ? { ...event, result: guardConsolidateResult(event.result) }
            : event,
        ),
      signal,
      idleTimeoutMs,
    );
  },
};
