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
 * Resolve a TsuteFumi language code (including "auto") to a canonical language
 * code (ja, en, zh-Hans, zh-Hant, ko, fr, de, es).
 */
export function resolveSpeechLanguageCode(
  langCode: string,
  text: string,
  fallbackLocale = "en",
): string {
  if (langCode && langCode !== "auto" && langCode in SPEECH_LANG_MAP) {
    return langCode;
  }
  const detected = inferLanguageCodeFromText(text);
  if (detected && detected in SPEECH_LANG_MAP) {
    return detected;
  }
  return fallbackLocale in SPEECH_LANG_MAP ? fallbackLocale : "en";
}

/**
 * Resolve a TsuteFumi language code (including "auto") to a BCP 47 tag for Web Speech API.
 */
export function resolveSpeechLang(langCode: string, text: string, fallbackLocale = "en"): string {
  const code = resolveSpeechLanguageCode(langCode, text, fallbackLocale);
  return SPEECH_LANG_MAP[code] ?? "en-US";
}

/**
 * Pick the best on-device browser voice matching a BCP 47 language tag.
 *
 * Remote voices (`localService: false`, e.g. Chrome's "Google US English") send the
 * spoken text to an online speech service, so they are never chosen: TsuteFumi
 * only sends text to providers configured on its backend. Returns null when no
 * on-device voice fits; callers must then not speak, because the browser's
 * default voice for the language may itself be remote.
 */
export function pickBestVoice<T extends SpeechVoiceLike>(
  voices: readonly T[],
  bcp47Lang: string,
): T | null {
  const localVoices = voices.filter((v) => v.localService === true);
  if (localVoices.length === 0) return null;
  const target = bcp47Lang.toLowerCase();
  const base = target.split("-")[0] ?? target;

  const exactMatches = localVoices.filter((v) => v.lang.toLowerCase() === target);
  const candidates =
    exactMatches.length > 0
      ? exactMatches
      : localVoices.filter((v) => {
          const vLang = v.lang.toLowerCase();
          return vLang === base || vLang.startsWith(`${base}-`);
        });
  return candidates.find((v) => v.default) ?? candidates[0] ?? null;
}

/**
 * The end of a sentence with the quotes and brackets that close it. Latin marks inside a number or
 * an address ("3.14", "example.com/?q=1") do not end one.
 */
const SENTENCE_END = /(?:[。！？]|[.!?](?![.!?A-Za-z0-9]))[.!?。！？]*["'”’」』)）]*/g;
const HAS_WORDS = /[\p{L}\p{N}]/u;

/** Splits a paragraph after each sentence. Joined together, the parts are the paragraph. */
function splitSentences(paragraph: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  for (const match of paragraph.matchAll(SENTENCE_END)) {
    const end = match.index + match[0].length;
    // Punctuation alone, such as a leading "...", stays with the sentence after it
    if (!HAS_WORDS.test(paragraph.slice(start, end))) continue;
    sentences.push(paragraph.slice(start, end));
    start = end;
  }
  if (start < paragraph.length) sentences.push(paragraph.slice(start));
  return sentences;
}

/** Whether a line may break after the character at `index`. */
function canBreakAfter(text: string, index: number): boolean {
  const ch = text[index];
  // Not inside "1,234"
  if (ch === ",") return !/[0-9]/.test(text[index + 1] ?? "");
  return /[\s、，;；]/.test(ch);
}

/**
 * Split long text into natural sentence/paragraph chunks so browsers with
 * utterance length limits (e.g. Chromium ~15s timeout) speak reliably.
 */
export function splitTextForSpeech(text: string, maxChunkLength = 240): string[] {
  const limit = Math.max(1, Math.floor(maxChunkLength));
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  if (normalized.length <= limit) return [normalized];

  const chunks: string[] = [];
  const paragraphs = normalized
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const pushWrapped = (segment: string) => {
    let rest = segment.trim();
    while (rest.length > limit) {
      // Prefer breaking on whitespace or a comma before maxChunkLength
      let breakIdx = -1;
      for (let i = limit - 1; i >= Math.floor(limit * 0.4); i--) {
        if (canBreakAfter(rest, i)) {
          breakIdx = i + 1;
          break;
        }
      }
      if (breakIdx === -1) {
        // Never between the two halves of an emoji or a rare kanji
        const splitsPair = limit > 1 && (rest.codePointAt(limit - 1) ?? 0) > 0xffff;
        breakIdx = splitsPair ? limit - 1 : limit;
      }
      chunks.push(rest.slice(0, breakIdx).trim());
      rest = rest.slice(breakIdx).trim();
    }
    if (rest) {
      chunks.push(rest);
    }
  };

  // Coalesce short paragraphs (e.g. lines in a list) into one chunk up to the limit
  // instead of turning every line break into a separate synthesis request.
  let pending = "";
  const flushPending = () => {
    const trimmed = pending.trim();
    if (trimmed) chunks.push(trimmed);
    pending = "";
  };

  for (const para of paragraphs) {
    if (para.length <= limit) {
      const candidate = pending ? `${pending}\n${para}` : para;
      if (candidate.length <= limit) {
        pending = candidate;
      } else {
        flushPending();
        pending = para;
      }
      continue;
    }

    flushPending();
    let current = "";
    for (const rawSentence of splitSentences(para)) {
      const sentence = rawSentence.trim();
      if (!sentence) continue;
      // Keep the text's own spacing: "One. Two" needs its space, "3.14" and "です。次" have none.
      const joiner = current && /^\s/.test(rawSentence) ? " " : "";
      if (sentence.length > limit) {
        if (current) {
          chunks.push(current);
          current = "";
        }
        pushWrapped(sentence);
        continue;
      }
      if (current.length + joiner.length + sentence.length <= limit) {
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
  flushPending();

  return chunks;
}

/** Sentences up to this many characters are read together at the start. */
const QUICK_START_CHARS = 60;

/**
 * Split text for a service that returns a part only once all of it is spoken. The first part is
 * short so that reading starts soon, and each one after it may be twice as long as the last: it is
 * made while the one before it plays, so it is ready in time. Sentences are not cut for this.
 */
export function splitTextForQuickStart(text: string, maxChunkLength: number): string[] {
  const [first = "", ...rest] = splitTextForSpeech(text, maxChunkLength);
  const parts: string[] = [];
  let current = "";
  let target = QUICK_START_CHARS;
  for (const sentence of (first.match(/[^\n]+\n*/g) ?? []).flatMap(splitSentences)) {
    if (current && current.length + sentence.trimEnd().length > target) {
      parts.push(current);
      current = "";
      target *= 2;
    }
    current += sentence;
  }
  // A few words left over are read with the part before them
  if (current.trim().length < QUICK_START_CHARS / 2) current = (parts.pop() ?? "") + current;
  parts.push(current);
  return [...parts.map((part) => part.trim()).filter(Boolean), ...rest];
}
