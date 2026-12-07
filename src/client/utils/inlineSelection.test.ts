import { describe, expect, it } from "vitest";
import { MAX_QA_QUESTION_CHARS } from "../../shared/constants.ts";
import { buildSelectionPrompt, normalizeSelectedExcerpt } from "./inlineSelection";

describe("inlineSelection utilities", () => {
  it("normalizes whitespace and rejects empty selections", () => {
    expect(normalizeSelectedExcerpt("   \n\t  ")).toBeNull();
    expect(normalizeSelectedExcerpt("  best   regards \n  today ")).toBe("best regards today");
  });

  it("truncates overly long excerpts with an ellipsis", () => {
    const longSpan = "a".repeat(300);
    const normalized = normalizeSelectedExcerpt(longSpan);
    expect(normalized).not.toBeNull();
    expect(normalized?.length).toBeLessThanOrEqual(240);
    expect(normalized?.endsWith("…")).toBe(true);
  });

  it("builds localized Q&A prompts clamped to MAX_QA_QUESTION_CHARS", () => {
    const prompt = buildSelectionPrompt(
      'Suggest 3 alternatives for "{excerpt}".',
      "  cordially yours  ",
    );
    expect(prompt).toBe('Suggest 3 alternatives for "cordially yours".');
    expect(prompt?.length).toBeLessThanOrEqual(MAX_QA_QUESTION_CHARS);
    expect(buildSelectionPrompt('Explain "{excerpt}"', "   ")).toBeNull();
  });
});
