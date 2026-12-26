import { existsSync } from "node:fs";
import { Server as HttpServer } from "node:http";
import path from "node:path";
import { serve } from "@hono/node-server";
import { WebSocketServer } from "ws";
import { createApp } from "./app.ts";
import { loadDotEnv, loadServerConfig } from "./config.ts";
import { isTrustedProxyRequest } from "./security.ts";
import { createBrandingLoader } from "./services/branding.ts";
import { createLogger } from "./services/logger.ts";
import { loadProvidersAsync, loadSpeechConfigAsync } from "./services/providerRegistry.ts";
import { REALTIME_MAX_MESSAGE_BYTES } from "./services/realtimeTranscription.ts";
import { TelemetryCollector } from "./services/telemetry.ts";
import { createProxyHeaderAuthProvider } from "./stores/interfaces.ts";

const dotEnvWarning = loadDotEnv();
const config = loadServerConfig();

const logger = createLogger({
  level: config.logLevel,
  format: config.logFormat,
});
const telemetry = new TelemetryCollector();

if (dotEnvWarning) {
  logger.warn("server.config_warning", { detail: dotEnvWarning });
}
for (const warning of config.warnings) {
  logger.warn("server.config_warning", { detail: warning });
}

const registry = {
  providersJson: config.providersJson,
  providersFile: config.providersFile,
  modelIdSecret: config.modelIdSecret,
  logger,
};

const loadBranding = createBrandingLoader(config.brandingFile, logger);

let shuttingDown = false;
const shutdownAbort = new AbortController();

const authProvider = config.trustedAuthUserHeader
  ? createProxyHeaderAuthProvider({
      userHeader: config.trustedAuthUserHeader,
      required: config.trustedAuthRequired,
      isTrustedProxy: (c) =>
        isTrustedProxyRequest(c, {
          trustProxy: config.trustProxy,
          trustedProxyIps: config.trustedProxyIps,
        }),
    })
  : undefined;

const app = createApp({
  registry,
  basePath: config.basePath,
  staticDir: config.staticDir,
  serveStaticFiles: true,
  loadBranding,
  allowedHosts: config.allowedHosts,
  corsAllowedOrigins: config.corsAllowedOrigins,
  corsAllowAllOrigins: config.corsAllowAllOrigins,
  logger,
  telemetry,
  authProvider,
  shutdownSignal: shutdownAbort.signal,
  isShuttingDown: () => shuttingDown,
  metrics: {
    enabled: config.metricsEnabled,
    authToken: config.metricsAuthToken,
  },
  security: {
    trustProxy: config.trustProxy,
    trustedProxyHops: config.trustedProxyHops,
    trustedProxyIps: config.trustedProxyIps,
    rateLimit: {
      windowSeconds: config.rateLimitWindowSeconds,
      maxRequests: config.rateLimitMaxRequests,
    },
    concurrencyLimit: {
      maxGlobal: config.maxConcurrentStreams,
      maxPerIp: config.maxConcurrentStreamsPerIp,
    },
  },
});

const websocketServer = new WebSocketServer({
  noServer: true,
  maxPayload: REALTIME_MAX_MESSAGE_BYTES,
});

const server = serve(
  {
    fetch: app.fetch,
    hostname: config.host,
    port: config.port,
    websocket: { server: websocketServer },
  },
  async (info) => {
    const providerCount = (await loadProvidersAsync(registry)).length;
    const speech = await loadSpeechConfigAsync(registry);
    // Read once now, so configuration mistakes are logged at startup
    const branding = await loadBranding();
    const hasStatic = existsSync(path.join(config.staticDir, "index.html"));
    const displayHost = info.address === "0.0.0.0" ? "localhost" : info.address;
    logger.info("server.started", {
      url: `http://${displayHost}:${info.port}${config.basePath ? `${config.basePath}/` : ""}`,
      base_path: config.basePath || "/",
      providers_configured: providerCount,
      speech_to_text: speech.stt !== null,
      text_to_speech: speech.tts !== null,
      static_frontend_ready: hasStatic,
      branding: branding !== null,
      metrics_enabled: config.metricsEnabled,
      log_format: config.logFormat,
    });
  },
);

if (server instanceof HttpServer) {
  // Exceed typical 60s reverse-proxy keep-alive timeouts so Node does not race proxy connection reuse.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;
  // Request headers+body timeout (POST bodies are <= 24 MB); long SSE responses remain unaffected.
  server.requestTimeout = 60_000;
}

const SHUTDOWN_DRAIN_MS = 10_000;

function shutdown(signal: string, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("server.shutdown", { signal });

  // Abort active SSE streams and upstream fetches so connections drain promptly.
  shutdownAbort.abort(new Error(`Server shutting down (${signal})`));
  for (const client of websocketServer.clients) {
    try {
      client.close(1001, "Server shutting down");
    } catch {
      // Ignore sockets that are already closing
    }
  }
  if (server instanceof HttpServer) {
    server.closeIdleConnections();
  }

  const forceTimer = setTimeout(() => {
    logger.warn("server.shutdown_forced", { signal, drain_ms: SHUTDOWN_DRAIN_MS });
    process.exit(exitCode);
  }, SHUTDOWN_DRAIN_MS);
  forceTimer.unref();

  server.close((err) => {
    clearTimeout(forceTimer);
    if (err) {
      logger.error("server.shutdown_error", { error: err });
      process.exit(1);
    }
    process.exit(exitCode);
  });
}

process.on("SIGINT", () => shutdown("SIGINT", 0));
process.on("SIGTERM", () => shutdown("SIGTERM", 0));
process.on("unhandledRejection", (reason) => {
  logger.error("process.unhandled_rejection", {
    error: reason instanceof Error ? reason : new Error(String(reason)),
  });
});
process.on("uncaughtException", (err) => {
  logger.error("process.uncaught_exception", { error: err });
  shutdown("uncaughtException", 1);
});
