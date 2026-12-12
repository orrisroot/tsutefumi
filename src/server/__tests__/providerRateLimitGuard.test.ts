import { describe, expect, it } from "vitest";
import { parseRetryAfterSeconds } from "../services/llmErrors.ts";
import type { ProviderConfig } from "../services/providerConfig.ts";
import { ProviderRateLimitGuard } from "../services/providerRateLimitGuard.ts";

function provider(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id: "test-provider",
    name: "Test Provider",
    baseUrl: "https://llm.example.test/v1",
    apiKey: "",
    description: "",
    defaultModel: "test-model",
    defaultPublicModelId: "m_0123456789abcdef",
    models: ["test-model"],
    modelVariants: [
      {
        realModelId: "test-model",
        publicModelId: "m_0123456789abcdef",
        displayName: "Test Model",
        modelDisplayName: "Test Model",
        settings: {},
        inputModalities: ["text"],
        outputModalities: ["text"],
      },
    ],
    discoverModels: false,
    promptCacheKey: true,
    includeUsage: true,
    temperature: 0.3,
    maxTokens: null,
    qaMaxTokens: null,
    timeoutSeconds: 120,
    rateLimitCooldownSeconds: 60,
    extraHeaders: {},
    isDefault: true,
    ...overrides,
  };
}

describe("parseRetryAfterSeconds", () => {
  it("parses delta seconds and HTTP dates", () => {
    expect(parseRetryAfterSeconds("30")).toBe(30);
    expect(parseRetryAfterSeconds("0")).toBe(0);

    const now = Date.parse("2026-12-07T00:00:00Z");
    expect(parseRetryAfterSeconds("Mon, 07 Dec 2026 00:00:45 GMT", now)).toBe(45);
    expect(parseRetryAfterSeconds("Mon, 07 Dec 2026 00:00:00 GMT", now)).toBe(0);
  });

  it("returns null for missing or malformed values", () => {
    expect(parseRetryAfterSeconds(null)).toBeNull();
    expect(parseRetryAfterSeconds("")).toBeNull();
    expect(parseRetryAfterSeconds("not-a-date")).toBeNull();
  });
});

describe("ProviderRateLimitGuard", () => {
  it("blocks a provider for the configured cooldown and expires automatically", () => {
    let now = 1_000_000;
    const guard = new ProviderRateLimitGuard({ now: () => now });
    const target = provider();

    expect(guard.check(target)).toBeNull();

    const block = guard.record(target);
    expect(block).toEqual({ retryAfterSeconds: 60, reason: "upstream_rate_limited" });
    expect(guard.check(target)).toEqual({
      retryAfterSeconds: 60,
      reason: "upstream_rate_limited",
    });

    now += 30_000;
    expect(guard.check(target)).toEqual({
      retryAfterSeconds: 30,
      reason: "upstream_rate_limited",
    });

    now += 31_000;
    expect(guard.check(target)).toBeNull();
  });

  it("honours a positive Retry-After value and clamps it to the maximum", () => {
    let now = 1_000_000;
    const guard = new ProviderRateLimitGuard({ now: () => now, maxCooldownSeconds: 120 });
    const target = provider();

    expect(guard.record(target, 45)).toEqual({
      retryAfterSeconds: 45,
      reason: "upstream_rate_limited",
    });

    now += 10_000;
    expect(guard.check(target)?.retryAfterSeconds).toBe(35);

    expect(guard.record(target, 9999)).toEqual({
      retryAfterSeconds: 120,
      reason: "upstream_rate_limited",
    });
  });

  it("does not shorten an active cooldown", () => {
    let now = 1_000_000;
    const guard = new ProviderRateLimitGuard({ now: () => now });
    const target = provider();

    guard.record(target, 120);
    now += 10_000;
    expect(guard.record(target, 5)?.retryAfterSeconds).toBe(110);
    expect(guard.check(target)?.retryAfterSeconds).toBe(110);
  });

  it("disables blocking when the provider cooldown is zero", () => {
    const guard = new ProviderRateLimitGuard({ now: () => 1_000_000 });
    const target = provider({ rateLimitCooldownSeconds: 0 });

    expect(guard.record(target, null)).toBeNull();
    expect(guard.check(target)).toBeNull();
  });

  it("keeps providers and endpoints independent", () => {
    const now = 1_000_000;
    const guard = new ProviderRateLimitGuard({ now: () => now });
    const first = provider({ id: "first" });
    const second = provider({ id: "second" });
    const firstNewEndpoint = provider({ id: "first", baseUrl: "https://new.example.test/v1" });

    guard.record(first, 30);

    expect(guard.check(first)).not.toBeNull();
    expect(guard.check(second)).toBeNull();
    expect(guard.check(firstNewEndpoint)).toBeNull();

    guard.clear(first);
    expect(guard.check(first)).toBeNull();
  });

  it("isolates per-model scopes on the same provider and caps default cooldown at 300s", () => {
    let now = 1_000_000;
    const guard = new ProviderRateLimitGuard({ now: () => now });
    const target = provider();

    const capped = guard.record(target, 7200, undefined, "model-a");
    expect(capped).toEqual({ retryAfterSeconds: 300, reason: "upstream_rate_limited" });
    expect(guard.check(target, "model-a")?.retryAfterSeconds).toBe(300);
    expect(guard.check(target, "model-b")).toBeNull();
    expect(guard.check(target, "__models__")).toBeNull();

    now += 301_000;
    expect(guard.check(target, "model-a")).toBeNull();
  });
});
