import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import type { Context } from "hono";
import { normalizeBasePath } from "./config.ts";
import { applyBranding, type BrandingLoader, brandingImageName } from "./services/branding.ts";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

const COMPRESSIBLE_EXTENSIONS = new Set([
  ".html",
  ".js",
  ".mjs",
  ".css",
  ".json",
  ".svg",
  ".txt",
  ".webmanifest",
]);
const MIN_GZIP_BYTES = 1024;
const MAX_GZIP_CACHE_ENTRIES = 32;

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? "application/octet-stream";
}

function isCompressible(filePath: string): boolean {
  return COMPRESSIBLE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function acceptsGzip(c: Context): boolean {
  const encoding = (c.req.header("accept-encoding") ?? "").toLowerCase();
  return /\bgzip\b/.test(encoding);
}

function getCacheControl(requestPath: string, filePath: string): string {
  if (path.basename(filePath) === "index.html") {
    return "no-cache";
  }
  // Vite emits content-hashed assets under /assets/
  if (requestPath.startsWith("/assets/")) {
    return "public, max-age=31536000, immutable";
  }
  return "public, max-age=3600";
}

function matchesIfNoneMatch(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const trimmed = ifNoneMatch.trim();
  if (trimmed === "*") return true;
  const normalizedTarget = etag.replace(/^W\//, "");
  return trimmed.split(",").some((candidate) => {
    const clean = candidate.trim().replace(/^W\//, "");
    return clean === normalizedTarget;
  });
}

function buildFileEtag(size: number, mtimeMs: number, variant = ""): string {
  const base = `${size.toString(16)}-${Math.trunc(mtimeMs).toString(16)}`;
  if (!variant) {
    return `W/"${base}"`;
  }
  const suffix = createHash("sha256").update(variant, "utf-8").digest("hex").slice(0, 8);
  return `W/"${base}-${suffix}"`;
}

async function resolveContainedFile(
  realRootPrefix: string,
  candidatePath: string,
): Promise<{ path: string; size: number; mtimeMs: number } | null> {
  try {
    const resolved = await realpath(candidatePath);
    if (!resolved.startsWith(realRootPrefix)) {
      return null;
    }
    const info = await stat(resolved);
    return info.isFile() ? { path: resolved, size: info.size, mtimeMs: info.mtimeMs } : null;
  } catch {
    return null;
  }
}

export interface StaticSpaHandlerOptions {
  basePath?: string;
  loadBranding?: BrandingLoader;
}

export function injectBaseHref(html: string, basePath: string): string {
  if (!basePath || /<base\b/i.test(html)) {
    return html;
  }
  const baseTag = `<base href="${basePath}/" />`;
  if (/<head(?:\s[^>]*)?>/i.test(html)) {
    return html.replace(/<head(?:\s[^>]*)?>/i, (match) => `${match}\n    ${baseTag}`);
  }
  return `${baseTag}${html}`;
}

export function createStaticSpaHandler(staticDir: string, options: StaticSpaHandlerOptions = {}) {
  const rootDir = path.resolve(staticDir);
  const rootPrefix = rootDir.endsWith(path.sep) ? rootDir : `${rootDir}${path.sep}`;
  const indexHtmlPath = path.join(rootDir, "index.html");
  const basePath = normalizeBasePath(options.basePath);
  let cachedRealRootPrefix: string | null = null;
  const gzipCache = new Map<string, { etag: string; body: Uint8Array }>();

  const getCachedGzip = (key: string, etag: string, rawBody: Buffer): Uint8Array => {
    const existing = gzipCache.get(key);
    if (existing && existing.etag === etag) {
      return existing.body;
    }
    const compressed = new Uint8Array(gzipSync(rawBody, { level: 6 }));
    if (!gzipCache.has(key) && gzipCache.size >= MAX_GZIP_CACHE_ENTRIES) {
      const oldest = gzipCache.keys().next().value;
      if (oldest !== undefined) {
        gzipCache.delete(oldest);
      }
    }
    gzipCache.set(key, { etag, body: compressed });
    return compressed;
  };

  const getRealRootPrefix = async (): Promise<string | null> => {
    if (cachedRealRootPrefix) return cachedRealRootPrefix;
    try {
      const realRoot = await realpath(rootDir);
      cachedRealRootPrefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
      return cachedRealRootPrefix;
    } catch {
      return null;
    }
  };

  const serveBuffer = (
    c: Context,
    params: {
      cacheKey: string;
      filePath: string;
      rawBody: Buffer | null;
      rawSize: number;
      etag: string;
      cacheControl: string;
    },
  ): Response => {
    const contentType = getMimeType(params.filePath);
    const compressible = isCompressible(params.filePath) && params.rawSize >= MIN_GZIP_BYTES;
    const headers: Record<string, string> = {
      "Content-Type": contentType,
      "Cache-Control": params.cacheControl,
      ETag: params.etag,
    };
    if (compressible) {
      headers.Vary = "Accept-Encoding";
    }

    if (matchesIfNoneMatch(c.req.header("if-none-match"), params.etag)) {
      return new Response(null, { status: 304, headers });
    }

    if (compressible && acceptsGzip(c) && params.rawBody) {
      const compressed = getCachedGzip(params.cacheKey, params.etag, params.rawBody);
      headers["Content-Encoding"] = "gzip";
      headers["Content-Length"] = String(compressed.byteLength);
      if (c.req.method === "HEAD") {
        return new Response(null, { status: 200, headers });
      }
      return new Response(compressed.buffer as ArrayBuffer, { status: 200, headers });
    }

    headers["Content-Length"] = String(params.rawSize);
    if (c.req.method === "HEAD" || !params.rawBody) {
      return new Response(null, { status: 200, headers });
    }
    return new Response(new Uint8Array(params.rawBody), { status: 200, headers });
  };

  const serveStaticFile = async (
    c: Context,
    file: { path: string; size: number; mtimeMs: number },
    cacheControl: string,
  ): Promise<Response> => {
    const etag = buildFileEtag(file.size, file.mtimeMs);
    const needsBody =
      !matchesIfNoneMatch(c.req.header("if-none-match"), etag) &&
      (c.req.method !== "HEAD" ||
        (isCompressible(file.path) && file.size >= MIN_GZIP_BYTES && acceptsGzip(c)));

    let rawBody: Buffer | null = null;
    if (needsBody) {
      try {
        rawBody = await readFile(file.path);
      } catch {
        return c.text("Not Found", 404);
      }
    }

    return serveBuffer(c, {
      cacheKey: file.path,
      filePath: file.path,
      rawBody,
      rawSize: rawBody ? rawBody.byteLength : file.size,
      etag,
      cacheControl,
    });
  };

  const serveIndexHtml = async (
    c: Context,
    file: { path: string; size: number; mtimeMs: number },
  ): Promise<Response> => {
    const branding = (await options.loadBranding?.()) ?? null;
    if (!basePath && !branding) {
      return serveStaticFile(c, file, "no-cache");
    }
    let rawHtml: string;
    try {
      rawHtml = await readFile(file.path, "utf-8");
    } catch {
      return c.text("Not Found", 404);
    }
    const brandedHtml = branding ? applyBranding(rawHtml, branding) : rawHtml;
    const html = injectBaseHref(brandedHtml, basePath);
    const body = Buffer.from(html, "utf-8");
    const etag = buildFileEtag(body.byteLength, file.mtimeMs, html);

    return serveBuffer(c, {
      cacheKey: `${file.path}\0${basePath}`,
      filePath: file.path,
      rawBody: body,
      rawSize: body.byteLength,
      etag,
      cacheControl: "no-cache",
    });
  };

  return async (c: Context): Promise<Response> => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      c.header("Allow", "GET, HEAD");
      return c.text("Method Not Allowed", 405);
    }

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(c.req.path);
    } catch {
      return c.text("Bad Request", 400);
    }

    // Reject null bytes, Windows backslashes, or raw parent-directory traversal attempts explicitly
    if (decodedPath.includes("\0") || decodedPath.includes("\\")) {
      return c.text("Bad Request", 400);
    }

    const segments = decodedPath.split("/");
    if (segments.some((seg) => seg === "..")) {
      return c.text("Not Found", 404);
    }

    let subPath = decodedPath;
    if (basePath) {
      if (decodedPath === basePath) {
        subPath = "/";
      } else if (decodedPath.startsWith(`${basePath}/`)) {
        subPath = decodedPath.slice(basePath.length) || "/";
      } else {
        return c.text("Not Found", 404);
      }
    }

    const imageName = options.loadBranding ? brandingImageName(subPath) : null;
    if (imageName) {
      const image = (await options.loadBranding?.())?.images[imageName];
      return image ? serveStaticFile(c, image, "public, max-age=3600") : c.text("Not Found", 404);
    }

    const realRootPrefix = await getRealRootPrefix();
    if (!realRootPrefix) {
      return c.text(
        "Frontend assets not found. Run `npm run build` to build the client into dist/client.",
        404,
      );
    }

    const relativePath = subPath.replace(/^\/+/, "");
    if (relativePath) {
      const candidatePath = path.resolve(rootDir, relativePath);
      if (candidatePath.startsWith(rootPrefix)) {
        const safeFile = await resolveContainedFile(realRootPrefix, candidatePath);
        if (safeFile) {
          if (path.basename(safeFile.path) === "index.html") {
            return serveIndexHtml(c, safeFile);
          }
          return serveStaticFile(c, safeFile, getCacheControl(subPath, safeFile.path));
        }
      }

      // Missing hashed asset or file under /assets/ should return 404, not index.html
      if (subPath.startsWith("/assets/") || path.extname(relativePath)) {
        return c.text("Not Found", 404);
      }
    }

    const safeIndex = await resolveContainedFile(realRootPrefix, indexHtmlPath);
    if (safeIndex) {
      return serveIndexHtml(c, safeIndex);
    }

    return c.text(
      "Frontend assets not found. Run `npm run build` to build the client into dist/client.",
      404,
    );
  };
}
