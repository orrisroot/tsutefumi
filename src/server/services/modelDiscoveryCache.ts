/**
 * Singleflight short-TTL cache for upstream `/v1/models` discovery,
 * paired with client-facing model ID redaction helpers.
 */

import { modelInputModalities } from "../../shared/modalities.ts";
import type { ModelInfo, ModelModality } from "../../shared/types.ts";
import type { CooldownBlock, CooldownStore } from "../stores/interfaces.ts";
import type { FetchModelsParams } from "./llmClient.ts";
import { LLMClientError } from "./llmErrors.ts";
import type { StructuredLogger } from "./logger.ts";
import type { ProviderConfig } from "./providerConfig.ts";
import { toPublicModelId, toPublicModelLabel } from "./providerRegistry.ts";
import type { TelemetryCollector } from "./telemetry.ts";

export const MODELS_DISCOVERY_RATE_LIMIT_SCOPE = "__models__";

const DISCOVERED_MODELS_TTL_MS = 5 * 60 * 1000;
const MAX_DISCOVERED_CACHE_ENTRIES = 128;

export interface DiscoveredCacheEntry {
  /** The upstream model list as fetched, served again until the entry expires. */
  models: ModelInfo[];
  ids: Set<string>;
  publicToReal: Map<string, string>;
  /** Discovery-inferred input modalities by public model ID (discovered models only). */
  inputModalitiesByPublicId: Map<string, ModelModality[]>;
  expiresAt: number;
}

export function buildRateLimitMessage(
  provider: Pick<ProviderConfig, "name">,
  block: CooldownBlock,
): string {
  return `Provider "${provider.name}" is temporarily rate-limited. Please try again in ${block.retryAfterSeconds} seconds.`;
}

export function redactRealModelId(text: string, realModelId: string, replacement: string): string {
  if (!realModelId || realModelId === replacement) {
    return text;
  }
  return text.split(realModelId).join(replacement);
}

export function redactProviderModelIds(
  provider: ProviderConfig,
  text: string,
  skipRealModelId?: string,
  extraRealModelIds?: Iterable<string> | null,
): string {
  let redacted = text;
  const uniqueIds = new Set<string>(provider.models);
  if (extraRealModelIds) {
    for (const id of extraRealModelIds) {
      if (id) uniqueIds.add(id);
    }
  }
  const realModelIds = [...uniqueIds]
    .filter((realModelId) => realModelId && realModelId !== skipRealModelId)
    .sort((a, b) => b.length - a.length);
  for (const realModelId of realModelIds) {
    redacted = redactRealModelId(redacted, realModelId, toPublicModelLabel(provider, realModelId));
  }
  return redacted;
}

export interface ModelDiscoveryCacheOptions {
  fetchModels: (params: FetchModelsParams) => Promise<ModelInfo[]>;
  rateLimitGuard: CooldownStore;
  telemetry: TelemetryCollector;
  logger: StructuredLogger;
  ttlMs?: number;
}

export class ModelDiscoveryCache {
  private readonly fetchModels: (params: FetchModelsParams) => Promise<ModelInfo[]>;
  private readonly rateLimitGuard: CooldownStore;
  private readonly telemetry: TelemetryCollector;
  private readonly logger: StructuredLogger;
  private readonly ttlMs: number;
  private readonly cache = new Map<string, DiscoveredCacheEntry>();
  private readonly inFlight = new Map<string, Promise<ModelInfo[]>>();

  constructor(options: ModelDiscoveryCacheOptions) {
    this.fetchModels = options.fetchModels;
    this.rateLimitGuard = options.rateLimitGuard;
    this.telemetry = options.telemetry;
    this.logger = options.logger;
    this.ttlMs = options.ttlMs ?? DISCOVERED_MODELS_TTL_MS;
  }

  private cacheKey(provider: ProviderConfig): string {
    return `${provider.id}\0${provider.baseUrl}\0${provider.modelIdSecret ?? ""}`;
  }

  getCached(provider: ProviderConfig): DiscoveredCacheEntry | null {
    const key = this.cacheKey(provider);
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() >= entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    return entry;
  }

  setCached(provider: ProviderConfig, models: readonly ModelInfo[]): DiscoveredCacheEntry {
    const key = this.cacheKey(provider);
    if (!this.cache.has(key) && this.cache.size >= MAX_DISCOVERED_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }

    const configuredRealModels = new Set(
      provider.modelVariants.map((variant) => variant.realModelId),
    );
    const ids = new Set<string>();
    const publicToReal = new Map<string, string>();
    const inputModalitiesByPublicId = new Map<string, ModelModality[]>();
    for (const item of models) {
      const realId = item.id.trim();
      if (!realId) continue;
      ids.add(realId);
      if (configuredRealModels.has(realId)) continue;
      const publicId = toPublicModelId(provider, realId);
      if (publicId && !publicToReal.has(publicId)) {
        publicToReal.set(publicId, realId);
        inputModalitiesByPublicId.set(publicId, modelInputModalities(item));
      }
    }

    const entry: DiscoveredCacheEntry = {
      models: models.map((item) => ({ ...item })),
      ids,
      publicToReal,
      inputModalitiesByPublicId,
      expiresAt: Date.now() + this.ttlMs,
    };
    this.cache.set(key, entry);
    return entry;
  }

  /**
   * The provider's model list: the cached list while it is fresh (unless `refresh` asks for a new
   * one, as the UI's refresh button does), otherwise one shared upstream request.
   */
  discoverCached(
    provider: ProviderConfig,
    timeoutCapSeconds: number,
    options?: { refresh?: boolean },
  ): Promise<ModelInfo[]> {
    if (!options?.refresh) {
      const cached = this.getCached(provider);
      if (cached) return Promise.resolve(cached.models.map((item) => ({ ...item })));
    }
    return this.discover(provider, timeoutCapSeconds);
  }

  discover(provider: ProviderConfig, timeoutCapSeconds: number): Promise<ModelInfo[]> {
    const key = this.cacheKey(provider);
    const existing = this.inFlight.get(key);
    if (existing) {
      return existing;
    }

    const discoveryStartedAt = performance.now();
    const pending = this.fetchModels({
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      extraHeaders: provider.extraHeaders,
      timeoutSeconds: Math.min(provider.timeoutSeconds, timeoutCapSeconds),
      providerLabel: provider.name,
    })
      .then((discovered) => {
        this.setCached(provider, discovered);
        const discoveryMs = Math.round((performance.now() - discoveryStartedAt) * 10) / 10;
        this.telemetry.recordModelDiscovery({
          providerId: provider.id,
          providerName: provider.name,
          durationMs: discoveryMs,
          ok: true,
        });
        this.logger.info("llm.models.fetched", {
          provider_id: provider.id,
          model_count: discovered.length,
          duration_ms: discoveryMs,
        });
        return discovered;
      })
      .catch(async (err) => {
        const discoveryMs = Math.round((performance.now() - discoveryStartedAt) * 10) / 10;
        const errorKind = err instanceof LLMClientError ? err.errorKind : "unexpected";
        if (err instanceof LLMClientError && err.statusCode === 429) {
          const block = await this.rateLimitGuard.record(
            provider,
            err.retryAfterSeconds,
            undefined,
            MODELS_DISCOVERY_RATE_LIMIT_SCOPE,
          );
          if (block) {
            this.logger.warn("llm.provider.rate_limited", {
              provider_id: provider.id,
              provider_name: provider.name,
              retry_after_seconds: block.retryAfterSeconds,
              reason: block.reason,
              source: "models",
            });
          }
        }
        this.telemetry.recordModelDiscovery({
          providerId: provider.id,
          providerName: provider.name,
          durationMs: discoveryMs,
          ok: false,
          errorKind,
        });
        this.logger.warn("llm.models.failed", {
          provider_id: provider.id,
          error_kind: errorKind,
          duration_ms: discoveryMs,
        });
        throw err;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });

    this.inFlight.set(key, pending);
    return pending;
  }
}
