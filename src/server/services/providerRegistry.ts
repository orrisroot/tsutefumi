/**
 * Backend-only registry for OpenAI-compatible LLM provider configurations.
 *
 * Sensitive connection details (base_url, api_key, extra_headers) and real
 * upstream model IDs live exclusively on the backend via `providers.json`
 * (or LLM_PROVIDERS_FILE / LLM_PROVIDERS_JSON) and are never exposed to
 * frontend clients.
 */

import { createHmac, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { MAX_MODEL_NAME_CHARS } from "../../shared/constants.ts";
import type { LLMProvider } from "../../shared/types.ts";
import type { StructuredLogger } from "./logger.ts";
import { DEFAULT_MAX_COOLDOWN_SECONDS } from "./providerRateLimitGuard.ts";

/** Request settings applied only when a specific model variant is selected. */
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
  readonly displayName: string;
  readonly modelDisplayName: string;
  readonly settings: ModelRequestSettings;
}

export interface ProviderConfig {
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly description: string;
  readonly defaultModel: string;
  readonly defaultPublicModelId: string;
  readonly models: readonly string[];
  readonly modelVariants: readonly ProviderModelVariant[];
  readonly discoverModels: boolean;
  readonly temperature: number;
  readonly maxTokens: number | null;
  readonly qaMaxTokens: number | null;
  readonly timeoutSeconds: number;
  /** Cooldown applied when the upstream returns HTTP 429. 0 disables blocking. */
  readonly rateLimitCooldownSeconds: number;
  readonly extraHeaders: Readonly<Record<string, string>>;
  readonly isDefault: boolean;
  /** Backend-only HMAC key used to derive opaque client-facing model IDs. */
  readonly modelIdSecret?: string;
}

export interface ProviderRegistryOptions {
  /** Direct raw provider definitions (useful for programmatic config / tests). */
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

export interface ParseProviderEntriesOptions {
  modelIdSecret?: string;
  logger?: StructuredLogger;
}

export interface ResolvedProviderModel {
  provider: ProviderConfig;
  model: string;
  publicModel: string;
  displayName: string;
  settings: ModelRequestSettings;
}

export class ProviderResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderResolutionError";
  }
}

const GENERATED_ALIAS_PREFIX = "m_";
const GENERATED_ALIAS_HEX_LENGTH = 16;
const OPAQUE_MODEL_ID_RE = /^m_[0-9a-f]{16}$/;
const MAX_JSON_CACHE_ENTRIES = 16;
const MAX_FILE_CACHE_ENTRIES = 64;

/**
 * Cryptographically random per-process fallback secret used when `MODEL_ID_SECRET`
 * is not explicitly configured. Prevents offline dictionary attacks against local
 * providers with empty `api_key` and decouples opaque IDs from API key rotation.
 */
const PROCESS_MODEL_ID_SECRET = randomBytes(32).toString("hex");

function resolveModelIdSecret(explicitSecret?: string): string {
  const trimmed = (explicitSecret ?? "").trim();
  return trimmed || PROCESS_MODEL_ID_SECRET;
}

function emitConfigWarn(logger: StructuredLogger | undefined, message: string): void {
  if (logger) {
    logger.warn("providers.config_warning", { detail: message });
  } else {
    console.warn(message);
  }
}

function emitConfigError(logger: StructuredLogger | undefined, message: string): void {
  if (logger) {
    logger.error("providers.config_error", { detail: message });
  } else {
    console.error(message);
  }
}

export function isOpaqueModelId(value: string): boolean {
  return OPAQUE_MODEL_ID_RE.test(value);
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

function sanitizeDisplayName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_MODEL_NAME_CHARS || hasControlChars(trimmed)) {
    return "";
  }
  return trimmed;
}

function canonicalizeJsonValue(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalizeJsonValue).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeJsonValue(v)}`).join(",")}}`;
}

function generateOpaqueModelId(
  secret: string,
  providerId: string,
  realModelId: string,
  suffix = "",
): string {
  const digest = createHmac("sha256", secret)
    .update(`${providerId}\0${realModelId}${suffix}`, "utf-8")
    .digest("hex")
    .slice(0, GENERATED_ALIAS_HEX_LENGTH);
  return `${GENERATED_ALIAS_PREFIX}${digest}`;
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

  if (OPAQUE_MODEL_ID_RE.test(key)) return key;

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

function parseReasoningEffort(rawEffort: unknown): string | number | undefined {
  if (typeof rawEffort === "string" && rawEffort.trim()) {
    return rawEffort.trim();
  }
  if (typeof rawEffort === "number" && Number.isFinite(rawEffort)) {
    return rawEffort;
  }
  return undefined;
}

function parseExtraBody(rawExtraBody: unknown): Record<string, unknown> | undefined {
  const parsed = parseJsonObject(rawExtraBody);
  if (!parsed) return undefined;

  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!RESERVED_BODY_KEYS.has(key)) {
      filtered[key] = value;
    }
  }
  return Object.keys(filtered).length > 0 ? filtered : undefined;
}

/**
 * Flag configuration that still uses the removed `default` key instead of
 * `is_default`. The value is ignored so a single spelling governs defaults.
 */
function warnUnsupportedDefaultKey(
  record: Record<string, unknown>,
  label: string,
  logger?: StructuredLogger,
): void {
  if ("default" in record) {
    emitConfigWarn(
      logger,
      `${label} uses "default"; use "is_default" instead (the "default" flag is ignored).`,
    );
  }
}

/**
 * Read a boolean configuration flag.
 *
 * Only literal JSON booleans are honoured; any other value (for example the
 * string `"false"`, which is truthy in JavaScript) falls back to `fallback`
 * and emits a configuration warning so a typo cannot silently flip behaviour.
 */
function parseBooleanFlag(
  record: Record<string, unknown>,
  key: string,
  fallback: boolean,
  label: string,
  logger?: StructuredLogger,
): boolean {
  if (!(key in record)) {
    return fallback;
  }
  const raw = record[key];
  if (typeof raw === "boolean") {
    return raw;
  }
  if (raw === null || raw === undefined) {
    return fallback;
  }
  emitConfigWarn(
    logger,
    `${label}: "${key}" must be a JSON boolean (true or false), got ${JSON.stringify(raw)}; using ${fallback}.`,
  );
  return fallback;
}

function parseModelSettings(record: Record<string, unknown>): ModelRequestSettings {
  const reasoningEffort = parseReasoningEffort(record.reasoning_effort);
  const extraBody = parseExtraBody(record.extra_body);
  const settings: {
    reasoningEffort?: string | number;
    extraBody?: Readonly<Record<string, unknown>>;
  } = {};
  if (reasoningEffort !== undefined) {
    settings.reasoningEffort = reasoningEffort;
  }
  if (extraBody !== undefined) {
    settings.extraBody = extraBody;
  }
  return settings;
}

function mergeModelSettings(
  base: ModelRequestSettings,
  variantRecord: Record<string, unknown>,
): ModelRequestSettings {
  let reasoningEffort = base.reasoningEffort;
  if ("reasoning_effort" in variantRecord) {
    const raw = variantRecord.reasoning_effort;
    if (raw === null || raw === "") {
      reasoningEffort = undefined;
    } else {
      const parsed = parseReasoningEffort(raw);
      if (parsed !== undefined) {
        reasoningEffort = parsed;
      }
    }
  }

  const variantExtra = parseExtraBody(variantRecord.extra_body);
  let extraBody: Readonly<Record<string, unknown>> | undefined;
  if (base.extraBody && variantExtra) {
    extraBody = { ...base.extraBody, ...variantExtra };
  } else {
    extraBody = variantExtra ?? base.extraBody;
  }

  const merged: {
    reasoningEffort?: string | number;
    extraBody?: Readonly<Record<string, unknown>>;
  } = {};
  if (reasoningEffort !== undefined) {
    merged.reasoningEffort = reasoningEffort;
  }
  if (extraBody !== undefined) {
    merged.extraBody = extraBody;
  }
  return merged;
}

interface ParsedConfiguredModels {
  models: string[];
  modelVariants: ProviderModelVariant[];
  explicitDefaultPublicId: string;
}

function parseConfiguredModels(
  raw: unknown,
  providerId: string,
  secret: string,
  logger?: StructuredLogger,
): ParsedConfiguredModels {
  const models: string[] = [];
  const modelVariants: ProviderModelVariant[] = [];
  const seenRealIds = new Set<string>();
  const seenPublicIds = new Set<string>();
  const seenDisplayNames = new Set<string>();
  let explicitDefaultPublicId = "";

  if (!Array.isArray(raw)) {
    return { models, modelVariants, explicitDefaultPublicId };
  }

  const allocatePublicId = (realModelId: string, suffixBase: string): string => {
    let attempt = 0;
    while (true) {
      const suffix = attempt === 0 ? suffixBase : `${suffixBase}\0c\0${attempt}`;
      const candidate = generateOpaqueModelId(secret, providerId, realModelId, suffix);
      if (!seenPublicIds.has(candidate)) {
        seenPublicIds.add(candidate);
        return candidate;
      }
      attempt += 1;
    }
  };

  for (const item of raw) {
    if (typeof item === "string") {
      const realModelId = item.trim();
      if (!realModelId) continue;
      if (seenRealIds.has(realModelId)) {
        emitConfigWarn(
          logger,
          `Provider ${JSON.stringify(providerId)}: skipping duplicate model id ${JSON.stringify(realModelId)}.`,
        );
        continue;
      }

      seenRealIds.add(realModelId);
      models.push(realModelId);
      const publicModelId = allocatePublicId(realModelId, "");
      seenDisplayNames.add(publicModelId);
      modelVariants.push({
        realModelId,
        publicModelId,
        displayName: publicModelId,
        modelDisplayName: publicModelId,
        settings: {},
      });
      continue;
    }

    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }

    const record = item as Record<string, unknown>;
    const realModelId = typeof record.id === "string" ? record.id.trim() : "";
    if (!realModelId) {
      emitConfigWarn(
        logger,
        `Provider ${JSON.stringify(providerId)}: skipping model entry without a valid "id".`,
      );
      continue;
    }
    if (seenRealIds.has(realModelId)) {
      emitConfigWarn(
        logger,
        `Provider ${JSON.stringify(providerId)}: skipping duplicate model id ${JSON.stringify(realModelId)}; use "variants" to configure multiple presets for the same model.`,
      );
      continue;
    }

    seenRealIds.add(realModelId);
    models.push(realModelId);

    const rawModelName = sanitizeDisplayName(record.name);
    const modelName = rawModelName === realModelId ? "" : rawModelName;
    const modelSettings = parseModelSettings(record);
    warnUnsupportedDefaultKey(
      record,
      `Provider ${JSON.stringify(providerId)}: model ${JSON.stringify(realModelId)}`,
      logger,
    );
    const modelIsDefault = parseBooleanFlag(
      record,
      "is_default",
      false,
      `Provider ${JSON.stringify(providerId)}: model ${JSON.stringify(realModelId)}`,
      logger,
    );

    const rawVariants: Record<string, unknown>[] = [];
    if (Array.isArray(record.variants)) {
      for (const variantItem of record.variants) {
        if (variantItem && typeof variantItem === "object" && !Array.isArray(variantItem)) {
          rawVariants.push(variantItem as Record<string, unknown>);
        } else {
          emitConfigWarn(
            logger,
            `Provider ${JSON.stringify(providerId)}: skipping invalid variant entry for model ${JSON.stringify(realModelId)}.`,
          );
        }
      }
    }

    if (rawVariants.length > 0) {
      const baseDisplayName = modelName || generateOpaqueModelId(secret, providerId, realModelId);
      const variantKeyCounts = new Map<string, number>();
      let firstVariantPublicId = "";
      let childDefaultPublicId = "";

      for (let vIdx = 0; vIdx < rawVariants.length; vIdx++) {
        const variantRecord = rawVariants[vIdx];
        if (!variantRecord) continue;

        const variantSettings = mergeModelSettings(modelSettings, variantRecord);
        const rawVariantName = sanitizeDisplayName(variantRecord.name);
        const variantLabel =
          rawVariantName ||
          (variantSettings.reasoningEffort !== undefined
            ? String(variantSettings.reasoningEffort)
            : `#${vIdx + 1}`);
        const displayName = `${baseDisplayName} (${variantLabel})`;

        if (seenDisplayNames.has(displayName)) {
          emitConfigWarn(
            logger,
            `Provider ${JSON.stringify(providerId)}: duplicate model display name ${JSON.stringify(displayName)}.`,
          );
        }
        seenDisplayNames.add(displayName);

        const variantIdentity = JSON.stringify([
          variantLabel,
          variantSettings.reasoningEffort ?? null,
          canonicalizeJsonValue(variantSettings.extraBody ?? null),
        ]);
        const dupCount = variantKeyCounts.get(variantIdentity) ?? 0;
        variantKeyCounts.set(variantIdentity, dupCount + 1);
        const suffixBase = `\0v\0${variantIdentity}${dupCount > 0 ? `\0${dupCount}` : ""}`;
        const publicModelId = allocatePublicId(realModelId, suffixBase);

        modelVariants.push({
          realModelId,
          publicModelId,
          displayName,
          modelDisplayName: baseDisplayName,
          settings: variantSettings,
        });

        if (!firstVariantPublicId) {
          firstVariantPublicId = publicModelId;
        }
        const variantLabelForLog = `Provider ${JSON.stringify(providerId)}: variant ${JSON.stringify(displayName)}`;
        warnUnsupportedDefaultKey(variantRecord, variantLabelForLog, logger);
        if (
          parseBooleanFlag(variantRecord, "is_default", false, variantLabelForLog, logger) &&
          !childDefaultPublicId
        ) {
          childDefaultPublicId = publicModelId;
        }
      }

      if (!explicitDefaultPublicId) {
        if (childDefaultPublicId) {
          explicitDefaultPublicId = childDefaultPublicId;
        } else if (modelIsDefault && firstVariantPublicId) {
          explicitDefaultPublicId = firstVariantPublicId;
        }
      }
      continue;
    }

    const publicModelId = allocatePublicId(realModelId, "");
    const displayName = modelName || publicModelId;
    if (seenDisplayNames.has(displayName)) {
      emitConfigWarn(
        logger,
        `Provider ${JSON.stringify(providerId)}: duplicate model display name ${JSON.stringify(displayName)}.`,
      );
    }
    seenDisplayNames.add(displayName);

    modelVariants.push({
      realModelId,
      publicModelId,
      displayName,
      modelDisplayName: displayName,
      settings: modelSettings,
    });

    if (modelIsDefault && !explicitDefaultPublicId) {
      explicitDefaultPublicId = publicModelId;
    }
  }

  return { models, modelVariants, explicitDefaultPublicId };
}

const VALID_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const FORBIDDEN_EXTRA_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "accept-encoding",
]);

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
    if (FORBIDDEN_EXTRA_HEADERS.has(key.toLowerCase())) {
      continue;
    }
    if (/[\r\n\0]/.test(v)) {
      continue;
    }
    headers[key] = v;
  }
  return headers;
}

export function parseProviderEntries(
  rawData: unknown,
  options?: ParseProviderEntriesOptions,
): ProviderConfig[] {
  const logger = options?.logger;
  const secret = resolveModelIdSecret(options?.modelIdSecret);

  if (!Array.isArray(rawData)) {
    emitConfigWarn(logger, "LLM provider config must be a JSON array.");
    return [];
  }
  const items: unknown[] = rawData;

  const providers: ProviderConfig[] = [];
  const seenIds = new Set<string>();

  for (let idx = 0; idx < items.length; idx++) {
    const rawEntry = items[idx];
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;
    const entryId = String(entry.id ?? "").trim();
    const entryLabel = entryId ? `Provider ${JSON.stringify(entryId)}` : `Provider entry #${idx}`;
    if (!parseBooleanFlag(entry, "enabled", true, entryLabel, logger)) {
      continue;
    }

    const id = entryId;
    const name = String(entry.name ?? "").trim();
    const rawUrl = String(entry.base_url ?? "").trim();

    if (!id || !name || !rawUrl) {
      emitConfigWarn(
        logger,
        `Skipping provider entry #${idx}: id, name, and base_url are required.`,
      );
      continue;
    }
    if (seenIds.has(id)) {
      emitConfigWarn(logger, `Skipping duplicate provider id ${JSON.stringify(id)}.`);
      continue;
    }

    let baseUrl: string;
    try {
      baseUrl = normalizeBaseUrl(rawUrl);
    } catch {
      emitConfigWarn(logger, `Skipping provider ${JSON.stringify(id)} due to invalid base_url.`);
      continue;
    }

    const apiKey = String(entry.api_key ?? "");
    const { models, modelVariants, explicitDefaultPublicId } = parseConfiguredModels(
      entry.models,
      id,
      secret,
      logger,
    );
    const discoverModels = parseBooleanFlag(
      entry,
      "discover_models",
      models.length === 0,
      `Provider ${JSON.stringify(id)}`,
      logger,
    );

    const defaultVariant = explicitDefaultPublicId
      ? (modelVariants.find((variant) => variant.publicModelId === explicitDefaultPublicId) ??
        modelVariants[0])
      : modelVariants[0];

    const defaultModel = defaultVariant?.realModelId ?? "";
    const defaultPublicModelId = defaultVariant?.publicModelId ?? "";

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
    rateLimitCooldownSeconds = Math.max(
      0,
      Math.min(DEFAULT_MAX_COOLDOWN_SECONDS, rateLimitCooldownSeconds),
    );

    seenIds.add(id);
    providers.push({
      id,
      name,
      baseUrl,
      apiKey,
      description: String(entry.description ?? "").trim(),
      defaultModel,
      defaultPublicModelId,
      models,
      modelVariants,
      discoverModels,
      temperature,
      maxTokens,
      qaMaxTokens,
      timeoutSeconds,
      rateLimitCooldownSeconds,
      extraHeaders: parseHeaders(entry.extra_headers),
      isDefault: parseBooleanFlag(
        entry,
        "is_default",
        false,
        `Provider ${JSON.stringify(id)}`,
        logger,
      ),
      modelIdSecret: secret,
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
  ino: number;
  secret: string;
  providers: ProviderConfig[];
}

const fileCaches = new Map<string, FileCacheEntry>();
const jsonCaches = new Map<string, ProviderConfig[]>();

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

function loadFromJsonString(
  envJson: string,
  secret: string,
  logger?: StructuredLogger,
): ProviderConfig[] {
  const cacheKey = `${secret}\0${envJson}`;
  const cached = jsonCaches.get(cacheKey);
  if (cached) {
    return [...cached];
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(envJson);
  } catch {
    // Never log raw JSON.parse error details because LLM_PROVIDERS_JSON may contain API keys.
    emitConfigError(logger, "Failed to parse LLM_PROVIDERS_JSON: invalid JSON syntax.");
    return [];
  }

  const providers = parseProviderEntries(parsedRaw, { modelIdSecret: secret, logger });
  setBoundedCache(jsonCaches, cacheKey, providers, MAX_JSON_CACHE_ENTRIES);
  return [...providers];
}

/**
 * Synchronously load configured backend providers (used at startup and in unit tests).
 *
 * Priority:
 * 1. options.providers (direct array, useful for programmatic config / tests)
 * 2. options.providersJson (cached JSON string from LLM_PROVIDERS_JSON)
 * 3. options.providersFile (JSON file path, hot-reloaded on mtime/size/inode change)
 */
export function loadProviders(options: ProviderRegistryOptions): ProviderConfig[] {
  const secret = resolveModelIdSecret(options.modelIdSecret);
  if (options.providers !== undefined) {
    return parseProviderEntries(options.providers, {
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
    return [];
  }

  let mtimeMs: number;
  let size: number;
  let ino: number;
  try {
    const info = statSync(filePath);
    mtimeMs = info.mtimeMs;
    size = info.size;
    ino = info.ino;
  } catch {
    fileCaches.delete(filePath);
    return [];
  }

  const cached = fileCaches.get(filePath);
  if (
    cached &&
    cached.mtimeMs === mtimeMs &&
    cached.size === size &&
    cached.ino === ino &&
    cached.secret === secret
  ) {
    return [...cached.providers];
  }

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, "utf-8"));
  } catch {
    emitConfigError(options.logger, `Failed to read or parse LLM providers file (${filePath}).`);
    // Keep last-known-good providers across transient non-atomic editor saves.
    if (cached && cached.secret === secret) {
      return [...cached.providers];
    }
    return [];
  }

  const parsed = parseProviderEntries(raw, { modelIdSecret: secret, logger: options.logger });
  setBoundedCache(
    fileCaches,
    filePath,
    { mtimeMs, size, ino, secret, providers: parsed },
    MAX_FILE_CACHE_ENTRIES,
  );
  return [...parsed];
}

/**
 * Non-blocking async variant of `loadProviders` for HTTP request handlers.
 */
export async function loadProvidersAsync(
  options: ProviderRegistryOptions,
): Promise<ProviderConfig[]> {
  const secret = resolveModelIdSecret(options.modelIdSecret);
  if (options.providers !== undefined) {
    return parseProviderEntries(options.providers, {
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
    return [];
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
    return [];
  }

  const cached = fileCaches.get(filePath);
  if (
    cached &&
    cached.mtimeMs === mtimeMs &&
    cached.size === size &&
    cached.ino === ino &&
    cached.secret === secret
  ) {
    return [...cached.providers];
  }

  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(filePath, "utf-8"));
  } catch {
    emitConfigError(options.logger, `Failed to read or parse LLM providers file (${filePath}).`);
    if (cached && cached.secret === secret) {
      return [...cached.providers];
    }
    return [];
  }

  const parsed = parseProviderEntries(raw, { modelIdSecret: secret, logger: options.logger });
  setBoundedCache(
    fileCaches,
    filePath,
    { mtimeMs, size, ino, secret, providers: parsed },
    MAX_FILE_CACHE_ENTRIES,
  );
  return [...parsed];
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

export function getProvider(
  options: ProviderRegistryOptions,
  providerId?: string | null,
): ProviderConfig | null {
  return selectProviderFromList(loadProviders(options), providerId);
}

export async function getProviderAsync(
  options: ProviderRegistryOptions,
  providerId?: string | null,
): Promise<ProviderConfig | null> {
  return selectProviderFromList(await loadProvidersAsync(options), providerId);
}

export type DiscoveredModelsLookup = ReadonlySet<string> | ReadonlyMap<string, string>;

function isReadonlyMap(value: DiscoveredModelsLookup): value is ReadonlyMap<string, string> {
  return value instanceof Map || "get" in value;
}

export function resolveModelForProvider(
  provider: ProviderConfig,
  requestedModel = "",
  discoveredModels?: DiscoveredModelsLookup | null,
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
      if (isReadonlyMap(discoveredModels)) {
        // Fast O(1) lookup from precomputed publicModelId -> realModelId map
        const realId = discoveredModels.get(requested);
        if (realId) {
          variant = {
            realModelId: realId,
            publicModelId: requested,
            displayName: requested,
            modelDisplayName: requested,
            settings: {},
          };
        }
      } else {
        const configuredRealModels = new Set(
          provider.modelVariants.map((item) => item.realModelId),
        );
        for (const realId of discoveredModels) {
          if (!realId || configuredRealModels.has(realId)) {
            continue;
          }
          const publicModelId = toPublicModelId(provider, realId);
          if (publicModelId === requested) {
            variant = {
              realModelId: realId,
              publicModelId,
              displayName: publicModelId,
              modelDisplayName: publicModelId,
              settings: {},
            };
            break;
          }
        }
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
    displayName: variant.displayName,
    settings: variant.settings,
  };
}

export function resolveProviderAndModel(
  options: ProviderRegistryOptions,
  providerId?: string | null,
  requestedModel = "",
  discoveredModels?: DiscoveredModelsLookup | null,
): ResolvedProviderModel {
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

  return resolveModelForProvider(provider, requestedModel, discoveredModels);
}

export async function resolveProviderAndModelAsync(
  options: ProviderRegistryOptions,
  providerId?: string | null,
  requestedModel = "",
  discoveredModels?: DiscoveredModelsLookup | null,
): Promise<ResolvedProviderModel> {
  const pid = (providerId ?? "").trim() || null;
  const provider = await getProviderAsync(options, pid);
  if (!provider) {
    if (pid) {
      throw new ProviderResolutionError("The specified LLM provider was not found.");
    }
    throw new ProviderResolutionError(
      "No LLM providers are configured on the backend. Please ask an administrator to check providers.json.",
    );
  }

  return resolveModelForProvider(provider, requestedModel, discoveredModels);
}
