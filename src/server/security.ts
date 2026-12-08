import { isIP } from "node:net";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";
import type { ConcurrencyLimitStore, RateLimitStore } from "./stores/interfaces.ts";

export interface RateLimitOptions {
  windowSeconds: number;
  maxRequests: number;
  now?: () => number;
}

export interface ConcurrencyLimitOptions {
  maxGlobal: number;
  maxPerIp: number;
}

export interface ClientIpOptions {
  trustProxy: boolean;
  trustedProxyHops?: number;
  trustedProxyIps?: readonly string[];
  /** Optional direct peer IP override (useful in unit tests without a TCP socket). */
  socketIp?: string | null;
}

/**
 * Default trusted proxy CIDRs applied when `TRUST_PROXY=true` and `TRUSTED_PROXY_IPS`
 * is not explicitly narrowed (loopback + RFC1918/ULA internal proxy networks).
 */
export const DEFAULT_TRUSTED_PROXY_IPS: readonly string[] = [
  "127.0.0.1/8",
  "::1/128",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "fc00::/7",
];

const MAX_TRACKED_IPS = 10_000;
const MAX_IP_LENGTH = 64;
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

interface ParsedIp {
  family: 4 | 6;
  value: bigint;
  canonical: string;
}

function formatIpv4(value: bigint): string {
  return [
    Number((value >> 24n) & 0xffn),
    Number((value >> 16n) & 0xffn),
    Number((value >> 8n) & 0xffn),
    Number(value & 0xffn),
  ].join(".");
}

function parseIpv4ToBigInt(ip: string): bigint | null {
  if (isIP(ip) !== 4) return null;
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    const octet = Number.parseInt(part, 10);
    if (!Number.isFinite(octet) || octet < 0 || octet > 255) return null;
    value = (value << 8n) | BigInt(octet);
  }
  return value;
}

function parseIpv6ToBigInt(ip: string): bigint | null {
  if (isIP(ip) !== 6) return null;
  let normalized = ip.toLowerCase();

  // Convert IPv4-embedded suffix (e.g. ::ffff:192.0.2.1) into two 16-bit hex groups.
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes(".")) {
    const v4 = parseIpv4ToBigInt(normalized.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = ((v4 >> 16n) & 0xffffn).toString(16);
    const lo = (v4 & 0xffffn).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];

  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  } else {
    if (left.length !== 8) return null;
    groups = left;
  }

  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    value = (value << 16n) | BigInt(Number.parseInt(group, 16));
  }
  return value;
}

function formatIpv6Full(value: bigint): string {
  const groups: string[] = [];
  for (let shift = 112n; shift >= 0n; shift -= 16n) {
    groups.push(((value >> shift) & 0xffffn).toString(16));
  }
  return groups.join(":");
}

export function parseIpAddress(raw: string | undefined): ParsedIp | null {
  if (!raw) return null;
  let candidate = raw.trim();
  if (!candidate || candidate.length > MAX_IP_LENGTH) return null;
  if (candidate.startsWith("[") && candidate.endsWith("]")) {
    candidate = candidate.slice(1, -1);
  }
  const family = isIP(candidate);
  if (family === 4) {
    const v4 = parseIpv4ToBigInt(candidate);
    if (v4 === null) return null;
    return { family: 4, value: v4, canonical: formatIpv4(v4) };
  }
  if (family === 6) {
    const v6 = parseIpv6ToBigInt(candidate);
    if (v6 === null) return null;
    // Unwrap IPv4-mapped IPv6 (::ffff:a.b.c.d) to canonical IPv4 so both forms share one identity.
    if (v6 >> 32n === 0xffffn) {
      const v4 = v6 & 0xffffffffn;
      return { family: 4, value: v4, canonical: formatIpv4(v4) };
    }
    return { family: 6, value: v6, canonical: v6 === 1n ? "::1" : formatIpv6Full(v6) };
  }
  return null;
}

/**
 * Normalize a valid IP address into a rate-limiting / concurrency bucket key:
 * - IPv4 (including IPv4-mapped IPv6): exact canonical IPv4 address
 * - IPv6 loopback (`::1`): `"::1"`
 * - Other IPv6 addresses: aggregated to their `/64` prefix to prevent `/64` rotation bypasses
 */
export function normalizeIpForRateLimit(raw: string | undefined): string | null {
  const parsed = parseIpAddress(raw);
  if (!parsed) return null;
  if (parsed.family === 4) {
    return parsed.canonical;
  }
  if (parsed.value === 1n) {
    return "::1";
  }
  const g0 = ((parsed.value >> 112n) & 0xffffn).toString(16);
  const g1 = ((parsed.value >> 96n) & 0xffffn).toString(16);
  const g2 = ((parsed.value >> 80n) & 0xffffn).toString(16);
  const g3 = ((parsed.value >> 64n) & 0xffffn).toString(16);
  return `${g0}:${g1}:${g2}:${g3}::/64`;
}

interface CidrRule {
  family: 4 | 6;
  value: bigint;
  prefix: number;
}

function parseCidrRule(raw: string): CidrRule | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const slashIdx = trimmed.indexOf("/");
  const ipPart = slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx).trim();
  const prefixPart = slashIdx === -1 ? null : trimmed.slice(slashIdx + 1).trim();

  let rawCandidate = ipPart;
  if (rawCandidate.startsWith("[") && rawCandidate.endsWith("]")) {
    rawCandidate = rawCandidate.slice(1, -1);
  }
  const rawFamily = isIP(rawCandidate);
  const parsed = parseIpAddress(rawCandidate);
  if (!parsed) return null;

  const maxBits = parsed.family === 4 ? 32 : 128;
  if (prefixPart === null) {
    return { family: parsed.family, value: parsed.value, prefix: maxBits };
  }
  if (!/^\d+$/.test(prefixPart)) return null;
  let prefix = Number.parseInt(prefixPart, 10);

  // Adjust prefix if an IPv4-mapped IPv6 CIDR (e.g. ::ffff:127.0.0.0/104) was unwrapped to IPv4.
  if (rawFamily === 6 && parsed.family === 4) {
    if (prefix < 96 || prefix > 128) return null;
    prefix -= 96;
  }
  if (!Number.isFinite(prefix) || prefix < 0 || prefix > maxBits) return null;

  return { family: parsed.family, value: parsed.value, prefix };
}

export function createIpMatcher(
  entries: readonly string[],
): (rawIp: string | undefined) => boolean {
  const rules: CidrRule[] = [];
  for (const entry of entries) {
    const rule = parseCidrRule(entry);
    if (rule) rules.push(rule);
  }
  return (rawIp: string | undefined): boolean => {
    const parsed = parseIpAddress(rawIp);
    if (!parsed) return false;
    for (const rule of rules) {
      if (rule.family !== parsed.family) continue;
      if (rule.prefix === 0) return true;
      const bits = rule.family === 4 ? 32 : 128;
      const shift = BigInt(bits - rule.prefix);
      if (parsed.value >> shift === rule.value >> shift) {
        return true;
      }
    }
    return false;
  };
}

function resolveSocketIp(c: Context, override?: string | null): ParsedIp | null {
  if (override !== undefined) {
    return override ? parseIpAddress(override) : null;
  }
  try {
    const info = getConnInfo(c);
    return parseIpAddress(info.remote.address);
  } catch {
    // Non-Node test environments (e.g. app.request()) do not attach a TCP socket.
    return null;
  }
}

export function isTrustedProxyRequest(
  c: Context,
  options: {
    trustProxy: boolean;
    trustedProxyIps?: readonly string[];
    socketIp?: string | null;
  },
): boolean {
  if (!options.trustProxy) return false;
  const socketPeer = resolveSocketIp(c, options.socketIp);
  // In unit tests without a TCP socket, trustProxy=true enables proxy header parsing.
  if (!socketPeer) return true;
  const allowedProxies =
    options.trustedProxyIps && options.trustedProxyIps.length > 0
      ? options.trustedProxyIps
      : DEFAULT_TRUSTED_PROXY_IPS;
  return createIpMatcher(allowedProxies)(socketPeer.canonical);
}

export function getClientIp(
  c: Context,
  optionsOrTrustProxy: ClientIpOptions | boolean,
  trustedProxyHopsArg = 1,
): string {
  const options: ClientIpOptions =
    typeof optionsOrTrustProxy === "boolean"
      ? { trustProxy: optionsOrTrustProxy, trustedProxyHops: trustedProxyHopsArg }
      : optionsOrTrustProxy;

  const socketPeer = resolveSocketIp(c, options.socketIp);
  const trustedProxy = isTrustedProxyRequest(c, options);

  if (trustedProxy) {
    const xff = c.req.header("x-forwarded-for");
    if (xff !== undefined) {
      // Pick the rightmost untrusted IP appended by the trusted proxy chain
      // without dropping malformed hops first (prevents index shift into spoofed entries).
      const hops = xff
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      if (hops.length > 0) {
        const rawHops = options.trustedProxyHops ?? 1;
        const safeHops = Number.isFinite(rawHops) ? Math.max(1, Math.floor(rawHops)) : 1;
        const idx = Math.max(0, hops.length - safeHops);
        const bucketKey = normalizeIpForRateLimit(hops[idx]);
        if (bucketKey) return bucketKey;
      }
    } else {
      const realIpKey = normalizeIpForRateLimit(c.req.header("x-real-ip"));
      if (realIpKey) return realIpKey;
    }
  }

  if (socketPeer) {
    return normalizeIpForRateLimit(socketPeer.canonical) ?? "local";
  }

  return "local";
}

interface ParsedHostHeader {
  host: string;
  hostname: string;
  port: string;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function parseHostHeader(raw: string | undefined, allowBareIpv6 = false): ParsedHostHeader | null {
  if (!raw) return null;
  let trimmed = raw.trim().toLowerCase();
  if (!trimmed || /[\s/\\@]/.test(trimmed) || hasControlChars(trimmed)) {
    return null;
  }
  if (allowBareIpv6 && isIP(trimmed) === 6) {
    trimmed = `[${trimmed}]`;
  }
  try {
    const parsed = new URL(`http://${trimmed}`);
    if (!parsed.hostname || parsed.pathname !== "/" || parsed.search || parsed.hash) {
      return null;
    }
    return {
      host: parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname,
      hostname: parsed.hostname,
      port: parsed.port,
    };
  } catch {
    return null;
  }
}

/**
 * Validate the request `Host` header against an allowlist to mitigate DNS rebinding attacks.
 *
 * When `allowedHosts` is non-empty:
 * - An entry containing a port (e.g. `localhost:8000` or `[::1]:8000`) matches exact `host:port`.
 * - An entry without a port (e.g. `translate.example.com` or `localhost`) matches any port for that hostname.
 * - Loopback `GET`/`HEAD` requests to `<basePath>/api/health` are always permitted so container health checks work.
 */
export function isAllowedHost(
  c: Context,
  options: {
    allowedHosts: readonly string[];
    healthPath?: string;
  },
): { allowed: true } | { allowed: false; reason: string } {
  if (options.allowedHosts.length === 0) {
    return { allowed: true };
  }

  const hostHeader = c.req.header("host");
  const parsedHost = parseHostHeader(hostHeader);
  if (!parsedHost) {
    return { allowed: false, reason: "Invalid or missing Host header." };
  }

  // Always allow local container/systemd loopback health probes
  if (
    options.healthPath &&
    c.req.path === options.healthPath &&
    (c.req.method === "GET" || c.req.method === "HEAD") &&
    LOOPBACK_HOSTNAMES.has(parsedHost.hostname)
  ) {
    return { allowed: true };
  }

  for (const rawRule of options.allowedHosts) {
    const rule = parseHostHeader(rawRule, true);
    if (!rule) continue;
    if (rule.port) {
      if (parsedHost.host === rule.host) {
        return { allowed: true };
      }
    } else if (parsedHost.hostname === rule.hostname) {
      return { allowed: true };
    }
  }

  return { allowed: false, reason: "Host header is not allowed." };
}

export function isJsonContentType(contentType: string | undefined): boolean {
  if (!contentType) return false;
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return mediaType === "application/json";
}

function resolveRequestProtocol(
  c: Context,
  options: {
    trustProxy: boolean;
    trustedProxyIps?: readonly string[];
    socketIp?: string | null;
  },
): "http:" | "https:" {
  if (isTrustedProxyRequest(c, options)) {
    const forwardedProto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
    if (forwardedProto === "https") return "https:";
    if (forwardedProto === "http") return "http:";
  }
  try {
    const protocol = new URL(c.req.url).protocol;
    if (protocol === "https:") return "https:";
  } catch {
    // fallback to http:
  }
  return "http:";
}

export function isSameOriginOrAllowed(
  c: Context,
  options: {
    corsAllowedOrigins: readonly string[];
    corsAllowAllOrigins: boolean;
    trustProxy: boolean;
    trustedProxyIps?: readonly string[];
    socketIp?: string | null;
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

    const hostHeader = c.req.header("host")?.trim().toLowerCase();
    // Fail closed when Origin is present without a Host header to compare against.
    if (!hostHeader) {
      return { allowed: false, reason: "Missing Host header." };
    }

    const originHost = parsedOrigin.host.toLowerCase();
    // Compare against the request Host header (preserved by reverse proxies)
    // rather than client-spoofable X-Forwarded-Host headers.
    if (originHost !== hostHeader) {
      return { allowed: false, reason: "Cross-origin requests are not allowed." };
    }

    const expectedProtocol = resolveRequestProtocol(c, options);
    if (parsedOrigin.protocol !== expectedProtocol) {
      return { allowed: false, reason: "Cross-origin scheme mismatch is not allowed." };
    }
  }

  return { allowed: true };
}

interface SlidingRateBucket {
  windowStart: number;
  currentCount: number;
  prevCount: number;
}

/**
 * Memory-bounded sliding window counter rate limiter.
 *
 * Uses weighted interpolation between the previous and current windows to prevent
 * 2x boundary bursts while keeping O(1) state per client key.
 */
export class SlidingWindowRateLimiter implements RateLimitStore {
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly now: () => number;
  private readonly buckets = new Map<string, SlidingRateBucket>();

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

    if (!existing || currentTime - existing.windowStart >= this.windowMs * 2) {
      if (this.buckets.size >= MAX_TRACKED_IPS) {
        this.prune(currentTime);
      }
      this.buckets.set(key, {
        windowStart: currentTime,
        currentCount: 1,
        prevCount: 0,
      });
      return { allowed: true };
    }

    // Advance by one window when the current window has rolled over
    if (currentTime - existing.windowStart >= this.windowMs) {
      existing.prevCount = existing.currentCount;
      existing.currentCount = 0;
      existing.windowStart += this.windowMs;
    }

    const elapsedInWindow = Math.max(0, currentTime - existing.windowStart);
    const prevWeight = Math.max(0, (this.windowMs - elapsedInWindow) / this.windowMs);
    const effectiveCount = existing.prevCount * prevWeight + existing.currentCount;

    if (effectiveCount >= this.maxRequests) {
      let waitMs: number;
      if (existing.prevCount <= 0) {
        waitMs = this.windowMs - elapsedInWindow;
      } else {
        // Solve: prevCount * ((windowMs - t) / windowMs) + currentCount < maxRequests
        const allowedFromPrev = Math.max(0, this.maxRequests - existing.currentCount);
        const requiredElapsed = this.windowMs * (1 - allowedFromPrev / existing.prevCount) + 1;
        waitMs = Math.max(1, requiredElapsed - elapsedInWindow);
        if (existing.currentCount >= this.maxRequests) {
          waitMs = this.windowMs - elapsedInWindow;
        }
      }
      const retryAfterSeconds = Math.max(1, Math.ceil(waitMs / 1000));
      return { allowed: false, retryAfterSeconds };
    }

    existing.currentCount += 1;
    return { allowed: true };
  }

  private prune(currentTime: number): void {
    for (const [k, bucket] of this.buckets) {
      if (currentTime - bucket.windowStart >= this.windowMs * 2) {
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

/** Backwards-compatible alias for SlidingWindowRateLimiter. */
export const FixedWindowRateLimiter = SlidingWindowRateLimiter;

export class StreamConcurrencyLimiter implements ConcurrencyLimitStore {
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
