import { TARGET_LANGUAGES } from "../../shared/constants.ts";

const VALID_TARGET_CODES = new Set(TARGET_LANGUAGES.map((lang) => lang.code));

// Characters commonly specific to Traditional Chinese (absent in Simplified Chinese)
const TRADITIONAL_HAN_HINT = /[體國學發經義網與這為點會時說對關開問長書東馬魚鳥風龍廣樂]/;
const MAX_LANGUAGE_DETECT_SAMPLE_CHARS = 2_000;

/**
 * Lightweight script-based language heuristic used when source_lang is "auto"
 * (for choosing a sensible default back-translation target, TTS voice, or scoped rules).
 */
export function inferLanguageCodeFromText(text: string): string | null {
  const sample = text.trim().slice(0, MAX_LANGUAGE_DETECT_SAMPLE_CHARS);
  if (!sample) return null;

  let kanaCount = 0;
  let hangulCount = 0;
  let hanCount = 0;
  let latinCount = 0;
  let deHintCount = 0;
  let esHintCount = 0;
  let frHintCount = 0;

  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i);
    if (
      (code >= 0x3040 && code <= 0x309f) ||
      (code >= 0x30a0 && code <= 0x30ff) ||
      (code >= 0xff66 && code <= 0xff9f)
    ) {
      kanaCount += 1;
    } else if (
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0x1100 && code <= 0x11ff) ||
      (code >= 0x3130 && code <= 0x318f)
    ) {
      hangulCount += 1;
    } else if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)) {
      hanCount += 1;
    } else if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) {
      latinCount += 1;
    } else {
      const ch = sample[i] ?? "";
      if (/[äöüßÄÖÜ]/.test(ch)) {
        deHintCount += 1;
        latinCount += 1;
      } else if (/[ñÑ¿¡]/.test(ch)) {
        esHintCount += 1;
        if (ch === "ñ" || ch === "Ñ") latinCount += 1;
      } else if (/[çœæàâèêëîïôùûüÿÇŒÆÀÂÈÊËÎÏÔÙÛÜŸ]/.test(ch)) {
        frHintCount += 1;
        latinCount += 1;
      }
    }
  }

  const cjkTotal = kanaCount + hangulCount + hanCount;

  // Prefer CJK/Hangul when it is not merely a short quote embedded inside longer Latin prose
  if (cjkTotal > 0 && (latinCount === 0 || cjkTotal >= latinCount * 0.25)) {
    if (kanaCount > 0) return "ja";
    if (hangulCount > 0) return "ko";
    return TRADITIONAL_HAN_HINT.test(sample) ? "zh-Hant" : "zh-Hans";
  }

  if (latinCount > 0) {
    // Require at least 2 diacritic hints on longer passages so a lone loanword (e.g. "café")
    // inside English prose does not flip the detected language.
    const minHints = latinCount <= 40 ? 1 : 2;
    if (deHintCount >= minHints && deHintCount >= esHintCount && deHintCount >= frHintCount) {
      return "de";
    }
    if (esHintCount >= minHints && esHintCount >= frHintCount) {
      return "es";
    }
    if (frHintCount >= minHints) {
      return "fr";
    }
    return "en";
  }

  if (cjkTotal > 0) {
    if (kanaCount > 0) return "ja";
    if (hangulCount > 0) return "ko";
    return TRADITIONAL_HAN_HINT.test(sample) ? "zh-Hant" : "zh-Hans";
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
