/** OpenAI-compatible LLM client with SSE streaming and thinking-model tag separation. */

import { MAX_DISCOVERED_MODELS, MAX_STREAM_TOTAL_SECONDS } from "../../shared/constants.ts";
import type { ModelInfo } from "../../shared/types.ts";
import type { ChatMessage } from "./prompts.ts";

const OPEN_TAGS = ["<think>", "<thought>"] as const;
const CLOSE_TAG_FOR: Record<string, string> = {
  "<think>": "</think>",
  "<thought>": "</thought>",
};
const ALL_CLOSE_TAGS = Object.values(CLOSE_TAG_FOR);
const ALL_TAGS = [...OPEN_TAGS, ...ALL_CLOSE_TAGS];
const MAX_TAG_LENGTH = Math.max(...ALL_TAGS.map((tag) => tag.length));

function toAsciiLower(value: string): string {
  // ASCII-only lowercasing preserves 1:1 UTF-16 index alignment (e.g. avoids U+0130 expansion).
  return value.replace(/[A-Z]+/g, (segment) => segment.toLowerCase());
}

export type LLMErrorKind =
  | "timeout"
  | "redirect"
  | "connect"
  | "upstream_http"
  | "parse"
  | "stream"
  | "unknown";

/**
 * Parse an HTTP `Retry-After` header value (delta seconds or HTTP date) into
 * whole seconds. Returns null when the value is missing or malformed.
 */
export function parseRetryAfterSeconds(value: string | null, nowMs = Date.now()): number | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
  }

  const dateMs = Date.parse(trimmed);
  if (!Number.isFinite(dateMs)) {
    return null;
  }
  return Math.max(0, Math.ceil((dateMs - nowMs) / 1000));
}

export class LLMClientError extends Error {
  readonly statusCode: number | null;
  readonly errorKind: LLMErrorKind;
  readonly retryAfterSeconds: number | null;

  constructor(
    message: string,
    statusCode: number | null = null,
    errorKind: LLMErrorKind = "unknown",
    retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = "LLMClientError";
    this.statusCode = statusCode;
    this.errorKind = errorKind;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export type StreamEvent =
  | { kind: "reasoning"; text: string }
  | { kind: "content"; text: string }
  | { kind: "promote_to_reasoning"; text: string }
  | { kind: "finish"; finishReason: string }
  | { kind: "usage"; usage: TokenUsage };

function parseNonNegativeTokenCount(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.floor(value);
}

export function extractTokenUsage(raw: unknown): TokenUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const prompt =
    parseNonNegativeTokenCount(record.prompt_tokens) ??
    parseNonNegativeTokenCount(record.input_tokens);
  const completion =
    parseNonNegativeTokenCount(record.completion_tokens) ??
    parseNonNegativeTokenCount(record.output_tokens);
  const total = parseNonNegativeTokenCount(record.total_tokens);

  if (prompt === null && completion === null && total === null) {
    return null;
  }

  const promptTokens = prompt ?? 0;
  const completionTokens = completion ?? 0;
  const totalTokens = total ?? promptTokens + completionTokens;
  return { promptTokens, completionTokens, totalTokens };
}

function extractText(raw: unknown): string {
  if (typeof raw === "string") {
    return raw;
  }
  if (Array.isArray(raw)) {
    let combined = "";
    for (const part of raw) {
      if (typeof part === "string") {
        combined += part;
      } else if (part && typeof part === "object") {
        const record = part as Record<string, unknown>;
        if (typeof record.text === "string") {
          combined += record.text;
        } else if (typeof record.content === "string") {
          combined += record.content;
        }
      }
    }
    return combined;
  }
  return "";
}

function extractReasoningText(container: Record<string, unknown>): string {
  return extractText(container.reasoning_content) || extractText(container.reasoning);
}

function longestTagPrefixSuffix(bufferLower: string, tags: readonly string[]): number {
  let maxLen = 0;
  for (const tag of tags) {
    const upper = Math.min(bufferLower.length, tag.length - 1);
    for (let length = upper; length > maxLen; length--) {
      if (bufferLower.endsWith(tag.slice(0, length))) {
        maxLen = length;
        break;
      }
    }
  }
  return maxLen;
}

/**
 * Stateful streaming parser separating <think>...</think> and <thought>...</thought> from content.
 *
 * Handles:
 * - Tags split across arbitrary chunk boundaries
 * - Case-insensitive tags
 * - Missing opening <think> tag when prompt template pre-filled it (detects stray </think>)
 * - Trimming leading newlines immediately after closing a think block before any real content
 */
export class ThinkTagStreamParser {
  private buffer = "";
  private inThink = false;
  private expectedCloseTag = "</think>";
  private hasEmittedContent = false;
  private hasClosedThink = false;
  private hasExternalReasoning = false;

  /** Indicate that upstream already provides reasoning in a separate field. */
  markExternalReasoning(): void {
    this.hasExternalReasoning = true;
  }

  private emitContent(text: string): StreamEvent | null {
    if (!text) return null;
    let out = text;
    if (!this.hasEmittedContent) {
      out = out.replace(/^[\r\n]+/, "");
      if (!out) return null;
      this.hasEmittedContent = true;
    }
    return { kind: "content", text: out };
  }

  feed(chunk: string): StreamEvent[] {
    if (!chunk) return [];

    const events: StreamEvent[] = [];
    const buf = this.buffer + chunk;
    const lower = toAsciiLower(buf);
    let cursor = 0;

    while (cursor < buf.length) {
      if (!this.inThink) {
        let earliestIdx = -1;
        let matchedTag = "";
        let isOrphanClose = false;

        for (const tag of OPEN_TAGS) {
          const idx = lower.indexOf(tag, cursor);
          if (idx !== -1 && (earliestIdx === -1 || idx < earliestIdx)) {
            earliestIdx = idx;
            matchedTag = tag;
            isOrphanClose = false;
          }
        }

        for (const closeTag of ALL_CLOSE_TAGS) {
          const idx = lower.indexOf(closeTag, cursor);
          if (idx !== -1 && (earliestIdx === -1 || idx < earliestIdx)) {
            earliestIdx = idx;
            matchedTag = closeTag;
            isOrphanClose = true;
          }
        }

        if (earliestIdx !== -1) {
          const before = buf.slice(cursor, earliestIdx);
          cursor = earliestIdx + matchedTag.length;

          if (isOrphanClose) {
            if (!this.hasClosedThink && !this.hasExternalReasoning) {
              events.push({ kind: "promote_to_reasoning", text: before });
              this.hasEmittedContent = false;
              this.hasClosedThink = true;
            } else {
              const evt = this.emitContent(before);
              if (evt) events.push(evt);
            }
          } else {
            const evt = this.emitContent(before);
            if (evt) events.push(evt);
            this.inThink = true;
            this.expectedCloseTag = CLOSE_TAG_FOR[matchedTag];
          }
          continue;
        }

        const tailLen = Math.min(buf.length - cursor, MAX_TAG_LENGTH - 1);
        const keep = longestTagPrefixSuffix(lower.slice(buf.length - tailLen), ALL_TAGS);
        const emitEnd = buf.length - keep;
        if (emitEnd > cursor) {
          const toEmit = buf.slice(cursor, emitEnd);
          const evt = this.emitContent(toEmit);
          if (evt) events.push(evt);
        }
        cursor = emitEnd;
        break;
      }

      const closeTag = this.expectedCloseTag;
      const idx = lower.indexOf(closeTag, cursor);
      if (idx !== -1) {
        const before = buf.slice(cursor, idx);
        if (before) {
          events.push({ kind: "reasoning", text: before });
        }
        cursor = idx + closeTag.length;
        this.inThink = false;
        this.hasClosedThink = true;
        continue;
      }

      const tailLen = Math.min(buf.length - cursor, closeTag.length - 1);
      const keep = longestTagPrefixSuffix(lower.slice(buf.length - tailLen), [closeTag]);
      const emitEnd = buf.length - keep;
      if (emitEnd > cursor) {
        events.push({ kind: "reasoning", text: buf.slice(cursor, emitEnd) });
      }
      cursor = emitEnd;
      break;
    }

    this.buffer = buf.slice(cursor);
    return events;
  }

  flush(): StreamEvent[] {
    if (!this.buffer) return [];
    const remaining = this.buffer;
    this.buffer = "";
    if (this.inThink) {
      return [{ kind: "reasoning", text: remaining }];
    }
    const evt = this.emitContent(remaining);
    return evt ? [evt] : [];
  }
}

const FORBIDDEN_HEADER_NAMES = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "accept-encoding",
]);

function buildHeaders(
  apiKey = "",
  extraHeaders?: Readonly<Record<string, string>>,
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  const keyByLower = new Map<string, string>([
    ["content-type", "Content-Type"],
    ["accept", "Accept"],
  ]);

  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
    keyByLower.set("authorization", "Authorization");
  }
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      const trimmedKey = k.trim();
      if (!trimmedKey || typeof v !== "string") continue;
      const lower = trimmedKey.toLowerCase();
      if (FORBIDDEN_HEADER_NAMES.has(lower)) continue;
      const existingKey = keyByLower.get(lower);
      if (existingKey && existingKey !== trimmedKey) {
        delete headers[existingKey];
      }
      headers[trimmedKey] = v;
      keyByLower.set(lower, trimmedKey);
    }
  }
  return headers;
}

const MAX_ERROR_MESSAGE_CHARS = 300;
const MAX_ERROR_BODY_BYTES = 16 * 1024;
const MAX_UPSTREAM_JSON_BYTES = 5 * 1024 * 1024;
const MAX_SSE_LINE_BUFFER_CHARS = 1024 * 1024;

interface ErrorRedactionContext {
  baseUrl?: string;
  apiKey?: string;
  extraHeaders?: Readonly<Record<string, string>>;
}

function collectExactSecretValues(ctx?: ErrorRedactionContext): {
  urls: string[];
  hosts: string[];
  secrets: string[];
} {
  const urls: string[] = [];
  const hosts: string[] = [];
  const secrets: string[] = [];
  if (!ctx) return { urls, hosts, secrets };

  const baseUrl = ctx.baseUrl?.trim();
  if (baseUrl) {
    urls.push(baseUrl);
    try {
      const parsed = new URL(baseUrl);
      if (parsed.host) hosts.push(parsed.host);
      if (parsed.hostname && parsed.hostname !== parsed.host) {
        hosts.push(parsed.hostname);
      }
    } catch {
      // ignore invalid URL
    }
  }

  const apiKey = ctx.apiKey?.trim();
  if (apiKey && apiKey.length >= 4) {
    secrets.push(apiKey);
  }

  if (ctx.extraHeaders) {
    for (const val of Object.values(ctx.extraHeaders)) {
      const trimmed = typeof val === "string" ? val.trim() : "";
      if (trimmed.length >= 6) {
        secrets.push(trimmed);
      }
    }
  }

  // Sort longest first so substring tokens do not partially mask longer values
  urls.sort((a, b) => b.length - a.length);
  hosts.sort((a, b) => b.length - a.length);
  secrets.sort((a, b) => b.length - a.length);
  return { urls, hosts, secrets };
}

/** Host name suffixes used only inside private networks; never public provider hosts. */
const INTERNAL_HOST_SUFFIXES = [
  ".local",
  ".localdomain",
  ".internal",
  ".intranet",
  ".corp",
  ".lan",
  ".home.arpa",
  ".svc",
];
// Maximal runs of host-name characters with an optional port, in linear time: a dot is taken only
// when a label follows, so a sentence's full stop stays outside the name.
const HOSTNAME_TOKEN_RE = /[a-z0-9](?:[a-z0-9-]|\.(?=[a-z0-9]))*(?::\d{1,5})?/gi;

function redactInternalHostNames(text: string): string {
  return text.replace(HOSTNAME_TOKEN_RE, (token) => {
    const host = token.replace(/:\d{1,5}$/, "").toLowerCase();
    if (host === "localhost" || INTERNAL_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
      return "[REDACTED_HOST]";
    }
    return token;
  });
}

function sanitizeErrorText(text: string, ctx?: ErrorRedactionContext): string {
  let redacted = text;
  const exact = collectExactSecretValues(ctx);
  for (const secret of exact.secrets) {
    redacted = redacted.split(secret).join("[REDACTED]");
  }
  for (const url of exact.urls) {
    redacted = redacted.split(url).join("[REDACTED_URL]");
  }
  for (const host of exact.hosts) {
    redacted = redacted.split(host).join("[REDACTED_HOST]");
  }

  redacted = redacted
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/Basic\s+[A-Za-z0-9+/=]{8,}/gi, "Basic [REDACTED]")
    .replace(/\b(?:sk|gsk|hf|xai|nvapi|or|r8|ghp|github_pat)[-_][A-Za-z0-9_-]{8,}\b/g, "[REDACTED]")
    .replace(/\bAIza[A-Za-z0-9_-]{20,}\b/g, "[REDACTED]")
    .replace(
      /\b(api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|token)\s*([:=])\s*["']?[^\s"',;]+["']?/gi,
      "$1$2[REDACTED]",
    )
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[REDACTED_URL]")
    .replace(/\[[0-9a-f:]+\](?::\d{1,5})?/gi, "[REDACTED_HOST]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, "[REDACTED_HOST]")
    .replace(/\b(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}\b/gi, (match) =>
      match.includes("::") || match.split(":").length >= 3 ? "[REDACTED_HOST]" : match,
    );
  // Bare internal host names (no scheme), e.g. "gpu-01.corp.local" in a proxy's error page
  redacted = redactInternalHostNames(redacted);
  const cleaned = redacted.replace(/\p{Cc}+/gu, " ").trim();
  if (cleaned.length <= MAX_ERROR_MESSAGE_CHARS) {
    return cleaned;
  }
  return `${cleaned.slice(0, MAX_ERROR_MESSAGE_CHARS - 3)}...`;
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const contentLength = response.headers.get("content-length");
  if (contentLength) {
    const declared = Number.parseInt(contentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error("Response exceeded maximum allowed size");
    }
  }

  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf-8") > maxBytes) {
      throw new Error("Response exceeded maximum allowed size");
    }
    return text;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let totalBytes = 0;
  let result = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Response exceeded maximum allowed size");
      }
      result += decoder.decode(value, { stream: true });
    }
    result += decoder.decode();
    return result;
  } finally {
    reader.releaseLock();
  }
}

async function extractErrorMessage(
  response: Response,
  redactionCtx?: ErrorRedactionContext,
): Promise<string> {
  // Never reflect raw upstream auth or internal server error bodies to browsers.
  if (response.status === 401 || response.status === 403) {
    return "Authentication failed with the upstream LLM provider.";
  }
  if (response.status >= 500) {
    return "Upstream server error occurred.";
  }

  try {
    const text = await readBoundedText(response, MAX_ERROR_BODY_BYTES);
    const data: unknown = JSON.parse(text);
    if (data && typeof data === "object") {
      const record = data as Record<string, unknown>;
      const err = record.error;
      if (err && typeof err === "object" && (err as Record<string, unknown>).message) {
        return sanitizeErrorText(String((err as Record<string, unknown>).message), redactionCtx);
      }
      if (typeof err === "string" && err) {
        return sanitizeErrorText(err, redactionCtx);
      }
      if (record.detail) {
        return sanitizeErrorText(String(record.detail), redactionCtx);
      }
      if (record.message) {
        return sanitizeErrorText(String(record.message), redactionCtx);
      }
    }
  } catch {
    // ignore oversized or non-JSON error bodies
  }
  return `HTTP ${response.status} error occurred.`;
}

function isRedirectError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  if (msg.includes("redirect")) return true;
  const cause = (err as { cause?: { message?: string } }).cause;
  return Boolean(cause?.message?.toLowerCase().includes("redirect"));
}

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === "TimeoutError") return true;
  const cause = (err as { cause?: { code?: string } }).cause;
  return cause?.code === "UND_ERR_HEADERS_TIMEOUT" || cause?.code === "UND_ERR_BODY_TIMEOUT";
}

function isConnectError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const cause = (err as { cause?: { code?: string } }).cause;
  if (
    cause?.code &&
    ["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"].includes(
      cause.code,
    )
  ) {
    return true;
  }
  return err instanceof TypeError;
}

export interface FetchModelsParams {
  baseUrl: string;
  apiKey?: string;
  extraHeaders?: Readonly<Record<string, string>>;
  timeoutSeconds?: number;
  providerLabel?: string;
  signal?: AbortSignal;
}

export async function fetchModels(
  {
    baseUrl,
    apiKey = "",
    extraHeaders,
    timeoutSeconds = 30,
    providerLabel = "LLM provider",
    signal,
  }: FetchModelsParams,
  fetchFn: typeof fetch = fetch,
): Promise<ModelInfo[]> {
  const url = `${baseUrl.replace(/\/+$/, "")}/models`;
  const headers = buildHeaders(apiKey, extraHeaders);
  const timeoutSignal = AbortSignal.timeout(timeoutSeconds * 1000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "GET",
      headers,
      redirect: "error",
      signal: combinedSignal,
    });
  } catch (err) {
    if (signal?.aborted) {
      throw err;
    }
    if (isTimeoutError(err) || timeoutSignal.aborted) {
      throw new LLMClientError(
        `Timed out while fetching models from "${providerLabel}" (${timeoutSeconds}s).`,
        null,
        "timeout",
      );
    }
    if (isRedirectError(err)) {
      throw new LLMClientError(
        `Received an unexpected redirect from "${providerLabel}".`,
        null,
        "redirect",
      );
    }
    if (isConnectError(err)) {
      throw new LLMClientError(
        `Failed to connect to "${providerLabel}". Please check that the LLM server is running.`,
        null,
        "connect",
      );
    }
    throw new LLMClientError(
      `An error occurred while communicating with "${providerLabel}".`,
      null,
      "unknown",
    );
  }

  const redactionCtx: ErrorRedactionContext = { baseUrl, apiKey, extraHeaders };
  if (response.status >= 400) {
    const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
    const detail = await extractErrorMessage(response, redactionCtx);
    throw new LLMClientError(
      `Failed to fetch models from "${providerLabel}" (${response.status}): ${detail}`,
      response.status,
      "upstream_http",
      retryAfterSeconds,
    );
  }

  let payload: unknown;
  try {
    const rawText = await readBoundedText(response, MAX_UPSTREAM_JSON_BYTES);
    payload = JSON.parse(rawText);
  } catch {
    throw new LLMClientError(
      `Unable to parse model list response from "${providerLabel}".`,
      null,
      "parse",
    );
  }

  let rawItems: unknown[] = [];
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    if (Array.isArray(record.data)) {
      rawItems = record.data;
    } else if (Array.isArray(record.models)) {
      rawItems = record.models;
    }
  } else if (Array.isArray(payload)) {
    rawItems = payload;
  }

  const models: ModelInfo[] = [];
  const seen = new Set<string>();
  for (const item of rawItems) {
    if (models.length >= MAX_DISCOVERED_MODELS) {
      break;
    }
    let modelId = "";
    let ownedBy = "";
    if (typeof item === "string") {
      modelId = item.trim();
    } else if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      modelId = String(record.id ?? record.name ?? record.model ?? "").trim();
      ownedBy = String(record.owned_by ?? "");
    } else {
      continue;
    }
    if (modelId && !seen.has(modelId)) {
      seen.add(modelId);
      models.push({ id: modelId, owned_by: ownedBy });
    }
  }

  models.sort((a, b) => a.id.toLowerCase().localeCompare(b.id.toLowerCase()));
  return models;
}

export interface StreamChatCompletionParams {
  baseUrl: string;
  model: string;
  messages: ChatMessage[];
  apiKey?: string;
  temperature?: number;
  maxTokens?: number | null;
  /** Top-level `reasoning_effort` request field for the selected model. */
  reasoningEffort?: string | number | null;
  /** Provider-specific request body fields merged into the chat request. */
  extraBody?: Readonly<Record<string, unknown>>;
  timeoutSeconds?: number;
  maxTotalDurationSeconds?: number;
  extraHeaders?: Readonly<Record<string, string>>;
  providerLabel?: string;
  signal?: AbortSignal;
}

export async function* streamChatCompletion(
  {
    baseUrl,
    model,
    messages,
    apiKey = "",
    temperature = 0.3,
    maxTokens = null,
    reasoningEffort,
    extraBody,
    timeoutSeconds = 120,
    maxTotalDurationSeconds,
    extraHeaders,
    providerLabel = "LLM provider",
    signal,
  }: StreamChatCompletionParams,
  fetchFn: typeof fetch = fetch,
): AsyncGenerator<StreamEvent> {
  const url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers = buildHeaders(apiKey, extraHeaders);
  headers.Accept = "text/event-stream, application/json";

  // Provider-specific fields first; the standard request fields below always win.
  const body: Record<string, unknown> = {
    ...(extraBody ?? {}),
    model,
    messages,
    temperature,
    stream: true,
  };
  if (reasoningEffort !== undefined && reasoningEffort !== null) {
    body.reasoning_effort = reasoningEffort;
  }
  if (maxTokens !== null && maxTokens > 0) {
    body.max_tokens = maxTokens;
  }

  const parser = new ThinkTagStreamParser();
  const upstreamAbort = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    upstreamAbort.abort(signal?.reason);
  };
  if (signal) {
    if (signal.aborted) {
      upstreamAbort.abort(signal.reason);
    } else {
      signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let totalTimer: ReturnType<typeof setTimeout> | null = null;
  let totalTimedOut = false;
  const effectiveTotalSeconds =
    maxTotalDurationSeconds !== undefined && maxTotalDurationSeconds > 0
      ? maxTotalDurationSeconds
      : Math.min(Math.max(timeoutSeconds * 3, 180), MAX_STREAM_TOTAL_SECONDS);

  const resetIdleTimer = (ms: number) => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOut = true;
      upstreamAbort.abort(new Error("Upstream read timeout"));
    }, ms);
  };
  const clearTimers = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (totalTimer !== null) {
      clearTimeout(totalTimer);
      totalTimer = null;
    }
  };

  const redactionCtx: ErrorRedactionContext = { baseUrl, apiKey, extraHeaders };

  try {
    totalTimer = setTimeout(() => {
      timedOut = true;
      totalTimedOut = true;
      upstreamAbort.abort(new Error("Upstream total stream duration exceeded"));
    }, effectiveTotalSeconds * 1000);
    resetIdleTimer(Math.max(15, timeoutSeconds) * 1000);
    const response = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      signal: upstreamAbort.signal,
    });

    if (response.status >= 400) {
      const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
      const detail = await extractErrorMessage(response, redactionCtx);
      throw new LLMClientError(
        `Error from "${providerLabel}" (${response.status}): ${detail}`,
        response.status,
        "upstream_http",
        retryAfterSeconds,
      );
    }

    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();

    // Non-streaming JSON fallback
    if (contentType.includes("application/json") && !contentType.includes("text/event-stream")) {
      const rawText = await readBoundedText(response, MAX_UPSTREAM_JSON_BYTES);
      let payload: {
        choices?: Array<{
          finish_reason?: unknown;
          message?: Record<string, unknown>;
        }>;
        usage?: unknown;
      };
      try {
        payload = JSON.parse(rawText) as typeof payload;
      } catch {
        throw new LLMClientError(
          `Received an invalid JSON response from "${providerLabel}".`,
          response.status,
          "parse",
        );
      }
      const choices = payload.choices ?? [];
      if (choices.length > 0) {
        const choice = choices[0];
        const msg = choice?.message ?? {};
        const reasoning = extractReasoningText(msg);
        if (reasoning) {
          parser.markExternalReasoning();
          yield { kind: "reasoning", text: reasoning };
        }
        const content = extractText(msg.content);
        for (const evt of parser.feed(content)) {
          yield evt;
        }
        for (const evt of parser.flush()) {
          yield evt;
        }
        if (typeof choice?.finish_reason === "string" && choice.finish_reason) {
          yield { kind: "finish", finishReason: choice.finish_reason };
        }
      }
      const usage = extractTokenUsage(payload.usage);
      if (usage) {
        yield { kind: "usage", usage };
      }
      return;
    }

    if (!response.body) {
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let lineBuffer = "";
    let lastFinishReason: string | null = null;

    const processLine = function* (rawLine: string): Generator<StreamEvent | "DONE"> {
      const line = rawLine.trim();
      if (!line || line.startsWith(":")) {
        return;
      }
      const dataStr = line.startsWith("data:") ? line.slice(5).trim() : line;
      if (!dataStr) {
        return;
      }
      if (dataStr === "[DONE]") {
        yield "DONE";
        return;
      }

      let chunkJson: unknown;
      try {
        chunkJson = JSON.parse(dataStr);
      } catch {
        return;
      }

      if (!chunkJson || typeof chunkJson !== "object") {
        return;
      }
      const record = chunkJson as Record<string, unknown>;
      if (record.error) {
        const err = record.error;
        const msg =
          typeof err === "object" && err !== null && "message" in err
            ? sanitizeErrorText(String((err as Record<string, unknown>).message), redactionCtx)
            : sanitizeErrorText(String(err), redactionCtx);
        throw new LLMClientError(`Streaming error occurred: ${msg}`, null, "stream");
      }

      const chunkUsage = extractTokenUsage(record.usage);
      if (chunkUsage) {
        yield { kind: "usage", usage: chunkUsage };
      }

      const choices = Array.isArray(record.choices) ? record.choices : null;
      if (!choices || choices.length === 0) {
        return;
      }

      const choice = choices[0] as Record<string, unknown>;
      if (typeof choice.finish_reason === "string" && choice.finish_reason) {
        lastFinishReason = choice.finish_reason;
      }
      const delta = (choice.delta ?? choice.message ?? {}) as Record<string, unknown>;

      const reasoningDelta = extractReasoningText(delta);
      if (reasoningDelta) {
        parser.markExternalReasoning();
        yield { kind: "reasoning", text: reasoningDelta };
      }

      const contentDelta = extractText(delta.content);
      if (contentDelta) {
        for (const evt of parser.feed(contentDelta)) {
          yield evt;
        }
      }
    };

    try {
      let finished = false;
      while (!finished) {
        if (upstreamAbort.signal.aborted) {
          await reader.cancel().catch(() => {});
          throw upstreamAbort.signal.reason ?? new Error("Upstream stream aborted");
        }
        resetIdleTimer(timeoutSeconds * 1000);
        const { value, done } = await reader.read();
        if (done) break;
        if (upstreamAbort.signal.aborted) {
          await reader.cancel().catch(() => {});
          throw upstreamAbort.signal.reason ?? new Error("Upstream stream aborted");
        }

        // The kept remainder never holds a newline, so only the new text needs scanning: searching
        // the whole buffer again would make a long line sent in small pieces cost O(n^2).
        const scanFrom = lineBuffer.length;
        lineBuffer += decoder.decode(value, { stream: true });
        if (lineBuffer.length > MAX_SSE_LINE_BUFFER_CHARS) {
          await reader.cancel().catch(() => {});
          throw new LLMClientError(
            `Upstream response from "${providerLabel}" exceeded maximum line buffer size.`,
            null,
            "stream",
          );
        }
        let lineStart = 0;
        let newlineIdx = lineBuffer.indexOf("\n", scanFrom);
        while (newlineIdx !== -1) {
          const rawLine = lineBuffer.slice(lineStart, newlineIdx);
          lineStart = newlineIdx + 1;
          for (const item of processLine(rawLine)) {
            if (item === "DONE") {
              finished = true;
              break;
            }
            yield item;
          }
          if (finished) break;
          newlineIdx = lineBuffer.indexOf("\n", lineStart);
        }
        if (lineStart > 0) {
          lineBuffer = lineBuffer.slice(lineStart);
        }
      }

      if (!finished) {
        lineBuffer += decoder.decode();
        if (lineBuffer.trim()) {
          for (const rawLine of lineBuffer.split("\n")) {
            for (const item of processLine(rawLine)) {
              if (item === "DONE") {
                finished = true;
                break;
              }
              yield item;
            }
            if (finished) break;
          }
        }
      }

      // A complete response ends with [DONE] or a finish_reason; anything else was cut off
      // (upstream crash, proxy idle timeout) and must not be reported as a finished answer.
      if (!finished && !lastFinishReason && !upstreamAbort.signal.aborted) {
        throw new LLMClientError(
          `Response from "${providerLabel}" ended before it was complete.`,
          null,
          "stream",
        );
      }

      for (const evt of parser.flush()) {
        yield evt;
      }
      if (lastFinishReason) {
        yield { kind: "finish", finishReason: lastFinishReason };
      }
    } finally {
      reader.releaseLock();
    }
  } catch (err) {
    if (err instanceof LLMClientError) {
      throw err;
    }
    if (signal?.aborted && !timedOut) {
      return;
    }
    if (timedOut || isTimeoutError(err)) {
      const limitSeconds = totalTimedOut ? effectiveTotalSeconds : timeoutSeconds;
      throw new LLMClientError(
        `Response from "${providerLabel}" timed out (${limitSeconds}s).`,
        null,
        "timeout",
      );
    }
    if (isRedirectError(err)) {
      throw new LLMClientError(
        `Received an unexpected redirect from "${providerLabel}".`,
        null,
        "redirect",
      );
    }
    if (isConnectError(err)) {
      throw new LLMClientError(
        `Failed to connect to "${providerLabel}". Please check the server status.`,
        null,
        "connect",
      );
    }
    throw new LLMClientError(
      `An error occurred while communicating with "${providerLabel}".`,
      null,
      "unknown",
    );
  } finally {
    clearTimers();
    if (signal) {
      signal.removeEventListener("abort", onExternalAbort);
    }
  }
}
