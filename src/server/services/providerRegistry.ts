/**
 * Backend-only registry for OpenAI-compatible LLM provider configurations.
 *
 * Sensitive connection details (base_url, api_key, extra_headers) live exclusively
 * on the backend via `providers.json` (or LLM_PROVIDERS_FILE / LLM_PROVIDERS_JSON)
 * and are never exposed to frontend clients.
 */

import { createHmac } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { MAX_MODEL_NAME_CHARS } from "../../shared/constants.ts";
import type { LLMProvider } from "../../shared/types.ts";

/** Request settings applied only when a specific model is selected. */
export interface ModelRequestSettings {
  /** Sent as the top-level `reasoning_effort` request field. */
  readonly reasoningEffort?: string | number;
  /** Extra provider-specific request body fields (for example `enable_thinking`). */
  readonly extraBody?: Readonly<Record<string, unknown>>;
}

/** A client-facing model option that maps to one real upstream model ID. */
export interface ProviderModelVariant {
  readonly realModelId: string;
  readonly publicModelId: string;
  readonly settings: ModelRequestSettings;
}

export interface ProviderConfig {
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly description: string;
  readonly defaultModel: string;
  readonly defaultAlias: string;
  readonly models: readonly string[];
  readonly modelVariants: readonly ProviderModelVariant[];
  /** When true, unaliased models (including discovered ones) get a generated opaque ID. */
  readonly hideModelIds: boolean;
  readonly discoverModels: boolean;
  readonly temperature: number;
  readonly maxTokens: number | null;
  readonly qaMaxTokens: number | null;
  readonly timeoutSeconds: number;
  /** Cooldown applied when the upstream returns HTTP 429. 0 disables blocking. */
  readonly rateLimitCooldownSeconds: number;
  readonly extraHeaders: Readonly<Record<string, string>>;
  readonly isDefault: boolean;
}

export interface ProviderRegistryOptions {
  /** Direct raw provider definitions (useful for programmatic config / tests). */
  providers?: unknown;
  /** JSON string containing provider definitions (e.g. from LLM_PROVIDERS_JSON). */
  providersJson?: string;
  /** Path to JSON file containing provider definitions (hot-reloaded on mtime change). */
  providersFile?: string;
}

export class ProviderResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderResolutionError";
  }
}

const GENERATED_ALIAS_PREFIX = "m_";
const GENERATED_ALIAS_HEX_LENGTH = 16;

/**
 * Resolve the client-facing ID for a real upstream model ID.
 *
 * Configured variants win. Discovered models without a configured variant get
 * a generated opaque ID when `hide_model_ids` is enabled, or their real ID
 * otherwise.
 */
export function toPublicModelId(provider: ProviderConfig, realModelId: string): string {
  const real = realModelId.trim();
  if (!real) return "";

  const variant = provider.modelVariants.find((item) => item.realModelId === real);
  if (variant) return variant.publicModelId;
  if (!provider.hideModelIds) return real;

  return generateOpaqueModelId(provider.id, provider.apiKey, real);
}

export function toPublicProvider(provider: ProviderConfig): LLMProvider {
  return {
    id: provider.id,
    name: provider.name,
    description: provider.description,
    default_model: provider.defaultAlias,
    models: provider.modelVariants.map((variant) => ({
      id: variant.publicModelId,
      owned_by: "",
    })),
    discover_models: provider.discoverModels,
    is_default: provider.isDefault,
  };
}

function normalizeBaseUrl(url: string): string {
  let cleaned = url.trim().replace(/\/+$/, "");
  for (const suffix of ["/chat/completions", "/models"]) {
    if (cleaned.endsWith(suffix)) {
      cleaned = cleaned.slice(0, -suffix.length).replace(/\/+$/, "");
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error(`Invalid provider base_url: ${JSON.stringify(url)}`);
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !parsed.host ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(`Invalid provider base_url: ${JSON.stringify(url)}`);
  }
  return cleaned;
}

function parseModels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    let mid = "";
    if (typeof item === "string") {
      mid = item.trim();
    } else if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      mid = String(record.id ?? record.name ?? "").trim();
    }
    if (mid && !seen.has(mid)) {
      seen.add(mid);
      result.push(mid);
    }
  }
  return result;
}

const RESERVED_BODY_KEYS = new Set([
  "model",
  "messages",
  "temperature",
  "stream",
  "max_tokens",
  "reasoning_effort",
  "__proto__",
  "constructor",
  "prototype",
]);

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  try {
    const cloned: unknown = JSON.parse(JSON.stringify(raw));
    if (!cloned || typeof cloned !== "object" || Array.isArray(cloned)) {
      return null;
    }
    return cloned as Record<string, unknown>;
  } catch {
    return null;
  }
}

function parseModelSettings(record: Record<string, unknown>): ModelRequestSettings {
  let reasoningEffort: string | number | undefined;
  const rawEffort = record.reasoning_effort;
  if (typeof rawEffort === "string" && rawEffort.trim()) {
    reasoningEffort = rawEffort.trim();
  } else if (typeof rawEffort === "number" && Number.isFinite(rawEffort)) {
    reasoningEffort = rawEffort;
  }

  const parsedExtraBody = parseJsonObject(record.extra_body);
  let extraBody: Record<string, unknown> | undefined;
  if (parsedExtraBody) {
    const filtered: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(parsedExtraBody)) {
      if (!RESERVED_BODY_KEYS.has(key)) {
        filtered[key] = value;
      }
    }
    if (Object.keys(filtered).length > 0) {
      extraBody = filtered;
    }
  }

  return { reasoningEffort, extraBody };
}

function generateOpaqueModelId(
  providerId: string,
  apiKey: string,
  realModelId: string,
  suffix = "",
): string {
  const digest = createHmac("sha256", apiKey || providerId)
    .update(`${providerId}\0${realModelId}${suffix}`, "utf-8")
    .digest("hex")
    .slice(0, GENERATED_ALIAS_HEX_LENGTH);
  return `${GENERATED_ALIAS_PREFIX}${digest}`;
}

interface RawModelVariant {
  realModelId: string;
  alias: string;
  settings: ModelRequestSettings;
}

function parseModelVariants(
  raw: unknown,
  providerId: string,
  apiKey: string,
  hideModelIds: boolean,
  realModelIds: ReadonlySet<string>,
): ProviderModelVariant[] {
  if (!Array.isArray(raw)) return [];

  const entries: RawModelVariant[] = [];
  const counts = new Map<string, number>();
  for (const item of raw) {
    let realModelId = "";
    let alias = "";
    let settings: ModelRequestSettings = {};
    if (typeof item === "string") {
      realModelId = item.trim();
    } else if (item && typeof item === "object" && !Array.isArray(item)) {
      const record = item as Record<string, unknown>;
      realModelId = String(record.id ?? record.name ?? "").trim();
      if (typeof record.alias === "string") {
        alias = record.alias.trim();
      }
      settings = parseModelSettings(record);
    }
    if (!realModelId || !realModelIds.has(realModelId)) {
      continue;
    }
    entries.push({ realModelId, alias, settings });
    counts.set(realModelId, (counts.get(realModelId) ?? 0) + 1);
  }

  const variants: ProviderModelVariant[] = [];
  const seenPublicIds = new Set<string>();
  const occurrences = new Map<string, number>();
  for (const entry of entries) {
    const occurrence = occurrences.get(entry.realModelId) ?? 0;
    occurrences.set(entry.realModelId, occurrence + 1);
    const duplicateRealId = (counts.get(entry.realModelId) ?? 0) > 1;

    let publicModelId = entry.alias;
    if (
      publicModelId &&
      (publicModelId === entry.realModelId ||
        publicModelId.length > MAX_MODEL_NAME_CHARS ||
        /[\r\n\0]/.test(publicModelId) ||
        realModelIds.has(publicModelId))
    ) {
      publicModelId = "";
    }

    if (!publicModelId) {
      if (hideModelIds) {
        publicModelId = generateOpaqueModelId(
          providerId,
          apiKey,
          entry.realModelId,
          duplicateRealId ? `\0${occurrence}` : "",
        );
      } else {
        publicModelId = entry.realModelId;
      }
    }

    if (!publicModelId || seenPublicIds.has(publicModelId)) {
      console.warn(
        `Skipping duplicate or invalid public model ID ${JSON.stringify(publicModelId)} for ${JSON.stringify(entry.realModelId)}.`,
      );
      continue;
    }

    seenPublicIds.add(publicModelId);
    variants.push({
      realModelId: entry.realModelId,
      publicModelId,
      settings: entry.settings,
    });
  }

  return variants;
}

const VALID_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function parseHeaders(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim();
    if (!key || !VALID_HEADER_NAME_RE.test(key) || typeof v !== "string") {
      continue;
    }
    if (/[\r\n\0]/.test(v)) {
      continue;
    }
    headers[key] = v;
  }
  return headers;
}

export function parseProviderEntries(rawData: unknown): ProviderConfig[] {
  let items: unknown[];
  if (
    rawData &&
    typeof rawData === "object" &&
    !Array.isArray(rawData) &&
    Array.isArray((rawData as Record<string, unknown>).providers)
  ) {
    items = (rawData as Record<string, unknown>).providers as unknown[];
  } else if (Array.isArray(rawData)) {
    items = rawData;
  } else {
    console.warn('LLM provider config must be a JSON array or {"providers": [...]}.');
    return [];
  }

  const providers: ProviderConfig[] = [];
  const seenIds = new Set<string>();

  for (let idx = 0; idx < items.length; idx++) {
    const rawEntry = items[idx];
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;
    if (entry.enabled === false) {
      continue;
    }

    const id = String(entry.id ?? "").trim();
    const name = String(entry.name ?? "").trim();
    const rawUrl = String(entry.base_url ?? "").trim();

    if (!id || !name || !rawUrl) {
      console.warn(`Skipping provider entry #${idx}: id, name, and base_url are required.`);
      continue;
    }
    if (seenIds.has(id)) {
      console.warn(`Skipping duplicate provider id ${JSON.stringify(id)}.`);
      continue;
    }

    let baseUrl: string;
    try {
      baseUrl = normalizeBaseUrl(rawUrl);
    } catch {
      console.warn(`Skipping provider ${JSON.stringify(id)} due to invalid base_url.`);
      continue;
    }

    const apiKey = String(entry.api_key ?? "");
    let models = parseModels(entry.models);
    const hideModelIds = Boolean(entry.hide_model_ids ?? false);
    const discoverModels =
      "discover_models" in entry ? Boolean(entry.discover_models) : models.length === 0;

    const realModelIds = new Set(models);
    let modelVariants = parseModelVariants(entry.models, id, apiKey, hideModelIds, realModelIds);

    let defaultModel = String(entry.default_model ?? "").trim();
    let defaultAlias = String(entry.default_alias ?? "").trim();
    let preferredDefaultVariant: ProviderModelVariant | undefined;

    if (defaultAlias) {
      preferredDefaultVariant = modelVariants.find(
        (variant) => variant.publicModelId === defaultAlias,
      );
      if (preferredDefaultVariant) {
        defaultModel = preferredDefaultVariant.realModelId;
      } else {
        console.warn(
          `Provider ${JSON.stringify(id)}: default_alias ${JSON.stringify(defaultAlias)} does not match a configured model variant.`,
        );
        defaultAlias = "";
      }
    }

    if (!preferredDefaultVariant && defaultModel) {
      const aliasMatch = modelVariants.find((variant) => variant.publicModelId === defaultModel);
      if (aliasMatch) {
        preferredDefaultVariant = aliasMatch;
        defaultModel = aliasMatch.realModelId;
      }
    }

    if (!defaultModel) {
      defaultModel = modelVariants[0]?.realModelId ?? models[0] ?? "";
    }

    let defaultVariant: ProviderModelVariant | undefined;
    if (preferredDefaultVariant) {
      defaultVariant = preferredDefaultVariant;
    } else if (defaultModel) {
      defaultVariant = modelVariants.find((variant) => variant.realModelId === defaultModel);
      if (!defaultVariant && modelVariants.length === 0) {
        const usedPublicIds = new Set(modelVariants.map((variant) => variant.publicModelId));
        let publicModelId = hideModelIds
          ? generateOpaqueModelId(id, apiKey, defaultModel)
          : defaultModel;
        if (usedPublicIds.has(publicModelId)) {
          publicModelId = generateOpaqueModelId(id, apiKey, defaultModel);
        }
        defaultVariant = {
          realModelId: defaultModel,
          publicModelId,
          settings: {},
        };
        modelVariants = [defaultVariant, ...modelVariants];
      } else if (!defaultVariant) {
        console.warn(
          `Provider ${JSON.stringify(id)}: default_model ${JSON.stringify(defaultModel)} does not match a configured model; using the first variant instead.`,
        );
      }
    }
    if (!defaultVariant) {
      defaultVariant = modelVariants[0];
    }

    if (defaultVariant) {
      defaultModel = defaultVariant.realModelId;
      defaultAlias = defaultVariant.publicModelId;
      if (!models.includes(defaultModel)) {
        models = [defaultModel, ...models];
      }
    } else {
      defaultModel = "";
      defaultAlias = "";
    }

    let temperature = 0.3;
    if (entry.temperature !== undefined && entry.temperature !== null && entry.temperature !== "") {
      const parsedTemp = Number(entry.temperature);
      if (Number.isFinite(parsedTemp)) {
        temperature = parsedTemp;
      }
    }
    temperature = Math.max(0.0, Math.min(2.0, temperature));

    let maxTokens: number | null = null;
    if (entry.max_tokens !== undefined && entry.max_tokens !== null && entry.max_tokens !== "") {
      const parsedMt = Number.parseInt(String(entry.max_tokens), 10);
      if (Number.isFinite(parsedMt) && parsedMt > 0) {
        maxTokens = parsedMt;
      }
    }

    let qaMaxTokens: number | null = null;
    if (
      entry.qa_max_tokens !== undefined &&
      entry.qa_max_tokens !== null &&
      entry.qa_max_tokens !== ""
    ) {
      const parsedQaMt = Number.parseInt(String(entry.qa_max_tokens), 10);
      if (Number.isFinite(parsedQaMt) && parsedQaMt > 0) {
        qaMaxTokens = parsedQaMt;
      }
    }

    let timeoutSeconds = 120;
    if (
      entry.timeout_seconds !== undefined &&
      entry.timeout_seconds !== null &&
      entry.timeout_seconds !== ""
    ) {
      const parsedTimeout = Number.parseInt(String(entry.timeout_seconds), 10);
      if (Number.isFinite(parsedTimeout)) {
        timeoutSeconds = parsedTimeout;
      }
    }
    timeoutSeconds = Math.max(5, Math.min(600, timeoutSeconds));

    let rateLimitCooldownSeconds = 60;
    if (
      entry.rate_limit_cooldown_seconds !== undefined &&
      entry.rate_limit_cooldown_seconds !== null &&
      entry.rate_limit_cooldown_seconds !== ""
    ) {
      const parsedCooldown = Number.parseInt(String(entry.rate_limit_cooldown_seconds), 10);
      if (Number.isFinite(parsedCooldown)) {
        rateLimitCooldownSeconds = parsedCooldown;
      }
    }
    rateLimitCooldownSeconds = Math.max(0, Math.min(3600, rateLimitCooldownSeconds));

    seenIds.add(id);
    providers.push({
      id,
      name,
      baseUrl,
      apiKey,
      description: String(entry.description ?? "").trim(),
      defaultModel,
      defaultAlias,
      models,
      modelVariants,
      hideModelIds,
      discoverModels,
      temperature,
      maxTokens,
      qaMaxTokens,
      timeoutSeconds,
      rateLimitCooldownSeconds,
      extraHeaders: parseHeaders(entry.extra_headers),
      isDefault: Boolean(entry.is_default ?? false),
    });
  }

  // Guarantee exactly one isDefault = true when at least one provider exists
  if (providers.length > 0) {
    const firstDefaultIdx = providers.findIndex((p) => p.isDefault);
    const chosenIdx = firstDefaultIdx !== -1 ? firstDefaultIdx : 0;
    return providers.map((p, i) =>
      p.isDefault === (i === chosenIdx) ? p : { ...p, isDefault: i === chosenIdx },
    );
  }

  return providers;
}

interface FileCacheEntry {
  mtimeMs: number;
  size: number;
  providers: ProviderConfig[];
}

const fileCaches = new Map<string, FileCacheEntry>();

export function clearProviderCache(filePath?: string): void {
  if (filePath) {
    fileCaches.delete(filePath);
    return;
  }
  fileCaches.clear();
}

/**
 * Load configured backend providers.
 *
 * Priority:
 * 1. options.providers (direct array/object, useful for programmatic config / tests)
 * 2. options.providersJson (JSON string from LLM_PROVIDERS_JSON)
 * 3. options.providersFile (JSON file path, hot-reloaded on mtime/size change)
 */
export function loadProviders(options: ProviderRegistryOptions): ProviderConfig[] {
  if (options.providers !== undefined) {
    return parseProviderEntries(options.providers);
  }

  const envJson = (options.providersJson ?? "").trim();
  if (envJson) {
    try {
      return parseProviderEntries(JSON.parse(envJson));
    } catch (err) {
      console.error("Failed to parse LLM_PROVIDERS_JSON:", err);
      return [];
    }
  }

  const filePath = (options.providersFile ?? "").trim();
  if (!filePath) {
    return [];
  }

  let mtimeMs: number;
  let size: number;
  try {
    const stat = statSync(filePath);
    mtimeMs = stat.mtimeMs;
    size = stat.size;
  } catch {
    fileCaches.delete(filePath);
    return [];
  }

  const cached = fileCaches.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
    return [...cached.providers];
  }

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, "utf-8"));
  } catch (err) {
    console.error(`Failed to read LLM providers file ${filePath}:`, err);
    // Keep last-known-good providers across transient non-atomic editor saves.
    if (cached) {
      return [...cached.providers];
    }
    return [];
  }

  const parsed = parseProviderEntries(raw);
  fileCaches.set(filePath, { mtimeMs, size, providers: parsed });
  return [...parsed];
}

export function getProvider(
  options: ProviderRegistryOptions,
  providerId?: string | null,
): ProviderConfig | null {
  const providers = loadProviders(options);
  if (providers.length === 0) {
    return null;
  }
  const pid = (providerId ?? "").trim();
  if (pid) {
    return providers.find((p) => p.id === pid) ?? null;
  }
  return providers.find((p) => p.isDefault) ?? providers[0];
}

export function resolveProviderAndModel(
  options: ProviderRegistryOptions,
  providerId?: string | null,
  requestedModel = "",
  discoveredModels?: ReadonlySet<string> | null,
): {
  provider: ProviderConfig;
  model: string;
  publicModel: string;
  settings: ModelRequestSettings;
} {
  const pid = (providerId ?? "").trim() || null;
  const provider = getProvider(options, pid);
  if (!provider) {
    if (pid) {
      throw new ProviderResolutionError("The specified LLM provider was not found.");
    }
    throw new ProviderResolutionError(
      "No LLM providers are configured on the backend. Please ask an administrator to check providers.json.",
    );
  }

  const requested = (requestedModel || "").trim();
  const knownRealModels = new Set<string>(provider.models);
  if (provider.defaultModel) {
    knownRealModels.add(provider.defaultModel);
  }
  if (discoveredModels) {
    for (const id of discoveredModels) {
      knownRealModels.add(id);
    }
  }

  const publicToVariant = new Map<string, ProviderModelVariant>();
  for (const variant of provider.modelVariants) {
    publicToVariant.set(variant.publicModelId, variant);
  }

  const configuredRealModels = new Set(
    provider.modelVariants.map((variant) => variant.realModelId),
  );
  if (discoveredModels) {
    for (const realId of discoveredModels) {
      if (!realId || configuredRealModels.has(realId)) {
        continue;
      }
      const publicModelId = toPublicModelId(provider, realId);
      if (publicModelId && !publicToVariant.has(publicModelId)) {
        publicToVariant.set(publicModelId, {
          realModelId: realId,
          publicModelId,
          settings: {},
        });
      }
    }
  }

  const resolveRealIdToVariant = (realId: string): ProviderModelVariant => {
    const configured = provider.modelVariants.find((variant) => variant.realModelId === realId);
    if (configured) {
      return configured;
    }
    return {
      realModelId: realId,
      publicModelId: toPublicModelId(provider, realId),
      settings: {},
    };
  };

  let variant: ProviderModelVariant | null = null;
  if (requested) {
    variant = publicToVariant.get(requested) ?? null;

    // Accept legacy real IDs when model hiding is disabled. When several
    // variants share the same real model, the first configured variant wins.
    if (!variant && !provider.hideModelIds && knownRealModels.has(requested)) {
      variant = resolveRealIdToVariant(requested);
    }
  } else {
    variant =
      provider.modelVariants.find((item) => item.publicModelId === provider.defaultAlias) ??
      provider.modelVariants[0] ??
      (provider.defaultModel ? resolveRealIdToVariant(provider.defaultModel) : null);
  }

  if (!variant) {
    if (!requested) {
      throw new ProviderResolutionError(
        `No model is selected for provider "${provider.name}". Please select a model from the header.`,
      );
    }
    throw new ProviderResolutionError(
      `Model "${requested}" is not allowed for provider "${provider.name}".`,
    );
  }

  return {
    provider,
    model: variant.realModelId,
    publicModel: variant.publicModelId,
    settings: variant.settings,
  };
}
