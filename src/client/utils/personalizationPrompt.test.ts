import { describe, expect, it } from "vitest";
import {
  DEFAULT_PROFILE_ID,
  MAX_GLOSSARY_TERMS_PER_REQUEST,
  MAX_USER_PREFERENCE_RULES,
} from "../../shared/constants.ts";
import type { GlossaryEntryRecord, PreferenceRuleRecord } from "../types";
import {
  buildGlossaryTextIndex,
  buildPersonalizationSignature,
  containsGlossaryTerm,
  indexContainsGlossaryTerm,
  isPersonalizationActive,
  selectApplicablePreferenceRules,
  selectExistingGlossaryForExtraction,
  selectExistingPreferencesForExtraction,
  selectMatchingGlossaryTerms,
} from "./personalizationPrompt";

function makeGlossary(overrides: Partial<GlossaryEntryRecord>): GlossaryEntryRecord {
  return {
    id: "g-1",
    schema_version: 1,
    profile_id: DEFAULT_PROFILE_ID,
    source_term: "Tenant",
    source_term_normalized: "tenant",
    target_term: "組織",
    do_not_translate: false,
    case_sensitive: false,
    note: "",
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
        enabled: isPersonalizationActive(false, false),
      }),
    ).toEqual([]);

    expect(
      selectApplicablePreferenceRules({
        rules,
        target: "translate",
        sourceLang: "en",
        targetLang: "ja",
        tone: "standard",
        enabled: isPersonalizationActive(true, true),
      }),
    ).toEqual([]);

    expect(
      selectApplicablePreferenceRules({
        rules,
        target: "translate",
        sourceLang: "en",
        targetLang: "ja",
        tone: "standard",
        enabled: isPersonalizationActive(true, false),
      }),
    ).toHaveLength(1);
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

  it("indexed glossary matching agrees with the boundary-aware scan", () => {
    const texts = [
      "The API connects a Tenant to TsuteFumi and 一般ユーザー向け portal (not rapid or catwalk).",
      "C++ and C# devs use API_KEY / api-key; e-mail co-op ｔｅｎａｎｔ İstanbul",
      "",
    ];
    const terms = [
      "API",
      "api",
      "rap",
      "cat",
      "ユーザー",
      "C++",
      "C#",
      "API_KEY",
      "api-key",
      "e-mail",
      "co-op",
      "tenant",
      "Tenant to",
      "a Tenant",
      "istanbul",
      "portal (not",
      "  ",
    ];
    for (const text of texts) {
      const index = buildGlossaryTextIndex(text);
      for (const term of terms) {
        for (const caseSensitive of [true, false]) {
          expect(
            indexContainsGlossaryTerm(index, term, caseSensitive),
            `${JSON.stringify(term)} in ${JSON.stringify(text)} (cs=${caseSensitive})`,
          ).toBe(containsGlossaryTerm(index.normalized, index.lower, term, caseSensitive));
        }
      }
    }
  });

  it("matches glossary terms with ASCII word boundaries, CJK substrings, case sensitivity, and priority collision resolution", () => {
    const src =
      "The API connects a Tenant to TsuteFumi and 一般ユーザー向け portal (not rapid or catwalk).";
    const norm = src.normalize("NFKC");
    const lower = norm.toLowerCase();

    expect(containsGlossaryTerm(norm, lower, "API", true)).toBe(true);
    expect(containsGlossaryTerm(norm, lower, "api", true)).toBe(false);
    expect(containsGlossaryTerm(norm, lower, "api", false)).toBe(true);
    // Word boundary prevents false substring matches inside English words
    expect(containsGlossaryTerm(norm, lower, "rap", false)).toBe(false);
    expect(containsGlossaryTerm(norm, lower, "cat", false)).toBe(false);
    // CJK terms match naturally inside Japanese text without spaces
    expect(containsGlossaryTerm(norm, lower, "ユーザー", false)).toBe(true);

    const entries: GlossaryEntryRecord[] = [
      makeGlossary({
        id: "g-low",
        profile_id: DEFAULT_PROFILE_ID,
        source_term: "Tenant",
        target_term: "テナント",
        priority: 1,
      }),
      makeGlossary({
        id: "g-high",
        profile_id: "work",
        source_term: "Tenant",
        target_term: "組織",
        priority: 10,
      }),
      makeGlossary({
        id: "g-dnt",
        source_term: "TsuteFumi",
        target_term: "",
        do_not_translate: true,
        case_sensitive: true,
      }),
      makeGlossary({
        id: "g-unmatched",
        source_term: "Kubernetes",
        target_term: "",
        do_not_translate: true,
      }),
      makeGlossary({
        id: "g-wrong-lang",
        source_term: "API",
        target_term: "インタフェース",
        scope: { source_lang: "en", target_lang: "fr", tones: [] },
      }),
      makeGlossary({
        id: "g-disabled",
        source_term: "portal",
        target_term: "ポータル",
        enabled: false,
      }),
    ];

    const matched = selectMatchingGlossaryTerms({
      entries,
      activeProfileIds: [DEFAULT_PROFILE_ID, "work"],
      sourceLang: "en",
      targetLang: "ja",
      sourceText: src,
      tone: "business",
      enabled: true,
    });

    // The higher-priority "Tenant" entry wins the collision; TsuteFumi matches; unmatched,
    // wrong-language and disabled entries are excluded
    expect(matched).toEqual([
      { source_term: "Tenant", target_term: "組織" },
      { source_term: "TsuteFumi", do_not_translate: true },
    ]);

    // The signature is empty without rules or glossary matches, and changes with the matches
    const sigNoGloss = buildPersonalizationSignature([]);
    const sigWithGloss = buildPersonalizationSignature([], matched);
    expect(sigNoGloss).toBe("");
    expect(sigWithGloss).not.toBe("");

    // Private mode pauses glossary matching
    expect(
      selectMatchingGlossaryTerms({
        entries,
        activeProfileIds: [DEFAULT_PROFILE_ID, "work"],
        sourceLang: "en",
        targetLang: "ja",
        sourceText: src,
        enabled: isPersonalizationActive(true, true),
      }),
    ).toEqual([]);
  });

  it("caps matched glossary entries at server limits and prioritizes source-matching entries for extraction hints", () => {
    const manyGlossary = Array.from({ length: MAX_GLOSSARY_TERMS_PER_REQUEST + 10 }, (_, i) =>
      makeGlossary({
        id: `g-${i}`,
        source_term: `Term${i}`,
        target_term: `用語${i}`,
        priority: i,
      }),
    );
    const bigText = manyGlossary.map((g) => g.source_term).join(" ");
    const matched = selectMatchingGlossaryTerms({
      entries: manyGlossary,
      sourceLang: "en",
      targetLang: "ja",
      sourceText: bigText,
      enabled: true,
    });
    expect(matched.length).toBeLessThanOrEqual(MAX_GLOSSARY_TERMS_PER_REQUEST);

    const existingForExtract = selectExistingGlossaryForExtraction(
      manyGlossary,
      [DEFAULT_PROFILE_ID],
      "This text specifically mentions Term0.",
    );
    expect(existingForExtract[0]?.source_term).toBe("Term0");
  });
});
