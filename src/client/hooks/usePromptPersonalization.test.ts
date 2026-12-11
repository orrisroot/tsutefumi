import { describe, expect, it } from "vitest";
import type { GlossaryEntryRecord, PreferenceRuleRecord } from "../types";
import { countEnabledItems } from "./usePromptPersonalization";

type Item = { enabled: boolean; profile_id: string };
const rules = (items: Item[]) => items as unknown as PreferenceRuleRecord[];
const glossary = (items: Item[]) => items as unknown as GlossaryEntryRecord[];

describe("countEnabledItems", () => {
  it("counts enabled rules and glossary entries in the active profiles", () => {
    expect(
      countEnabledItems(
        rules([
          { enabled: true, profile_id: "default" },
          { enabled: false, profile_id: "default" },
          { enabled: true, profile_id: "work" },
          { enabled: true, profile_id: "inactive" },
        ]),
        glossary([
          { enabled: true, profile_id: "work" },
          { enabled: true, profile_id: "inactive" },
          { enabled: false, profile_id: "work" },
        ]),
        ["default", "work"],
      ),
    ).toBe(3);
  });

  it("counts nothing without an active profile", () => {
    expect(
      countEnabledItems(
        rules([{ enabled: true, profile_id: "default" }]),
        glossary([{ enabled: true, profile_id: "default" }]),
        [],
      ),
    ).toBe(0);
  });
});
