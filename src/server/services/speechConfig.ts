/**
 * The speech services from the top-level `speech` object of `providers.json`: one for voice input
 * (speech-to-text) and one for reading aloud (text-to-speech). The administrator chooses them for
 * everyone, independently of the LLM provider a user translates with; users choose only the voice.
 */

import { MAX_MODEL_NAME_CHARS, MAX_SPEECH_INSTRUCTIONS_CHARS } from "../../shared/constants.ts";
import type { SpeechServices, SpeechVoice } from "../../shared/types.ts";
import type { StructuredLogger } from "./logger.ts";
import {
  emitConfigWarn,
  hasControlChars,
  normalizeBaseUrl,
  parseBooleanFlag,
  parseCooldownSeconds,
  parseHeaders,
  parseTimeoutSeconds,
  sanitizeDisplayName,
} from "./providerConfig.ts";
import type { TtsLanguageFormat } from "./speechLanguage.ts";

/** Connection to one OpenAI-compatible speech endpoint. */
export interface SpeechServiceConfig {
  /** Names the service in logs and keeps its cooldown apart from the LLM providers'. */
  readonly id: "speech.stt" | "speech.tts";
  /** Shown to users as the place their audio or text is sent to. */
  readonly name: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  /** Real upstream model ID; never sent to clients. */
  readonly model: string;
  readonly timeoutSeconds: number;
  /** Cooldown applied when the upstream returns HTTP 429. 0 disables blocking. */
  readonly rateLimitCooldownSeconds: number;
  readonly extraHeaders: Readonly<Record<string, string>>;
}

export interface TextToSpeechVoice extends SpeechVoice {
  /** Per-voice style/tone instruction; overrides `instructions` when present ("" clears it). */
  readonly instructions?: string;
}

export interface TextToSpeechConfig extends SpeechServiceConfig {
  /** The voices users choose from; the first is the default. */
  readonly voices: readonly [TextToSpeechVoice, ...TextToSpeechVoice[]];
  /** How the speech language hint is formatted: none, code, or name. */
  readonly languageFormat: TtsLanguageFormat;
  /** Whether TTS can use the LiteLLM-compatible `/vllm/audio/speech` SSE stream. */
  readonly streaming: boolean;
  /** Default style/tone instruction sent as `instructions` (empty omits the field). */
  readonly instructions: string;
}

export interface SpeechConfig {
  readonly stt: SpeechServiceConfig | null;
  readonly tts: TextToSpeechConfig | null;
}

export const NO_SPEECH: SpeechConfig = { stt: null, tts: null };

const DEFAULT_VOICE: TextToSpeechVoice = { id: "alloy", name: "alloy" };
const MAX_VOICES = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A trimmed model or voice ID, or "" when it is missing or unusable. */
function parseUpstreamId(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const id = raw.trim();
  return id.length > MAX_MODEL_NAME_CHARS || hasControlChars(id) ? "" : id;
}

function hasDisallowedInstructionControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    // Allow tab, LF, and CR so multiline style prompts (e.g. OpenAI gpt-4o-mini-tts) work.
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Parse a style/tone `instructions` string. Returns `undefined` when omitted or invalid (with a
 * warning for invalid values), `""` when explicitly cleared (`null` or blank), or the trimmed text.
 */
function parseOptionalInstructions(
  record: Record<string, unknown>,
  label: string,
  logger?: StructuredLogger,
): string | undefined {
  if (!("instructions" in record) || record.instructions === undefined) return undefined;
  const raw = record.instructions;
  if (raw === null) return "";
  if (typeof raw !== "string") {
    emitConfigWarn(logger, `${label}: "instructions" must be a string; ignoring.`);
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.length > MAX_SPEECH_INSTRUCTIONS_CHARS) {
    emitConfigWarn(
      logger,
      `${label}: "instructions" must be at most ${MAX_SPEECH_INSTRUCTIONS_CHARS} characters; ignoring.`,
    );
    return undefined;
  }
  if (hasDisallowedInstructionControlChars(trimmed)) {
    emitConfigWarn(
      logger,
      `${label}: "instructions" contains invalid control characters; ignoring.`,
    );
    return undefined;
  }
  return trimmed;
}

function parseVoices(raw: unknown, label: string, logger?: StructuredLogger) {
  if (raw === undefined || raw === null) return [DEFAULT_VOICE] as const;
  if (!Array.isArray(raw)) {
    emitConfigWarn(logger, `${label}: "voices" must be an array; using "${DEFAULT_VOICE.id}".`);
    return [DEFAULT_VOICE] as const;
  }
  const voices = new Map<string, TextToSpeechVoice>();
  for (const item of raw as unknown[]) {
    const record = isRecord(item) ? item : null;
    const id = parseUpstreamId(record ? record.id : item);
    if (!id || voices.has(id)) {
      emitConfigWarn(logger, `${label}: skipping an invalid or duplicate entry in "voices".`);
      continue;
    }
    if (voices.size >= MAX_VOICES) {
      emitConfigWarn(logger, `${label}: only the first ${MAX_VOICES} "voices" are used.`);
      break;
    }
    const instructions = record
      ? parseOptionalInstructions(record, `${label} voice ${JSON.stringify(id)}`, logger)
      : undefined;
    voices.set(id, {
      id,
      name: (record && sanitizeDisplayName(record.name)) || id,
      ...(instructions !== undefined ? { instructions } : {}),
    });
  }
  const [first = DEFAULT_VOICE, ...rest] = voices.values();
  return [first, ...rest] as const;
}

function parseLanguageFormat(
  raw: unknown,
  label: string,
  logger?: StructuredLogger,
): TtsLanguageFormat {
  if (raw === undefined || raw === null || raw === "") return "none";
  if (raw === "none" || raw === "code" || raw === "name") return raw;
  emitConfigWarn(
    logger,
    `${label}: "language_format" must be "none", "code", or "name"; using "none".`,
  );
  return "none";
}

function parseService(
  id: SpeechServiceConfig["id"],
  raw: unknown,
  logger?: StructuredLogger,
): SpeechServiceConfig | null {
  if (raw === undefined || raw === null) return null;
  const label = `"${id}"`;
  if (!isRecord(raw)) {
    emitConfigWarn(logger, `${label} must be an object; the service is disabled.`);
    return null;
  }
  if (!parseBooleanFlag(raw, "enabled", true, label, logger)) return null;

  const name = sanitizeDisplayName(raw.name);
  const model = parseUpstreamId(raw.model);
  const rawUrl = typeof raw.base_url === "string" ? raw.base_url.trim() : "";
  if (!name || !model || !rawUrl) {
    emitConfigWarn(
      logger,
      `${label} needs a valid "name", "base_url", and "model"; the service is disabled.`,
    );
    return null;
  }
  let baseUrl: string;
  try {
    baseUrl = normalizeBaseUrl(rawUrl);
  } catch {
    emitConfigWarn(logger, `${label} has an invalid base_url; the service is disabled.`);
    return null;
  }
  return {
    id,
    name,
    baseUrl,
    apiKey: String(raw.api_key ?? ""),
    model,
    timeoutSeconds: parseTimeoutSeconds(raw.timeout_seconds),
    rateLimitCooldownSeconds: parseCooldownSeconds(raw.rate_limit_cooldown_seconds),
    extraHeaders: parseHeaders(raw.extra_headers),
  };
}

export function parseSpeechConfig(raw: unknown, logger?: StructuredLogger): SpeechConfig {
  if (raw === undefined || raw === null) return NO_SPEECH;
  if (!isRecord(raw)) {
    emitConfigWarn(logger, '"speech" must be an object with "stt" and/or "tts".');
    return NO_SPEECH;
  }
  const stt = parseService("speech.stt", raw.stt, logger);
  const ttsService = parseService("speech.tts", raw.tts, logger);
  if (!ttsService || !isRecord(raw.tts)) return { stt, tts: null };
  const label = `"${ttsService.id}"`;
  return {
    stt,
    tts: {
      ...ttsService,
      voices: parseVoices(raw.tts.voices, label, logger),
      languageFormat: parseLanguageFormat(raw.tts.language_format, label, logger),
      streaming: parseBooleanFlag(raw.tts, "streaming", false, label, logger),
      instructions: parseOptionalInstructions(raw.tts, label, logger) ?? "",
    },
  };
}

/** What clients may know about the speech services: names and voices, no connection details. */
export function toPublicSpeech({ stt, tts }: SpeechConfig): SpeechServices {
  return {
    stt: stt && { name: stt.name },
    tts: tts && {
      name: tts.name,
      streaming: tts.streaming,
      voices: tts.voices.map(({ id, name }) => ({ id, name })),
    },
  };
}

/**
 * The voice to read with: the requested one, or the default when the request names none or one
 * that has been removed from the configuration since the page was opened.
 */
export function resolveVoice(tts: TextToSpeechConfig, requested: string): string {
  return (tts.voices.find((voice) => voice.id === requested) ?? tts.voices[0]).id;
}

/**
 * The style/tone instruction for the requested voice (falling back to the default voice): the
 * voice's own override (empty clears the service default), or the service's default `instructions`.
 * Undefined when no instruction is set.
 */
export function resolveInstructions(
  tts: TextToSpeechConfig,
  requested: string,
): string | undefined {
  const voice = tts.voices.find((entry) => entry.id === requested) ?? tts.voices[0];
  const effective = voice.instructions !== undefined ? voice.instructions : tts.instructions;
  return effective || undefined;
}
