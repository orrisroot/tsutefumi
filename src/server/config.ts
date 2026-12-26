import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_TRUSTED_PROXY_IPS } from "./security.ts";
import { type LogFormat, type LogLevel, parseLogFormat, parseLogLevel } from "./services/logger.ts";

export interface ServerConfig {
  host: string;
  port: number;
  basePath: string;
  providersFile: string;
  providersJson: string;
  /** BRANDING_FILE, else `branding.json` next to the providers file. */
  brandingFile: string;
  modelIdSecret: string;
  staticDir: string;
  allowedHosts: string[];
  corsAllowedOrigins: string[];
  corsAllowAllOrigins: boolean;
  trustProxy: boolean;
  trustedProxyHops: number;
  /**
   * Peers whose X-Forwarded-* and TRUSTED_AUTH_USER_HEADER are believed: TRUSTED_PROXY_IPS when
   * set, otherwise loopback only.
   */
  trustedProxyIps: string[];
  trustedAuthUserHeader: string;
  /** Defaults to true when TRUSTED_AUTH_USER_HEADER is set. */
  trustedAuthRequired: boolean;
  rateLimitWindowSeconds: number;
  rateLimitMaxRequests: number;
  maxConcurrentStreams: number;
  maxConcurrentStreamsPerIp: number;
  logLevel: LogLevel;
  logFormat: LogFormat;
  /** True only with METRICS_ENABLED=true and a METRICS_AUTH_TOKEN. */
  metricsEnabled: boolean;
  metricsAuthToken: string;
  warnings: string[];
}

const BASE_PATH_SEGMENT_RE = /^[A-Za-z0-9._~-]+$/;
const STRICT_NON_NEGATIVE_INT_RE = /^\d+$/;
const LOOPBACK_BIND_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);
const DEFAULT_LOOPBACK_ALLOWED_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/**
 * Normalize a configured reverse-proxy subpath (e.g. `translate`, `/translate/`,
 * `/tools/translate`) into either `""` (root) or a leading-slash path without
 * trailing slash (e.g. `"/translate"`). Rejects unsafe characters and dot segments
 * so the value is safe in routes, redirects, and `<base href="...">`.
 */
export function normalizeBasePath(raw?: string): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || trimmed === "/") {
    return "";
  }
  if (
    trimmed.includes("://") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    trimmed.includes("?") ||
    trimmed.includes("#")
  ) {
    throw new Error(
      `Invalid BASE_PATH "${trimmed}": must be a URL path prefix such as "/translate".`,
    );
  }
  const segments = trimmed.split("/").filter(Boolean);
  if (segments.length === 0) {
    return "";
  }
  for (const seg of segments) {
    if (seg === "." || seg === ".." || !BASE_PATH_SEGMENT_RE.test(seg)) {
      throw new Error(
        `Invalid BASE_PATH "${trimmed}": path segments may only contain URL-safe characters and cannot include "." or "..".`,
      );
    }
  }
  return `/${segments.join("/")}`;
}

function parseBool(value: string | undefined, defaultValue = false): boolean {
  if (value === undefined) return defaultValue;
  return ["1", "true", "yes"].includes(value.trim().toLowerCase());
}

function parsePort(
  name: string,
  value: string | undefined,
  defaultPort: number,
  warnings: string[],
): number {
  if (value === undefined || value.trim() === "") return defaultPort;
  const trimmed = value.trim();
  if (!STRICT_NON_NEGATIVE_INT_RE.test(trimmed)) {
    warnings.push(`Invalid ${name}="${trimmed}"; falling back to ${defaultPort}.`);
    return defaultPort;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 65535) {
    warnings.push(`Out-of-range ${name}="${trimmed}"; falling back to ${defaultPort}.`);
    return defaultPort;
  }
  return parsed;
}

function parseNonNegativeInt(
  name: string,
  value: string | undefined,
  defaultValue: number,
  warnings: string[],
): number {
  if (value === undefined || value.trim() === "") return defaultValue;
  const trimmed = value.trim();
  if (!STRICT_NON_NEGATIVE_INT_RE.test(trimmed)) {
    warnings.push(`Invalid ${name}="${trimmed}"; falling back to ${defaultValue}.`);
    return defaultValue;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    warnings.push(`Invalid ${name}="${trimmed}"; falling back to ${defaultValue}.`);
    return defaultValue;
  }
  return parsed;
}

function parseCsvList(raw: string | undefined): string[] {
  return (raw || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function resolveDefaultStaticDir(): string {
  // When running bundled dist/server/index.mjs, ../client resolves to dist/client.
  const bundledCandidate = path.resolve(fileURLToPath(new URL("../client", import.meta.url)));
  if (existsSync(path.join(bundledCandidate, "index.html"))) {
    return bundledCandidate;
  }
  return path.resolve(process.cwd(), "dist/client");
}

export function loadDotEnv(envFilePath = path.resolve(process.cwd(), ".env")): string | null {
  if (!existsSync(envFilePath)) {
    return null;
  }
  try {
    process.loadEnvFile(envFilePath);
    return null;
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    return `Failed to load ${path.basename(envFilePath)}: ${detail}`;
  }
}

export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const warnings: string[] = [];
  const host = (env.HOST || "127.0.0.1").trim() || "127.0.0.1";
  const port = parsePort("PORT", env.PORT, 8000, warnings);
  const basePath = normalizeBasePath(env.BASE_PATH);
  const providersFile = env.LLM_PROVIDERS_FILE
    ? path.resolve(env.LLM_PROVIDERS_FILE)
    : path.resolve(process.cwd(), "providers.json");
  const brandingFile = env.BRANDING_FILE
    ? path.resolve(env.BRANDING_FILE)
    : path.join(path.dirname(providersFile), "branding.json");
  const providersJson = (env.LLM_PROVIDERS_JSON || "").trim();
  const modelIdSecret = (env.MODEL_ID_SECRET || "").trim();
  const staticDir = env.STATIC_DIR ? path.resolve(env.STATIC_DIR) : resolveDefaultStaticDir();

  const corsAllowedOrigins = parseCsvList(env.CORS_ALLOWED_ORIGINS);
  const corsAllowAllOrigins = parseBool(env.CORS_ALLOW_ALL_ORIGINS, false);
  const trustProxy = parseBool(env.TRUST_PROXY, false);
  const trustedProxyHops = Math.max(
    1,
    parseNonNegativeInt("TRUST_PROXY_HOPS", env.TRUST_PROXY_HOPS, 1, warnings),
  );
  const configuredProxyIps = parseCsvList(env.TRUSTED_PROXY_IPS);
  const trustedProxyIps =
    configuredProxyIps.length > 0 ? configuredProxyIps : [...DEFAULT_TRUSTED_PROXY_IPS];
  const trustedAuthUserHeader = (env.TRUSTED_AUTH_USER_HEADER || "").trim();
  const trustedAuthRequired = parseBool(env.TRUSTED_AUTH_REQUIRED, trustedAuthUserHeader !== "");
  if (trustedAuthRequired && !trustedAuthUserHeader) {
    warnings.push(
      "TRUSTED_AUTH_REQUIRED=true has no effect without TRUSTED_AUTH_USER_HEADER: /api/* stays open to unauthenticated requests.",
    );
  }
  if (trustedAuthUserHeader && !trustProxy) {
    warnings.push(
      trustedAuthRequired
        ? "TRUSTED_AUTH_USER_HEADER is ignored while TRUST_PROXY=false, so /api/* answers 401 until TRUST_PROXY=true."
        : "TRUSTED_AUTH_USER_HEADER is ignored while TRUST_PROXY=false.",
    );
  }

  const rawAllowedHosts = parseCsvList(env.ALLOWED_HOSTS);
  let allowedHosts: string[];
  if (rawAllowedHosts.includes("*")) {
    allowedHosts = [];
    warnings.push("ALLOWED_HOSTS=* disables Host header validation (DNS rebinding defense).");
  } else if (rawAllowedHosts.length > 0) {
    allowedHosts = rawAllowedHosts.map((entry) => entry.toLowerCase());
  } else {
    // DNS rebinding defense is on by default, whatever the bind address: containers bind
    // 0.0.0.0 inside the network namespace but are published on loopback by default.
    allowedHosts = [...DEFAULT_LOOPBACK_ALLOWED_HOSTS];
    if (trustProxy || !LOOPBACK_BIND_HOSTS.has(host.toLowerCase())) {
      warnings.push(
        `ALLOWED_HOSTS is not set, so only the Host headers ${DEFAULT_LOOPBACK_ALLOWED_HOSTS.join(", ")} are accepted. Set ALLOWED_HOSTS to the host names clients use (or "*" to disable the check).`,
      );
    }
  }

  const rateLimitWindowSeconds = Math.max(
    1,
    parseNonNegativeInt("RATE_LIMIT_WINDOW_SECONDS", env.RATE_LIMIT_WINDOW_SECONDS, 60, warnings),
  );
  const rateLimitMaxRequests = parseNonNegativeInt(
    "RATE_LIMIT_MAX_REQUESTS",
    env.RATE_LIMIT_MAX_REQUESTS,
    60,
    warnings,
  );
  const maxConcurrentStreams = parseNonNegativeInt(
    "MAX_CONCURRENT_STREAMS",
    env.MAX_CONCURRENT_STREAMS,
    10,
    warnings,
  );
  const maxConcurrentStreamsPerIp = parseNonNegativeInt(
    "MAX_CONCURRENT_STREAMS_PER_IP",
    env.MAX_CONCURRENT_STREAMS_PER_IP,
    3,
    warnings,
  );
  const logLevel = parseLogLevel(env.LOG_LEVEL, "info");
  const logFormat = parseLogFormat(env.LOG_FORMAT, "json");
  const metricsAuthToken = (env.METRICS_AUTH_TOKEN || "").trim();
  const metricsRequested = parseBool(env.METRICS_ENABLED, false);
  const metricsEnabled = metricsRequested && metricsAuthToken !== "";

  if (corsAllowAllOrigins) {
    warnings.push(
      "CORS_ALLOW_ALL_ORIGINS=true disables cross-origin POST restrictions; avoid using this on private networks or behind proxy authentication.",
    );
  }
  if (metricsRequested && !metricsAuthToken) {
    warnings.push(
      "METRICS_ENABLED=true is ignored without METRICS_AUTH_TOKEN: /api/metrics stays disabled.",
    );
  }
  if (rateLimitMaxRequests === 0) {
    warnings.push("RATE_LIMIT_MAX_REQUESTS=0 disables per-IP API rate limiting.");
  }
  if (maxConcurrentStreams === 0) {
    warnings.push("MAX_CONCURRENT_STREAMS=0 disables global concurrent stream limiting.");
  }

  return {
    host,
    port,
    basePath,
    providersFile,
    providersJson,
    brandingFile,
    modelIdSecret,
    staticDir,
    allowedHosts,
    corsAllowedOrigins,
    corsAllowAllOrigins,
    trustProxy,
    trustedProxyHops,
    trustedProxyIps,
    trustedAuthUserHeader,
    trustedAuthRequired,
    rateLimitWindowSeconds,
    rateLimitMaxRequests,
    maxConcurrentStreams,
    maxConcurrentStreamsPerIp,
    logLevel,
    logFormat,
    metricsEnabled,
    metricsAuthToken,
    warnings,
  };
}
