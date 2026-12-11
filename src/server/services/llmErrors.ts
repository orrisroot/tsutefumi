/** Errors from upstream LLM calls: their kinds, and redaction before any text reaches a browser. */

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

const MAX_ERROR_MESSAGE_CHARS = 300;

export interface ErrorRedactionContext {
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

export function sanitizeErrorText(text: string, ctx?: ErrorRedactionContext): string {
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

export function isRedirectError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  if (msg.includes("redirect")) return true;
  const cause = (err as { cause?: { message?: string } }).cause;
  return Boolean(cause?.message?.toLowerCase().includes("redirect"));
}

export function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === "TimeoutError") return true;
  const cause = (err as { cause?: { code?: string } }).cause;
  return cause?.code === "UND_ERR_HEADERS_TIMEOUT" || cause?.code === "UND_ERR_BODY_TIMEOUT";
}

export function isConnectError(err: unknown): boolean {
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
