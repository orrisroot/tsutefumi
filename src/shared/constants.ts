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
export const VALID_SOURCE_LANGS: ReadonlySet<string> = new Set(
  SOURCE_LANGUAGES.map((lang) => lang.code),
);
export const VALID_TARGET_LANGS: ReadonlySet<string> = new Set(
  TARGET_LANGUAGES.map((lang) => lang.code),
);

export const MARKDOWN_FORMAT_TEMPLATES: readonly MarkdownFormatTemplate[] = [
  "document",
  "summary_bullets",
  "bilingual",
  "notes",
];

export const VALID_FORMAT_TEMPLATES: ReadonlySet<string> = new Set(MARKDOWN_FORMAT_TEMPLATES);

export const DEFAULT_PROFILE_ID = "default";

export const PREFERENCE_RULE_CATEGORIES = ["style", "tone", "terminology", "qa"] as const;
export const VALID_PREFERENCE_CATEGORIES: ReadonlySet<string> = new Set(PREFERENCE_RULE_CATEGORIES);

export const RULE_APPLY_TARGETS = ["translate", "qa"] as const;
export const VALID_RULE_APPLY_TARGETS: ReadonlySet<string> = new Set(RULE_APPLY_TARGETS);

export const RULE_ORIGINS = [
  "manual",
  "qa_extract",
  "qa_auto",
  "selection",
  "merged",
  "import",
] as const;
export const VALID_RULE_ORIGINS: ReadonlySet<string> = new Set(RULE_ORIGINS);

export const PERSONALIZATION_BUNDLE_FORMAT = "tsutefumi-personalization";
export const PERSONALIZATION_SCHEMA_VERSION = 1;

export const MAX_USER_PREFERENCE_RULES = 20;
export const MAX_USER_PREFERENCE_RULE_CHARS = 200;
export const MAX_USER_PREFERENCE_TOTAL_CHARS = 2000;
export const MAX_STORED_PREFERENCE_RULES = 200;
export const MAX_STORED_GLOSSARY_ENTRIES = 2000;
export const MAX_STORED_PROFILES = 50;
export const MAX_PERSONALIZATION_IMPORT_BYTES = 2 * 1024 * 1024;
export const MAX_PERSONALIZATION_IMPORT_RAW_ITEMS = 10_000;

export const MAX_GLOSSARY_TERMS_PER_REQUEST = 50;
export const MAX_GLOSSARY_TERM_CHARS = 120;
export const MAX_GLOSSARY_NOTE_CHARS = 200;
export const MAX_GLOSSARY_TOTAL_CHARS = 4000;

export const MAX_EXTRACT_CANDIDATES = 5;
export const MAX_EXTRACT_REASON_CHARS = 240;
export const MAX_EXISTING_PREFERENCES_FOR_EXTRACT = 40;
export const MAX_EXISTING_PREFERENCES_TOTAL_CHARS = 4000;
export const MAX_EXISTING_GLOSSARY_FOR_EXTRACT = 60;
export const MAX_EXISTING_GLOSSARY_TOTAL_CHARS = 4000;
export const MAX_CONSOLIDATE_INPUT_RULES = 60;
export const MAX_CONSOLIDATE_TOTAL_CHARS = 12000;
export const MAX_CONSOLIDATE_GROUPS = 20;
export const MAX_DISMISSED_SUGGESTIONS = 200;
/** Upper bound for client-generated record ids (profiles, rules, glossary entries, meta keys). */
export const MAX_RECORD_ID_CHARS = 128;
export const MAX_RULE_SNIPPET_CHARS = 240;
export const MAX_PROFILE_NAME_CHARS = 80;
export const MAX_PROFILE_DESC_CHARS = 300;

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
/** Decoded size cap for an image submitted for transcription (the JSON body carries it base64-encoded). */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGE_BODY_BYTES = 12 * 1024 * 1024;
/** Decoded size cap for recorded audio submitted for speech-to-text (base64 JSON body). */
export const MAX_AUDIO_BYTES = 16 * 1024 * 1024;
export const MAX_AUDIO_BODY_BYTES = 24 * 1024 * 1024;
/** Maximum characters accepted by the text-to-speech endpoint per request. */
export const MAX_SPEECH_TEXT_CHARS = 4096;
/** Maximum characters accepted for backend-configured TTS tone/style instructions. */
export const MAX_SPEECH_INSTRUCTIONS_CHARS = 4096;
/** Longest microphone recording accepted by the browser voice-input UI. */
export const MAX_RECORDING_SECONDS = 120;
/** Modalities accepted in provider configuration (`input` / `output`). */
export const MODEL_MODALITIES = ["text", "image", "audio"] as const;
export const DEFAULT_INPUT_MODALITIES = ["text"] as const;
export const DEFAULT_OUTPUT_MODALITIES = ["text"] as const;
export const MAX_STREAM_OUTPUT_CHARS = 120000;
export const MAX_STREAM_TOTAL_SECONDS = 600;
export const MAX_DISCOVERED_MODELS = 2000;

export const DEFAULT_APP_META: AppMeta = {
  source_languages: SOURCE_LANGUAGES,
  target_languages: TARGET_LANGUAGES,
  tones: TONE_PRESETS,
  quick_qa_suggestions: QUICK_QA_SUGGESTIONS,
  count_browsers: false,
};

/**
 * Random ID a browser sends with its POST requests while metrics are enabled, so that they can
 * report how many browsers are in use. The server keeps it in memory for a few minutes and never
 * logs it.
 */
export const BROWSER_ID_HEADER = "X-TsuteFumi-Browser-Id";
export const BROWSER_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;
