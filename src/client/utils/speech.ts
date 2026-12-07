import { inferLanguageCodeFromText } from "./languageDetect";

const SPEECH_LANG_MAP: Record<string, string> = {
  ja: "ja-JP",
  en: "en-US",
  "zh-Hans": "zh-CN",
  "zh-Hant": "zh-TW",
  ko: "ko-KR",
  fr: "fr-FR",
  de: "de-DE",
  es: "es-ES",
};

export interface SpeechVoiceLike {
  lang: string;
  localService?: boolean;
  default?: boolean;
  name?: string;
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.speechSynthesis !== "undefined" &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

/**
 * Resolve a TsuteFumi language code (including "auto") to a BCP 47 tag for Web Speech API.
 */
export function resolveSpeechLang(langCode: string, text: string, fallbackLocale = "en"): string {
  if (langCode && langCode !== "auto" && langCode in SPEECH_LANG_MAP) {
    return SPEECH_LANG_MAP[langCode];
  }
  const detected = inferLanguageCodeFromText(text);
  if (detected && detected in SPEECH_LANG_MAP) {
    return SPEECH_LANG_MAP[detected];
  }
  return SPEECH_LANG_MAP[fallbackLocale] ?? "en-US";
}

/**
 * Pick the best available browser voice matching a BCP 47 language tag.
 */
export function pickBestVoice<T extends SpeechVoiceLike>(
  voices: readonly T[],
  bcp47Lang: string,
): T | null {
  if (voices.length === 0) return null;
  const target = bcp47Lang.toLowerCase();
  const base = target.split("-")[0] ?? target;

  const exactMatches = voices.filter((v) => v.lang.toLowerCase() === target);
  if (exactMatches.length > 0) {
    return (
      exactMatches.find((v) => v.localService && v.default) ??
      exactMatches.find((v) => v.localService) ??
      exactMatches[0] ??
      null
    );
  }

  const baseMatches = voices.filter((v) => {
    const vLang = v.lang.toLowerCase();
    return vLang === base || vLang.startsWith(`${base}-`);
  });
  if (baseMatches.length > 0) {
    return (
      baseMatches.find((v) => v.localService && v.default) ??
      baseMatches.find((v) => v.localService) ??
      baseMatches[0] ??
      null
    );
  }

  return null;
}

/**
 * Split long text into natural sentence/paragraph chunks so browsers with
 * utterance length limits (e.g. Chromium ~15s timeout) speak reliably.
 */
export function splitTextForSpeech(text: string, maxChunkLength = 240): string[] {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  if (normalized.length <= maxChunkLength) return [normalized];

  const chunks: string[] = [];
  const paragraphs = normalized
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const pushWrapped = (segment: string) => {
    let rest = segment.trim();
    while (rest.length > maxChunkLength) {
      // Prefer breaking on whitespace or CJK punctuation before maxChunkLength
      const slice = rest.slice(0, maxChunkLength);
      let breakIdx = -1;
      for (let i = slice.length - 1; i >= Math.floor(maxChunkLength * 0.4); i--) {
        const ch = slice[i];
        if (ch === " " || ch === "、" || ch === "，" || ch === "," || ch === ";" || ch === "；") {
          breakIdx = i + 1;
          break;
        }
      }
      if (breakIdx === -1) {
        breakIdx = maxChunkLength;
      }
      chunks.push(rest.slice(0, breakIdx).trim());
      rest = rest.slice(breakIdx).trim();
    }
    if (rest) {
      chunks.push(rest);
    }
  };

  for (const para of paragraphs) {
    if (para.length <= maxChunkLength) {
      chunks.push(para);
      continue;
    }

    // Split by sentence terminators while keeping punctuation attached
    const sentences = para.match(/[^.!?。！？]+[.!?。！？]*["'」』)]*/g) ?? [para];
    let current = "";
    for (const rawSentence of sentences) {
      const sentence = rawSentence.trim();
      if (!sentence) continue;
      if (sentence.length > maxChunkLength) {
        if (current) {
          chunks.push(current);
          current = "";
        }
        pushWrapped(sentence);
        continue;
      }
      const joiner = current ? (/[A-Za-z0-9]$/.test(current) ? " " : "") : "";
      if (current.length + joiner.length + sentence.length <= maxChunkLength) {
        current = `${current}${joiner}${sentence}`;
      } else {
        if (current) chunks.push(current);
        current = sentence;
      }
    }
    if (current) {
      chunks.push(current);
    }
  }

  return chunks;
}
