import { describe, expect, it } from "vitest";
import {
  buildDirectMarkdown,
  normalizeMarkdownFilename,
  suggestMarkdownFilename,
  unwrapOuterMarkdownFence,
} from "./markdownSave";

const TEST_LABELS = {
  docTitle: "Translation Note",
  translationHeading: "Translation",
  sourceHeading: "Source",
  metaLang: "Language",
  metaTone: "Tone",
  metaModel: "Model",
  metaSavedAt: "Saved",
};

describe("markdownSave", () => {
  it("unwraps an accidental outer markdown code fence while keeping inner blocks intact", () => {
    const wrapped = [
      "```markdown",
      "# Release Summary",
      "",
      "- Fast startup",
      "",
      "```ts",
      "console.log('ok');",
      "```",
      "```",
    ].join("\n");

    expect(unwrapOuterMarkdownFence(wrapped)).toBe(
      ["# Release Summary", "", "- Fast startup", "", "```ts", "console.log('ok');", "```"].join(
        "\n",
      ),
    );
  });

  it("preserves normal Markdown and non-markdown code blocks untouched", () => {
    const normal = "# Heading\n\nBody text.\n\n```python\nprint(1)\n```";
    expect(unwrapOuterMarkdownFence(normal)).toBe(normal);

    const pureCode = "```ts\nconst x = 1;\n```";
    expect(unwrapOuterMarkdownFence(pureCode)).toBe(pureCode);

    const twoMdBlocks = "```md\n# One\n```\n\nText\n\n```md\n# Two\n```";
    expect(unwrapOuterMarkdownFence(twoMdBlocks)).toBe(twoMdBlocks);
  });

  it("builds translation-only, bilingual, and detailed direct Markdown outputs", () => {
    const fixedDate = new Date(2026, 11, 7, 18, 30, 5);

    const only = buildDirectMarkdown({
      variant: "translation",
      translatedText: "こんにちは世界",
      sourceText: "Hello world",
      sourceLangLabel: "English",
      targetLangLabel: "Japanese",
      toneLabel: "Standard",
      modelLabel: "qwen3",
      labels: TEST_LABELS,
      savedAt: fixedDate,
    });
    expect(only).toBe("こんにちは世界\n");

    const bilingual = buildDirectMarkdown({
      variant: "bilingual",
      translatedText: "こんにちは世界",
      sourceText: "Hello world",
      sourceLangLabel: "English",
      targetLangLabel: "Japanese",
      toneLabel: "Standard",
      labels: TEST_LABELS,
      savedAt: fixedDate,
    });
    expect(bilingual).toContain("## Translation\n\nこんにちは世界");
    expect(bilingual).toContain("## Source\n\nHello world");

    const detailed = buildDirectMarkdown({
      variant: "detailed",
      translatedText: "こんにちは世界",
      sourceText: "Hello world",
      sourceLangLabel: "English",
      targetLangLabel: "Japanese",
      toneLabel: "Business",
      modelLabel: "qwen3-32b",
      labels: TEST_LABELS,
      savedAt: fixedDate,
    });
    expect(detailed).toContain("# Translation Note");
    expect(detailed).toContain("- **Language**: English → Japanese");
    expect(detailed).toContain("- **Tone**: Business");
    expect(detailed).toContain("- **Model**: `qwen3-32b`");
    expect(detailed).toContain("- **Saved**: 2026-12-07 18:30");
  });

  it("suggests clean filenames from headings or timestamp fallback and sanitizes user input", () => {
    const fixedDate = new Date(2026, 11, 7, 18, 30, 5);

    expect(
      suggestMarkdownFilename("# **週次レポート**: Q4/計画?\n\n本文", "tsutefumi", fixedDate),
    ).toBe("週次レポート-Q4-計画.md");
    expect(suggestMarkdownFilename("Plain text without heading", "tsutefumi", fixedDate)).toBe(
      "tsutefumi-20261207-183005.md",
    );

    expect(normalizeMarkdownFilename("  my:note/2026  ", "fallback.md")).toBe("mynote2026.md");
    expect(normalizeMarkdownFilename("report.md", "fallback.md")).toBe("report.md");
    expect(normalizeMarkdownFilename("notes.txt", "fallback.md")).toBe("notes.txt");
    expect(normalizeMarkdownFilename("...", "fallback.md")).toBe("fallback.md");
    expect(normalizeMarkdownFilename("CON", "fallback.md")).toBe("fallback.md");
    expect(normalizeMarkdownFilename("nul.md", "fallback.md")).toBe("fallback.md");
  });
});
