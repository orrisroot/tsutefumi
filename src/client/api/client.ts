import type {
  AppMeta,
  ConsolidatePreferencesStreamEvent,
  ConsolidatePreferencesStreamRequest,
  ExtractPreferencesStreamEvent,
  ExtractPreferencesStreamRequest,
  FormatStreamEvent,
  FormatStreamRequest,
  LLMProvider,
  ModelInfo,
  QAStreamEvent,
  QAStreamRequest,
  StreamErrorEvent,
  TranslateStreamEvent,
  TranslateStreamRequest,
} from "../types";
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

export class ApiError extends Error {
  status: number;
  retryAfterSeconds?: number;
  constructor(message: string, status: number, retryAfterSeconds?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * Turn a stream's error event into an exception. An event carrying a status (such as 429 for a
 * provider rate limit hit after the stream started) becomes an ApiError, so callers can retry it
 * exactly like the HTTP error response of a stream that never started.
 */
export function streamErrorToException(event: StreamErrorEvent): Error {
  return typeof event.status === "number"
    ? new ApiError(event.message, event.status, event.retry_after_seconds)
    : new Error(event.message);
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

async function parseErrorMessage(res: Response): Promise<string> {
  try {
    const data = await res.json();
    if (typeof data === "string") return data;
    if (data?.detail) return String(data.detail);
    if (data?.message) return String(data.message);
    if (typeof data === "object" && data !== null) {
      const parts: string[] = [];
      for (const [key, val] of Object.entries(data)) {
        if (Array.isArray(val)) {
          parts.push(`${key}: ${val.join(", ")}`);
        } else if (typeof val === "string") {
          parts.push(val);
        }
      }
      if (parts.length > 0) return parts.join(" / ");
    }
  } catch {
    // ignore JSON parse failure
  }
  return `Request failed (HTTP ${res.status})`;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {};
  // Avoid setting Content-Type on bodyless GET requests to prevent unnecessary CORS preflights.
  if (init?.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      ...headers,
      ...(init?.headers || {}),
    },
  });

  if (!res.ok) {
    throw new ApiError(await parseErrorMessage(res), res.status, parseRetryAfterSeconds(res));
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 120_000;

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
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
      },
      body: JSON.stringify(body),
      signal: streamController.signal,
    });

    resetIdleTimer();

    if (!res.ok) {
      throw new ApiError(await parseErrorMessage(res), res.status, parseRetryAfterSeconds(res));
    }

    if (!res.body) {
      throw new ApiError("Unable to read streaming response.", 500);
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
          throw new ApiError("Stream timed out while waiting for server response.", 504);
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
        throw new ApiError("The response ended before it was complete. Please try again.", 502);
      }
    } finally {
      activeReader = null;
      reader.releaseLock();
    }
  } catch (err) {
    if (timedOut) {
      throw new ApiError("Stream timed out while waiting for server response.", 504);
    }
    throw err;
  } finally {
    clearIdleTimer();
    signal?.removeEventListener("abort", onCallerAbort);
  }
}

export const api = {
  getMeta(): Promise<AppMeta> {
    return requestJson<AppMeta>("/meta");
  },

  // Backend-managed providers (read-only selection for frontend users)
  listProviders(): Promise<LLMProvider[]> {
    return requestJson<LLMProvider[]>("/providers");
  },

  /** Lists a provider's models; `refresh` bypasses the server's 5-minute discovery cache. */
  getProviderModels(
    providerId: string,
    signal?: AbortSignal,
    options?: { refresh?: boolean },
  ): Promise<{ models: ModelInfo[]; warning?: string }> {
    return requestJson<{ models: ModelInfo[]; warning?: string }>(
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
      onEvent,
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
      onEvent,
      signal,
      idleTimeoutMs,
    );
  },
};
