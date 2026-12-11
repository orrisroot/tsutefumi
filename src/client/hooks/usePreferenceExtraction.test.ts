import { describe, expect, it } from "vitest";
import type { ExtractedGlossaryCandidate, ExtractedPreferenceCandidate } from "../types";
import { buildExtractedInputs } from "./usePreferenceExtraction";

const SCOPE = { source_lang: "en", target_lang: "ja", tones: [] };

const rule: ExtractedPreferenceCandidate = {
  kind: "preference",
  category: "style",
  rule: "Prefer short sentences",
  applies_to: ["translate"],
  scope: SCOPE,
  reason: "Asked for shorter sentences",
};

const term: ExtractedGlossaryCandidate = {
  kind: "glossary",
  source_term: "invoice",
  target_term: "請求書",
  do_not_translate: false,
  note: "accounting",
  scope: SCOPE,
  reason: "",
};

describe("buildExtractedInputs", () => {
  it("stores preference candidates as rules and glossary candidates as entries", () => {
    const inputs = buildExtractedInputs([rule, term], {
      profileId: "work",
      historyId: "h-1",
      origin: "qa_auto",
    });

    expect(inputs.rules).toEqual([
      {
        profile_id: "work",
        category: "style",
        rule: "Prefer short sentences",
        applies_to: ["translate"],
        scope: SCOPE,
        enabled: true,
        origin: "qa_auto",
        provenance: { history_id: "h-1", snippet: "Asked for shorter sentences" },
      },
    ]);
    expect(inputs.glossary).toEqual([
      {
        profile_id: "work",
        source_term: "invoice",
        target_term: "請求書",
        do_not_translate: false,
        case_sensitive: false,
        note: "accounting",
        scope: SCOPE,
        enabled: true,
        origin: "qa_auto",
        // No reason, so no snippet
        provenance: { history_id: "h-1" },
      },
    ]);
  });

  it("records no history id when the candidates come from no record", () => {
    const inputs = buildExtractedInputs([rule], {
      profileId: "default",
      historyId: null,
      origin: "qa_extract",
    });
    expect(inputs.rules[0]?.provenance).toEqual({ snippet: "Asked for shorter sentences" });
    expect(inputs.glossary).toEqual([]);
  });
});
