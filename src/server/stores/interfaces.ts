/**
 * Pluggable backend store and authentication interfaces.
 *
 * The default single-process server ships with zero-dependency in-memory
 * implementations (`SlidingWindowRateLimiter`, `StreamConcurrencyLimiter`,
 * `ProviderRateLimitGuard`). Multi-replica or SSO-backed deployments can inject
 * external stores (e.g. Redis / Valkey) or an `AuthProvider` via `CreateAppOptions`
 * without changing any route handler.
 */

import { createHash } from "node:crypto";
import type { Context } from "hono";
import type { ProviderConfig } from "../services/providerConfig.ts";

export type MaybePromise<T> = T | Promise<T>;

export type RateLimitDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export interface RateLimitStore {
  consume(key: string): MaybePromise<RateLimitDecision>;
}

export interface ConcurrencyLimitStore {
  acquire(key: string): MaybePromise<(() => void) | null>;
}

export interface CooldownBlock {
  readonly retryAfterSeconds: number;
  readonly reason: string;
}

/** What a cooldown needs to know about an LLM provider or a speech service. */
export type CooldownTarget = Pick<ProviderConfig, "id" | "baseUrl" | "rateLimitCooldownSeconds">;

export interface CooldownStore {
  check(provider: CooldownTarget, scope?: string): MaybePromise<CooldownBlock | null>;
  record(
    provider: CooldownTarget,
    retryAfterSeconds?: number | null,
    reason?: string,
    scope?: string,
  ): MaybePromise<CooldownBlock | null>;
  clear(provider: CooldownTarget, scope?: string): MaybePromise<void>;
}

export interface AuthPrincipal {
  /** Stable opaque or user identifier (hashed before emitting to logs). */
  readonly id: string;
  readonly displayName?: string;
}

export interface AuthProvider {
  /**
   * Resolve the authenticated user for an incoming request.
   * Return `null` for anonymous requests (or throw/reject when auth is required).
   */
  authenticate(c: Context): MaybePromise<AuthPrincipal | null>;
  /**
   * When `true`, API routes other than `/api/health` reject unauthenticated
   * requests (`authenticate(c) === null`) with HTTP 401.
   */
  readonly required?: boolean;
}

export interface ProxyHeaderAuthOptions {
  /** Reverse-proxy header carrying the authenticated user identity (e.g. `X-Auth-Request-User`). */
  userHeader: string;
  /** Optional header carrying a display name. */
  displayNameHeader?: string;
  /** Require the header to be present (reject missing identity with 401). */
  required?: boolean;
  /** Predicate verifying the request arrived from a trusted reverse proxy. */
  isTrustedProxy: (c: Context) => boolean;
}

/**
 * Create an `AuthProvider` that extracts user identity from a reverse-proxy
 * authentication header (such as oauth2-proxy `X-Auth-Request-User`, Authelia
 * `Remote-User`, or Cloudflare Access `Cf-Access-Authenticated-User-Email`),
 * strictly gated by trusted-proxy verification so clients cannot spoof identity.
 */
export function createProxyHeaderAuthProvider(options: ProxyHeaderAuthOptions): AuthProvider {
  const userHeader = options.userHeader.trim().toLowerCase();
  const displayNameHeader = options.displayNameHeader?.trim().toLowerCase();

  return {
    required: options.required ?? false,
    authenticate(c: Context): AuthPrincipal | null {
      if (!userHeader || !options.isTrustedProxy(c)) {
        return null;
      }
      const rawId = c.req.header(userHeader)?.trim();
      if (!rawId || rawId.length > 256) {
        return null;
      }
      const displayName = displayNameHeader
        ? c.req.header(displayNameHeader)?.trim().slice(0, 128) || undefined
        : undefined;
      return { id: rawId, displayName };
    },
  };
}

/** Hash a principal ID into a short non-reversible correlation token for logs. */
export function hashPrincipalId(id: string): string {
  return createHash("sha256").update(id, "utf-8").digest("hex").slice(0, 12);
}
