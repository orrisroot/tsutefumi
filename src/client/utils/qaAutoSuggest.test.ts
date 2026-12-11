import { describe, expect, it } from "vitest";
import { MAX_DISMISSED_SUGGESTIONS } from "../../shared/constants.ts";
import {
  appendDismissedSuggestion,
  buildAutoSuggestKey,
  findAutoSuggestCandidateKey,
  hasPreferenceSignalInQaTurn,
  normalizeDismissedSuggestions,
} from "./qaAutoSuggest";

describe("qaAutoSuggest utilities", () => {
  it("detects Japanese and English preference/terminology cues while ignoring plain factual questions", () => {
    expect(hasPreferenceSignalInQaTurn("今後はカタカナ語を避けて自然な日本語にしてほしい")).toBe(
      true,
    );
    expect(hasPreferenceSignalInQaTurn("TsuteFumi は訳さないでそのまま残してください")).toBe(true);
    expect(hasPreferenceSignalInQaTurn("Always use concise bullet points when explaining.")).toBe(
      true,
    );
    expect(hasPreferenceSignalInQaTurn("Please use 'organization' instead of 'tenant'.")).toBe(
      true,
    );

    // Pure vocabulary/grammar questions without lasting preference cues
    expect(hasPreferenceSignalInQaTurn("What does 'ubiquitous' mean here?")).toBe(false);
    expect(hasPreferenceSignalInQaTurn("この単語の文法的な役割は何ですか？")).toBe(false);
    expect(hasPreferenceSignalInQaTurn("OK")).toBe(false);
  });

  it("requires a directive alongside style/terminology topics to avoid false positives", () => {
    // Topic + directive (terminology or style instruction)
    expect(hasPreferenceSignalInQaTurn("「テナント」ではなく「組織」と訳してください")).toBe(true);
    expect(hasPreferenceSignalInQaTurn("カタカナ語を避けて自然な日本語にして")).toBe(true);
    expect(hasPreferenceSignalInQaTurn("From now on, translate 'tenant' as 'organization'.")).toBe(
      true,
    );
    expect(hasPreferenceSignalInQaTurn("Keep product names in English.")).toBe(true);
    expect(hasPreferenceSignalInQaTurn("It should be more formal.")).toBe(true);

    // Topic mentioned in an informational question only
    expect(hasPreferenceSignalInQaTurn("この用語の意味は何ですか？")).toBe(false);
    expect(hasPreferenceSignalInQaTurn("なぜ「テナント」ではなく「組織」と訳したのですか？")).toBe(
      false,
    );
    expect(hasPreferenceSignalInQaTurn("敬語の使い方を教えてください")).toBe(false);
    expect(hasPreferenceSignalInQaTurn("Is this word usually used in formal contexts?")).toBe(
      false,
    );
    expect(hasPreferenceSignalInQaTurn("Can you explain why you used X instead of Y?")).toBe(false);
    expect(hasPreferenceSignalInQaTurn("Please explain the tone of this sentence.")).toBe(false);
  });

  it("offers only the latest answered exchange with a preference signal that was not dismissed", () => {
    const question = { id: "q1", role: "user" as const, content: "今後は敬体で訳してください" };
    const answer = { id: "a1", role: "assistant" as const, content: "承知しました。" };

    expect(findAutoSuggestCandidateKey("h1", [question, answer], [])).toBe("h1::q1");
    // Not answered yet, or the question has no preference signal
    expect(findAutoSuggestCandidateKey("h1", [answer, question], [])).toBeNull();
    expect(
      findAutoSuggestCandidateKey("h1", [{ ...question, content: "この語の意味は？" }, answer], []),
    ).toBeNull();
    // Dismissed exchanges are never offered again
    expect(findAutoSuggestCandidateKey("h1", [question, answer], ["h1::q1"])).toBeNull();
  });

  it("normalizes and bounds dismissed suggestion keys FIFO", () => {
    const key = buildAutoSuggestKey("hist-1", "msg-9");
    expect(key).toBe("hist-1::msg-9");

    const normalized = normalizeDismissedSuggestions(["a", "a", "", 123, "b"]);
    expect(normalized).toEqual(["a", "b"]);

    let list: string[] = [];
    for (let i = 0; i < MAX_DISMISSED_SUGGESTIONS + 15; i++) {
      list = appendDismissedSuggestion(list, `k-${i}`);
    }
    expect(list).toHaveLength(MAX_DISMISSED_SUGGESTIONS);
    expect(list[0]).toBe("k-15");
    expect(list[list.length - 1]).toBe(`k-${MAX_DISMISSED_SUGGESTIONS + 14}`);
  });
});
