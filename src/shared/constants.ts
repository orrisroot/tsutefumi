import type { AppMeta, LanguageOption, MarkdownFormatTemplate, TonePreset } from "./types.ts";

export const SOURCE_LANGUAGES: LanguageOption[] = [
  { code: "auto", label: "Auto Detect", native_label: "Auto Detect" },
  { code: "ja", label: "Japanese", native_label: "日本語" },
  { code: "en", label: "English", native_label: "English" },
  { code: "zh-Hans", label: "Chinese (Simplified)", native_label: "简体中文" },
  { code: "zh-Hant", label: "Chinese (Traditional)", native_label: "繁體中文" },
  { code: "ko", label: "Korean", native_label: "한국어" },
  { code: "fr", label: "French", native_label: "Français" },
  { code: "de", label: "German", native_label: "Deutsch" },
  { code: "es", label: "Spanish", native_label: "Español" },
];

export const TARGET_LANGUAGES: LanguageOption[] = SOURCE_LANGUAGES.filter(
  (lang) => lang.code !== "auto",
);

export const LANGUAGE_LABELS: Record<string, string> = Object.fromEntries(
  SOURCE_LANGUAGES.map((lang) => [lang.code, lang.label]),
);

export const LANGUAGE_PROMPT_NAMES: Record<string, string> = {
  auto: "the automatically detected source language",
  ja: "Japanese (日本語)",
  en: "English",
  "zh-Hans": "Simplified Chinese (简体中文)",
  "zh-Hant": "Traditional Chinese (繁體中文)",
  ko: "Korean (한국어)",
  fr: "French (Français)",
  de: "German (Deutsch)",
  es: "Spanish (Español)",
};

export const TONE_PRESETS: TonePreset[] = [
  {
    id: "standard",
    label: "Standard",
    description:
      "Preserves the original nuance, politeness level, and interpersonal distance naturally",
  },
  {
    id: "casual",
    label: "Casual",
    description: "Friendly, relaxed phrasing suitable for chat messages and everyday conversation",
  },
  {
    id: "polite",
    label: "Polite",
    description: "Warm, considerate, and respectful tone while remaining natural",
  },
  {
    id: "business",
    label: "Business",
    description: "Polished, courteous business phrasing appropriate for clients and formal emails",
  },
  {
    id: "concise",
    label: "Concise",
    description: "Trimmed, crisp wording that highlights key points without redundancy",
  },
  {
    id: "native",
    label: "Native",
    description:
      "Idiomatic phrasing that reads like a native speaker rather than a literal translation",
  },
];

export const VALID_TONES: ReadonlySet<string> = new Set(TONE_PRESETS.map((tone) => tone.id));

export const MARKDOWN_FORMAT_TEMPLATES: readonly MarkdownFormatTemplate[] = [
  "document",
  "summary_bullets",
  "bilingual",
  "notes",
];

export const VALID_FORMAT_TEMPLATES: ReadonlySet<string> = new Set(MARKDOWN_FORMAT_TEMPLATES);

export const QUICK_QA_SUGGESTIONS: string[] = [
  "Explain the nuances and key phrasing choices in this translation.",
  "Suggest three alternative phrasings with different levels of formality or nuance.",
  "Check whether the politeness level is appropriate for clients or senior colleagues.",
  "Break down the key vocabulary, grammar, or idiomatic expressions used here.",
];

export const MAX_SOURCE_TEXT_CHARS = 20000;
export const MAX_TRANSLATED_TEXT_CHARS = 30000;
export const MAX_CUSTOM_INSTRUCTION_CHARS = 1000;
export const MAX_FORMAT_INSTRUCTION_CHARS = 1000;
export const MAX_QA_QUESTION_CHARS = 1000;
export const MAX_QA_PAST_MESSAGE_CHARS = 8000;
export const MAX_QA_PAST_MESSAGES_TOTAL_CHARS = 24000;
export const MAX_QA_CONTEXT_MESSAGES = 12;
export const MAX_QA_PAST_MESSAGES_INPUT = 50;
export const MAX_PROVIDER_ID_CHARS = 128;
export const MAX_MODEL_NAME_CHARS = 256;
export const MAX_API_BODY_BYTES = 512 * 1024;
export const MAX_STREAM_OUTPUT_CHARS = 120000;
export const MAX_STREAM_TOTAL_SECONDS = 600;
export const MAX_DISCOVERED_MODELS = 2000;

export const DEFAULT_APP_META: AppMeta = {
  source_languages: SOURCE_LANGUAGES,
  target_languages: TARGET_LANGUAGES,
  tones: TONE_PRESETS,
  quick_qa_suggestions: QUICK_QA_SUGGESTIONS,
};
