import { Hono } from "hono";
import { cors } from "hono/cors";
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
  staticDir?: string;
  serveStaticFiles?: boolean;
  corsAllowedOrigins?: string[];
  corsAllowAllOrigins?: boolean;
}

export function createApp(options: CreateAppOptions): Hono {
  const app = new Hono({ strict: false });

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

  // Enable CORS on /api/* when explicitly configured
  const allowedOrigins = options.corsAllowedOrigins ?? [];
  const allowAllOrigins = options.corsAllowAllOrigins ?? false;
  if (allowAllOrigins || allowedOrigins.length > 0) {
    app.use(
      "/api/*",
      cors({
        origin: allowAllOrigins ? "*" : allowedOrigins,
        allowMethods: ["GET", "POST", "OPTIONS"],
        allowHeaders: ["Content-Type", "Accept", "Authorization"],
      }),
    );
  }

  // Mount backend API at /api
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
  app.route("/api", api);

  // Return JSON 404 for exact /api path
  app.all("/api", (c) => c.json({ detail: "Not Found" }, 404));

  // Serve built frontend static assets and SPA fallback on /
  if (options.serveStaticFiles !== false && options.staticDir) {
    const staticHandler = createStaticSpaHandler(options.staticDir);
    app.all("*", staticHandler);
  } else {
    app.all("*", (c) => c.json({ detail: "Not Found" }, 404));
  }

  return app;
}
