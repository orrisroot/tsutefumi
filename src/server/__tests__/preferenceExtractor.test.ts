import { describe, expect, it } from "vitest";
import { MAX_EXTRACT_CANDIDATES } from "../../shared/constants.ts";
import { parseExtractedRuleCandidates } from "../services/preferenceExtractor.ts";

describe("preferenceExtractor parser", () => {
  it("parses valid JSON objects, fenced JSON blocks, and prose-wrapped JSON", () => {
    const fenced = [
      "```json",
      JSON.stringify({
        candidates: [
          {
            kind: "preference",
            category: "style",
            rule: "英→日の翻訳では過度なカタカナ語を避ける",
            applies_to: ["translate", "qa"],
            scope: { source_lang: "en", target_lang: "ja", tones: [] },
            reason: "カタカナ語を控えたいという継続的な希望があるため",
          },
        ],
      }),
      "```",
    ].join("\n");

    const res1 = parseExtractedRuleCandidates(fenced, {
      includeGlossary: false,
      defaultTargetLang: "ja",
    });
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.candidates).toHaveLength(1);
      expect(res1.candidates[0]).toMatchObject({
        kind: "preference",
        category: "style",
        rule: "英→日の翻訳では過度なカタカナ語を避ける",
        scope: { source_lang: "en", target_lang: "ja", tones: [] },
      });
    }

    const withProse =
      'Here are the extracted preferences:\n{"candidates":[{"category":"qa","rule":"比較表と箇条書きで簡潔に説明する","reason":"毎回簡潔な比較を求めているため"}]}\nHope this helps!';
    const res2 = parseExtractedRuleCandidates(withProse, {
      includeGlossary: false,
      defaultTargetLang: "ja",
    });
    expect(res2.ok).toBe(true);
    if (res2.ok) {
      expect(res2.candidates).toHaveLength(1);
      expect(res2.candidates[0]).toMatchObject({
        kind: "preference",
        category: "qa",
        applies_to: ["qa"],
        scope: { source_lang: null, target_lang: null, tones: [] },
      });
    }
  });

  it("returns empty array cleanly for empty candidates and errors on unparseable prose", () => {
    const emptyRes = parseExtractedRuleCandidates('{"candidates": []}', {
      includeGlossary: false,
    });
    expect(emptyRes).toEqual({ ok: true, candidates: [] });

    const badRes = parseExtractedRuleCandidates("Sorry, I could not find anything useful here.", {
      includeGlossary: false,
    });
    expect(badRes.ok).toBe(false);
  });

  it("deduplicates against existing preferences, sanitizes invalid fields, and respects includeGlossary & max count", () => {
    const raw = JSON.stringify({
      candidates: [
        {
          kind: "preference",
          category: "style",
          rule: "  Avoid excessive katakana.  ",
          scope: { source_lang: "auto", target_lang: "invalid", tones: ["business", "unknown"] },
        },
        {
          kind: "preference",
          category: "unknown_cat",
          rule: "Prefer I over we\nin casual English",
          applies_to: ["invalid"],
          scope: { source_lang: "ja", target_lang: "en", tones: ["casual"] },
          reason: "Stated\tpreference",
        },
        {
          kind: "glossary",
          source_term: "TsuteFumi",
          target_term: "",
          do_not_translate: true,
          note: "Product name",
          reason: "Keep brand name intact",
        },
        ...Array.from({ length: MAX_EXTRACT_CANDIDATES + 3 }, (_, i) => ({
          kind: "preference",
          category: "tone",
          rule: `Extra unique preference ${i}`,
        })),
      ],
    });

    // Phase 1: includeGlossary=false ignores glossary candidate & dedupes existing rule
    const phase1 = parseExtractedRuleCandidates(raw, {
      includeGlossary: false,
      existingPreferences: [{ category: "style", rule: "avoid excessive katakana" }],
      defaultTargetLang: "en",
    });
    expect(phase1.ok).toBe(true);
    if (phase1.ok) {
      expect(phase1.candidates).toHaveLength(MAX_EXTRACT_CANDIDATES);
      expect(phase1.candidates.every((c) => c.kind === "preference")).toBe(true);
      expect(phase1.candidates[0]).toMatchObject({
        kind: "preference",
        category: "style",
        rule: "Prefer I over we in casual English",
        applies_to: ["translate", "qa"],
        scope: { source_lang: "ja", target_lang: "en", tones: ["casual"] },
        reason: "Stated preference",
      });
    }

    // Phase 2: includeGlossary=true preserves glossary candidate
    const phase2 = parseExtractedRuleCandidates(raw, {
      includeGlossary: true,
      existingPreferences: [{ category: "style", rule: "avoid excessive katakana" }],
      defaultTargetLang: "ja",
    });
    expect(phase2.ok).toBe(true);
    if (phase2.ok) {
      const gloss = phase2.candidates.find((c) => c.kind === "glossary");
      expect(gloss).toMatchObject({
        kind: "glossary",
        source_term: "TsuteFumi",
        target_term: "",
        do_not_translate: true,
        note: "Product name",
      });
    }
  });

  it("handles pathological unclosed fences in linear time, skips bracketed prose prefixes, strips bidi/tag chars, and drops unknown kinds", () => {
    const start = performance.now();
    const unclosedFence = `\`\`\`${" ".repeat(120_000)}`;
    const redosCheck = parseExtractedRuleCandidates(unclosedFence, { includeGlossary: false });
    const elapsedMs = performance.now() - start;
    expect(redosCheck.ok).toBe(false);
    expect(elapsedMs).toBeLessThan(200);

    const bracketPrefix =
      '[Summary] Found 1 preference:\n{"candidates":[{"kind":"unknown_kind","rule":"Should be dropped"},{"kind":"preference","category":"style","rule":"Keep\u202E clean\u{E0001} phrasing","reason":"Explicit\u2066 user request"}]}';
    const res = parseExtractedRuleCandidates(bracketPrefix, { includeGlossary: false });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.candidates).toHaveLength(1);
      expect(res.candidates[0]).toMatchObject({
        kind: "preference",
        rule: "Keep clean phrasing",
        reason: "Explicit user request",
      });
    }
  });
});
