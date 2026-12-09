import { describe, expect, it } from "vitest";
import { DEFAULT_PROFILE_ID, MAX_USER_PREFERENCE_RULES } from "../../shared/constants.ts";
import type { PreferenceRuleRecord } from "../types";
import {
  buildPersonalizationSignature,
  selectApplicablePreferenceRules,
  selectExistingPreferencesForExtraction,
} from "./personalizationPrompt";

function makeRule(overrides: Partial<PreferenceRuleRecord>): PreferenceRuleRecord {
  return {
    id: "r-1",
    schema_version: 1,
    profile_id: DEFAULT_PROFILE_ID,
    category: "style",
    rule: "Avoid excessive loanwords",
    applies_to: ["translate", "qa"],
    scope: { source_lang: null, target_lang: null, tones: [] },
    enabled: true,
    priority: 0,
    origin: "manual",
    provenance: null,
    created_at: "2026-12-09T00:00:00.000Z",
    updated_at: "2026-12-09T00:00:00.000Z",
    ...overrides,
  };
}

describe("personalizationPrompt utilities", () => {
  it("pauses all rules when disabled or in Private Mode", () => {
    const rules = [makeRule({ id: "r-1" })];

    expect(
      selectApplicablePreferenceRules({
        rules,
        target: "translate",
        sourceLang: "en",
        targetLang: "ja",
        tone: "standard",
        enabled: false,
        privateMode: false,
      }),
    ).toEqual([]);

    expect(
      selectApplicablePreferenceRules({
        rules,
        target: "translate",
        sourceLang: "en",
        targetLang: "ja",
        tone: "standard",
        enabled: true,
        privateMode: true,
      }),
    ).toEqual([]);
  });

  it("filters rules by target, language pair (including auto-detected source text), tone, profile, and enabled state", () => {
    const rules = [
      makeRule({
        id: "en-to-ja",
        rule: "英→日はカタカナ控えめ",
        scope: { source_lang: "en", target_lang: "ja", tones: [] },
      }),
      makeRule({
        id: "any-to-ja-biz",
        category: "tone",
        rule: "敬語は簡潔に",
        scope: { source_lang: null, target_lang: "ja", tones: ["business"] },
      }),
      makeRule({
        id: "qa-only",
        category: "qa",
        rule: "箇条書きで回答",
        applies_to: ["qa"],
      }),
      makeRule({
        id: "disabled",
        rule: "無効ルール",
        enabled: false,
      }),
      makeRule({
        id: "other-profile",
        profile_id: "team-1",
        rule: "別プロファイル",
      }),
    ];

    // Auto source with English text infers "en" -> matches en-to-ja
    const trBusiness = selectApplicablePreferenceRules({
      rules,
      activeProfileIds: [DEFAULT_PROFILE_ID],
      target: "translate",
      sourceLang: "auto",
      targetLang: "ja",
      sourceText: "Please deploy the update tomorrow.",
      tone: "business",
      enabled: true,
      privateMode: false,
    });
    expect(trBusiness.map((r) => r.rule)).toEqual(["英→日はカタカナ控えめ", "敬語は簡潔に"]);

    // Casual tone excludes business-only rule
    const trCasual = selectApplicablePreferenceRules({
      rules,
      activeProfileIds: [DEFAULT_PROFILE_ID],
      target: "translate",
      sourceLang: "auto",
      targetLang: "ja",
      sourceText: "Please deploy the update tomorrow.",
      tone: "casual",
      enabled: true,
    });
    expect(trCasual.map((r) => r.rule)).toEqual(["英→日はカタカナ控えめ"]);

    // Q&A target includes qa-only and translate+qa rules
    const qaRules = selectApplicablePreferenceRules({
      rules,
      activeProfileIds: [DEFAULT_PROFILE_ID],
      target: "qa",
      sourceLang: "ja",
      targetLang: "en",
      tone: "standard",
      enabled: true,
    });
    expect(qaRules.map((r) => r.rule)).toEqual(["箇条書きで回答"]);
  });

  it("enforces priority ordering, max rule count, and total character budget", () => {
    const many = Array.from({ length: MAX_USER_PREFERENCE_RULES + 5 }, (_, i) =>
      makeRule({
        id: `r-${i}`,
        priority: i,
        rule: `Rule ${i} ${"x".repeat(80)}`,
        updated_at: `2026-12-09T00:00:${String(i).padStart(2, "0")}.000Z`,
      }),
    );

    const selected = selectApplicablePreferenceRules({
      rules: many,
      target: "translate",
      sourceLang: "en",
      targetLang: "ja",
      enabled: true,
    });
    expect(selected.length).toBeLessThanOrEqual(MAX_USER_PREFERENCE_RULES);
    expect(selected[0]?.rule).toContain(`Rule ${MAX_USER_PREFERENCE_RULES + 4}`);

    const sig1 = buildPersonalizationSignature(selected);
    const sig2 = buildPersonalizationSignature(selected);
    expect(sig1).toBe(sig2);
    expect(sig1.length).toBeGreaterThan(0);
    expect(buildPersonalizationSignature([])).toBe("");

    const existing = selectExistingPreferencesForExtraction(many, [DEFAULT_PROFILE_ID]);
    expect(existing.length).toBeGreaterThan(0);
  });

  it("handles mixed-script English prose with loanwords or short target-language quotes under source_lang=auto", () => {
    const rules = [
      makeRule({
        id: "en-to-ja",
        rule: "英→日はカタカナ控えめ",
        scope: { source_lang: "en", target_lang: "ja", tones: [] },
      }),
      makeRule({
        id: "ja-any",
        rule: "日本語原文向けルール",
        scope: { source_lang: "ja", target_lang: null, tones: [] },
      }),
    ];

    const withLoanword = selectApplicablePreferenceRules({
      rules,
      target: "translate",
      sourceLang: "auto",
      targetLang: "ja",
      sourceText:
        "We met at a nice café near the station yesterday afternoon to discuss the release plan.",
      enabled: true,
    });
    expect(withLoanword.map((r) => r.rule)).toEqual(["英→日はカタカナ控えめ"]);

    // English sentence quoting a Japanese word when targetLang="ja" must match en->ja and NOT ja->*
    const withQuote = selectApplicablePreferenceRules({
      rules,
      target: "translate",
      sourceLang: "auto",
      targetLang: "ja",
      sourceText: "Please explain how カタカナ terms are formatted in technical writing.",
      enabled: true,
    });
    expect(withQuote.map((r) => r.rule)).toEqual(["英→日はカタカナ控えめ"]);
  });
});
