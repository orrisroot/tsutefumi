export type TtsLanguageFormat = "none" | "code" | "name";

const TTS_LANGUAGE_NAMES: Record<string, string> = {
  ja: "Japanese",
  en: "English",
  "zh-Hans": "Chinese",
  "zh-Hant": "Chinese",
  ko: "Korean",
  fr: "French",
  de: "German",
  es: "Spanish",
};

/**
 * Format the language sent to an OpenAI-compatible `/audio/speech` endpoint.
 * Qwen3-TTS expects English language names (for example "Japanese"), while
 * some other servers accept ISO codes; `none` omits the field entirely.
 */
export function formatTtsLanguage(language: string, format: TtsLanguageFormat): string | undefined {
  const code = language.trim();
  if (!code || code === "auto" || format === "none") return undefined;
  if (format === "code") {
    return code === "zh-Hans" || code === "zh-Hant" ? "zh" : code;
  }
  return TTS_LANGUAGE_NAMES[code] ?? code;
}
