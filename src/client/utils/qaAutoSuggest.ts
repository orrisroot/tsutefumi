/**
 * Lightweight, client-side preference cue detection and dismissal tracking
 * for opt-in Q&A auto-suggestions (`origin: "qa_auto"`).
 */

import { MAX_DISMISSED_SUGGESTIONS } from "../../shared/constants.ts";

export const AUTO_SUGGEST_CONFIG_META_KEY = "auto_suggest_config";
export const DISMISSED_SUGGESTIONS_META_KEY = "dismissed_suggestions";

/**
 * Cues that on their own express a lasting preference or a standing instruction
 * (time-spanning wording, explicit prohibitions, keep-as-is requests, stated tastes).
 */
const JAPANESE_STRONG_CUES: readonly string[] = [
  "今後",
  "これからは",
  "次回から",
  "次回以降",
  "以後は",
  "毎回",
  "常に",
  "訳さないで",
  "翻訳しないで",
  "使わないで",
  "避けてほしい",
  "避けて欲しい",
  "避けてください",
  "避けて下さい",
  "避けたい",
  "そのまま残して",
  "のままにして",
  "のままでお願い",
  "統一して",
  "統一したい",
  "が好み",
  "のほうが好き",
  "の方が好き",
];

/** Style/terminology topics that only count when paired with a directive. */
const JAPANESE_TOPIC_CUES: readonly string[] = [
  "用語",
  "訳語",
  "表記",
  "カタカナ",
  "敬語",
  "です・ます",
  "ですます",
  "である調",
  "常体",
  "敬体",
  "丁寧",
  "フォーマル",
  "カジュアル",
  "くだけた",
  "簡潔",
  "箇条書き",
  "口調",
  "文体",
  "トーン",
  "言い回し",
  "ではなく",
];

/** Request forms that turn a topic mention into an instruction. */
const JAPANESE_DIRECTIVE_CUES: readonly string[] = [
  "てほしい",
  "て欲しい",
  "てください",
  "て下さい",
  "でお願い",
  "にして",
  "がいい",
  "が良い",
  "ほうがいい",
  "方がいい",
  "ほうが良い",
  "方が良い",
  "にしたい",
  "と訳して",
  "で訳して",
  "に訳して",
  "と書いて",
  "で書いて",
  "が好き",
];

const ENGLISH_STRONG_CUES: readonly RegExp[] = [
  /\b(?:from now on|going forward|in the future|next time|every time|by default)\b/,
  /\b(?:always|never) (?:use|translate|write|say|keep|add|include|leave|avoid|respond|answer|explain)\b/,
  /\b(?:i(?:'d| would)? prefer|my preference is|prefer to)\b/,
  /\b(?:don't|do not|never) translate\b/,
  /\b(?:avoid using|stop using|don't use|do not use)\b/,
  /\bkeep [^.?!\n]{1,60}? (?:in english|as[- ]is|untranslated|in the original)\b/,
];

const ENGLISH_TOPIC_CUES: readonly RegExp[] = [
  /\b(?:consistent(?:ly)?|terminology|glossary|wording|phrasing|tone|register|instead of|rather than)\b/,
  /\b(?:formal|casual|concise|natural|polite|bullet points?|plain (?:english|language))\b/,
];

const ENGLISH_DIRECTIVE_CUES: readonly RegExp[] = [
  /\bplease\b/,
  /\b(?:i want|i'd like|i would like) (?:it|you|the translation|them|this|that)\b/,
  /\bmake (?:it|them|this|that|the translation)\b/,
  /(?:^|[.!;:]\s*)(?:use|translate|keep|write|avoid|go with|stick (?:to|with))\b/,
  /\b(?:should|must) (?:be|use|say|sound)\b/,
];

/**
 * Requests for explanation ("please explain", "can you tell me" and their Japanese
 * equivalents) are informational. They are removed before directive matching, so a question
 * such as "please explain how to use honorifics" is not taken as a lasting preference.
 */
const INFORMATIONAL_REQUEST_RE =
  /(?:教え|説明し|解説し|比較し|確認し)て(?:ください|下さい|ほしい|欲しい|くれ(?:ます|ませ)?ん?か?)|\b(?:(?:please|can you|could you|would you)(?: please)? )?(?:explain|tell me|describe|clarify|compare|show me)\b/g;

/**
 * Detect whether a user's Q&A message likely expresses a lasting preference,
 * stylistic direction, or terminology choice worth prompting extraction for.
 * A message qualifies when it contains a strong cue, or a style/terminology topic
 * together with a request form. Purely informational questions return false.
 */
export function hasPreferenceSignalInQaTurn(userText: string): boolean {
  const normalized = userText.normalize("NFKC").trim().toLowerCase();
  if (normalized.length < 4) return false;

  if (JAPANESE_STRONG_CUES.some((cue) => normalized.includes(cue))) return true;
  if (ENGLISH_STRONG_CUES.some((pattern) => pattern.test(normalized))) return true;

  const hasTopic =
    JAPANESE_TOPIC_CUES.some((cue) => normalized.includes(cue)) ||
    ENGLISH_TOPIC_CUES.some((pattern) => pattern.test(normalized));
  if (!hasTopic) return false;

  const directiveText = normalized.replace(INFORMATIONAL_REQUEST_RE, " ");
  return (
    JAPANESE_DIRECTIVE_CUES.some((cue) => directiveText.includes(cue)) ||
    ENGLISH_DIRECTIVE_CUES.some((pattern) => pattern.test(directiveText))
  );
}

export function buildAutoSuggestKey(historyId: string, userMessageId: string): string {
  return `${historyId}::${userMessageId}`;
}

/**
 * Key of the latest completed Q&A exchange worth an auto-suggest banner, or null.
 * The exchange qualifies when the last two messages are a user question followed by
 * an assistant answer, the question carries a preference signal, and the user has not
 * dismissed that exchange before.
 */
export function findAutoSuggestCandidateKey(
  historyId: string,
  qaMessages: readonly { id: string; role: "user" | "assistant"; content: string }[],
  dismissedKeys: readonly string[],
): string | null {
  const lastMsg = qaMessages[qaMessages.length - 1];
  const prevMsg = qaMessages[qaMessages.length - 2];
  if (!lastMsg || !prevMsg || lastMsg.role !== "assistant" || prevMsg.role !== "user") {
    return null;
  }
  if (!hasPreferenceSignalInQaTurn(prevMsg.content)) return null;
  const key = buildAutoSuggestKey(historyId, prevMsg.id);
  return dismissedKeys.includes(key) ? null : key;
}

export function normalizeDismissedSuggestions(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().slice(0, 260);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
  }
  return unique.slice(-MAX_DISMISSED_SUGGESTIONS);
}

export function appendDismissedSuggestion(current: readonly string[], key: string): string[] {
  const trimmed = key.trim().slice(0, 260);
  if (!trimmed) return [...current];
  const filtered = current.filter((item) => item !== trimmed);
  filtered.push(trimmed);
  return filtered.slice(-MAX_DISMISSED_SUGGESTIONS);
}
