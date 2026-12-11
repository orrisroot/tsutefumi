import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConsolidatePreferencesStreamEvent } from "../types";
import { api } from "./client";
import { guardConsolidateResult, guardExtractResult } from "./resultGuards";

const ANY_SCOPE = { source_lang: null, target_lang: null, tones: [] };

describe("guardExtractResult", () => {
  it("keeps well-formed candidates as they are", () => {
    const preference = {
      kind: "preference",
      category: "style",
      rule: "Use polite expressions",
      applies_to: ["translate"],
      scope: { source_lang: null, target_lang: "ja", tones: ["polite"] },
      reason: "asked twice",
    };
    const glossary = {
      kind: "glossary",
      source_term: "API",
      target_term: "",
      do_not_translate: true,
      note: "",
      scope: ANY_SCOPE,
      reason: "",
    };
    const result = guardExtractResult({
      provider_id: "p",
      provider_name: "P",
      model_name: "m",
      reasoning_text: "r",
      candidates: [preference, glossary],
    });
    expect(result).toEqual({
      provider_id: "p",
      provider_name: "P",
      model_name: "m",
      reasoning_text: "r",
      candidates: [preference, glossary],
    });
  });

  it("drops candidates missing their text and fills in what can be derived", () => {
    const result = guardExtractResult({
      candidates: [
        { kind: "preference", rule: "  " },
        { kind: "glossary", source_term: "widget" },
        { kind: "other", rule: "x" },
        null,
        { kind: "preference", rule: "Be brief", category: "nonsense" },
      ],
    });
    expect(result.candidates).toEqual([
      {
        kind: "preference",
        category: "style",
        rule: "Be brief",
        applies_to: ["translate", "qa"],
        scope: ANY_SCOPE,
        reason: "",
      },
    ]);
    expect(result.reasoning_text).toBe("");
  });

  it("returns no candidates for a result that is not an object", () => {
    expect(guardExtractResult(undefined).candidates).toEqual([]);
    expect(guardExtractResult({ candidates: "x" }).candidates).toEqual([]);
  });
});

describe("guardConsolidateResult", () => {
  it("fills in a group's missing targets and scope instead of failing later", () => {
    const result = guardConsolidateResult({
      groups: [{ source_rule_ids: ["a", "b", "a"], merged_rule: "Merged", category: "style" }],
    });
    expect(result.groups).toEqual([
      {
        source_rule_ids: ["a", "b"],
        merged_rule: "Merged",
        category: "style",
        applies_to: ["translate", "qa"],
        scope: ANY_SCOPE,
        reason: "",
      },
    ]);
  });

  it("drops groups without two source rules or a merged rule", () => {
    const result = guardConsolidateResult({
      groups: [
        { source_rule_ids: ["a"], merged_rule: "One" },
        { source_rule_ids: ["a", "b"], merged_rule: "" },
        { source_rule_ids: "a,b", merged_rule: "Text" },
      ],
    });
    expect(result.groups).toEqual([]);
  });
});

describe("api structured streams", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("passes the done event of a consolidation stream through the guard", async () => {
    const encoder = new TextEncoder();
    const done = {
      type: "done",
      result: { groups: [{ source_rule_ids: ["a", "b"], merged_rule: "M" }] },
    };
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(done)}\n\n`));
              controller.close();
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
    ) as typeof fetch;

    const events: ConsolidatePreferencesStreamEvent[] = [];
    await api.streamConsolidatePreferences({ rules: [] }, (event) => events.push(event));

    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event?.type === "done" && event.result.groups[0]?.applies_to).toEqual([
      "translate",
      "qa",
    ]);
  });
});
