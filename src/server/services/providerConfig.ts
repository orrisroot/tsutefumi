/**
 * Provider definitions from `providers.json` (or LLM_PROVIDERS_FILE / LLM_PROVIDERS_JSON):
 * their shape, and parsing and validating raw entries into it. Invalid entries and fields are
 * dropped with a configuration warning.
 */

import {
  DEFAULT_INPUT_MODALITIES,
  DEFAULT_OUTPUT_MODALITIES,
  MAX_MODEL_NAME_CHARS,
} from "../../shared/constants.ts";
import { normalizeModalities } from "../../shared/modalities.ts";
import type { ModelModality } from "../../shared/types.ts";
import type { StructuredLogger } from "./logger.ts";
import { generateOpaqueModelId, resolveModelIdSecret } from "./opaqueModelIds.ts";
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
  /** Input capabilities from the model entry; variants inherit them. Defaults to text. */
  readonly inputModalities: readonly ModelModality[];
  /** Output capabilities from the model entry. Defaults to text. */
  readonly outputModalities: readonly ModelModality[];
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
  /**
   * Send a server-derived per-history top-level `prompt_cache_key`. This is an
   * endpoint/gateway property, so it lives on the provider, not the model.
   * Defaults to true; set false to opt out for providers that may reject
   * unknown request fields.
   */
  readonly promptCacheKey: boolean;
  /**
   * Send `stream_options: { include_usage: true }` so streaming responses carry
   * a usage object. Defaults to true; set false to opt out.
   */
  readonly includeUsage: boolean;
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

export interface ParseProviderEntriesOptions {
  modelIdSecret?: string;
  logger?: StructuredLogger;
}

export function emitConfigWarn(logger: StructuredLogger | undefined, message: string): void {
  if (logger) {
    logger.warn("providers.config_warning", { detail: message });
  } else {
    console.warn(message);
  }
}

export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function sanitizeDisplayName(raw: unknown): string {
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

export function normalizeBaseUrl(url: string): string {
  let cleaned = url.trim().replace(/\/+$/, "");
  for (const suffix of ["/chat/completions", "/models", "/audio/transcriptions", "/audio/speech"]) {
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
 * Read a boolean configuration flag.
 *
 * Only literal JSON booleans are honoured; any other value (for example the
 * string `"false"`, which is truthy in JavaScript) falls back to `fallback`
 * and emits a configuration warning so a typo cannot silently flip behaviour.
 */
export function parseBooleanFlag(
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

/**
 * Read a model's `input`/`output` modalities. Both default to `["text"]`;
 * variants share the model's modalities because they describe the same
 * upstream model. Unknown entries are ignored, and an array without any known
 * modality falls back to the default with a warning.
 */
function parseModelModalities(
  record: Record<string, unknown>,
  label: string,
  logger?: StructuredLogger,
): { inputModalities: ModelModality[]; outputModalities: ModelModality[] } {
  const read = (
    key: "input" | "output",
    fallback: readonly ModelModality[],
    defaultLabel: string,
  ): ModelModality[] => {
    const raw = record[key];
    if (raw === undefined) return [...fallback];
    if (!Array.isArray(raw)) {
      emitConfigWarn(
        logger,
        `${label}: "${key}" must be an array of modalities (${defaultLabel}); using the default.`,
      );
      return [...fallback];
    }
    if (raw.length > 0 && normalizeModalities(raw, []).length === 0) {
      emitConfigWarn(
        logger,
        `${label}: "${key}" must contain known modalities (text, image, audio); using the default.`,
      );
      return [...fallback];
    }
    return normalizeModalities(raw, fallback);
  };

  return {
    inputModalities: read("input", DEFAULT_INPUT_MODALITIES, "text"),
    outputModalities: read("output", DEFAULT_OUTPUT_MODALITIES, "text"),
  };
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
        inputModalities: [...DEFAULT_INPUT_MODALITIES],
        outputModalities: [...DEFAULT_OUTPUT_MODALITIES],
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
    const modelLabel = `Provider ${JSON.stringify(providerId)}: model ${JSON.stringify(realModelId)}`;
    const modelSettings = parseModelSettings(record);
    const modelIsDefault = parseBooleanFlag(record, "is_default", false, modelLabel, logger);
    const { inputModalities, outputModalities } = parseModelModalities(record, modelLabel, logger);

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
        const variantLabelForLog = `Provider ${JSON.stringify(providerId)}: variant ${JSON.stringify(displayName)}`;

        modelVariants.push({
          realModelId,
          publicModelId,
          displayName,
          modelDisplayName: baseDisplayName,
          settings: variantSettings,
          // Modalities describe the upstream model, so every variant inherits them.
          inputModalities,
          outputModalities,
        });

        if (!firstVariantPublicId) {
          firstVariantPublicId = publicModelId;
        }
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
      inputModalities,
      outputModalities,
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

/** An integer setting within bounds; the fallback when it is missing or not a number. */
function parseBoundedInt(raw: unknown, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const parsed = Number.parseInt(String(raw), 10);
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback;
}

export function parseTimeoutSeconds(raw: unknown): number {
  return parseBoundedInt(raw, 120, 5, 600);
}

export function parseCooldownSeconds(raw: unknown): number {
  return parseBoundedInt(raw, 60, 0, DEFAULT_MAX_COOLDOWN_SECONDS);
}

/** Speech settings that belonged to providers before they moved to the top-level `speech`. */
const MOVED_SPEECH_FIELDS = [
  "stt_model",
  "tts_model",
  "tts_voice",
  "tts_language_format",
  "tts_streaming",
];

export function parseHeaders(raw: unknown): Record<string, string> {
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

    const movedFields = MOVED_SPEECH_FIELDS.filter((field) => field in entry);
    if (movedFields.length > 0) {
      emitConfigWarn(
        logger,
        `Provider ${JSON.stringify(id)}: ignoring ${movedFields.map((field) => `"${field}"`).join(", ")}; speech is configured in the top-level "speech" object (see docs/providers.md).`,
      );
    }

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
      promptCacheKey: parseBooleanFlag(
        entry,
        "prompt_cache_key",
        true,
        `Provider ${JSON.stringify(id)}`,
        logger,
      ),
      includeUsage: parseBooleanFlag(
        entry,
        "include_usage",
        true,
        `Provider ${JSON.stringify(id)}`,
        logger,
      ),
      temperature,
      maxTokens,
      qaMaxTokens,
      timeoutSeconds: parseTimeoutSeconds(entry.timeout_seconds),
      rateLimitCooldownSeconds: parseCooldownSeconds(entry.rate_limit_cooldown_seconds),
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
