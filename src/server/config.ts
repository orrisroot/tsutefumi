import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type LogFormat, type LogLevel, parseLogFormat, parseLogLevel } from "./services/logger.ts";

export interface ServerConfig {
  host: string;
  port: number;
  providersFile: string;
  providersJson: string;
  staticDir: string;
  corsAllowedOrigins: string[];
  corsAllowAllOrigins: boolean;
  trustProxy: boolean;
  trustedProxyHops: number;
  rateLimitWindowSeconds: number;
  rateLimitMaxRequests: number;
  maxConcurrentStreams: number;
  maxConcurrentStreamsPerIp: number;
  logLevel: LogLevel;
  logFormat: LogFormat;
  metricsEnabled: boolean;
  metricsAuthToken: string;
}

function parseBool(value: string | undefined, defaultValue = false): boolean {
  if (value === undefined) return defaultValue;
  return ["1", "true", "yes"].includes(value.trim().toLowerCase());
}

function parsePort(value: string | undefined, defaultPort = 8000): number {
  if (!value) return defaultPort;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 65535) {
    return defaultPort;
  }
  return parsed;
}

function parseNonNegativeInt(value: string | undefined, defaultValue: number): number {
  if (value === undefined || value.trim() === "") return defaultValue;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return defaultValue;
  }
  return parsed;
}

function resolveDefaultStaticDir(): string {
  // When running bundled dist/server/index.mjs, ../client resolves to dist/client.
  const bundledCandidate = path.resolve(fileURLToPath(new URL("../client", import.meta.url)));
  if (existsSync(path.join(bundledCandidate, "index.html"))) {
    return bundledCandidate;
  }
  return path.resolve(process.cwd(), "dist/client");
}

export function loadDotEnv(envFilePath = path.resolve(process.cwd(), ".env")): void {
  if (!existsSync(envFilePath)) {
    return;
  }
  if (typeof process.loadEnvFile === "function") {
    try {
      process.loadEnvFile(envFilePath);
    } catch (err) {
      console.warn(`Failed to load ${envFilePath}:`, err);
    }
  }
}

export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const host = (env.HOST || "0.0.0.0").trim() || "0.0.0.0";
  const port = parsePort(env.PORT, 8000);
  const providersFile = env.LLM_PROVIDERS_FILE
    ? path.resolve(env.LLM_PROVIDERS_FILE)
    : path.resolve(process.cwd(), "providers.json");
  const providersJson = (env.LLM_PROVIDERS_JSON || "").trim();
  const staticDir = env.STATIC_DIR ? path.resolve(env.STATIC_DIR) : resolveDefaultStaticDir();

  const corsAllowedOrigins = (env.CORS_ALLOWED_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  const corsAllowAllOrigins = parseBool(env.CORS_ALLOW_ALL_ORIGINS, false);
  const trustProxy = parseBool(env.TRUST_PROXY, false);
  const trustedProxyHops = Math.max(1, parseNonNegativeInt(env.TRUST_PROXY_HOPS, 1));

  const rateLimitWindowSeconds = Math.max(
    1,
    parseNonNegativeInt(env.RATE_LIMIT_WINDOW_SECONDS, 60),
  );
  const rateLimitMaxRequests = parseNonNegativeInt(env.RATE_LIMIT_MAX_REQUESTS, 60);
  const maxConcurrentStreams = parseNonNegativeInt(env.MAX_CONCURRENT_STREAMS, 10);
  const maxConcurrentStreamsPerIp = parseNonNegativeInt(env.MAX_CONCURRENT_STREAMS_PER_IP, 3);
  const logLevel = parseLogLevel(env.LOG_LEVEL, "info");
  const logFormat = parseLogFormat(env.LOG_FORMAT, "json");
  const metricsEnabled = parseBool(env.METRICS_ENABLED, false);
  const metricsAuthToken = (env.METRICS_AUTH_TOKEN || "").trim();

  return {
    host,
    port,
    providersFile,
    providersJson,
    staticDir,
    corsAllowedOrigins,
    corsAllowAllOrigins,
    trustProxy,
    trustedProxyHops,
    rateLimitWindowSeconds,
    rateLimitMaxRequests,
    maxConcurrentStreams,
    maxConcurrentStreamsPerIp,
    logLevel,
    logFormat,
    metricsEnabled,
    metricsAuthToken,
  };
}
