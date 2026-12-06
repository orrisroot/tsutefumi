import { existsSync } from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { loadDotEnv, loadServerConfig } from "./config.ts";
import { loadProviders } from "./services/providerRegistry.ts";

loadDotEnv();
const config = loadServerConfig();

const registry = {
  providersJson: config.providersJson,
  providersFile: config.providersFile,
};

const app = createApp({
  registry,
  staticDir: config.staticDir,
  serveStaticFiles: true,
  corsAllowedOrigins: config.corsAllowedOrigins,
  corsAllowAllOrigins: config.corsAllowAllOrigins,
  security: {
    trustProxy: config.trustProxy,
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
    console.log(`TsuteFumi server listening on http://${displayHost}:${info.port}`);
    console.log(`  API:       /api/* (${providerCount} provider(s) configured)`);
    console.log(
      `  Frontend:  ${hasStatic ? config.staticDir : "not built yet (run `npm run build` or `npm run dev`)"}`,
    );
  },
);

let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down...`);
  const forceTimer = setTimeout(() => {
    process.exit(0);
  }, 5000);
  forceTimer.unref();

  server.close((err) => {
    clearTimeout(forceTimer);
    if (err) {
      console.error("Error closing server:", err);
      process.exit(1);
    }
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
