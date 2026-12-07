import { isIP } from "node:net";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";

export interface RateLimitOptions {
  windowSeconds: number;
  maxRequests: number;
  now?: () => number;
}

export interface ConcurrencyLimitOptions {
  maxGlobal: number;
  maxPerIp: number;
}

const MAX_TRACKED_IPS = 10_000;
const MAX_IP_LENGTH = 64;

function normalizeValidIp(raw: string | undefined): string | null {
  if (!raw) return null;
  let candidate = raw.trim();
  if (!candidate || candidate.length > MAX_IP_LENGTH) return null;
  if (candidate.startsWith("[") && candidate.endsWith("]")) {
    candidate = candidate.slice(1, -1);
  }
  return isIP(candidate) !== 0 ? candidate : null;
}

export function getClientIp(c: Context, trustProxy: boolean, trustedProxyHops = 1): string {
  if (trustProxy) {
    const xff = c.req.header("x-forwarded-for");
    if (xff !== undefined) {
      // Pick the rightmost untrusted IP appended by the trusted proxy chain
      // without dropping malformed hops first (prevents index shift into spoofed entries).
      const hops = xff
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      if (hops.length > 0) {
        const safeHops = Number.isFinite(trustedProxyHops)
          ? Math.max(1, Math.floor(trustedProxyHops))
          : 1;
        const idx = Math.max(0, hops.length - safeHops);
        const validIp = normalizeValidIp(hops[idx]);
        if (validIp) return validIp;
      }
    } else {
      const realIp = normalizeValidIp(c.req.header("x-real-ip"));
      if (realIp) return realIp;
    }
  }

  try {
    const info = getConnInfo(c);
    const socketIp = normalizeValidIp(info.remote.address);
    if (socketIp) {
      return socketIp;
    }
  } catch {
    // Non-Node test environments (e.g. app.request()) do not attach a TCP socket.
  }

  return "local";
}

export function isJsonContentType(contentType: string | undefined): boolean {
  if (!contentType) return false;
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return mediaType === "application/json";
}

export function isSameOriginOrAllowed(
  c: Context,
  options: {
    corsAllowedOrigins: readonly string[];
    corsAllowAllOrigins: boolean;
    trustProxy: boolean;
  },
): { allowed: true } | { allowed: false; reason: string } {
  if (options.corsAllowAllOrigins) {
    return { allowed: true };
  }

  const origin = c.req.header("origin")?.trim();
  const isAllowedCorsOrigin = Boolean(origin && options.corsAllowedOrigins.includes(origin));
  const secFetchSite = c.req.header("sec-fetch-site")?.trim().toLowerCase();

  if (secFetchSite) {
    if (secFetchSite === "same-origin" || secFetchSite === "none") {
      return { allowed: true };
    }
    if (isAllowedCorsOrigin) {
      return { allowed: true };
    }
    return { allowed: false, reason: "Cross-site requests are not allowed." };
  }

  if (origin) {
    if (isAllowedCorsOrigin) {
      return { allowed: true };
    }
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(origin);
    } catch {
      return { allowed: false, reason: "Invalid Origin header." };
    }
    if (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") {
      return { allowed: false, reason: "Invalid Origin header." };
    }

    const originHost = parsedOrigin.host.toLowerCase();
    const hostHeader = c.req.header("host")?.trim().toLowerCase();

    // Compare against the request Host header (preserved by reverse proxies)
    // rather than client-spoofable X-Forwarded-Host headers.
    if (hostHeader && originHost !== hostHeader) {
      return { allowed: false, reason: "Cross-origin requests are not allowed." };
    }
  }

  return { allowed: true };
}

interface RateBucket {
  count: number;
  resetAt: number;
}

export class FixedWindowRateLimiter {
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly now: () => number;
  private readonly buckets = new Map<string, RateBucket>();

  constructor(options: RateLimitOptions) {
    this.windowMs = Math.max(1, options.windowSeconds) * 1000;
    this.maxRequests = options.maxRequests;
    this.now = options.now ?? (() => Date.now());
  }

  consume(key: string): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
    if (this.maxRequests <= 0) {
      return { allowed: true };
    }

    const currentTime = this.now();
    const existing = this.buckets.get(key);

    if (!existing || currentTime >= existing.resetAt) {
      if (this.buckets.size >= MAX_TRACKED_IPS) {
        this.prune(currentTime);
      }
      this.buckets.set(key, { count: 1, resetAt: currentTime + this.windowMs });
      return { allowed: true };
    }

    if (existing.count >= this.maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - currentTime) / 1000));
      return { allowed: false, retryAfterSeconds };
    }

    existing.count += 1;
    return { allowed: true };
  }

  private prune(currentTime: number): void {
    for (const [k, bucket] of this.buckets) {
      if (currentTime >= bucket.resetAt) {
        this.buckets.delete(k);
      }
    }
    while (this.buckets.size >= MAX_TRACKED_IPS) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }
  }
}

export class StreamConcurrencyLimiter {
  private readonly maxGlobal: number;
  private readonly maxPerIp: number;
  private activeGlobal = 0;
  private readonly activeByIp = new Map<string, number>();

  constructor(options: ConcurrencyLimitOptions) {
    this.maxGlobal = options.maxGlobal;
    this.maxPerIp = options.maxPerIp;
  }

  acquire(ip: string): (() => void) | null {
    if (this.maxGlobal > 0 && this.activeGlobal >= this.maxGlobal) {
      return null;
    }
    const currentIpCount = this.activeByIp.get(ip) ?? 0;
    if (this.maxPerIp > 0 && currentIpCount >= this.maxPerIp) {
      return null;
    }

    this.activeGlobal += 1;
    this.activeByIp.set(ip, currentIpCount + 1);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeGlobal = Math.max(0, this.activeGlobal - 1);
      const count = (this.activeByIp.get(ip) ?? 1) - 1;
      if (count <= 0) {
        this.activeByIp.delete(ip);
      } else {
        this.activeByIp.set(ip, count);
      }
    };
  }
}
