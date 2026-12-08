import { existsSync } from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { loadDotEnv, loadServerConfig } from "./config.ts";
import { createLogger } from "./services/logger.ts";
import { loadProviders } from "./services/providerRegistry.ts";
import { TelemetryCollector } from "./services/telemetry.ts";

loadDotEnv();
const config = loadServerConfig();

const logger = createLogger({
  level: config.logLevel,
  format: config.logFormat,
});
const telemetry = new TelemetryCollector();

const registry = {
  providersJson: config.providersJson,
  providersFile: config.providersFile,
};

const app = createApp({
  registry,
  basePath: config.basePath,
  staticDir: config.staticDir,
  serveStaticFiles: true,
  corsAllowedOrigins: config.corsAllowedOrigins,
  corsAllowAllOrigins: config.corsAllowAllOrigins,
  logger,
  telemetry,
  metrics: {
    enabled: config.metricsEnabled,
    authToken: config.metricsAuthToken,
  },
  security: {
    trustProxy: config.trustProxy,
    trustedProxyHops: config.trustedProxyHops,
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

const server = serve(
  {
    fetch: app.fetch,
    hostname: config.host,
    port: config.port,
  },
  (info) => {
    const providerCount = loadProviders(registry).length;
    const hasStatic = existsSync(path.join(config.staticDir, "index.html"));
    const displayHost = info.address === "0.0.0.0" ? "localhost" : info.address;
    logger.info("server.started", {
      url: `http://${displayHost}:${info.port}${config.basePath ? `${config.basePath}/` : ""}`,
      base_path: config.basePath || "/",
      providers_configured: providerCount,
      static_frontend_ready: hasStatic,
      metrics_enabled: config.metricsEnabled,
      log_format: config.logFormat,
    });
  },
);

let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("server.shutdown", { signal });
  const forceTimer = setTimeout(() => {
    process.exit(0);
  }, 5000);
  forceTimer.unref();

  server.close((err) => {
    clearTimeout(forceTimer);
    if (err) {
      logger.error("server.shutdown_error", { error: err });
      process.exit(1);
    }
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
