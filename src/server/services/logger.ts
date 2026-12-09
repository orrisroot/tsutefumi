/** Structured JSON / pretty logger with secret-key redaction and zero external dependencies. */

export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";
export type LogFormat = "json" | "pretty";

const LOG_LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

const SENSITIVE_KEY_RE =
  /(?:^|[_-])(api[_-]?key|authorization|auth[_-]?token|access[_-]?token|refresh[_-]?token|bearer[_-]?token|secret|password|cookie|extra[_-]?headers|base[_-]?url|source[_-]?text|translated[_-]?text|formatted[_-]?text|previous[_-]?translation|custom[_-]?instruction|past[_-]?messages|qa[_-]?messages|reasoning[_-]?text|user[_-]?preferences|glossary[_-]?terms|existing[_-]?preferences|candidates)$|^(token|question)$/i;

/** Scrub common secret/credential patterns from free-form error messages before logging. */
export function scrubLogSecrets(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/Basic\s+[A-Za-z0-9+/=]{8,}/gi, "Basic [REDACTED]")
    .replace(/\b(?:sk|gsk|hf|xai|nvapi|or|r8|ghp|github_pat)[-_][A-Za-z0-9_-]{8,}\b/g, "[REDACTED]")
    .replace(/\bAIza[A-Za-z0-9_-]{20,}\b/g, "[REDACTED]")
    .replace(
      /\b(api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|token)\s*([:=])\s*["']?[^\s"',;]+["']?/gi,
      "$1$2[REDACTED]",
    )
    .replace(/(https?:\/\/)([^/\s@:]+(?::[^/\s@]+)?@)/gi, "$1[REDACTED]@");
}

export interface LogFields {
  [key: string]: unknown;
}

export interface LoggerOptions {
  level?: LogLevel;
  format?: LogFormat;
  now?: () => string;
  writeInfo?: (line: string) => void;
  writeWarn?: (line: string) => void;
  writeError?: (line: string) => void;
}

export interface StructuredLogger {
  readonly level: LogLevel;
  readonly format: LogFormat;
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

export function parseLogLevel(raw: string | undefined, fallback: LogLevel = "info"): LogLevel {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (
    normalized === "debug" ||
    normalized === "info" ||
    normalized === "warn" ||
    normalized === "error" ||
    normalized === "silent"
  ) {
    return normalized;
  }
  return fallback;
}

export function parseLogFormat(raw: string | undefined, fallback: LogFormat = "json"): LogFormat {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (normalized === "json" || normalized === "pretty") {
    return normalized;
  }
  return fallback;
}

function sanitizeValue(value: unknown): unknown {
  if (value instanceof Error) {
    return {
      name: value.name,
      message: scrubLogSecrets(value.message),
    };
  }
  if (Array.isArray(value)) {
    return value.map(sanitizeValue);
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = SENSITIVE_KEY_RE.test(k) ? "[REDACTED]" : sanitizeValue(v);
    }
    return out;
  }
  return value;
}

function sanitizeFields(fields?: LogFields): Record<string, unknown> {
  if (!fields) return {};
  const cleaned: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(fields)) {
    if (val === undefined) continue;
    cleaned[key] = SENSITIVE_KEY_RE.test(key) ? "[REDACTED]" : sanitizeValue(val);
  }
  return cleaned;
}

function formatPrettyValue(value: unknown): string {
  if (typeof value === "string") {
    return /[\s\p{Cc}]/u.test(value) ? JSON.stringify(value) : value;
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return String(value);
  }
  return JSON.stringify(value);
}

export function createLogger(options?: LoggerOptions): StructuredLogger {
  const level: LogLevel = options?.level ?? "info";
  const format: LogFormat = options?.format ?? "json";
  const now = options?.now ?? (() => new Date().toISOString());
  const writeInfo = options?.writeInfo ?? ((line: string) => console.log(line));
  const writeWarn = options?.writeWarn ?? ((line: string) => console.warn(line));
  const writeError = options?.writeError ?? ((line: string) => console.error(line));

  const emit = (emitLevel: Exclude<LogLevel, "silent">, event: string, fields?: LogFields) => {
    if (LOG_LEVEL_WEIGHT[emitLevel] < LOG_LEVEL_WEIGHT[level]) {
      return;
    }

    const timestamp = now();
    const cleaned = sanitizeFields(fields);

    let line: string;
    if (format === "pretty") {
      const pairs = Object.entries(cleaned)
        .map(([k, v]) => `${k}=${formatPrettyValue(v)}`)
        .join(" ");
      line = `[${timestamp}] ${emitLevel.toUpperCase().padEnd(5)} ${event}${pairs ? ` ${pairs}` : ""}`;
    } else {
      line = JSON.stringify({
        timestamp,
        level: emitLevel,
        event,
        ...cleaned,
      });
    }

    if (emitLevel === "error") {
      writeError(line);
    } else if (emitLevel === "warn") {
      writeWarn(line);
    } else {
      writeInfo(line);
    }
  };

  return {
    level,
    format,
    debug: (event, fields) => emit("debug", event, fields),
    info: (event, fields) => emit("info", event, fields),
    warn: (event, fields) => emit("warn", event, fields),
    error: (event, fields) => emit("error", event, fields),
  };
}
