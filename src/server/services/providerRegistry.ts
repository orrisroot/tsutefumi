/**
 * Backend-only registry for OpenAI-compatible LLM provider and speech service configurations.
 *
 * Sensitive connection details (base_url, api_key, extra_headers) and real
 * upstream model IDs live exclusively on the backend via `providers.json`
 * (or LLM_PROVIDERS_FILE / LLM_PROVIDERS_JSON) and are never exposed to
 * frontend clients.
 */

import { readFile, stat } from "node:fs/promises";
import { DEFAULT_INPUT_MODALITIES, DEFAULT_OUTPUT_MODALITIES } from "../../shared/constants.ts";
import type { ApiErrorCode, LLMProvider, ModelModality } from "../../shared/types.ts";
import type { StructuredLogger } from "./logger.ts";
import { generateOpaqueModelId, isOpaqueModelId, resolveModelIdSecret } from "./opaqueModelIds.ts";
import {
  emitConfigWarn,
  type ModelRequestSettings,
  type ProviderConfig,
  type ProviderModelVariant,
  parseProviderEntries,
} from "./providerConfig.ts";
import { NO_SPEECH, parseSpeechConfig, type SpeechConfig } from "./speechConfig.ts";

/** Everything `providers.json` defines. */
export interface BackendConfig {
  readonly providers: readonly ProviderConfig[];
  readonly speech: SpeechConfig;
}

const EMPTY_CONFIG: BackendConfig = { providers: [], speech: NO_SPEECH };

export interface ProviderRegistryOptions {
  /** Parsed content of a providers file (useful for programmatic config / tests). */
  providers?: unknown;
  /** JSON string containing provider definitions (e.g. from LLM_PROVIDERS_JSON). */
  providersJson?: string;
  /** Path to JSON file containing provider definitions (hot-reloaded on mtime/size/inode change). */
  providersFile?: string;
  /** Optional dedicated HMAC secret for stable opaque model IDs across restarts/replicas. */
  modelIdSecret?: string;
  /** Optional structured logger for configuration warnings/errors. */
  logger?: StructuredLogger;
}

export interface ResolvedProviderModel {
  provider: ProviderConfig;
  model: string;
  publicModel: string;
  displayName: string;
  settings: ModelRequestSettings;
  /** Configured modalities, or the discovery-inferred hint for discovered models. */
  inputModalities: readonly ModelModality[];
  outputModalities: readonly ModelModality[];
}

export class ProviderResolutionError extends Error {
  readonly code: ApiErrorCode;
  constructor(message: string, code: ApiErrorCode) {
    super(message);
    this.name = "ProviderResolutionError";
    this.code = code;
  }
}

const MAX_JSON_CACHE_ENTRIES = 16;
const MAX_FILE_CACHE_ENTRIES = 64;

function emitConfigError(logger: StructuredLogger | undefined, message: string): void {
  if (logger) {
    logger.error("providers.config_error", { detail: message });
  } else {
    console.error(message);
  }
}

/**
 * Resolve the client-facing opaque ID for a real upstream model ID.
 *
 * Configured variants win. Discovered models without a configured variant
 * receive a deterministic HMAC-derived opaque ID.
 */
export function toPublicModelId(provider: ProviderConfig, realModelId: string): string {
  const real = realModelId.trim();
  if (!real) return "";

  const variant = provider.modelVariants.find((item) => item.realModelId === real);
  if (variant) return variant.publicModelId;

  return generateOpaqueModelId(resolveModelIdSecret(provider.modelIdSecret), provider.id, real);
}

/**
 * Resolve a safe client-facing model label for redacting upstream errors.
 */
export function toPublicModelLabel(provider: ProviderConfig, realModelId: string): string {
  const real = realModelId.trim();
  if (!real) return "";

  const variant = provider.modelVariants.find((item) => item.realModelId === real);
  if (variant) return variant.modelDisplayName;

  return generateOpaqueModelId(resolveModelIdSecret(provider.modelIdSecret), provider.id, real);
}

/**
 * Resolve a safe public model name for telemetry/metrics output.
 */
export function toPublicMetricsModelName(
  provider: ProviderConfig,
  recordedModelKey: string,
): string {
  const key = recordedModelKey.trim();
  if (!key) return "";

  const byPublic = provider.modelVariants.find((item) => item.publicModelId === key);
  if (byPublic) return byPublic.displayName;

  if (isOpaqueModelId(key)) return key;

  return generateOpaqueModelId(resolveModelIdSecret(provider.modelIdSecret), provider.id, key);
}

export function toPublicProvider(provider: ProviderConfig): LLMProvider {
  return {
    id: provider.id,
    name: provider.name,
    description: provider.description,
    default_model: provider.defaultPublicModelId,
    models: provider.modelVariants.map((variant) => ({
      id: variant.publicModelId,
      name: variant.displayName,
      owned_by: "",
      input: [...variant.inputModalities],
      output: [...variant.outputModalities],
    })),
    discover_models: provider.discoverModels,
    is_default: provider.isDefault,
  };
}

interface FileCacheEntry {
  mtimeMs: number;
  size: number;
  ino: number;
  secret: string;
  config: BackendConfig;
}

const fileCaches = new Map<string, FileCacheEntry>();
const jsonCaches = new Map<string, BackendConfig>();

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V, maxEntries: number): void {
  if (!cache.has(key) && cache.size >= maxEntries) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
  cache.set(key, value);
}

export function clearProviderCache(filePath?: string): void {
  if (filePath) {
    fileCaches.delete(filePath);
    return;
  }
  fileCaches.clear();
  jsonCaches.clear();
}

/**
 * Parses the content of `providers.json`: a bare array of providers, or an object with
 * `providers` and, for voice input and reading aloud, `speech`.
 */
export function parseBackendConfig(
  raw: unknown,
  options?: { modelIdSecret?: string; logger?: StructuredLogger },
): BackendConfig {
  if (Array.isArray(raw)) {
    return { providers: parseProviderEntries(raw, options), speech: NO_SPEECH };
  }
  if (!raw || typeof raw !== "object" || !("providers" in raw)) {
    emitConfigWarn(
      options?.logger,
      'LLM provider config must be a JSON array, or an object with a "providers" array.',
    );
    return EMPTY_CONFIG;
  }
  return {
    providers: parseProviderEntries(raw.providers, options),
    speech: parseSpeechConfig("speech" in raw ? raw.speech : undefined, options?.logger),
  };
}

function loadFromJsonString(
  envJson: string,
  secret: string,
  logger?: StructuredLogger,
): BackendConfig {
  const cacheKey = `${secret}\0${envJson}`;
  const cached = jsonCaches.get(cacheKey);
  if (cached) return cached;

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(envJson);
  } catch {
    // Never log raw JSON.parse error details because LLM_PROVIDERS_JSON may contain API keys.
    emitConfigError(logger, "Failed to parse LLM_PROVIDERS_JSON: invalid JSON syntax.");
    return EMPTY_CONFIG;
  }

  const config = parseBackendConfig(parsedRaw, { modelIdSecret: secret, logger });
  setBoundedCache(jsonCaches, cacheKey, config, MAX_JSON_CACHE_ENTRIES);
  return config;
}

/**
 * The backend configuration: `providers` (tests), else LLM_PROVIDERS_JSON, else the providers
 * file, which is re-read only when its mtime, size or inode changes. Never blocks the event loop.
 */
async function loadBackendConfig(options: ProviderRegistryOptions): Promise<BackendConfig> {
  const secret = resolveModelIdSecret(options.modelIdSecret);
  if (options.providers !== undefined) {
    return parseBackendConfig(options.providers, {
      modelIdSecret: secret,
      logger: options.logger,
    });
  }

  const envJson = (options.providersJson ?? "").trim();
  if (envJson) {
    return loadFromJsonString(envJson, secret, options.logger);
  }

  const filePath = (options.providersFile ?? "").trim();
  if (!filePath) {
    return EMPTY_CONFIG;
  }

  let mtimeMs: number;
  let size: number;
  let ino: number;
  try {
    const info = await stat(filePath);
    mtimeMs = info.mtimeMs;
    size = info.size;
    ino = info.ino;
  } catch {
    fileCaches.delete(filePath);
    return EMPTY_CONFIG;
  }

  const cached = fileCaches.get(filePath);
  if (
    cached &&
    cached.mtimeMs === mtimeMs &&
    cached.size === size &&
    cached.ino === ino &&
    cached.secret === secret
  ) {
    return cached.config;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(filePath, "utf-8"));
  } catch {
    emitConfigError(options.logger, `Failed to read or parse LLM providers file (${filePath}).`);
    if (cached && cached.secret === secret) {
      return cached.config;
    }
    return EMPTY_CONFIG;
  }

  const config = parseBackendConfig(raw, { modelIdSecret: secret, logger: options.logger });
  setBoundedCache(
    fileCaches,
    filePath,
    { mtimeMs, size, ino, secret, config },
    MAX_FILE_CACHE_ENTRIES,
  );
  return config;
}

export async function loadProvidersAsync(
  options: ProviderRegistryOptions,
): Promise<ProviderConfig[]> {
  return [...(await loadBackendConfig(options)).providers];
}

export async function loadSpeechConfigAsync(
  options: ProviderRegistryOptions,
): Promise<SpeechConfig> {
  return (await loadBackendConfig(options)).speech;
}

function selectProviderFromList(
  providers: readonly ProviderConfig[],
  providerId?: string | null,
): ProviderConfig | null {
  if (providers.length === 0) {
    return null;
  }
  // Treat null, undefined, or empty string as "use default provider",
  // while whitespace-only explicit IDs (e.g. from /providers/%20/models) return null.
  if (providerId === undefined || providerId === null || providerId === "") {
    return providers.find((p) => p.isDefault) ?? providers[0] ?? null;
  }
  const pid = providerId.trim();
  if (!pid) {
    return null;
  }
  return providers.find((p) => p.id === pid) ?? null;
}

export async function getProviderAsync(
  options: ProviderRegistryOptions,
  providerId?: string | null,
): Promise<ProviderConfig | null> {
  return selectProviderFromList(await loadProvidersAsync(options), providerId);
}

/**
 * The provider a request asked for (the default one for an empty ID), or a
 * ProviderResolutionError saying why there is none.
 */
export async function requireProviderAsync(
  options: ProviderRegistryOptions,
  providerId?: string | null,
): Promise<ProviderConfig> {
  const pid = (providerId ?? "").trim() || null;
  const provider = await getProviderAsync(options, pid);
  if (provider) return provider;
  if (pid) {
    throw new ProviderResolutionError(
      "The specified LLM provider was not found.",
      "provider_not_found",
    );
  }
  throw new ProviderResolutionError(
    "No LLM providers are configured on the backend. Please ask an administrator to check providers.json.",
    "no_providers",
  );
}

export function resolveModelForProvider(
  provider: ProviderConfig,
  requestedModel = "",
  discoveredModels?: ReadonlyMap<string, string> | null,
  discoveredInputModalities?: ReadonlyMap<string, readonly ModelModality[]> | null,
): ResolvedProviderModel {
  const requested = (requestedModel || "").trim();
  const publicToVariant = new Map<string, ProviderModelVariant>();
  for (const variant of provider.modelVariants) {
    publicToVariant.set(variant.publicModelId, variant);
  }

  let variant: ProviderModelVariant | null = null;
  if (requested) {
    variant = publicToVariant.get(requested) ?? null;

    if (!variant && discoveredModels) {
      const realId = discoveredModels.get(requested);
      if (realId) {
        variant = {
          realModelId: realId,
          publicModelId: requested,
          displayName: requested,
          modelDisplayName: requested,
          settings: {},
          inputModalities: discoveredInputModalities?.get(requested) ?? [
            ...DEFAULT_INPUT_MODALITIES,
          ],
          outputModalities: [...DEFAULT_OUTPUT_MODALITIES],
        };
      }
    }
  } else {
    variant =
      provider.modelVariants.find((item) => item.publicModelId === provider.defaultPublicModelId) ??
      provider.modelVariants[0] ??
      null;
  }

  if (!variant) {
    if (!requested) {
      throw new ProviderResolutionError(
        `No model is selected for provider "${provider.name}". Please select a model from the header.`,
        "model_not_selected",
      );
    }
    throw new ProviderResolutionError(
      `Model "${requested}" is not allowed for provider "${provider.name}".`,
      "model_not_allowed",
    );
  }

  return {
    provider,
    model: variant.realModelId,
    publicModel: variant.publicModelId,
    displayName: variant.displayName,
    settings: variant.settings,
    inputModalities: variant.inputModalities,
    outputModalities: variant.outputModalities,
  };
}

export async function resolveProviderAndModelAsync(
  options: ProviderRegistryOptions,
  providerId?: string | null,
  requestedModel = "",
  discoveredModels?: ReadonlyMap<string, string> | null,
  discoveredInputModalities?: ReadonlyMap<string, readonly ModelModality[]> | null,
): Promise<ResolvedProviderModel> {
  const provider = await requireProviderAsync(options, providerId);
  return resolveModelForProvider(
    provider,
    requestedModel,
    discoveredModels,
    discoveredInputModalities,
  );
}
