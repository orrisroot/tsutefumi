import type {
  AppMeta,
  FormatStreamEvent,
  FormatStreamRequest,
  LLMProvider,
  ModelInfo,
  QAStreamEvent,
  QAStreamRequest,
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

async function streamPost<TEvent>(
  path: string,
  body: unknown,
  onEvent: (event: TEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream, application/json",
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    throw new ApiError(await parseErrorMessage(res), res.status, parseRetryAfterSeconds(res));
  }

  if (!res.body) {
    throw new ApiError("Unable to read streaming response.", 500);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  const parser = new SseBufferParser<TEvent>();

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done || signal?.aborted) break;
      const chunk = decoder.decode(value, { stream: true });
      for (const evt of parser.feed(chunk)) {
        if (signal?.aborted) return;
        onEvent(evt);
      }
    }
    if (signal?.aborted) return;
    const tail = decoder.decode();
    if (tail) {
      for (const evt of parser.feed(tail)) {
        if (signal?.aborted) return;
        onEvent(evt);
      }
    }
    for (const evt of parser.flush()) {
      if (signal?.aborted) return;
      onEvent(evt);
    }
  } finally {
    reader.releaseLock();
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

  getProviderModels(
    providerId: string,
    signal?: AbortSignal,
  ): Promise<{ models: ModelInfo[]; warning?: string }> {
    return requestJson<{ models: ModelInfo[]; warning?: string }>(
      `/providers/${encodeURIComponent(providerId)}/models`,
      signal ? { signal } : undefined,
    );
  },

  // Stateless streaming endpoints
  streamTranslate(
    payload: TranslateStreamRequest,
    onEvent: (event: TranslateStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return streamPost<TranslateStreamEvent>("/translate/stream", payload, onEvent, signal);
  },

  streamQA(
    payload: QAStreamRequest,
    onEvent: (event: QAStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return streamPost<QAStreamEvent>("/qa/stream", payload, onEvent, signal);
  },

  streamFormat(
    payload: FormatStreamRequest,
    onEvent: (event: FormatStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return streamPost<FormatStreamEvent>("/format/stream", payload, onEvent, signal);
  },
};
