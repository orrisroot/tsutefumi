/**
 * In-memory per-provider/model cooldown guard for upstream HTTP 429 responses.
 *
 * When an OpenAI-compatible provider rejects a request with `429 Too Many
 * Requests`, the affected provider+model scope is skipped for a short period
 * instead of being hammered on every subsequent request. The cooldown honours
 * the upstream `Retry-After` header when present (bounded by `maxCooldownSeconds`)
 * and otherwise falls back to the provider's configured `rate_limit_cooldown_seconds`.
 */

import type { CooldownBlock, CooldownStore } from "../stores/interfaces.ts";
import type { ProviderConfig } from "./providerRegistry.ts";

export type RateLimitBlock = CooldownBlock;

export interface ProviderRateLimitGuardOptions {
  /** Injectable clock (milliseconds since epoch) for tests. */
  now?: () => number;
  /** Upper bound for any cooldown to avoid a malformed header blocking a provider indefinitely. */
  maxCooldownSeconds?: number;
}

interface BlockState {
  untilMs: number;
  reason: string;
}

export const DEFAULT_MAX_COOLDOWN_SECONDS = 300;
const DEFAULT_REASON = "upstream_rate_limited";
const MAX_TRACKED_BLOCKS = 1024;

function scopeKey(provider: ProviderConfig, scope?: string): string {
  // Include baseUrl so editing providers.json invalidates a stale cooldown,
  // and optional scope (e.g. model ID or "__models__") so one model's 429
  // does not lock out other models on the same provider.
  const normalizedScope = (scope ?? "").trim();
  return `${provider.id}\0${provider.baseUrl}\0${normalizedScope}`;
}

function normalizeCooldownSeconds(seconds: number, maxSeconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return 0;
  }
  return Math.min(Math.ceil(seconds), maxSeconds);
}

function remainingSeconds(untilMs: number, nowMs: number): number {
  return Math.max(1, Math.ceil((untilMs - nowMs) / 1000));
}

export class ProviderRateLimitGuard implements CooldownStore {
  private readonly now: () => number;
  private readonly maxCooldownSeconds: number;
  private readonly blocks = new Map<string, BlockState>();

  constructor(options?: ProviderRateLimitGuardOptions) {
    this.now = options?.now ?? (() => Date.now());
    this.maxCooldownSeconds = Math.max(
      1,
      options?.maxCooldownSeconds ?? DEFAULT_MAX_COOLDOWN_SECONDS,
    );
  }

  /** Return the active block for a provider (and optional model scope), or null when available. */
  check(provider: ProviderConfig, scope?: string): RateLimitBlock | null {
    const key = scopeKey(provider, scope);
    const block = this.blocks.get(key);
    if (!block) {
      return null;
    }

    const nowMs = this.now();
    if (nowMs >= block.untilMs) {
      this.blocks.delete(key);
      return null;
    }

    return {
      retryAfterSeconds: remainingSeconds(block.untilMs, nowMs),
      reason: block.reason,
    };
  }

  /**
   * Record an upstream 429 for a provider (and optional model scope).
   *
   * `retryAfterSeconds` takes precedence over the provider default when it is
   * a positive number. A cooldown of 0 disables blocking entirely.
   */
  record(
    provider: ProviderConfig,
    retryAfterSeconds?: number | null,
    reason = DEFAULT_REASON,
    scope?: string,
  ): RateLimitBlock | null {
    const requested =
      typeof retryAfterSeconds === "number" && retryAfterSeconds > 0
        ? retryAfterSeconds
        : provider.rateLimitCooldownSeconds;
    const cooldownSeconds = normalizeCooldownSeconds(requested, this.maxCooldownSeconds);
    if (cooldownSeconds <= 0) {
      return null;
    }

    const key = scopeKey(provider, scope);
    const nowMs = this.now();
    const untilMs = nowMs + cooldownSeconds * 1000;
    const existing = this.blocks.get(key);

    // Never shorten an active cooldown because a later probe returned a
    // smaller Retry-After value.
    if (existing && existing.untilMs >= untilMs) {
      return {
        retryAfterSeconds: remainingSeconds(existing.untilMs, nowMs),
        reason: existing.reason,
      };
    }

    if (!existing && this.blocks.size >= MAX_TRACKED_BLOCKS) {
      this.prune();
      while (this.blocks.size >= MAX_TRACKED_BLOCKS) {
        const oldestKey = this.blocks.keys().next().value;
        if (oldestKey === undefined) break;
        this.blocks.delete(oldestKey);
      }
    }

    this.blocks.set(key, { untilMs, reason });
    return { retryAfterSeconds: cooldownSeconds, reason };
  }

  /** Clear a provider/scope cooldown (useful for tests or administrative resets). */
  clear(provider: ProviderConfig, scope?: string): void {
    this.blocks.delete(scopeKey(provider, scope));
  }

  /** Drop expired entries so the map does not grow without bound. */
  prune(): void {
    const nowMs = this.now();
    for (const [key, block] of this.blocks) {
      if (nowMs >= block.untilMs) {
        this.blocks.delete(key);
      }
    }
  }
}
