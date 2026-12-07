import {
  LANGUAGE_PROMPT_NAMES,
  MAX_CUSTOM_INSTRUCTION_CHARS,
  MAX_FORMAT_INSTRUCTION_CHARS,
  MAX_MODEL_NAME_CHARS,
  MAX_PROVIDER_ID_CHARS,
  MAX_QA_CONTEXT_MESSAGES,
  MAX_QA_PAST_MESSAGE_CHARS,
  MAX_QA_PAST_MESSAGES_INPUT,
  MAX_QA_PAST_MESSAGES_TOTAL_CHARS,
  MAX_QA_QUESTION_CHARS,
  MAX_SOURCE_TEXT_CHARS,
  MAX_TRANSLATED_TEXT_CHARS,
  VALID_FORMAT_TEMPLATES,
  VALID_TONES,
} from "../shared/constants.ts";
import type { MarkdownFormatTemplate, QAPastMessage } from "../shared/types.ts";

export interface ValidatedTranslateRequest {
  provider_id: string;
  model: string;
  source_text: string;
  source_lang: string;
  target_lang: string;
  tone: string;
  custom_instruction: string;
  previous_translation: string;
}

export interface ValidatedQaRequest {
  source_text: string;
  translated_text: string;
  source_lang: string;
  target_lang: string;
  tone: string;
  custom_instruction: string;
  past_messages: QAPastMessage[];
  question: string;
  provider_id: string;
  model: string;
  ui_lang: string;
}

export interface ValidatedFormatRequest {
  source_text: string;
  translated_text: string;
  source_lang: string;
  target_lang: string;
  template: MarkdownFormatTemplate;
  custom_instruction: string;
  provider_id: string;
  model: string;
  ui_lang: string;
}

export type ValidationResult<T> =
  | { ok: true; data: T }
  | { ok: false; errors: Record<string, string[]> };

// Strict BCP-47-like tag pattern (e.g. "en", "ja", "zh-Hans", "en-US")
const SAFE_UI_LANG_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;

function hasDisallowedControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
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

export function validateTranslateRequest(
  raw: unknown,
): ValidationResult<ValidatedTranslateRequest> {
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
  const source_text = asRequiredNonBlankString(
    record,
    "source_text",
    MAX_SOURCE_TEXT_CHARS,
    "Please enter text to translate.",
    errors,
  );
  const source_lang = asOptionalString(record, "source_lang", { defaultValue: "auto" }, errors);
  const target_lang = asOptionalString(record, "target_lang", { defaultValue: "en" }, errors);
  const tone = asOptionalString(record, "tone", { defaultValue: "standard" }, errors);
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

  if (!errors.source_lang && !(source_lang in LANGUAGE_PROMPT_NAMES)) {
    addError(errors, "source_lang", `Unsupported source language: ${source_lang}`);
  }
  if (!errors.target_lang && (target_lang === "auto" || !(target_lang in LANGUAGE_PROMPT_NAMES))) {
    addError(errors, "target_lang", `Unsupported target language: ${target_lang}`);
  }
  if (!errors.tone && !VALID_TONES.has(tone)) {
    addError(errors, "tone", `Unsupported tone: ${tone}`);
  }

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
    },
  };
}

export function validateQaRequest(raw: unknown): ValidationResult<ValidatedQaRequest> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: { detail: ["Request body must be a JSON object."] } };
  }
  const record = raw as Record<string, unknown>;
  const errors: Record<string, string[]> = {};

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
  const source_lang = asOptionalString(record, "source_lang", { defaultValue: "auto" }, errors);
  const target_lang = asOptionalString(record, "target_lang", { defaultValue: "en" }, errors);
  const tone = asOptionalString(record, "tone", { defaultValue: "standard" }, errors);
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
  const ui_lang = asOptionalString(
    record,
    "ui_lang",
    { defaultValue: "en", maxLength: 32, forbidControlChars: true },
    errors,
  );
  const trimmedUiLang = ui_lang.trim() || "en";
  if (!errors.ui_lang && !SAFE_UI_LANG_RE.test(trimmedUiLang)) {
    addError(errors, "ui_lang", "Invalid UI language tag.");
  }

  if (!errors.source_lang && !(source_lang in LANGUAGE_PROMPT_NAMES)) {
    addError(errors, "source_lang", `Unsupported source language: ${source_lang}`);
  }
  if (!errors.target_lang && (target_lang === "auto" || !(target_lang in LANGUAGE_PROMPT_NAMES))) {
    addError(errors, "target_lang", `Unsupported target language: ${target_lang}`);
  }
  if (!errors.tone && !VALID_TONES.has(tone)) {
    addError(errors, "tone", `Unsupported tone: ${tone}`);
  }

  const past_messages: QAPastMessage[] = [];
  if (record.past_messages !== undefined) {
    if (!Array.isArray(record.past_messages)) {
      addError(errors, "past_messages", "past_messages must be an array.");
    } else if (record.past_messages.length > MAX_QA_PAST_MESSAGES_INPUT) {
      addError(
        errors,
        "past_messages",
        `past_messages must contain at most ${MAX_QA_PAST_MESSAGES_INPUT} items.`,
      );
    } else {
      for (const item of record.past_messages) {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          addError(errors, "past_messages", "Invalid message format.");
          break;
        }
        const m = item as Record<string, unknown>;
        if (m.role !== "user" && m.role !== "assistant") {
          addError(errors, "past_messages", 'Message role must be "user" or "assistant".');
          break;
        }
        if (typeof m.content !== "string" || !m.content.trim()) {
          addError(errors, "past_messages", "Message content cannot be empty.");
          break;
        }
        if (m.content.length > MAX_QA_PAST_MESSAGE_CHARS) {
          addError(
            errors,
            "past_messages",
            `Message content must be at most ${MAX_QA_PAST_MESSAGE_CHARS} characters.`,
          );
          break;
        }
        past_messages.push({ role: m.role, content: m.content });
      }
    }
  }

  if (!errors.past_messages && past_messages.length > 0) {
    const activeContext = past_messages.slice(-MAX_QA_CONTEXT_MESSAGES);
    const totalContextChars = activeContext.reduce((sum, item) => sum + item.content.length, 0);
    if (totalContextChars > MAX_QA_PAST_MESSAGES_TOTAL_CHARS) {
      addError(
        errors,
        "past_messages",
        `Recent conversation history must be at most ${MAX_QA_PAST_MESSAGES_TOTAL_CHARS} characters in total.`,
      );
    }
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
      tone,
      custom_instruction,
      past_messages,
      question: questionRaw.trim(),
      provider_id,
      model,
      ui_lang: trimmedUiLang,
    },
  };
}

export function validateFormatRequest(raw: unknown): ValidationResult<ValidatedFormatRequest> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: { detail: ["Request body must be a JSON object."] } };
  }
  const record = raw as Record<string, unknown>;
  const errors: Record<string, string[]> = {};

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
  const source_lang = asOptionalString(record, "source_lang", { defaultValue: "auto" }, errors);
  const target_lang = asOptionalString(record, "target_lang", { defaultValue: "en" }, errors);
  const templateRaw = asOptionalString(record, "template", { defaultValue: "document" }, errors);
  const custom_instruction = asOptionalString(
    record,
    "custom_instruction",
    { defaultValue: "", maxLength: MAX_FORMAT_INSTRUCTION_CHARS },
    errors,
  );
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
  const ui_lang = asOptionalString(
    record,
    "ui_lang",
    { defaultValue: "en", maxLength: 32, forbidControlChars: true },
    errors,
  );
  const trimmedUiLang = ui_lang.trim() || "en";
  if (!errors.ui_lang && !SAFE_UI_LANG_RE.test(trimmedUiLang)) {
    addError(errors, "ui_lang", "Invalid UI language tag.");
  }

  if (!errors.source_lang && !(source_lang in LANGUAGE_PROMPT_NAMES)) {
    addError(errors, "source_lang", `Unsupported source language: ${source_lang}`);
  }
  if (!errors.target_lang && (target_lang === "auto" || !(target_lang in LANGUAGE_PROMPT_NAMES))) {
    addError(errors, "target_lang", `Unsupported target language: ${target_lang}`);
  }
  if (!errors.template && !VALID_FORMAT_TEMPLATES.has(templateRaw)) {
    addError(errors, "template", `Unsupported format template: ${templateRaw}`);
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
      ui_lang: trimmedUiLang,
    },
  };
}
