import { describe, expect, it } from "vitest";
import {
  areRuleScopesMergeable,
  buildRuleScopeKey,
  deriveMergedRuleScope,
  hasDisallowedInvisibleChars,
  normalizeDedupeText,
  normalizeGlossaryTermKey,
  normalizeRuleAppliesTo,
  normalizeRuleScope,
  sanitizeIsoTimestamp,
  sanitizeSingleLineText,
} from "./personalization.ts";
import type { RuleScope } from "./types.ts";

const scope = (source: string | null, target: string | null, tones: string[] = []): RuleScope => ({
  source_lang: source,
  target_lang: target,
  tones,
});

describe("hasDisallowedInvisibleChars", () => {
  it("finds control, bidi, separator and tag characters", () => {
    for (const ch of ["\u0000", "\n", "‮", "⁦", " ", "\u{E0041}"]) {
      expect(hasDisallowedInvisibleChars(`a${ch}b`)).toBe(true);
    }
  });

  it("accepts ordinary text, and gives the same answer when called again", () => {
    expect(hasDisallowedInvisibleChars("丁寧な表現 polite")).toBe(false);
    // The shared global regex must not carry lastIndex over between calls
    expect(hasDisallowedInvisibleChars("x‮y")).toBe(true);
    expect(hasDisallowedInvisibleChars("x‮y")).toBe(true);
  });
});

describe("sanitizeSingleLineText", () => {
  it("turns hidden characters and line breaks into single spaces", () => {
    expect(sanitizeSingleLineText("  a\n\nb‮c\u{E0041}d  ", 100)).toBe("a b c d");
  });

  it("returns an empty string for non-strings and blank input", () => {
    expect(sanitizeSingleLineText(42, 10)).toBe("");
    expect(sanitizeSingleLineText(" ‎ ", 10)).toBe("");
  });

  it("cuts at the limit without leaving a trailing space", () => {
    expect(sanitizeSingleLineText("abc def", 4)).toBe("abc");
  });
});

describe("dedupe keys", () => {
  it("treat width, case, spacing and closing punctuation as the same rule", () => {
    expect(normalizeDedupeText("  Ｕｓｅ  polite\tstyle。 ")).toBe(
      normalizeDedupeText("use polite style"),
    );
  });

  it("keep a glossary term's own punctuation", () => {
    expect(normalizeGlossaryTermKey("Node.js")).toBe("node.js");
    expect(normalizeGlossaryTermKey("ＡＰＩ ")).toBe("api");
  });
});

describe("normalizeRuleScope", () => {
  it("keeps known languages and tones, once each", () => {
    expect(
      normalizeRuleScope({
        source_lang: "en",
        target_lang: "ja",
        tones: ["polite", "polite", "shouty", 3 as unknown as string],
      }),
    ).toEqual(scope("en", "ja", ["polite"]));
  });

  it("drops unknown languages", () => {
    expect(normalizeRuleScope({ source_lang: "xx", target_lang: "auto" })).toEqual(
      scope(null, null),
    );
  });

  it("uses the fallback target only when the target is missing, not null or unknown", () => {
    expect(normalizeRuleScope(undefined, "ja")).toEqual(scope(null, "ja"));
    expect(normalizeRuleScope({}, "ja")).toEqual(scope(null, "ja"));
    expect(normalizeRuleScope({ target_lang: null }, "ja")).toEqual(scope(null, null));
    expect(normalizeRuleScope({ target_lang: "xx" }, "ja")).toEqual(scope(null, null));
    expect(normalizeRuleScope({}, "xx")).toEqual(scope(null, null));
  });
});

describe("normalizeRuleAppliesTo", () => {
  it("keeps known targets once each", () => {
    expect(normalizeRuleAppliesTo(["qa", "qa", "nope", "translate"], "style")).toEqual([
      "qa",
      "translate",
    ]);
  });

  it("falls back by category when nothing valid is given", () => {
    expect(normalizeRuleAppliesTo([], "qa")).toEqual(["qa"]);
    expect(normalizeRuleAppliesTo("translate", "style")).toEqual(["translate", "qa"]);
  });
});

describe("areRuleScopesMergeable", () => {
  it("lets a wildcard join any restriction", () => {
    expect(areRuleScopesMergeable([scope(null, "ja"), scope("en", null, ["polite"])])).toBe(true);
  });

  it("refuses scopes that restrict the same axis differently", () => {
    expect(areRuleScopesMergeable([scope(null, "ja"), scope(null, "en")])).toBe(false);
    expect(areRuleScopesMergeable([scope("en", null), scope("fr", null)])).toBe(false);
    expect(
      areRuleScopesMergeable([scope(null, null, ["polite"]), scope(null, null, ["casual"])]),
    ).toBe(false);
  });

  it("compares tone sets regardless of order", () => {
    expect(
      areRuleScopesMergeable([
        scope(null, null, ["polite", "business"]),
        scope(null, null, ["business", "polite"]),
      ]),
    ).toBe(true);
  });
});

describe("deriveMergedRuleScope", () => {
  it("takes the restriction on each axis over the wildcards", () => {
    expect(
      deriveMergedRuleScope([
        scope(null, "ja"),
        scope("en", null),
        scope(null, null, ["polite", "business"]),
      ]),
    ).toEqual(scope("en", "ja", ["business", "polite"]));
  });

  it("stays unrestricted when every source rule is", () => {
    expect(deriveMergedRuleScope([scope(null, null), scope(null, null)])).toEqual(
      scope(null, null),
    );
  });
});

describe("buildRuleScopeKey", () => {
  it("is the same for the same scope and different for different ones", () => {
    expect(buildRuleScopeKey(scope(null, "ja", ["polite", "business"]))).toBe(
      buildRuleScopeKey(scope(null, "ja", ["business", "polite"])),
    );
    expect(buildRuleScopeKey(scope(null, "ja"))).not.toBe(buildRuleScopeKey(scope(null, "en")));
    expect(buildRuleScopeKey(scope(null, null))).toBe("*>*|*");
  });
});

describe("sanitizeIsoTimestamp", () => {
  const fallback = "2026-01-01T00:00:00.000Z";

  it("keeps a parseable timestamp", () => {
    expect(sanitizeIsoTimestamp("2025-05-05T10:00:00Z", fallback)).toBe("2025-05-05T10:00:00Z");
  });

  it("falls back for anything else", () => {
    expect(sanitizeIsoTimestamp("not a date", fallback)).toBe(fallback);
    expect(sanitizeIsoTimestamp(1714900000000, fallback)).toBe(fallback);
    expect(sanitizeIsoTimestamp("", fallback)).toBe(fallback);
  });
});
