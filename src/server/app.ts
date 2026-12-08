import { Hono } from "hono";
import { cors } from "hono/cors";
import { normalizeBasePath } from "./config.ts";
import { type ApiDeps, createApiRoutes } from "./routes/api.ts";
import { createStaticSpaHandler } from "./staticFiles.ts";

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export interface CreateAppOptions extends ApiDeps {
  basePath?: string;
  staticDir?: string;
  serveStaticFiles?: boolean;
  corsAllowedOrigins?: string[];
  corsAllowAllOrigins?: boolean;
}

export function createApp(options: CreateAppOptions): Hono {
  const app = new Hono({ strict: false });
  const basePath = normalizeBasePath(options.basePath);

  // Security headers for all responses
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "same-origin");
    c.header("X-Frame-Options", "DENY");
    c.header("Cross-Origin-Opener-Policy", "same-origin");
    c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    c.header("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  });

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
      `${basePath}/api/*`,
      cors({
        origin: allowAllOrigins ? "*" : allowedOrigins,
        allowMethods: ["GET", "POST", "OPTIONS"],
        allowHeaders: ["Content-Type", "Accept", "Authorization"],
      }),
    );
  }

  // Mount backend API at /api (or <basePath>/api)
  const api = createApiRoutes({
    registry: options.registry,
    fetchModels: options.fetchModels,
    streamChatCompletion: options.streamChatCompletion,
    logger: options.logger,
    telemetry: options.telemetry,
    metrics: options.metrics,
    rateLimitGuard: options.rateLimitGuard,
    security: {
      ...options.security,
      corsAllowedOrigins: options.security?.corsAllowedOrigins ?? allowedOrigins,
      corsAllowAllOrigins: options.security?.corsAllowAllOrigins ?? allowAllOrigins,
    },
  });
  app.route(`${basePath}/api`, api);

  // Return JSON 404 for exact API root path
  app.all(`${basePath}/api`, (c) => c.json({ detail: "Not Found" }, 404));

  // Serve built frontend static assets and SPA fallback
  if (options.serveStaticFiles !== false && options.staticDir) {
    const staticHandler = createStaticSpaHandler(options.staticDir, { basePath });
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
