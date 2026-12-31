import { Hono } from "hono";
import { cors } from "hono/cors";
import { BROWSER_ID_HEADER } from "../shared/constants.ts";
import { normalizeBasePath } from "./config.ts";
import { type ApiDeps, createApiRoutes } from "./routes/api.ts";
import { apiError } from "./routes/apiErrors.ts";
import { isAllowedHost } from "./security.ts";
import type { BrandingLoader } from "./services/branding.ts";
import { createLogger } from "./services/logger.ts";
import { createStaticSpaHandler } from "./staticFiles.ts";

/**
 * `'self'` covers same-origin WebSockets in current browsers; older ones need the ws/wss origin
 * spelled out. Only this app's own host is ever added, so the page cannot connect elsewhere.
 */
function contentSecurityPolicy(hostHeader: string | undefined): string {
  const host = hostHeader?.trim().toLowerCase() ?? "";
  const ownWebSocket = /^[a-z0-9.-]+(?::\d{1,5})?$/.test(host) ? ` ws://${host} wss://${host}` : "";
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self'${ownWebSocket}`,
    "media-src 'self' blob:",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export interface CreateAppOptions extends ApiDeps {
  basePath?: string;
  staticDir?: string;
  serveStaticFiles?: boolean;
  loadBranding?: BrandingLoader;
  allowedHosts?: readonly string[];
  corsAllowedOrigins?: string[];
  corsAllowAllOrigins?: boolean;
}

export function createApp(options: CreateAppOptions): Hono {
  const app = new Hono();
  const basePath = normalizeBasePath(options.basePath);
  const logger = options.logger ?? createLogger({ level: "warn" });
  const apiPrefix = `${basePath}/api`;
  const healthPath = `${apiPrefix}/health`;
  const allowedHosts = options.allowedHosts ?? [];

  const isApiPath = (pathname: string): boolean =>
    pathname === apiPrefix || pathname.startsWith(`${apiPrefix}/`);

  app.onError((err, c) => {
    logger.error("http.unhandled_error", {
      method: c.req.method,
      path: c.req.path,
      error: err,
    });
    if (isApiPath(c.req.path)) {
      return c.json(apiError("internal_error", "Internal Server Error"), 500);
    }
    return c.text("Internal Server Error", 500);
  });

  // Security headers for all responses
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "same-origin");
    c.header("X-Frame-Options", "DENY");
    c.header("Cross-Origin-Opener-Policy", "same-origin");
    c.header("Permissions-Policy", "camera=(), microphone=(self), geolocation=()");
    c.header("Content-Security-Policy", contentSecurityPolicy(c.req.header("host")));
  });

  // Host header allowlist check (DNS rebinding defense)
  if (allowedHosts.length > 0) {
    app.use("*", async (c, next) => {
      const hostCheck = isAllowedHost(c, { allowedHosts, healthPath });
      if (!hostCheck.allowed) {
        if (isApiPath(c.req.path)) {
          return c.json({ detail: hostCheck.reason }, 403);
        }
        return c.text(hostCheck.reason, 403);
      }
      await next();
    });
  }

  // Redirect exact base path without trailing slash (e.g. /translate -> /translate/)
  // so relative asset and API URLs resolve consistently beneath the subpath.
  if (basePath) {
    app.use("*", async (c, next) => {
      const reqUrl = new URL(c.req.url);
      if (reqUrl.pathname === basePath && (c.req.method === "GET" || c.req.method === "HEAD")) {
        return c.redirect(`${basePath}/${reqUrl.search}`, 308);
      }
      await next();
    });
  }

  // Enable CORS on /api/* (or <basePath>/api/*) when explicitly configured
  const allowedOrigins = options.corsAllowedOrigins ?? [];
  const allowAllOrigins = options.corsAllowAllOrigins ?? false;
  if (allowAllOrigins || allowedOrigins.length > 0) {
    app.use(
      `${apiPrefix}/*`,
      cors({
        origin: allowAllOrigins ? "*" : allowedOrigins,
        allowMethods: ["GET", "POST", "OPTIONS"],
        allowHeaders: ["Content-Type", "Accept", "Authorization", BROWSER_ID_HEADER],
      }),
    );
  }

  // Mount backend API at /api (or <basePath>/api)
  const api = createApiRoutes({
    apiPrefix,
    registry: options.registry,
    fetchModels: options.fetchModels,
    streamChatCompletion: options.streamChatCompletion,
    transcribeAudio: options.transcribeAudio,
    synthesizeSpeech: options.synthesizeSpeech,
    streamSynthesizeSpeech: options.streamSynthesizeSpeech,
    logger,
    telemetry: options.telemetry,
    metrics: options.metrics,
    rateLimiter: options.rateLimiter,
    concurrencyLimiter: options.concurrencyLimiter,
    rateLimitGuard: options.rateLimitGuard,
    authProvider: options.authProvider,
    shutdownSignal: options.shutdownSignal,
    isShuttingDown: options.isShuttingDown,
    sseHeartbeatIntervalMs: options.sseHeartbeatIntervalMs,
    streamWriteStallMs: options.streamWriteStallMs,
    realtimeIdleTimeoutMs: options.realtimeIdleTimeoutMs,
    realtimeMaxSessionMs: options.realtimeMaxSessionMs,
    security: {
      ...options.security,
      corsAllowedOrigins: options.security?.corsAllowedOrigins ?? allowedOrigins,
      corsAllowAllOrigins: options.security?.corsAllowAllOrigins ?? allowAllOrigins,
    },
  });
  app.route(apiPrefix, api);

  // Return JSON 404 for exact API root path
  app.all(apiPrefix, (c) => c.json({ detail: "Not Found" }, 404));

  // Serve built frontend static assets and SPA fallback
  if (options.serveStaticFiles !== false && options.staticDir) {
    const staticHandler = createStaticSpaHandler(options.staticDir, {
      basePath,
      loadBranding: options.loadBranding,
    });
    if (basePath) {
      app.all(basePath, staticHandler);
      app.all(`${basePath}/*`, staticHandler);
      app.all("*", (c) => c.json({ detail: "Not Found" }, 404));
    } else {
      app.all("*", staticHandler);
    }
  } else {
    app.all("*", (c) => c.json({ detail: "Not Found" }, 404));
  }

  return app;
}
