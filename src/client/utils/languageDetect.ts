import { TARGET_LANGUAGES } from "../../shared/constants.ts";

const VALID_TARGET_CODES = new Set(TARGET_LANGUAGES.map((lang) => lang.code));

// Characters commonly specific to Traditional Chinese (absent in Simplified Chinese)
const TRADITIONAL_HAN_HINT = /[體國學發經義網與這為點會時說對關開問長書東馬魚鳥風龍廣樂]/;

/**
 * Lightweight script-based language heuristic used when source_lang is "auto"
 * (for choosing a sensible default back-translation target or TTS voice).
 */
export function inferLanguageCodeFromText(text: string): string | null {
  const sample = text.trim();
  if (!sample) return null;

  // Japanese: Hiragana or Katakana presence is a strong signal
  if (/[\u3040-\u309F\u30A0-\u30FF\uFF66-\uFF9F]/.test(sample)) {
    return "ja";
  }

  // Korean: Hangul syllables or Jamo
  if (/[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/.test(sample)) {
    return "ko";
  }

  // Chinese: Han ideographs without Japanese kana
  if (/[\u4E00-\u9FFF\u3400-\u4DBF]/.test(sample)) {
    return TRADITIONAL_HAN_HINT.test(sample) ? "zh-Hant" : "zh-Hans";
  }

  // European diacritic hints (lightweight, only when Latin letters dominate)
  if (/[äöüßÄÖÜ]/.test(sample)) {
    return "de";
  }
  if (/[ñ¿¡]/.test(sample)) {
    return "es";
  }
  if (/[çœæàâèêëîïôùûüÿ]/i.test(sample)) {
    return "fr";
  }

  if (/[A-Za-z]/.test(sample)) {
    return "en";
  }

  return null;
}

/**
 * Resolve the best default target language for back-translating `translatedText`
 * back into the user's original language.
 */
export function resolveBackTranslationTargetLang(options: {
  sourceLang: string;
  targetLang: string;
  sourceText: string;
  uiLocale: string;
}): string {
  const { sourceLang, targetLang, sourceText, uiLocale } = options;

  if (sourceLang && sourceLang !== "auto" && VALID_TARGET_CODES.has(sourceLang)) {
    if (sourceLang !== targetLang) {
      return sourceLang;
    }
  }

  const detected = inferLanguageCodeFromText(sourceText);
  if (detected && VALID_TARGET_CODES.has(detected) && detected !== targetLang) {
    return detected;
  }

  if (VALID_TARGET_CODES.has(uiLocale) && uiLocale !== targetLang) {
    return uiLocale;
  }

  return targetLang === "ja" ? "en" : "ja";
}
