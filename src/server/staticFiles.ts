import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { Context } from "hono";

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

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? "application/octet-stream";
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

async function resolveContainedFile(
  realRootPrefix: string,
  candidatePath: string,
): Promise<string | null> {
  try {
    const resolved = await realpath(candidatePath);
    if (!resolved.startsWith(realRootPrefix)) {
      return null;
    }
    const info = await stat(resolved);
    return info.isFile() ? resolved : null;
  } catch {
    return null;
  }
}

async function serveFile(c: Context, filePath: string, cacheControl: string): Promise<Response> {
  const contentType = getMimeType(filePath);
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Cache-Control": cacheControl,
  };

  if (c.req.method === "HEAD") {
    const info = await stat(filePath);
    headers["Content-Length"] = String(info.size);
    return new Response(null, { status: 200, headers });
  }

  const body = await readFile(filePath);
  headers["Content-Length"] = String(body.byteLength);
  return new Response(body, { status: 200, headers });
}

export function createStaticSpaHandler(staticDir: string) {
  const rootDir = path.resolve(staticDir);
  const rootPrefix = rootDir.endsWith(path.sep) ? rootDir : `${rootDir}${path.sep}`;
  const indexHtmlPath = path.join(rootDir, "index.html");
  let cachedRealRootPrefix: string | null = null;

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

  return async (c: Context): Promise<Response> => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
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

    const realRootPrefix = await getRealRootPrefix();
    if (!realRootPrefix) {
      return c.text(
        "Frontend assets not found. Run `npm run build` to build the client into dist/client.",
        404,
      );
    }

    const relativePath = decodedPath.replace(/^\/+/, "");
    if (relativePath) {
      const candidatePath = path.resolve(rootDir, relativePath);
      if (candidatePath.startsWith(rootPrefix)) {
        const safeFile = await resolveContainedFile(realRootPrefix, candidatePath);
        if (safeFile) {
          return serveFile(c, safeFile, getCacheControl(decodedPath, safeFile));
        }
      }

      // Missing hashed asset or file under /assets/ should return 404, not index.html
      if (decodedPath.startsWith("/assets/") || path.extname(relativePath)) {
        return c.text("Not Found", 404);
      }
    }

    const safeIndex = await resolveContainedFile(realRootPrefix, indexHtmlPath);
    if (safeIndex) {
      return serveFile(c, safeIndex, "no-cache");
    }

    return c.text(
      "Frontend assets not found. Run `npm run build` to build the client into dist/client.",
      404,
    );
  };
}
