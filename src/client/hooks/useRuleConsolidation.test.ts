import { describe, expect, it } from "vitest";
import {
  MAX_CONSOLIDATE_INPUT_RULES,
  MAX_CONSOLIDATE_TOTAL_CHARS,
} from "../../shared/constants.ts";
import type { PreferenceRuleRecord } from "../types";
import { packRulesForConsolidation, withExpectedUpdatedAt } from "./useRuleConsolidation";

function rule(id: string, overrides: Partial<PreferenceRuleRecord> = {}): PreferenceRuleRecord {
  return {
    id,
    schema_version: 1,
    profile_id: "work",
    category: "style",
    rule: `rule ${id}`,
    applies_to: ["translate"],
    scope: { source_lang: null, target_lang: null, tones: [] },
    enabled: true,
    priority: 0,
    origin: "manual",
    provenance: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: `updated-${id}`,
    ...overrides,
  };
}

describe("packRulesForConsolidation", () => {
  it("sends the enabled rules of the profile, remembering when each was updated", () => {
    const packed = packRulesForConsolidation(
      [
        rule("a"),
        rule("other-profile", { profile_id: "home" }),
        rule("disabled", { enabled: false }),
        rule("b", { category: "terminology", applies_to: ["qa"] }),
      ],
      "work",
    );

    expect(packed.rules).toEqual([
      {
        id: "a",
        category: "style",
        rule: "rule a",
        applies_to: ["translate"],
        scope: { source_lang: null, target_lang: null, tones: [] },
      },
      {
        id: "b",
        category: "terminology",
        rule: "rule b",
        applies_to: ["qa"],
        scope: { source_lang: null, target_lang: null, tones: [] },
      },
    ]);
    expect([...packed.snapshot]).toEqual([
      ["a", "updated-a"],
      ["b", "updated-b"],
    ]);
  });

  it("sends at most the rules one request allows", () => {
    const rules = Array.from({ length: MAX_CONSOLIDATE_INPUT_RULES + 5 }, (_, i) => rule(`r${i}`));
    const packed = packRulesForConsolidation(rules, "work");
    expect(packed.rules).toHaveLength(MAX_CONSOLIDATE_INPUT_RULES);
    expect(packed.snapshot.size).toBe(MAX_CONSOLIDATE_INPUT_RULES);
  });

  it("skips a rule over the character budget but still sends shorter ones after it", () => {
    const half = Math.floor(MAX_CONSOLIDATE_TOTAL_CHARS / 2);
    const packed = packRulesForConsolidation(
      [
        rule("long-1", { rule: "x".repeat(half) }),
        rule("long-2", { rule: "y".repeat(half + 1) }),
        rule("short", { rule: "z".repeat(10) }),
      ],
      "work",
    );
    expect(packed.rules.map((r) => r.id)).toEqual(["long-1", "short"]);
    expect(packed.snapshot.has("long-2")).toBe(false);
  });
});

describe("withExpectedUpdatedAt", () => {
  it("adds when each source rule was updated, and an empty time for one never sent", () => {
    const group = {
      source_rule_ids: ["a", "unknown"],
      merged_rule: "merged",
      category: "style" as const,
    };
    const snapshot = new Map([["a", "updated-a"]]);

    expect(withExpectedUpdatedAt([group], snapshot)).toEqual([
      { ...group, expected_updated_at: { a: "updated-a", unknown: "" } },
    ]);
    expect(group).not.toHaveProperty("expected_updated_at");
  });
});
