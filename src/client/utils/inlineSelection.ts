import { MAX_QA_QUESTION_CHARS } from "../../shared/constants.ts";
import { interpolate } from "../i18n";

export type InlineSelectionActionKind = "alternatives" | "explain" | "ask";

const MAX_EXCERPT_CHARS = 240;

/**
 * Normalize a user-selected span from the translated output for inclusion in a
 * follow-up Q&A prompt. Returns null if the selection is empty/whitespace.
 */
export function normalizeSelectedExcerpt(rawText: string): string | null {
  const collapsed = rawText.replace(/\s+/g, " ").trim();
  if (!collapsed) return null;
  if (collapsed.length <= MAX_EXCERPT_CHARS) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_EXCERPT_CHARS - 1).trimEnd()}…`;
}

/**
 * Build a localized Q&A question or draft prefix referencing the highlighted span,
 * clamped safely to MAX_QA_QUESTION_CHARS.
 */
export function buildSelectionPrompt(template: string, rawSelection: string): string | null {
  const excerpt = normalizeSelectedExcerpt(rawSelection);
  if (!excerpt) return null;
  const prompt = interpolate(template, { excerpt });
  return prompt.slice(0, MAX_QA_QUESTION_CHARS);
}
