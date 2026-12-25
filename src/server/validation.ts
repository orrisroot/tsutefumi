import {
  MAX_AUDIO_BYTES,
  MAX_CONSOLIDATE_INPUT_RULES,
  MAX_CONSOLIDATE_TOTAL_CHARS,
  MAX_CUSTOM_INSTRUCTION_CHARS,
  MAX_EXISTING_GLOSSARY_FOR_EXTRACT,
  MAX_EXISTING_GLOSSARY_TOTAL_CHARS,
  MAX_EXISTING_PREFERENCES_FOR_EXTRACT,
  MAX_EXISTING_PREFERENCES_TOTAL_CHARS,
  MAX_FORMAT_INSTRUCTION_CHARS,
  MAX_GLOSSARY_NOTE_CHARS,
  MAX_GLOSSARY_TERM_CHARS,
  MAX_GLOSSARY_TERMS_PER_REQUEST,
  MAX_GLOSSARY_TOTAL_CHARS,
  MAX_IMAGE_BYTES,
  MAX_MODEL_NAME_CHARS,
  MAX_PROVIDER_ID_CHARS,
  MAX_QA_CONTEXT_MESSAGES,
  MAX_QA_PAST_MESSAGE_CHARS,
  MAX_QA_PAST_MESSAGES_INPUT,
  MAX_QA_PAST_MESSAGES_TOTAL_CHARS,
  MAX_QA_QUESTION_CHARS,
  MAX_RECORD_ID_CHARS,
  MAX_SOURCE_TEXT_CHARS,
  MAX_SPEECH_TEXT_CHARS,
  MAX_TRANSLATED_TEXT_CHARS,
  MAX_USER_PREFERENCE_RULE_CHARS,
  MAX_USER_PREFERENCE_RULES,
  MAX_USER_PREFERENCE_TOTAL_CHARS,
  VALID_FORMAT_TEMPLATES,
  VALID_PREFERENCE_CATEGORIES,
  VALID_RULE_APPLY_TARGETS,
  VALID_SOURCE_LANGS,
  VALID_TARGET_LANGS,
  VALID_TONES,
} from "../shared/constants.ts";
import {
  hasDisallowedInvisibleChars,
  normalizeRuleAppliesTo,
  normalizeRuleScope,
} from "../shared/personalization.ts";
import type {
  AudioTranscribeRequest,
  ConsolidatePreferencesStreamRequest,
  ConsolidateRuleInput,
  ExtractPreferencesStreamRequest,
  FormatStreamRequest,
  ImageTranscribeStreamRequest,
  MarkdownFormatTemplate,
  PreferenceRuleCategory,
  PromptGlossaryEntry,
  PromptPreferenceRule,
  QAPastMessage,
  QAStreamRequest,
  SpeechSynthesisRequest,
  TranslateStreamRequest,
} from "../shared/types.ts";

/**
 * A request after validation: every field present, with defaults filled in. It is derived from
 * the shared request type, so a field added there is a compile error here until the validator
 * returns it.
 */
export type Validated<T> = { [K in keyof T]-?: NonNullable<T[K]> };

export type ValidatedTranslateRequest = Validated<TranslateStreamRequest>;
export type ValidatedQaRequest = Validated<QAStreamRequest>;
export type ValidatedFormatRequest = Validated<FormatStreamRequest>;
export type ValidatedExtractPreferencesRequest = Validated<ExtractPreferencesStreamRequest>;
export type ValidatedConsolidatePreferencesRequest = Validated<ConsolidatePreferencesStreamRequest>;
export type ValidatedImageTranscribeRequest = Validated<ImageTranscribeStreamRequest>;
export type ValidatedAudioTranscribeRequest = Validated<AudioTranscribeRequest>;
export type ValidatedSpeechSynthesisRequest = Validated<SpeechSynthesisRequest>;

export type ValidationResult<T> =
  { ok: true; data: T } | { ok: false; errors: Record<string, string[]> };

// Strict BCP-47-like tag pattern (e.g. "en", "ja", "zh-Hans", "en-US")
const SAFE_UI_LANG_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;
const MAX_SHORT_TOKEN_CHARS = 32;

function hasDisallowedControlChars(value: string): boolean {
  return hasDisallowedInvisibleChars(value);
}

function addError(errors: Record<string, string[]>, field: string, message: string): void {
  if (!errors[field]) {
    errors[field] = [];
  }
  errors[field].push(message);
}

function asOptionalString(
  record: Record<string, unknown>,
  field: string,
  options: {
    allowNull?: boolean;
    defaultValue?: string;
    maxLength?: number;
    forbidControlChars?: boolean;
  },
  errors: Record<string, string[]>,
): string {
  const raw = record[field];
  if (raw === undefined) {
    return options.defaultValue ?? "";
  }
  if (raw === null) {
    if (options.allowNull) {
      return options.defaultValue ?? "";
    }
    addError(errors, field, "This field must be a string.");
    return "";
  }
  if (typeof raw !== "string") {
    addError(errors, field, "This field must be a string.");
    return "";
  }
  if (options.maxLength !== undefined && raw.length > options.maxLength) {
    addError(errors, field, `Must be at most ${options.maxLength} characters.`);
  }
  if (options.forbidControlChars && hasDisallowedControlChars(raw)) {
    addError(errors, field, "Contains invalid control characters.");
  }
  return raw;
}

function asRequiredNonBlankString(
  record: Record<string, unknown>,
  field: string,
  maxLength: number,
  blankMessage: string,
  errors: Record<string, string[]>,
): string {
  const raw = record[field];
  if (typeof raw !== "string" || !raw.trim()) {
    addError(errors, field, blankMessage);
    return "";
  }
  if (raw.length > maxLength) {
    addError(errors, field, `Must be at most ${maxLength} characters.`);
  }
  return raw;
}

interface CommonLlmFields {
  provider_id: string;
  model: string;
  source_lang: string;
  target_lang: string;
  ui_lang: string;
}

function parseCommonLlmFields(
  record: Record<string, unknown>,
  errors: Record<string, string[]>,
  options: { includeUiLang?: boolean } = {},
): CommonLlmFields {
  const provider_id = asOptionalString(
    record,
    "provider_id",
    {
      allowNull: true,
      defaultValue: "",
      maxLength: MAX_PROVIDER_ID_CHARS,
      forbidControlChars: true,
    },
    errors,
  );
  const model = asOptionalString(
    record,
    "model",
    { defaultValue: "", maxLength: MAX_MODEL_NAME_CHARS, forbidControlChars: true },
    errors,
  );
  const source_lang = asOptionalString(
    record,
    "source_lang",
    { defaultValue: "auto", maxLength: MAX_SHORT_TOKEN_CHARS, forbidControlChars: true },
    errors,
  );
  const target_lang = asOptionalString(
    record,
    "target_lang",
    { defaultValue: "en", maxLength: MAX_SHORT_TOKEN_CHARS, forbidControlChars: true },
    errors,
  );

  if (!errors.source_lang && !VALID_SOURCE_LANGS.has(source_lang)) {
    addError(errors, "source_lang", "Unsupported source language.");
  }
  if (!errors.target_lang && !VALID_TARGET_LANGS.has(target_lang)) {
    addError(errors, "target_lang", "Unsupported target language.");
  }

  let trimmedUiLang = "en";
  if (options.includeUiLang) {
    const ui_lang = asOptionalString(
      record,
      "ui_lang",
      { defaultValue: "en", maxLength: MAX_SHORT_TOKEN_CHARS, forbidControlChars: true },
      errors,
    );
    trimmedUiLang = ui_lang.trim() || "en";
    if (!errors.ui_lang && !SAFE_UI_LANG_RE.test(trimmedUiLang)) {
      addError(errors, "ui_lang", "Invalid UI language tag.");
    }
  }

  return {
    provider_id,
    model,
    source_lang,
    target_lang,
    ui_lang: trimmedUiLang,
  };
}

function parseToneField(record: Record<string, unknown>, errors: Record<string, string[]>): string {
  const tone = asOptionalString(
    record,
    "tone",
    { defaultValue: "standard", maxLength: MAX_SHORT_TOKEN_CHARS, forbidControlChars: true },
    errors,
  );
  if (!errors.tone && !VALID_TONES.has(tone)) {
    addError(errors, "tone", "Unsupported tone.");
  }
  return tone;
}

function parseUserPreferencesField(
  record: Record<string, unknown>,
  field: string,
  errors: Record<string, string[]>,
  limits: { maxItems: number; maxTotalChars: number } = {
    maxItems: MAX_USER_PREFERENCE_RULES,
    maxTotalChars: MAX_USER_PREFERENCE_TOTAL_CHARS,
  },
): PromptPreferenceRule[] {
  const raw = record[field];
  if (raw === undefined) {
    return [];
  }
  if (!Array.isArray(raw)) {
    addError(errors, field, `${field} must be an array.`);
    return [];
  }
  if (raw.length > limits.maxItems) {
    addError(errors, field, `${field} must contain at most ${limits.maxItems} items.`);
    return [];
  }

  const parsed: PromptPreferenceRule[] = [];
  let totalChars = 0;
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      addError(errors, field, "Each preference rule must be an object.");
      return [];
    }
    const entry = item as Record<string, unknown>;
    const category = entry.category;
    if (typeof category !== "string" || !VALID_PREFERENCE_CATEGORIES.has(category)) {
      addError(errors, field, "Unsupported preference category.");
      return [];
    }
    if (typeof entry.rule !== "string" || !entry.rule.trim()) {
      addError(errors, field, "Preference rule text cannot be empty.");
      return [];
    }
    if (entry.rule.length > MAX_USER_PREFERENCE_RULE_CHARS) {
      addError(
        errors,
        field,
        `Preference rule text must be at most ${MAX_USER_PREFERENCE_RULE_CHARS} characters.`,
      );
      return [];
    }
    if (hasDisallowedControlChars(entry.rule)) {
      addError(errors, field, "Preference rule text contains invalid control characters.");
      return [];
    }
    const trimmedRule = entry.rule.trim();
    totalChars += trimmedRule.length;
    if (totalChars > limits.maxTotalChars) {
      addError(
        errors,
        field,
        `${field} must be at most ${limits.maxTotalChars} characters in total.`,
      );
      return [];
    }
    parsed.push({
      category: category as PreferenceRuleCategory,
      rule: trimmedRule,
    });
  }

  return parsed;
}

function parseGlossaryTermsField(
  record: Record<string, unknown>,
  field: string,
  errors: Record<string, string[]>,
  limits: { maxItems: number; maxTotalChars: number } = {
    maxItems: MAX_GLOSSARY_TERMS_PER_REQUEST,
    maxTotalChars: MAX_GLOSSARY_TOTAL_CHARS,
  },
): PromptGlossaryEntry[] {
  const raw = record[field];
  if (raw === undefined) {
    return [];
  }
  if (!Array.isArray(raw)) {
    addError(errors, field, `${field} must be an array.`);
    return [];
  }
  if (raw.length > limits.maxItems) {
    addError(errors, field, `${field} must contain at most ${limits.maxItems} items.`);
    return [];
  }

  const parsed: PromptGlossaryEntry[] = [];
  let totalChars = 0;
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      addError(errors, field, "Each glossary term must be an object.");
      return [];
    }
    const entry = item as Record<string, unknown>;
    if (typeof entry.source_term !== "string" || !entry.source_term.trim()) {
      addError(errors, field, "Glossary source_term cannot be empty.");
      return [];
    }
    if (entry.source_term.length > MAX_GLOSSARY_TERM_CHARS) {
      addError(
        errors,
        field,
        `Glossary source_term must be at most ${MAX_GLOSSARY_TERM_CHARS} characters.`,
      );
      return [];
    }
    if (hasDisallowedControlChars(entry.source_term)) {
      addError(errors, field, "Glossary source_term contains invalid control characters.");
      return [];
    }

    const doNotTranslate = entry.do_not_translate === true;
    if (entry.do_not_translate !== undefined && typeof entry.do_not_translate !== "boolean") {
      addError(errors, field, "Glossary do_not_translate must be a boolean.");
      return [];
    }

    let targetTerm = "";
    if (entry.target_term !== undefined) {
      if (typeof entry.target_term !== "string") {
        addError(errors, field, "Glossary target_term must be a string.");
        return [];
      }
      if (entry.target_term.length > MAX_GLOSSARY_TERM_CHARS) {
        addError(
          errors,
          field,
          `Glossary target_term must be at most ${MAX_GLOSSARY_TERM_CHARS} characters.`,
        );
        return [];
      }
      if (hasDisallowedControlChars(entry.target_term)) {
        addError(errors, field, "Glossary target_term contains invalid control characters.");
        return [];
      }
      targetTerm = entry.target_term.trim();
    }

    if (!doNotTranslate && !targetTerm) {
      addError(errors, field, "Glossary target_term is required unless do_not_translate is true.");
      return [];
    }

    let note = "";
    if (entry.note !== undefined) {
      if (typeof entry.note !== "string") {
        addError(errors, field, "Glossary note must be a string.");
        return [];
      }
      if (entry.note.length > MAX_GLOSSARY_NOTE_CHARS) {
        addError(
          errors,
          field,
          `Glossary note must be at most ${MAX_GLOSSARY_NOTE_CHARS} characters.`,
        );
        return [];
      }
      if (hasDisallowedControlChars(entry.note)) {
        addError(errors, field, "Glossary note contains invalid control characters.");
        return [];
      }
      note = entry.note.trim();
    }

    const sourceTerm = entry.source_term.trim();
    totalChars += sourceTerm.length + targetTerm.length + note.length;
    if (totalChars > limits.maxTotalChars) {
      addError(
        errors,
        field,
        `${field} must be at most ${limits.maxTotalChars} characters in total.`,
      );
      return [];
    }

    parsed.push({
      source_term: sourceTerm,
      ...(targetTerm ? { target_term: targetTerm } : {}),
      ...(doNotTranslate ? { do_not_translate: true } : {}),
      ...(note ? { note } : {}),
    });
  }

  return parsed;
}

function parseConversationPairsField(
  record: Record<string, unknown>,
  field: string,
  errors: Record<string, string[]>,
  options: { required?: boolean } = {},
): QAPastMessage[] {
  const raw = record[field];
  if (raw === undefined) {
    if (options.required) {
      addError(errors, field, `${field} is required.`);
    }
    return [];
  }
  if (!Array.isArray(raw)) {
    addError(errors, field, `${field} must be an array.`);
    return [];
  }
  if (options.required && raw.length === 0) {
    addError(errors, field, `${field} must contain at least one completed exchange.`);
    return [];
  }
  if (raw.length > MAX_QA_PAST_MESSAGES_INPUT) {
    addError(errors, field, `${field} must contain at most ${MAX_QA_PAST_MESSAGES_INPUT} items.`);
    return [];
  }

  const parsed: QAPastMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      addError(errors, field, "Invalid message format.");
      return [];
    }
    const m = item as Record<string, unknown>;
    if (m.role !== "user" && m.role !== "assistant") {
      addError(errors, field, 'Message role must be "user" or "assistant".');
      return [];
    }
    const expectedRole = parsed.length % 2 === 0 ? "user" : "assistant";
    if (m.role !== expectedRole) {
      addError(
        errors,
        field,
        `${field} must alternate user and assistant turns starting with user.`,
      );
      return [];
    }
    if (typeof m.content !== "string" || !m.content.trim()) {
      addError(errors, field, "Message content cannot be empty.");
      return [];
    }
    if (m.content.length > MAX_QA_PAST_MESSAGE_CHARS) {
      addError(
        errors,
        field,
        `Message content must be at most ${MAX_QA_PAST_MESSAGE_CHARS} characters.`,
      );
      return [];
    }
    parsed.push({ role: m.role, content: m.content });
  }

  if (parsed.length % 2 !== 0) {
    addError(errors, field, `${field} must consist of completed user and assistant pairs.`);
    return [];
  }

  if (parsed.length > 0) {
    const activeContext = parsed.slice(-MAX_QA_CONTEXT_MESSAGES);
    const totalContextChars = activeContext.reduce((sum, item) => sum + item.content.length, 0);
    if (totalContextChars > MAX_QA_PAST_MESSAGES_TOTAL_CHARS) {
      addError(
        errors,
        field,
        `Recent conversation history must be at most ${MAX_QA_PAST_MESSAGES_TOTAL_CHARS} characters in total.`,
      );
    }
  }

  return parsed;
}

export function validateTranslateRequest(
  raw: unknown,
): ValidationResult<ValidatedTranslateRequest> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: { detail: ["Request body must be a JSON object."] } };
  }
  const record = raw as Record<string, unknown>;
  const errors: Record<string, string[]> = {};

  const { provider_id, model, source_lang, target_lang } = parseCommonLlmFields(record, errors);
  const tone = parseToneField(record, errors);
  const source_text = asRequiredNonBlankString(
    record,
    "source_text",
    MAX_SOURCE_TEXT_CHARS,
    "Please enter text to translate.",
    errors,
  );
  const custom_instruction = asOptionalString(
    record,
    "custom_instruction",
    { defaultValue: "", maxLength: MAX_CUSTOM_INSTRUCTION_CHARS },
    errors,
  );
  const previous_translation = asOptionalString(
    record,
    "previous_translation",
    { defaultValue: "", maxLength: MAX_TRANSLATED_TEXT_CHARS },
    errors,
  );
  const user_preferences = parseUserPreferencesField(record, "user_preferences", errors);
  const glossary_terms = parseGlossaryTermsField(record, "glossary_terms", errors);

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      provider_id,
      model,
      source_text,
      source_lang,
      target_lang,
      tone,
      custom_instruction,
      previous_translation,
      user_preferences,
      glossary_terms,
    },
  };
}

const IMAGE_DATA_URL_RE = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;

export function validateImageTranscribeRequest(
  raw: unknown,
): ValidationResult<ValidatedImageTranscribeRequest> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: { detail: ["Request body must be a JSON object."] } };
  }
  const record = raw as Record<string, unknown>;
  const errors: Record<string, string[]> = {};

  const { provider_id, model } = parseCommonLlmFields(record, errors);

  const imageDataUrl = asRequiredNonBlankString(
    record,
    "image_data_url",
    MAX_IMAGE_BYTES * 2,
    "An image is required.",
    errors,
  );
  if (imageDataUrl && !errors.image_data_url) {
    const match = IMAGE_DATA_URL_RE.exec(imageDataUrl);
    if (!match) {
      addError(
        errors,
        "image_data_url",
        "Image must be a base64 data URL (image/jpeg, image/png, image/webp, or image/gif).",
      );
    } else {
      const base64 = match[2] ?? "";
      const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
      const decodedBytes = Math.floor((base64.length * 3) / 4) - padding;
      if (decodedBytes <= 0 || decodedBytes > MAX_IMAGE_BYTES) {
        addError(errors, "image_data_url", `Image must be at most ${MAX_IMAGE_BYTES} bytes.`);
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      provider_id,
      model,
      image_data_url: imageDataUrl,
    },
  };
}

const AUDIO_DATA_URL_RE =
  /^data:(audio\/(?:webm|ogg|mpeg|mp3|mp4|m4a|x-m4a|wav|x-wav|flac));base64,([A-Za-z0-9+/]+={0,2})$/;

/** Decode a validated audio data URL into its MIME type and raw bytes. */
export function parseAudioDataUrl(dataUrl: string): { mimeType: string; data: Uint8Array } | null {
  const match = AUDIO_DATA_URL_RE.exec(dataUrl);
  if (!match?.[1] || !match[2]) return null;
  const decoded = Buffer.from(match[2], "base64");
  if (decoded.byteLength === 0) return null;
  return {
    mimeType: match[1].toLowerCase(),
    data: new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength),
  };
}

export function validateAudioTranscribeRequest(
  raw: unknown,
): ValidationResult<ValidatedAudioTranscribeRequest> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: { detail: ["Request body must be a JSON object."] } };
  }
  const record = raw as Record<string, unknown>;
  const errors: Record<string, string[]> = {};

  const source_lang = asOptionalString(
    record,
    "source_lang",
    { defaultValue: "auto", maxLength: MAX_SHORT_TOKEN_CHARS, forbidControlChars: true },
    errors,
  );
  if (!errors.source_lang && !VALID_SOURCE_LANGS.has(source_lang)) {
    addError(errors, "source_lang", "Unsupported source language.");
  }

  const audioDataUrl = asRequiredNonBlankString(
    record,
    "audio_data_url",
    MAX_AUDIO_BYTES * 2,
    "Recorded audio is required.",
    errors,
  );
  if (audioDataUrl && !errors.audio_data_url) {
    const match = AUDIO_DATA_URL_RE.exec(audioDataUrl);
    if (!match) {
      addError(
        errors,
        "audio_data_url",
        "Audio must be a base64 data URL (audio/webm, audio/ogg, audio/mpeg, audio/mp4, audio/wav, or audio/flac).",
      );
    } else {
      const base64 = match[2] ?? "";
      const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
      const decodedBytes = Math.floor((base64.length * 3) / 4) - padding;
      if (decodedBytes <= 0 || decodedBytes > MAX_AUDIO_BYTES) {
        addError(errors, "audio_data_url", `Audio must be at most ${MAX_AUDIO_BYTES} bytes.`);
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      source_lang,
      audio_data_url: audioDataUrl,
    },
  };
}

export function validateSpeechSynthesisRequest(
  raw: unknown,
): ValidationResult<ValidatedSpeechSynthesisRequest> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: { detail: ["Request body must be a JSON object."] } };
  }
  const record = raw as Record<string, unknown>;
  const errors: Record<string, string[]> = {};

  const voice = asOptionalString(
    record,
    "voice",
    { defaultValue: "", maxLength: MAX_MODEL_NAME_CHARS, forbidControlChars: true },
    errors,
  );
  const language = asOptionalString(
    record,
    "language",
    { defaultValue: "auto", maxLength: MAX_SHORT_TOKEN_CHARS, forbidControlChars: true },
    errors,
  );
  if (!errors.language && !VALID_SOURCE_LANGS.has(language)) {
    addError(errors, "language", "Unsupported language.");
  }
  const text = asRequiredNonBlankString(
    record,
    "text",
    MAX_SPEECH_TEXT_CHARS,
    "Please enter text to read aloud.",
    errors,
  );
  let stream = false;
  if (record.stream !== undefined) {
    if (typeof record.stream !== "boolean") {
      addError(errors, "stream", "stream must be a boolean.");
    } else {
      stream = record.stream;
    }
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      text: text.trim(),
      language,
      voice,
      stream,
    },
  };
}

export function validateQaRequest(raw: unknown): ValidationResult<ValidatedQaRequest> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: { detail: ["Request body must be a JSON object."] } };
  }
  const record = raw as Record<string, unknown>;
  const errors: Record<string, string[]> = {};

  const { provider_id, model, source_lang, target_lang, ui_lang } = parseCommonLlmFields(
    record,
    errors,
    { includeUiLang: true },
  );
  const tone = parseToneField(record, errors);
  const source_text = asRequiredNonBlankString(
    record,
    "source_text",
    MAX_SOURCE_TEXT_CHARS,
    "Source text is required.",
    errors,
  );
  const translated_text = asRequiredNonBlankString(
    record,
    "translated_text",
    MAX_TRANSLATED_TEXT_CHARS,
    "Translated text is required.",
    errors,
  );
  const custom_instruction = asOptionalString(
    record,
    "custom_instruction",
    { defaultValue: "", maxLength: MAX_CUSTOM_INSTRUCTION_CHARS },
    errors,
  );
  const questionRaw = asRequiredNonBlankString(
    record,
    "question",
    MAX_QA_QUESTION_CHARS,
    "Please enter a question.",
    errors,
  );

  const past_messages = parseConversationPairsField(record, "past_messages", errors, {
    required: false,
  });
  const user_preferences = parseUserPreferencesField(record, "user_preferences", errors);
  const glossary_terms = parseGlossaryTermsField(record, "glossary_terms", errors);

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      source_text,
      translated_text,
      source_lang,
      target_lang,
      tone,
      custom_instruction,
      past_messages,
      question: questionRaw.trim(),
      provider_id,
      model,
      ui_lang,
      user_preferences,
      glossary_terms,
    },
  };
}

export function validateExtractPreferencesRequest(
  raw: unknown,
): ValidationResult<ValidatedExtractPreferencesRequest> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: { detail: ["Request body must be a JSON object."] } };
  }
  const record = raw as Record<string, unknown>;
  const errors: Record<string, string[]> = {};

  const { provider_id, model, source_lang, target_lang, ui_lang } = parseCommonLlmFields(
    record,
    errors,
    { includeUiLang: true },
  );
  const tone = parseToneField(record, errors);
  const source_text = asRequiredNonBlankString(
    record,
    "source_text",
    MAX_SOURCE_TEXT_CHARS,
    "Source text is required.",
    errors,
  );
  const translated_text = asRequiredNonBlankString(
    record,
    "translated_text",
    MAX_TRANSLATED_TEXT_CHARS,
    "Translated text is required.",
    errors,
  );
  const custom_instruction = asOptionalString(
    record,
    "custom_instruction",
    { defaultValue: "", maxLength: MAX_CUSTOM_INSTRUCTION_CHARS },
    errors,
  );
  const qa_messages = parseConversationPairsField(record, "qa_messages", errors, {
    required: true,
  });
  const existing_preferences = parseUserPreferencesField(record, "existing_preferences", errors, {
    maxItems: MAX_EXISTING_PREFERENCES_FOR_EXTRACT,
    maxTotalChars: MAX_EXISTING_PREFERENCES_TOTAL_CHARS,
  });
  const existing_glossary = parseGlossaryTermsField(record, "existing_glossary", errors, {
    maxItems: MAX_EXISTING_GLOSSARY_FOR_EXTRACT,
    maxTotalChars: MAX_EXISTING_GLOSSARY_TOTAL_CHARS,
  });

  if (record.include_glossary !== undefined && typeof record.include_glossary !== "boolean") {
    addError(errors, "include_glossary", "include_glossary must be a boolean.");
  }
  const include_glossary = record.include_glossary === true;

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      source_text,
      translated_text,
      source_lang,
      target_lang,
      tone,
      custom_instruction,
      qa_messages,
      existing_preferences,
      existing_glossary,
      include_glossary,
      provider_id,
      model,
      ui_lang,
    },
  };
}

export function validateConsolidatePreferencesRequest(
  raw: unknown,
): ValidationResult<ValidatedConsolidatePreferencesRequest> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: { detail: ["Request body must be a JSON object."] } };
  }
  const record = raw as Record<string, unknown>;
  const errors: Record<string, string[]> = {};

  const provider_id = asOptionalString(
    record,
    "provider_id",
    {
      allowNull: true,
      defaultValue: "",
      maxLength: MAX_PROVIDER_ID_CHARS,
      forbidControlChars: true,
    },
    errors,
  );
  const model = asOptionalString(
    record,
    "model",
    { defaultValue: "", maxLength: MAX_MODEL_NAME_CHARS, forbidControlChars: true },
    errors,
  );
  const uiLangRaw = asOptionalString(
    record,
    "ui_lang",
    { defaultValue: "en", maxLength: MAX_SHORT_TOKEN_CHARS, forbidControlChars: true },
    errors,
  );
  const ui_lang = uiLangRaw.trim() || "en";
  if (!errors.ui_lang && !SAFE_UI_LANG_RE.test(ui_lang)) {
    addError(errors, "ui_lang", "Invalid UI language tag.");
  }

  const rawRules = record.rules;
  const parsedRules: ConsolidateRuleInput[] = [];
  if (!Array.isArray(rawRules)) {
    addError(errors, "rules", "rules must be an array.");
  } else if (rawRules.length < 2) {
    addError(errors, "rules", "At least 2 rules are required for consolidation.");
  } else if (rawRules.length > MAX_CONSOLIDATE_INPUT_RULES) {
    addError(errors, "rules", `rules must contain at most ${MAX_CONSOLIDATE_INPUT_RULES} items.`);
  } else {
    const seenIds = new Set<string>();
    let totalChars = 0;

    for (const item of rawRules) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        addError(errors, "rules", "Each rule must be an object.");
        break;
      }
      const entry = item as Record<string, unknown>;
      if (typeof entry.id !== "string" || !entry.id.trim()) {
        addError(errors, "rules", "Each rule must have a non-empty id.");
        break;
      }
      if (entry.id.length > MAX_RECORD_ID_CHARS || hasDisallowedControlChars(entry.id)) {
        addError(errors, "rules", "Rule id is invalid.");
        break;
      }
      const id = entry.id.trim();
      if (seenIds.has(id)) {
        addError(errors, "rules", "Rule ids must be unique.");
        break;
      }
      seenIds.add(id);

      if (typeof entry.category !== "string" || !VALID_PREFERENCE_CATEGORIES.has(entry.category)) {
        addError(errors, "rules", "Unsupported preference category.");
        break;
      }
      if (typeof entry.rule !== "string" || !entry.rule.trim()) {
        addError(errors, "rules", "Preference rule text cannot be empty.");
        break;
      }
      if (
        entry.rule.length > MAX_USER_PREFERENCE_RULE_CHARS ||
        hasDisallowedControlChars(entry.rule)
      ) {
        addError(errors, "rules", "Preference rule text is invalid or too long.");
        break;
      }

      if (entry.applies_to !== undefined) {
        if (
          !Array.isArray(entry.applies_to) ||
          entry.applies_to.some((t) => typeof t !== "string" || !VALID_RULE_APPLY_TARGETS.has(t))
        ) {
          addError(errors, "rules", "Invalid applies_to target.");
          break;
        }
      }

      if (
        entry.scope !== undefined &&
        entry.scope !== null &&
        (typeof entry.scope !== "object" || Array.isArray(entry.scope))
      ) {
        addError(errors, "rules", "Rule scope must be an object.");
        break;
      }

      const trimmedRule = entry.rule.trim();
      totalChars += trimmedRule.length;
      if (totalChars > MAX_CONSOLIDATE_TOTAL_CHARS) {
        addError(
          errors,
          "rules",
          `rules must be at most ${MAX_CONSOLIDATE_TOTAL_CHARS} characters in total.`,
        );
        break;
      }

      const category = entry.category as PreferenceRuleCategory;
      parsedRules.push({
        id,
        category,
        rule: trimmedRule,
        applies_to: normalizeRuleAppliesTo(entry.applies_to, category),
        scope: normalizeRuleScope(entry.scope as Record<string, unknown> | null | undefined),
      });
    }
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      rules: parsedRules,
      provider_id,
      model,
      ui_lang,
    },
  };
}

export function validateFormatRequest(raw: unknown): ValidationResult<ValidatedFormatRequest> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: { detail: ["Request body must be a JSON object."] } };
  }
  const record = raw as Record<string, unknown>;
  const errors: Record<string, string[]> = {};

  const { provider_id, model, source_lang, target_lang, ui_lang } = parseCommonLlmFields(
    record,
    errors,
    { includeUiLang: true },
  );
  const source_text = asOptionalString(
    record,
    "source_text",
    { defaultValue: "", maxLength: MAX_SOURCE_TEXT_CHARS },
    errors,
  );
  const translated_text = asRequiredNonBlankString(
    record,
    "translated_text",
    MAX_TRANSLATED_TEXT_CHARS,
    "Translated text is required.",
    errors,
  );
  const templateRaw = asOptionalString(
    record,
    "template",
    { defaultValue: "document", maxLength: MAX_SHORT_TOKEN_CHARS, forbidControlChars: true },
    errors,
  );
  const custom_instruction = asOptionalString(
    record,
    "custom_instruction",
    { defaultValue: "", maxLength: MAX_FORMAT_INSTRUCTION_CHARS },
    errors,
  );

  if (!errors.template && !VALID_FORMAT_TEMPLATES.has(templateRaw)) {
    addError(errors, "template", "Unsupported format template.");
  }
  if (templateRaw === "bilingual" && !source_text.trim()) {
    addError(errors, "source_text", "Source text is required for the bilingual template.");
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      source_text,
      translated_text,
      source_lang,
      target_lang,
      template: templateRaw as MarkdownFormatTemplate,
      custom_instruction,
      provider_id,
      model,
      ui_lang,
    },
  };
}
