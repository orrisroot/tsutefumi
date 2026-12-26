/** OpenAI-compatible LLM client with SSE streaming and thinking-model tag separation. */

import { MAX_DISCOVERED_MODELS, MAX_STREAM_TOTAL_SECONDS } from "../../shared/constants.ts";
import type { ModelInfo, ModelModality } from "../../shared/types.ts";
import {
  type ErrorRedactionContext,
  isConnectError,
  isRedirectError,
  isTimeoutError,
  LLMClientError,
  parseRetryAfterSeconds,
  sanitizeErrorText,
} from "./llmErrors.ts";
import type { ChatMessage } from "./prompts.ts";
import { type ParsedTextEvent, ThinkTagStreamParser } from "./thinkTagParser.ts";

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Prompt tokens served from the upstream prompt cache, when the provider reports them. */
  cachedPromptTokens: number | null;
}

export type StreamEvent =
  ParsedTextEvent | { kind: "finish"; finishReason: string } | { kind: "usage"; usage: TokenUsage };

function parseNonNegativeTokenCount(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.floor(value);
}

export function extractCachedPromptTokens(record: Record<string, unknown>): number | null {
  // OpenAI / OpenAI-compatible nested detail objects.
  for (const detailsKey of ["prompt_tokens_details", "input_tokens_details"] as const) {
    const details = record[detailsKey];
    if (details && typeof details === "object" && !Array.isArray(details)) {
      const cached = parseNonNegativeTokenCount((details as Record<string, unknown>).cached_tokens);
      if (cached !== null) return cached;
    }
  }
  // Top-level spellings used by other OpenAI-compatible providers.
  for (const key of [
    "cached_tokens",
    "prompt_cache_hit_tokens",
    "cache_read_input_tokens",
  ] as const) {
    const cached = parseNonNegativeTokenCount(record[key]);
    if (cached !== null) return cached;
  }
  return null;
}

export function extractTokenUsage(raw: unknown): TokenUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const prompt =
    parseNonNegativeTokenCount(record.prompt_tokens) ??
    parseNonNegativeTokenCount(record.input_tokens);
  const completion =
    parseNonNegativeTokenCount(record.completion_tokens) ??
    parseNonNegativeTokenCount(record.output_tokens);
  const total = parseNonNegativeTokenCount(record.total_tokens);

  if (prompt === null && completion === null && total === null) {
    return null;
  }

  const promptTokens = prompt ?? 0;
  const completionTokens = completion ?? 0;
  const totalTokens = total ?? promptTokens + completionTokens;
  const cached = extractCachedPromptTokens(record);
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    // Clamp only against a reported prompt count: when the provider omits it,
    // promptTokens is a derived 0 and clamping would erase real cache hits.
    cachedPromptTokens:
      cached === null ? null : prompt !== null ? Math.min(cached, promptTokens) : cached,
  };
}

function extractText(raw: unknown): string {
  if (typeof raw === "string") {
    return raw;
  }
  if (Array.isArray(raw)) {
    let combined = "";
    for (const part of raw) {
      if (typeof part === "string") {
        combined += part;
      } else if (part && typeof part === "object") {
        const record = part as Record<string, unknown>;
        if (typeof record.text === "string") {
          combined += record.text;
        } else if (typeof record.content === "string") {
          combined += record.content;
        }
      }
    }
    return combined;
  }
  return "";
}

function extractReasoningText(container: Record<string, unknown>): string {
  return extractText(container.reasoning_content) || extractText(container.reasoning);
}

const FORBIDDEN_HEADER_NAMES = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "accept-encoding",
]);

interface HeaderOptions {
  /** Default Content-Type; `null` omits it (for multipart FormData, where fetch sets the boundary). */
  contentType?: string | null;
  accept?: string;
}

function buildHeaders(
  apiKey = "",
  extraHeaders?: Readonly<Record<string, string>>,
  options?: HeaderOptions,
): Record<string, string> {
  const headers: Record<string, string> = {};
  const keyByLower = new Map<string, string>();
  const setHeader = (name: string, value: string) => {
    const lower = name.toLowerCase();
    const existingKey = keyByLower.get(lower);
    if (existingKey && existingKey !== name) {
      delete headers[existingKey];
    }
    headers[name] = value;
    keyByLower.set(lower, name);
  };

  const contentType =
    options && "contentType" in options ? options.contentType : "application/json";
  if (contentType !== null && contentType !== undefined) {
    setHeader("Content-Type", contentType);
  }
  setHeader("Accept", options?.accept ?? "application/json");

  if (apiKey) {
    setHeader("Authorization", `Bearer ${apiKey}`);
  }
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      const trimmedKey = k.trim();
      if (!trimmedKey || typeof v !== "string") continue;
      const lower = trimmedKey.toLowerCase();
      if (FORBIDDEN_HEADER_NAMES.has(lower)) continue;
      // A provider-wide Content-Type would hide the multipart boundary that fetch sets.
      if (lower === "content-type" && contentType === null) continue;
      setHeader(trimmedKey, v);
    }
  }
  return headers;
}

const MAX_ERROR_BODY_BYTES = 16 * 1024;
const MAX_UPSTREAM_JSON_BYTES = 5 * 1024 * 1024;
const MAX_UPSTREAM_AUDIO_BYTES = 32 * 1024 * 1024;
/**
 * Relayed PCM is never held in memory, so this only stops a runaway upstream: about 46 minutes
 * of 24 kHz mono, well over what MAX_SPEECH_TEXT_CHARS of text takes to read.
 */
const MAX_UPSTREAM_PCM_STREAM_BYTES = 128 * 1024 * 1024;
const MAX_SSE_LINE_BUFFER_CHARS = 1024 * 1024;

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const contentLength = response.headers.get("content-length");
  if (contentLength) {
    const declared = Number.parseInt(contentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error("Response exceeded maximum allowed size");
    }
  }

  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf-8") > maxBytes) {
      throw new Error("Response exceeded maximum allowed size");
    }
    return text;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let totalBytes = 0;
  let result = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Response exceeded maximum allowed size");
      }
      result += decoder.decode(value, { stream: true });
    }
    result += decoder.decode();
    return result;
  } finally {
    reader.releaseLock();
  }
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const contentLength = response.headers.get("content-length");
  if (contentLength) {
    const declared = Number.parseInt(contentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error("Response exceeded maximum allowed size");
    }
  }

  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) {
      throw new Error("Response exceeded maximum allowed size");
    }
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Response exceeded maximum allowed size");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1 && chunks[0]) return chunks[0];
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

async function extractErrorMessage(
  response: Response,
  redactionCtx?: ErrorRedactionContext,
): Promise<string> {
  // Never reflect raw upstream auth or internal server error bodies to browsers.
  if (response.status === 401 || response.status === 403) {
    return "Authentication failed with the upstream LLM provider.";
  }
  if (response.status >= 500) {
    return "Upstream server error occurred.";
  }

  try {
    const text = await readBoundedText(response, MAX_ERROR_BODY_BYTES);
    const data: unknown = JSON.parse(text);
    if (data && typeof data === "object") {
      const record = data as Record<string, unknown>;
      const err = record.error;
      if (err && typeof err === "object" && (err as Record<string, unknown>).message) {
        return sanitizeErrorText(String((err as Record<string, unknown>).message), redactionCtx);
      }
      if (typeof err === "string" && err) {
        return sanitizeErrorText(err, redactionCtx);
      }
      if (record.detail) {
        return sanitizeErrorText(String(record.detail), redactionCtx);
      }
      if (record.message) {
        return sanitizeErrorText(String(record.message), redactionCtx);
      }
    }
  } catch {
    // ignore oversized or non-JSON error bodies
  }
  return `HTTP ${response.status} error occurred.`;
}

export interface FetchModelsParams {
  baseUrl: string;
  apiKey?: string;
  extraHeaders?: Readonly<Record<string, string>>;
  timeoutSeconds?: number;
  providerLabel?: string;
  signal?: AbortSignal;
}

const VISION_FAMILY_HINTS = [
  "llava",
  "bakllava",
  "moondream",
  "minicpm-v",
  "internvl",
  "pixtral",
  "qwen2-vl",
  "qwen2.5-vl",
  "qwen3-vl",
];

function stringArrayLower(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

const AUDIO_HINTS = ["audio", "speech", "whisper", "transcribe"];
const TEXT_CAPABILITY_HINTS = ["text", "chat", "completion", "instruct", "generate"];
/** Transcription-only families: they do not accept text prompts, so text routes must reject them. */
const ASR_ONLY_HINTS = ["whisper", "wav2vec", "paraformer", "sensevoice"];

function modalitiesFromNames(names: readonly string[]): ModelModality[] {
  const modalities = new Set<ModelModality>();
  if (names.some((name) => TEXT_CAPABILITY_HINTS.some((hint) => name.includes(hint)))) {
    modalities.add("text");
  }
  for (const name of names) {
    if (name.includes("image") || name.includes("vision")) {
      modalities.add("image");
    }
    if (AUDIO_HINTS.some((hint) => name.includes(hint))) {
      modalities.add("audio");
    }
  }
  return [...modalities];
}

/**
 * Best-effort input-modality inference from one upstream `/models` entry.
 * Explicit fields win (`supports_vision`/`vision` booleans, `capabilities`,
 * architecture modality/input_modalities); otherwise well-known vision model
 * families and ID patterns are used. The result always includes `text` unless
 * the upstream describes an audio/image-only model. Returns undefined when the
 * upstream provides no usable evidence, so configured models stay authoritative.
 */
export function detectInputModalities(
  record: Record<string, unknown>,
  modelId: string,
): ModelModality[] | undefined {
  for (const key of ["supports_vision", "vision"] as const) {
    if (typeof record[key] === "boolean") {
      return record[key] ? ["text", "image"] : ["text"];
    }
  }

  const capabilities = stringArrayLower(record.capabilities);
  if (capabilities.length > 0) {
    const modalities = modalitiesFromNames(capabilities);
    return modalities.length > 0 ? modalities : undefined;
  }

  const architecture =
    record.architecture &&
    typeof record.architecture === "object" &&
    !Array.isArray(record.architecture)
      ? (record.architecture as Record<string, unknown>)
      : null;
  if (architecture) {
    const modality =
      typeof architecture.modality === "string" ? architecture.modality.toLowerCase() : "";
    if (modality) {
      const modalities = modalitiesFromNames(modality.split(/[+/,]/));
      return modalities.length > 0 ? modalities : undefined;
    }
    const inputModalities = stringArrayLower(architecture.input_modalities);
    if (inputModalities.length > 0) {
      const modalities = modalitiesFromNames(inputModalities);
      return modalities.length > 0 ? modalities : undefined;
    }
  }

  const details =
    record.details && typeof record.details === "object" && !Array.isArray(record.details)
      ? (record.details as Record<string, unknown>)
      : null;
  const familyNames = details
    ? [
        ...stringArrayLower(details.families),
        ...(typeof details.family === "string" ? [details.family.trim().toLowerCase()] : []),
      ]
    : [];
  if (
    familyNames.some((family) =>
      VISION_FAMILY_HINTS.some((hint) => family === hint || family.includes(hint)),
    )
  ) {
    return ["text", "image"];
  }

  const idLower = modelId.trim().toLowerCase();
  if (ASR_ONLY_HINTS.some((hint) => idLower.includes(hint))) {
    return ["audio"];
  }
  if (
    VISION_FAMILY_HINTS.some((hint) => idLower.includes(hint)) ||
    /(?:^|[-_])vl(?:[-_]|$)/.test(idLower) ||
    idLower.includes("vision")
  ) {
    return ["text", "image"];
  }
  if (AUDIO_HINTS.some((hint) => idLower.includes(hint))) {
    return ["text", "audio"];
  }

  return undefined;
}

export async function fetchModels(
  {
    baseUrl,
    apiKey = "",
    extraHeaders,
    timeoutSeconds = 30,
    providerLabel = "LLM provider",
    signal,
  }: FetchModelsParams,
  fetchFn: typeof fetch = fetch,
): Promise<ModelInfo[]> {
  const url = `${baseUrl.replace(/\/+$/, "")}/models`;
  const headers = buildHeaders(apiKey, extraHeaders);
  const timeoutSignal = AbortSignal.timeout(timeoutSeconds * 1000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "GET",
      headers,
      redirect: "error",
      signal: combinedSignal,
    });
  } catch (err) {
    if (signal?.aborted) {
      throw err;
    }
    if (isTimeoutError(err) || timeoutSignal.aborted) {
      throw new LLMClientError(
        `Timed out while fetching models from "${providerLabel}" (${timeoutSeconds}s).`,
        null,
        "timeout",
      );
    }
    if (isRedirectError(err)) {
      throw new LLMClientError(
        `Received an unexpected redirect from "${providerLabel}".`,
        null,
        "redirect",
      );
    }
    if (isConnectError(err)) {
      throw new LLMClientError(
        `Failed to connect to "${providerLabel}". Please check that the LLM server is running.`,
        null,
        "connect",
      );
    }
    throw new LLMClientError(
      `An error occurred while communicating with "${providerLabel}".`,
      null,
      "unknown",
    );
  }

  const redactionCtx: ErrorRedactionContext = { baseUrl, apiKey, extraHeaders };
  if (response.status >= 400) {
    const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
    const detail = await extractErrorMessage(response, redactionCtx);
    throw new LLMClientError(
      `Failed to fetch models from "${providerLabel}" (${response.status}): ${detail}`,
      response.status,
      "upstream_http",
      retryAfterSeconds,
    );
  }

  let payload: unknown;
  try {
    const rawText = await readBoundedText(response, MAX_UPSTREAM_JSON_BYTES);
    payload = JSON.parse(rawText);
  } catch {
    throw new LLMClientError(
      `Unable to parse model list response from "${providerLabel}".`,
      null,
      "parse",
    );
  }

  let rawItems: unknown[] = [];
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    if (Array.isArray(record.data)) {
      rawItems = record.data;
    } else if (Array.isArray(record.models)) {
      rawItems = record.models;
    }
  } else if (Array.isArray(payload)) {
    rawItems = payload;
  }

  const models: ModelInfo[] = [];
  const seen = new Set<string>();
  for (const item of rawItems) {
    if (models.length >= MAX_DISCOVERED_MODELS) {
      break;
    }
    let modelId = "";
    let ownedBy = "";
    let inputModalities: ModelModality[] | undefined;
    if (typeof item === "string") {
      modelId = item.trim();
      inputModalities = detectInputModalities({}, modelId);
    } else if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      modelId = String(record.id ?? record.name ?? record.model ?? "").trim();
      ownedBy = String(record.owned_by ?? "");
      inputModalities = detectInputModalities(record, modelId);
    } else {
      continue;
    }
    if (modelId && !seen.has(modelId)) {
      seen.add(modelId);
      models.push({
        id: modelId,
        owned_by: ownedBy,
        ...(inputModalities !== undefined ? { input: inputModalities } : {}),
      });
    }
  }

  models.sort((a, b) => a.id.toLowerCase().localeCompare(b.id.toLowerCase()));
  return models;
}

export interface TranscribeAudioParams {
  baseUrl: string;
  model: string;
  /** Raw audio bytes recorded in the browser. */
  audioData: Uint8Array;
  mimeType: string;
  filename?: string;
  /** Optional Whisper language hint such as `ja` or `en`. */
  language?: string;
  apiKey?: string;
  extraHeaders?: Readonly<Record<string, string>>;
  timeoutSeconds?: number;
  providerLabel?: string;
  signal?: AbortSignal;
}

export interface TranscribeAudioResult {
  text: string;
}

function audioFilenameForMime(mimeType: string): string {
  const mime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const subtype = mime.startsWith("audio/") ? mime.slice("audio/".length) : "webm";
  switch (subtype) {
    case "mpeg":
    case "mp3":
      return "audio.mp3";
    case "mp4":
    case "m4a":
    case "x-m4a":
      return "audio.m4a";
    case "wav":
    case "x-wav":
      return "audio.wav";
    case "ogg":
      return "audio.ogg";
    case "flac":
      return "audio.flac";
    default:
      return "audio.webm";
  }
}

function mapAudioRequestError(
  err: unknown,
  context: {
    providerLabel: string;
    timeoutSeconds: number;
    timeoutSignal: AbortSignal;
    signal?: AbortSignal;
  },
): unknown {
  if (err instanceof LLMClientError) return err;
  if (context.signal?.aborted && !context.timeoutSignal.aborted) return err;
  if (isTimeoutError(err) || context.timeoutSignal.aborted) {
    return new LLMClientError(
      `Timed out while communicating with "${context.providerLabel}" (${context.timeoutSeconds}s).`,
      null,
      "timeout",
    );
  }
  if (isRedirectError(err)) {
    return new LLMClientError(
      `Received an unexpected redirect from "${context.providerLabel}".`,
      null,
      "redirect",
    );
  }
  if (isConnectError(err)) {
    return new LLMClientError(
      `Failed to connect to "${context.providerLabel}". Please check the server status.`,
      null,
      "connect",
    );
  }
  return new LLMClientError(
    `An error occurred while communicating with "${context.providerLabel}".`,
    null,
    "unknown",
  );
}

/** Transcribe recorded speech with an OpenAI-compatible `/audio/transcriptions` endpoint. */
export async function transcribeAudio(
  {
    baseUrl,
    model,
    audioData,
    mimeType,
    filename,
    language,
    apiKey = "",
    extraHeaders,
    timeoutSeconds = 120,
    providerLabel = "LLM provider",
    signal,
  }: TranscribeAudioParams,
  fetchFn: typeof fetch = fetch,
): Promise<TranscribeAudioResult> {
  const url = `${baseUrl.replace(/\/+$/, "")}/audio/transcriptions`;
  const headers = buildHeaders(apiKey, extraHeaders, { contentType: null });
  const audioCopy = new Uint8Array(audioData.byteLength);
  audioCopy.set(audioData);
  const form = new FormData();
  form.append("model", model);
  form.append(
    "file",
    new Blob([audioCopy], { type: mimeType }),
    filename ?? audioFilenameForMime(mimeType),
  );
  form.append("response_format", "json");
  const languageHint = language?.trim();
  if (languageHint) {
    form.append("language", languageHint);
  }

  const timeoutSignal = AbortSignal.timeout(timeoutSeconds * 1000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const redactionCtx: ErrorRedactionContext = { baseUrl, apiKey, extraHeaders };

  try {
    const response = await fetchFn(url, {
      method: "POST",
      headers,
      body: form,
      redirect: "error",
      signal: combinedSignal,
    });
    if (response.status >= 400) {
      const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
      const detail = await extractErrorMessage(response, redactionCtx);
      throw new LLMClientError(
        `Error from "${providerLabel}" (${response.status}): ${detail}`,
        response.status,
        "upstream_http",
        retryAfterSeconds,
      );
    }

    const rawText = await readBoundedText(response, MAX_UPSTREAM_JSON_BYTES);
    let payload: unknown;
    try {
      payload = JSON.parse(rawText);
    } catch {
      throw new LLMClientError(
        `Unable to parse transcription response from "${providerLabel}".`,
        response.status,
        "parse",
      );
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new LLMClientError(
        `Unable to parse transcription response from "${providerLabel}".`,
        response.status,
        "parse",
      );
    }
    const text = (payload as Record<string, unknown>).text;
    if (typeof text !== "string") {
      throw new LLMClientError(
        `Unable to parse transcription response from "${providerLabel}".`,
        response.status,
        "parse",
      );
    }
    return { text };
  } catch (err) {
    throw mapAudioRequestError(err, {
      providerLabel,
      timeoutSeconds,
      timeoutSignal,
      signal,
    });
  }
}

export interface SynthesizeSpeechParams {
  baseUrl: string;
  model: string;
  input: string;
  voice: string;
  /** Optional language hint sent to providers that support it (e.g. Qwen3-TTS). */
  language?: string;
  /** Optional style/tone instruction sent to providers that support it (e.g. Qwen3-TTS, OpenAI). */
  instructions?: string;
  responseFormat?: string;
  apiKey?: string;
  extraHeaders?: Readonly<Record<string, string>>;
  timeoutSeconds?: number;
  providerLabel?: string;
  signal?: AbortSignal;
}

export interface SynthesizedSpeech {
  audio: Uint8Array;
  contentType: string;
}

/** Synthesize speech with an OpenAI-compatible `/audio/speech` endpoint. */
export async function synthesizeSpeech(
  {
    baseUrl,
    model,
    input,
    voice,
    language,
    instructions,
    responseFormat = "mp3",
    apiKey = "",
    extraHeaders,
    timeoutSeconds = 120,
    providerLabel = "LLM provider",
    signal,
  }: SynthesizeSpeechParams,
  fetchFn: typeof fetch = fetch,
): Promise<SynthesizedSpeech> {
  const url = `${baseUrl.replace(/\/+$/, "")}/audio/speech`;
  const headers = buildHeaders(apiKey, extraHeaders, {
    accept: "audio/mpeg, audio/wav, audio/ogg, application/octet-stream, application/json",
  });
  const languageHint = language?.trim();
  const instructionsText = instructions?.trim();
  const body: Record<string, string> = {
    model,
    input,
    voice,
    response_format: responseFormat,
  };
  if (languageHint) {
    body.language = languageHint;
  }
  if (instructionsText) {
    body.instructions = instructionsText;
  }
  const timeoutSignal = AbortSignal.timeout(timeoutSeconds * 1000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const redactionCtx: ErrorRedactionContext = { baseUrl, apiKey, extraHeaders };

  try {
    const response = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      signal: combinedSignal,
    });
    if (response.status >= 400) {
      const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
      const detail = await extractErrorMessage(response, redactionCtx);
      throw new LLMClientError(
        `Error from "${providerLabel}" (${response.status}): ${detail}`,
        response.status,
        "upstream_http",
        retryAfterSeconds,
      );
    }

    const rawContentType = response.headers.get("content-type") ?? "";
    const contentType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
    if (contentType.includes("json") || contentType.startsWith("text/")) {
      throw new LLMClientError(
        `Unable to synthesize speech with "${providerLabel}".`,
        response.status,
        "parse",
      );
    }
    const audio = await readBoundedBytes(response, MAX_UPSTREAM_AUDIO_BYTES);
    if (audio.byteLength === 0) {
      throw new LLMClientError(
        `Received an empty audio response from "${providerLabel}".`,
        response.status,
        "parse",
      );
    }
    if (
      contentType &&
      !contentType.startsWith("audio/") &&
      contentType !== "application/octet-stream"
    ) {
      throw new LLMClientError(
        `Received an unexpected response from "${providerLabel}" while synthesizing speech.`,
        response.status,
        "parse",
      );
    }
    return { audio, contentType: contentType || "audio/mpeg" };
  } catch (err) {
    throw mapAudioRequestError(err, {
      providerLabel,
      timeoutSeconds,
      timeoutSignal,
      signal,
    });
  }
}

export interface SynthesizeSpeechStreamParams {
  baseUrl: string;
  model: string;
  input: string;
  voice: string;
  /** Optional language hint sent to providers that support it (e.g. Qwen3-TTS). */
  language?: string;
  /** Optional style/tone instruction sent to providers that support it (e.g. Qwen3-TTS). */
  instructions?: string;
  apiKey?: string;
  extraHeaders?: Readonly<Record<string, string>>;
  timeoutSeconds?: number;
  providerLabel?: string;
  signal?: AbortSignal;
}

export interface SynthesizedSpeechStream {
  sampleRate: number;
  channels: number;
  contentType: "audio/pcm";
  stream: ReadableStream<Uint8Array>;
}

interface SpeechStreamAudioEvent {
  audio: Uint8Array;
  sampleRate: number;
  channels: number;
}

const DEFAULT_STREAMING_TTS_SAMPLE_RATE = 24000;
const DEFAULT_STREAMING_TTS_CHANNELS = 1;

/** Resolve the LiteLLM vLLM passthrough speech endpoint from the provider's OpenAI base URL. */
function resolveSpeechStreamUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (/\/v1$/i.test(trimmed)) {
    return `${trimmed.replace(/\/v1$/i, "")}/vllm/audio/speech`;
  }
  return `${trimmed}/vllm/audio/speech`;
}

function parsePositiveInteger(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    if (parsed > 0) return parsed;
  }
  return null;
}

function streamingAudioErrorMessage(rawError: unknown): string {
  if (rawError && typeof rawError === "object") {
    const record = rawError as Record<string, unknown>;
    if (record.message !== undefined) return String(record.message);
    if (record.detail !== undefined) return String(record.detail);
  }
  if (rawError !== undefined && rawError !== null) return String(rawError);
  return "Unknown streaming error";
}

/**
 * Synthesize speech through a LiteLLM vLLM passthrough SSE endpoint that streams base64
 * PCM16 deltas (`speech.audio.delta`). Yields raw PCM bytes together with their format.
 */
async function* streamSynthesizedSpeechEvents(
  {
    baseUrl,
    model,
    input,
    voice,
    language,
    instructions,
    apiKey = "",
    extraHeaders,
    timeoutSeconds = 120,
    providerLabel = "LLM provider",
    signal,
  }: SynthesizeSpeechStreamParams,
  fetchFn: typeof fetch = fetch,
): AsyncGenerator<SpeechStreamAudioEvent> {
  const url = resolveSpeechStreamUrl(baseUrl);
  const headers = buildHeaders(apiKey, extraHeaders, {
    accept: "text/event-stream, application/json",
  });
  const languageHint = language?.trim();
  const instructionsText = instructions?.trim();
  const body: Record<string, string | boolean> = {
    model,
    input,
    voice,
    response_format: "pcm",
    stream: true,
    stream_format: "sse",
  };
  if (languageHint) {
    body.language = languageHint;
  }
  if (instructionsText) {
    body.instructions = instructionsText;
  }
  const redactionCtx: ErrorRedactionContext = { baseUrl, apiKey, extraHeaders };

  const upstreamAbort = new AbortController();
  let timedOut = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };
  const resetIdleTimer = () => {
    clearIdleTimer();
    idleTimer = setTimeout(() => {
      timedOut = true;
      upstreamAbort.abort(new Error("Upstream read timeout"));
    }, Math.max(5, timeoutSeconds) * 1000);
  };
  const onExternalAbort = () => {
    upstreamAbort.abort(signal?.reason);
  };
  if (signal) {
    if (signal.aborted) upstreamAbort.abort(signal.reason);
    else signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    resetIdleTimer();
    const response = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      signal: upstreamAbort.signal,
    });
    if (response.status >= 400) {
      // The idle timer still runs here, so an error body that stalls cannot hang the request.
      const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
      const detail = await extractErrorMessage(response, redactionCtx);
      throw new LLMClientError(
        `Error from "${providerLabel}" (${response.status}): ${detail}`,
        response.status,
        "upstream_http",
        retryAfterSeconds,
      );
    }
    clearIdleTimer();
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (!contentType.includes("text/event-stream")) {
      throw new LLMClientError(
        `Unable to synthesize speech with "${providerLabel}".`,
        response.status,
        "parse",
      );
    }
    if (!response.body) {
      throw new LLMClientError(
        `Received an empty audio response from "${providerLabel}".`,
        response.status,
        "parse",
      );
    }

    reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let lineBuffer = "";
    let sampleRate = 0;
    let channels = 0;
    let audioBytesTotal = 0;
    let sawAudio = false;
    let sawDone = false;

    const processLine = function* (rawLine: string): Generator<SpeechStreamAudioEvent> {
      const line = rawLine.trim();
      if (!line || line.startsWith(":") || !line.startsWith("data:")) return;
      const dataStr = line.slice(5).trim();
      if (!dataStr) return;
      if (dataStr === "[DONE]") {
        sawDone = true;
        return;
      }
      let payload: unknown;
      try {
        payload = JSON.parse(dataStr);
      } catch {
        return;
      }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
      const record = payload as Record<string, unknown>;
      const type = typeof record.type === "string" ? record.type : "";
      if (record.error || type === "error") {
        const message = sanitizeErrorText(
          streamingAudioErrorMessage(record.error ?? record.message ?? record.detail),
          redactionCtx,
        );
        throw new LLMClientError(`Streaming error occurred: ${message}`, null, "stream");
      }
      if (type === "speech.audio.done" || type === "done") {
        sawDone = true;
        return;
      }
      if (type !== "speech.audio.delta" && typeof record.audio !== "string") {
        return;
      }

      const responseFormat =
        typeof record.response_format === "string"
          ? record.response_format.trim().toLowerCase()
          : "";
      if (responseFormat && responseFormat !== "pcm") {
        throw new LLMClientError(
          `Received unsupported streaming audio format from "${providerLabel}".`,
          null,
          "parse",
        );
      }
      const reportedRate = parsePositiveInteger(record.sample_rate);
      const reportedChannels = parsePositiveInteger(record.channels);
      if (sampleRate === 0) {
        sampleRate = reportedRate ?? DEFAULT_STREAMING_TTS_SAMPLE_RATE;
      }
      if (channels === 0) {
        channels = reportedChannels ?? DEFAULT_STREAMING_TTS_CHANNELS;
      }
      if (reportedRate !== null && reportedRate !== sampleRate) {
        throw new LLMClientError(
          `Received inconsistent audio format from "${providerLabel}".`,
          null,
          "parse",
        );
      }
      if (reportedChannels !== null && reportedChannels !== channels) {
        throw new LLMClientError(
          `Received inconsistent audio format from "${providerLabel}".`,
          null,
          "parse",
        );
      }
      if (typeof record.audio !== "string" || record.audio.length === 0) return;

      const decoded = Buffer.from(record.audio, "base64");
      if (decoded.byteLength === 0) return;
      audioBytesTotal += decoded.byteLength;
      if (audioBytesTotal > MAX_UPSTREAM_PCM_STREAM_BYTES) {
        throw new LLMClientError(
          `Response from "${providerLabel}" exceeded maximum allowed size.`,
          null,
          "parse",
        );
      }
      sawAudio = true;
      yield { audio: Uint8Array.from(decoded), sampleRate, channels };
    };

    while (true) {
      if (upstreamAbort.signal.aborted) {
        await reader.cancel().catch(() => {});
        throw upstreamAbort.signal.reason ?? new Error("Upstream stream aborted");
      }
      resetIdleTimer();
      const { value, done } = await reader.read();
      clearIdleTimer();
      if (done) break;
      if (upstreamAbort.signal.aborted) {
        await reader.cancel().catch(() => {});
        throw upstreamAbort.signal.reason ?? new Error("Upstream stream aborted");
      }

      const scanFrom = lineBuffer.length;
      lineBuffer += decoder.decode(value, { stream: true });
      if (lineBuffer.length > MAX_SSE_LINE_BUFFER_CHARS) {
        await reader.cancel().catch(() => {});
        throw new LLMClientError(
          `Upstream response from "${providerLabel}" exceeded maximum line buffer size.`,
          null,
          "stream",
        );
      }
      let lineStart = 0;
      let newlineIdx = lineBuffer.indexOf("\n", scanFrom);
      while (newlineIdx !== -1) {
        const rawLine = lineBuffer.slice(lineStart, newlineIdx);
        lineStart = newlineIdx + 1;
        for (const event of processLine(rawLine)) {
          yield event;
        }
        newlineIdx = lineBuffer.indexOf("\n", lineStart);
      }
      if (lineStart > 0) {
        lineBuffer = lineBuffer.slice(lineStart);
      }
    }

    lineBuffer += decoder.decode();
    if (lineBuffer.trim()) {
      for (const rawLine of lineBuffer.split("\n")) {
        for (const event of processLine(rawLine)) {
          yield event;
        }
      }
    }

    if (!sawAudio) {
      throw new LLMClientError(
        `Received an empty audio response from "${providerLabel}".`,
        null,
        "parse",
      );
    }
    if (!sawDone) {
      throw new LLMClientError(
        `Response from "${providerLabel}" ended before it was complete.`,
        null,
        "stream",
      );
    }
  } catch (err) {
    if (err instanceof LLMClientError) throw err;
    // Not a normal end: the audio sent so far is incomplete.
    if (signal?.aborted && !timedOut) throw signal.reason ?? err;
    if (timedOut || isTimeoutError(err)) {
      throw new LLMClientError(
        `Response from "${providerLabel}" timed out (${timeoutSeconds}s).`,
        null,
        "timeout",
      );
    }
    if (isRedirectError(err)) {
      throw new LLMClientError(
        `Received an unexpected redirect from "${providerLabel}".`,
        null,
        "redirect",
      );
    }
    if (isConnectError(err)) {
      throw new LLMClientError(
        `Failed to connect to "${providerLabel}". Please check the server status.`,
        null,
        "connect",
      );
    }
    throw new LLMClientError(
      `An error occurred while communicating with "${providerLabel}".`,
      null,
      "unknown",
    );
  } finally {
    clearIdleTimer();
    if (signal) signal.removeEventListener("abort", onExternalAbort);
    if (reader) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

/**
 * Open a streaming speech synthesis request. Resolves once the first PCM chunk arrives so the
 * caller can send response headers, then relays the remaining chunks with backpressure.
 */
export async function openSynthesizedSpeechStream(
  params: SynthesizeSpeechStreamParams,
  fetchFn: typeof fetch = fetch,
): Promise<SynthesizedSpeechStream> {
  const providerLabel = params.providerLabel ?? "LLM provider";
  // An async generator only handles return() after its pending read settles, so cancelling has to
  // abort that read itself.
  const cancelController = new AbortController();
  const events = streamSynthesizedSpeechEvents(
    {
      ...params,
      signal: params.signal
        ? AbortSignal.any([params.signal, cancelController.signal])
        : cancelController.signal,
    },
    fetchFn,
  );
  let first: IteratorResult<SpeechStreamAudioEvent>;
  try {
    first = await events.next();
  } catch (err) {
    await events.return(undefined).catch(() => {});
    throw err;
  }
  if (first.done) {
    await events.return(undefined).catch(() => {});
    throw new LLMClientError(
      `Received an empty audio response from "${providerLabel}".`,
      null,
      "parse",
    );
  }

  const { sampleRate, channels } = first.value;
  let pendingFirst: Uint8Array | null = first.value.audio;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (pendingFirst) {
        const chunk = pendingFirst;
        pendingFirst = null;
        controller.enqueue(chunk);
        return;
      }
      try {
        while (true) {
          const next = await events.next();
          if (next.done) {
            controller.close();
            return;
          }
          if (next.value.sampleRate !== sampleRate || next.value.channels !== channels) {
            throw new LLMClientError(
              `Received inconsistent audio format from "${providerLabel}".`,
              null,
              "parse",
            );
          }
          if (next.value.audio.byteLength > 0) {
            controller.enqueue(next.value.audio);
            return;
          }
        }
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel() {
      cancelController.abort();
      await events.return(undefined).catch(() => {});
    },
  });

  return { sampleRate, channels, contentType: "audio/pcm", stream };
}

export interface StreamChatCompletionParams {
  baseUrl: string;
  model: string;
  messages: ChatMessage[];
  apiKey?: string;
  temperature?: number;
  maxTokens?: number | null;
  /** Top-level `reasoning_effort` request field for the selected model. */
  reasoningEffort?: string | number | null;
  /**
   * Top-level `prompt_cache_key` request field: a stable affinity key for requests
   * sharing a prompt prefix (see services/promptCache.ts). The handler sets it
   * unless the provider opted out (`prompt_cache_key: false`); providers that
   * reject unknown fields need that opt-out.
   */
  promptCacheKey?: string | null;
  /**
   * When true, send `stream_options.include_usage` so the streaming response
   * carries a usage object (including cached-token counts where reported).
   * The server passes this by default (providers opt out with
   * `include_usage: false`); there is no automatic retry without it.
   */
  includeUsage?: boolean;
  /** Provider-specific request body fields merged into the chat request. */
  extraBody?: Readonly<Record<string, unknown>>;
  timeoutSeconds?: number;
  maxTotalDurationSeconds?: number;
  extraHeaders?: Readonly<Record<string, string>>;
  providerLabel?: string;
  signal?: AbortSignal;
}

export async function* streamChatCompletion(
  {
    baseUrl,
    model,
    messages,
    apiKey = "",
    temperature = 0.3,
    maxTokens = null,
    reasoningEffort,
    promptCacheKey,
    includeUsage,
    extraBody,
    timeoutSeconds = 120,
    maxTotalDurationSeconds,
    extraHeaders,
    providerLabel = "LLM provider",
    signal,
  }: StreamChatCompletionParams,
  fetchFn: typeof fetch = fetch,
): AsyncGenerator<StreamEvent> {
  const url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers = buildHeaders(apiKey, extraHeaders);
  headers.Accept = "text/event-stream, application/json";

  // Provider-specific fields first; the standard request fields below always win.
  const body: Record<string, unknown> = {
    ...(extraBody ?? {}),
    model,
    messages,
    temperature,
    stream: true,
  };
  if (reasoningEffort !== undefined && reasoningEffort !== null) {
    body.reasoning_effort = reasoningEffort;
  }
  if (promptCacheKey?.trim()) {
    // OpenAI caps prompt_cache_key at 64 characters; derived keys are well under that.
    body.prompt_cache_key = promptCacheKey.trim().slice(0, 64);
  }
  if (includeUsage) {
    const existingStreamOptions =
      body.stream_options &&
      typeof body.stream_options === "object" &&
      !Array.isArray(body.stream_options)
        ? (body.stream_options as Record<string, unknown>)
        : {};
    body.stream_options = { ...existingStreamOptions, include_usage: true };
  } else if (
    body.stream_options &&
    typeof body.stream_options === "object" &&
    !Array.isArray(body.stream_options) &&
    "include_usage" in body.stream_options
  ) {
    // Opted out: strip any include_usage smuggled in via extraBody, keeping
    // other stream_options keys the caller may have set.
    const strippedStreamOptions = { ...(body.stream_options as Record<string, unknown>) };
    delete strippedStreamOptions.include_usage;
    if (Object.keys(strippedStreamOptions).length > 0) {
      body.stream_options = strippedStreamOptions;
    } else {
      delete body.stream_options;
    }
  }
  if (maxTokens !== null && maxTokens > 0) {
    body.max_tokens = maxTokens;
  }

  const parser = new ThinkTagStreamParser();
  const upstreamAbort = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    upstreamAbort.abort(signal?.reason);
  };
  if (signal) {
    if (signal.aborted) {
      upstreamAbort.abort(signal.reason);
    } else {
      signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let totalTimer: ReturnType<typeof setTimeout> | null = null;
  let totalTimedOut = false;
  const effectiveTotalSeconds =
    maxTotalDurationSeconds !== undefined && maxTotalDurationSeconds > 0
      ? maxTotalDurationSeconds
      : Math.min(Math.max(timeoutSeconds * 3, 180), MAX_STREAM_TOTAL_SECONDS);

  const resetIdleTimer = (ms: number) => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOut = true;
      upstreamAbort.abort(new Error("Upstream read timeout"));
    }, ms);
  };
  const clearTimers = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (totalTimer !== null) {
      clearTimeout(totalTimer);
      totalTimer = null;
    }
  };

  const redactionCtx: ErrorRedactionContext = { baseUrl, apiKey, extraHeaders };

  try {
    totalTimer = setTimeout(() => {
      timedOut = true;
      totalTimedOut = true;
      upstreamAbort.abort(new Error("Upstream total stream duration exceeded"));
    }, effectiveTotalSeconds * 1000);
    resetIdleTimer(Math.max(15, timeoutSeconds) * 1000);
    const response = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      signal: upstreamAbort.signal,
    });

    if (response.status >= 400) {
      const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
      const detail = await extractErrorMessage(response, redactionCtx);
      throw new LLMClientError(
        `Error from "${providerLabel}" (${response.status}): ${detail}`,
        response.status,
        "upstream_http",
        retryAfterSeconds,
      );
    }

    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();

    // Non-streaming JSON fallback
    if (contentType.includes("application/json") && !contentType.includes("text/event-stream")) {
      const rawText = await readBoundedText(response, MAX_UPSTREAM_JSON_BYTES);
      let payload: {
        choices?: Array<{
          finish_reason?: unknown;
          message?: Record<string, unknown>;
        }>;
        usage?: unknown;
      };
      try {
        payload = JSON.parse(rawText) as typeof payload;
      } catch {
        throw new LLMClientError(
          `Received an invalid JSON response from "${providerLabel}".`,
          response.status,
          "parse",
        );
      }
      const choices = payload.choices ?? [];
      if (choices.length > 0) {
        const choice = choices[0];
        const msg = choice?.message ?? {};
        const reasoning = extractReasoningText(msg);
        if (reasoning) {
          parser.markExternalReasoning();
          yield { kind: "reasoning", text: reasoning };
        }
        const content = extractText(msg.content);
        for (const evt of parser.feed(content)) {
          yield evt;
        }
        for (const evt of parser.flush()) {
          yield evt;
        }
        if (typeof choice?.finish_reason === "string" && choice.finish_reason) {
          yield { kind: "finish", finishReason: choice.finish_reason };
        }
      }
      const usage = extractTokenUsage(payload.usage);
      if (usage) {
        yield { kind: "usage", usage };
      }
      return;
    }

    if (!response.body) {
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let lineBuffer = "";
    let lastFinishReason: string | null = null;

    const processLine = function* (rawLine: string): Generator<StreamEvent | "DONE"> {
      const line = rawLine.trim();
      if (!line || line.startsWith(":")) {
        return;
      }
      const dataStr = line.startsWith("data:") ? line.slice(5).trim() : line;
      if (!dataStr) {
        return;
      }
      if (dataStr === "[DONE]") {
        yield "DONE";
        return;
      }

      let chunkJson: unknown;
      try {
        chunkJson = JSON.parse(dataStr);
      } catch {
        return;
      }

      if (!chunkJson || typeof chunkJson !== "object") {
        return;
      }
      const record = chunkJson as Record<string, unknown>;
      if (record.error) {
        const err = record.error;
        const msg =
          typeof err === "object" && err !== null && "message" in err
            ? sanitizeErrorText(String((err as Record<string, unknown>).message), redactionCtx)
            : sanitizeErrorText(String(err), redactionCtx);
        throw new LLMClientError(`Streaming error occurred: ${msg}`, null, "stream");
      }

      const chunkUsage = extractTokenUsage(record.usage);
      if (chunkUsage) {
        yield { kind: "usage", usage: chunkUsage };
      }

      const choices = Array.isArray(record.choices) ? record.choices : null;
      if (!choices || choices.length === 0) {
        return;
      }

      const choice = choices[0] as Record<string, unknown>;
      if (typeof choice.finish_reason === "string" && choice.finish_reason) {
        lastFinishReason = choice.finish_reason;
      }
      const delta = (choice.delta ?? choice.message ?? {}) as Record<string, unknown>;

      const reasoningDelta = extractReasoningText(delta);
      if (reasoningDelta) {
        parser.markExternalReasoning();
        yield { kind: "reasoning", text: reasoningDelta };
      }

      const contentDelta = extractText(delta.content);
      if (contentDelta) {
        for (const evt of parser.feed(contentDelta)) {
          yield evt;
        }
      }
    };

    try {
      let finished = false;
      while (!finished) {
        if (upstreamAbort.signal.aborted) {
          await reader.cancel().catch(() => {});
          throw upstreamAbort.signal.reason ?? new Error("Upstream stream aborted");
        }
        resetIdleTimer(timeoutSeconds * 1000);
        const { value, done } = await reader.read();
        if (done) break;
        if (upstreamAbort.signal.aborted) {
          await reader.cancel().catch(() => {});
          throw upstreamAbort.signal.reason ?? new Error("Upstream stream aborted");
        }

        // The kept remainder never holds a newline, so only the new text is scanned. A long line
        // sent in small pieces stays linear.
        const scanFrom = lineBuffer.length;
        lineBuffer += decoder.decode(value, { stream: true });
        if (lineBuffer.length > MAX_SSE_LINE_BUFFER_CHARS) {
          await reader.cancel().catch(() => {});
          throw new LLMClientError(
            `Upstream response from "${providerLabel}" exceeded maximum line buffer size.`,
            null,
            "stream",
          );
        }
        let lineStart = 0;
        let newlineIdx = lineBuffer.indexOf("\n", scanFrom);
        while (newlineIdx !== -1) {
          const rawLine = lineBuffer.slice(lineStart, newlineIdx);
          lineStart = newlineIdx + 1;
          for (const item of processLine(rawLine)) {
            if (item === "DONE") {
              finished = true;
              break;
            }
            yield item;
          }
          if (finished) break;
          newlineIdx = lineBuffer.indexOf("\n", lineStart);
        }
        if (lineStart > 0) {
          lineBuffer = lineBuffer.slice(lineStart);
        }
      }

      if (!finished) {
        lineBuffer += decoder.decode();
        if (lineBuffer.trim()) {
          for (const rawLine of lineBuffer.split("\n")) {
            for (const item of processLine(rawLine)) {
              if (item === "DONE") {
                finished = true;
                break;
              }
              yield item;
            }
            if (finished) break;
          }
        }
      }

      // A complete response ends with [DONE] or a finish_reason; anything else was cut off
      // (upstream crash, proxy idle timeout) and must not be reported as a finished answer.
      if (!finished && !lastFinishReason && !upstreamAbort.signal.aborted) {
        throw new LLMClientError(
          `Response from "${providerLabel}" ended before it was complete.`,
          null,
          "stream",
        );
      }

      for (const evt of parser.flush()) {
        yield evt;
      }
      if (lastFinishReason) {
        yield { kind: "finish", finishReason: lastFinishReason };
      }
    } finally {
      reader.releaseLock();
    }
  } catch (err) {
    if (err instanceof LLMClientError) {
      throw err;
    }
    if (signal?.aborted && !timedOut) {
      return;
    }
    if (timedOut || isTimeoutError(err)) {
      const limitSeconds = totalTimedOut ? effectiveTotalSeconds : timeoutSeconds;
      throw new LLMClientError(
        `Response from "${providerLabel}" timed out (${limitSeconds}s).`,
        null,
        "timeout",
      );
    }
    if (isRedirectError(err)) {
      throw new LLMClientError(
        `Received an unexpected redirect from "${providerLabel}".`,
        null,
        "redirect",
      );
    }
    if (isConnectError(err)) {
      throw new LLMClientError(
        `Failed to connect to "${providerLabel}". Please check the server status.`,
        null,
        "connect",
      );
    }
    throw new LLMClientError(
      `An error occurred while communicating with "${providerLabel}".`,
      null,
      "unknown",
    );
  } finally {
    clearTimers();
    if (signal) {
      signal.removeEventListener("abort", onExternalAbort);
    }
  }
}
