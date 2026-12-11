import { describe, expect, it } from "vitest";
import {
  MAX_PERSONALIZATION_IMPORT_RAW_ITEMS,
  MAX_STORED_PROFILES,
  PERSONALIZATION_BUNDLE_FORMAT,
  PERSONALIZATION_SCHEMA_VERSION,
} from "../../shared/constants.ts";
import { parseImportBundle } from "./personalizationImport";

const NOW = "2026-01-01T00:00:00.000Z";
const nextId = () => "generated-id";
const bundle = (fields: Record<string, unknown>) => ({
  format: PERSONALIZATION_BUNDLE_FORMAT,
  schema_version: PERSONALIZATION_SCHEMA_VERSION,
  ...fields,
});

describe("parseImportBundle", () => {
  it("rejects anything that is not a backup this version reads", () => {
    expect(() => parseImportBundle(null, NOW, nextId)).toThrow("Invalid personalization backup");
    expect(() => parseImportBundle([], NOW, nextId)).toThrow("Invalid personalization backup");
    expect(() => parseImportBundle({ ...bundle({}), format: "other" }, NOW, nextId)).toThrow(
      "Unsupported backup format",
    );
    expect(() => parseImportBundle({ ...bundle({}), schema_version: 2 }, NOW, nextId)).toThrow(
      "Unsupported backup schema version",
    );
  });

  it("rejects a list longer than any real backup", () => {
    const tooMany = Array.from({ length: MAX_PERSONALIZATION_IMPORT_RAW_ITEMS + 1 }, () => ({}));
    expect(() => parseImportBundle(bundle({ glossary_entries: tooMany }), NOW, nextId)).toThrow(
      "too many entries",
    );
  });

  it("keeps valid records, counts what it drops, and strips sync metadata", () => {
    const parsed = parseImportBundle(
      bundle({
        profiles: [
          { id: "work", name: "Work", sync: { remote_id: "r1" } },
          { id: "work", name: "Duplicate" },
          { name: "No id" },
          "not a record",
        ],
        preference_rules: [
          { id: "r1", profile_id: "work", rule: "Be concise", sync: { remote_id: "r2" } },
          { id: "r2", rule: "   " },
          42,
        ],
        glossary_entries: [
          { id: "g1", source_term: "widget", target_term: "ウィジェット" },
          { id: "g2", source_term: "API", do_not_translate: true },
          { id: "g3", source_term: "gadget" },
          { id: "g4", source_term: "" },
        ],
      }),
      NOW,
      nextId,
    );

    expect(parsed.profiles.map((p) => [p.id, p.name, p.sync])).toEqual([
      ["work", "Work", undefined],
    ]);
    expect(parsed.rules.map((r) => [r.id, r.rule, r.origin, r.sync])).toEqual([
      ["r1", "Be concise", "import", undefined],
    ]);
    expect(parsed.glossary.map((g) => g.source_term)).toEqual(["widget", "API"]);
    // 3 profiles, 2 rules and 2 glossary entries were dropped
    expect(parsed.skipped).toBe(7);
  });

  it("drops profiles past the stored-profile limit", () => {
    const profiles = Array.from({ length: MAX_STORED_PROFILES + 2 }, (_, i) => ({ id: `p${i}` }));
    const parsed = parseImportBundle(bundle({ profiles }), NOW, nextId);
    expect(parsed.profiles).toHaveLength(MAX_STORED_PROFILES);
    expect(parsed.skipped).toBe(2);
  });
});
