import { describe, expect, it } from "vitest";
import { ThinkTagStreamParser } from "../services/thinkTagParser.ts";

describe("ThinkTagStreamParser", () => {
  it("splits standard think tags across chunk boundaries", () => {
    const parser = new ThinkTagStreamParser();
    const chunks = [
      "<th",
      "ink>",
      "Let me think ",
      "about nuance.",
      "</thi",
      "nk>\n\n",
      "Hello, world!",
    ];

    const reasoning: string[] = [];
    const content: string[] = [];

    for (const chunk of chunks) {
      for (const evt of parser.feed(chunk)) {
        if (evt.kind === "reasoning") reasoning.push(evt.text);
        else if (evt.kind === "content") content.push(evt.text);
      }
    }
    for (const evt of parser.flush()) {
      if (evt.kind === "reasoning") reasoning.push(evt.text);
      else if (evt.kind === "content") content.push(evt.text);
    }

    expect(reasoning.join("")).toBe("Let me think about nuance.");
    expect(content.join("")).toBe("Hello, world!");
  });

  it("handles prefilled think without opening tag", () => {
    const parser = new ThinkTagStreamParser();
    const chunks = [
      "Step 1: analyze tone.\n",
      "Step 2: choose polite phrasing.</th",
      "ink>\nThank you very much.",
    ];

    const reasoning: string[] = [];
    const content: string[] = [];

    for (const chunk of chunks) {
      for (const evt of parser.feed(chunk)) {
        if (evt.kind === "promote_to_reasoning") {
          reasoning.push(...content);
          content.length = 0;
          if (evt.text) reasoning.push(evt.text);
        } else if (evt.kind === "reasoning") {
          reasoning.push(evt.text);
        } else if (evt.kind === "content") {
          content.push(evt.text);
        }
      }
    }
    for (const evt of parser.flush()) {
      if (evt.kind === "content") content.push(evt.text);
    }

    expect(reasoning.join("")).toBe("Step 1: analyze tone.\nStep 2: choose polite phrasing.");
    expect(content.join("")).toBe("Thank you very much.");
  });

  it("handles case-insensitive thought tag", () => {
    const parser = new ThinkTagStreamParser();
    const events = [
      ...parser.feed("<THOUGHT>internal reasoning</THOUGHT>\nFinal output"),
      ...parser.flush(),
    ];

    const reasoning = events
      .filter((e) => e.kind === "reasoning")
      .map((e) => e.text)
      .join("");
    const content = events
      .filter((e) => e.kind === "content")
      .map((e) => e.text)
      .join("");

    expect(reasoning).toBe("internal reasoning");
    expect(content).toBe("Final output");
  });

  it("does not discard emitted content on duplicate closing tags after a think block", () => {
    const parser = new ThinkTagStreamParser();
    const events = [
      ...parser.feed("<think>Initial thought</think>\nFinal answer.</think>"),
      ...parser.flush(),
    ];

    expect(events.some((e) => e.kind === "promote_to_reasoning")).toBe(false);
    const reasoning = events
      .filter((e) => e.kind === "reasoning")
      .map((e) => e.text)
      .join("");
    const content = events
      .filter((e) => e.kind === "content")
      .map((e) => e.text)
      .join("");

    expect(reasoning).toBe("Initial thought");
    expect(content).toBe("Final answer.");
  });

  it("does not discard content on stray closing tags when external reasoning is already present", () => {
    const parser = new ThinkTagStreamParser();
    parser.markExternalReasoning();
    const events = [...parser.feed("Detailed explanation.</think>"), ...parser.flush()];

    expect(events.some((e) => e.kind === "promote_to_reasoning")).toBe(false);
    const content = events
      .filter((e) => e.kind === "content")
      .map((e) => e.text)
      .join("");

    expect(content).toBe("Detailed explanation.");
  });

  it("preserves UTF-16 alignment with U+0130 and handles many repeated think blocks cleanly", () => {
    const parser = new ThinkTagStreamParser();
    const turkishEvents = [
      ...parser.feed("İstanbul <THINK>düşünce</THINK>\nMerhaba"),
      ...parser.flush(),
    ];
    expect(
      turkishEvents
        .filter((e) => e.kind === "reasoning")
        .map((e) => e.text)
        .join(""),
    ).toBe("düşünce");
    expect(
      turkishEvents
        .filter((e) => e.kind === "content")
        .map((e) => e.text)
        .join(""),
    ).toBe("İstanbul \nMerhaba");

    const repeatedParser = new ThinkTagStreamParser();
    const manyBlocks = `${"<think>r</think>c".repeat(2000)}`;
    const repeatedEvents = [...repeatedParser.feed(manyBlocks), ...repeatedParser.flush()];
    const reasoningLen = repeatedEvents
      .filter((e) => e.kind === "reasoning")
      .reduce((sum, e) => sum + e.text.length, 0);
    const contentLen = repeatedEvents
      .filter((e) => e.kind === "content")
      .reduce((sum, e) => sum + e.text.length, 0);
    expect(reasoningLen).toBe(2000);
    expect(contentLen).toBe(2000);
  });
});
