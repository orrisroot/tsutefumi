import { describe, expect, it } from "vitest";
import type { TranslationHistoryRecord } from "../types";
import {
  buildHistoryExport,
  escapeCsvCell,
  formatHistoriesAsCsv,
  formatHistoriesAsJson,
  formatHistoriesAsMarkdown,
} from "./historyExport";

const SAMPLE_RECORDS: TranslationHistoryRecord[] = [
  {
    id: "rec-1",
    provider_id: "local",
    provider_name: "Local LLM",
    model_name: "qwen3-32b",
    source_lang: "ja",
    target_lang: "en",
    source_text: "お世話になっております。\n明日の会議について確認です。",
    translated_text: 'Thank you for your continued support.\nChecking in on tomorrow\'s "meeting".',
    reasoning_text: "",
    tone: "business",
    custom_instruction: "Polite client email",
    is_favorite: true,
    qa_messages: [
      {
        id: "qa-1",
        role: "user",
        content: "Is this polite enough?",
        reasoning_text: "",
        model_name: "qwen3-32b",
        created_at: "2026-12-07T06:00:00.000Z",
      },
      {
        id: "qa-2",
        role: "assistant",
        content: "Yes, it strikes a warm and professional tone.",
        reasoning_text: "",
        model_name: "qwen3-32b",
        created_at: "2026-12-07T06:00:05.000Z",
      },
    ],
    created_at: "2026-12-07T05:55:00.000Z",
    updated_at: "2026-12-07T06:00:05.000Z",
  },
];

describe("historyExport", () => {
  it("escapes CSV quotes, newlines, and neutralizes spreadsheet formula prefixes", () => {
    expect(escapeCsvCell("plain text")).toBe("plain text");
    expect(escapeCsvCell('say "hi", now')).toBe('"say ""hi"", now"');
    expect(escapeCsvCell("line1\nline2")).toBe('"line1\nline2"');
    expect(escapeCsvCell("=CMD()")).toBe("'=CMD()");
    expect(escapeCsvCell("+1+2")).toBe("'+1+2");
    expect(escapeCsvCell("-10")).toBe("'-10");
    expect(escapeCsvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(escapeCsvCell("  =HYPERLINK()")).toBe("'  =HYPERLINK()");
    expect(escapeCsvCell("\n=1+1")).toBe(`"'\n=1+1"`);
  });

  it("formats structured JSON with metadata and records", () => {
    const raw = formatHistoriesAsJson(SAMPLE_RECORDS, "2026-12-07T07:00:00.000Z");
    const parsed = JSON.parse(raw) as {
      format: string;
      version: number;
      exported_at: string;
      count: number;
      records: TranslationHistoryRecord[];
    };

    expect(parsed.format).toBe("tsutefumi-history");
    expect(parsed.version).toBe(1);
    expect(parsed.exported_at).toBe("2026-12-07T07:00:00.000Z");
    expect(parsed.count).toBe(1);
    expect(parsed.records).toHaveLength(1);
    expect(parsed.records[0]?.qa_messages).toHaveLength(2);
  });

  it("formats UTF-8 BOM CSV containing translations and Q&A transcripts", () => {
    const csv = formatHistoriesAsCsv(SAMPLE_RECORDS);
    expect(csv.startsWith("\uFEFFid,created_at,updated_at,")).toBe(true);
    expect(csv).toContain(
      '"Thank you for your continued support.\nChecking in on tomorrow\'s ""meeting""."',
    );
    expect(csv).toContain("Q: Is this polite enough?");
    expect(csv).toContain("A: Yes, it strikes a warm and professional tone.");
  });

  it("formats Markdown safely even when text contains backtick code fences", () => {
    const baseRecord = SAMPLE_RECORDS[0];
    expect(baseRecord).toBeDefined();
    if (!baseRecord) return;
    const withFence: TranslationHistoryRecord = {
      ...baseRecord,
      custom_instruction: "Line 1\nLine 2",
      source_text: "Code block:\n```ts\nconst x = 1;\n```",
    };
    const md = formatHistoriesAsMarkdown([withFence], "2026-12-07T07:00:00.000Z");

    expect(md).toContain("# TsuteFumi Translation History");
    expect(md).toContain("- Custom instruction: Line 1 Line 2");
    expect(md).toContain("## 1. ja → en (business) ★");
    expect(md).toContain("````text");
    expect(md).toContain("### Follow-up Q&A");
    expect(md).toContain("**User**:");
    expect(md).toContain("**Assistant**:");
  });

  it("builds filenames with format extension and optional favorites suffix", () => {
    const fixedDate = new Date(2026, 11, 7, 15, 30, 45);
    const jsonPayload = buildHistoryExport(SAMPLE_RECORDS, "json", { now: fixedDate });
    const csvPayload = buildHistoryExport(SAMPLE_RECORDS, "csv", {
      now: fixedDate,
      favoritesOnly: true,
    });
    const mdPayload = buildHistoryExport(SAMPLE_RECORDS, "markdown", { now: fixedDate });

    expect(jsonPayload.filename).toBe("tsutefumi-history-20261207-153045.json");
    expect(csvPayload.filename).toBe("tsutefumi-history-favorites-20261207-153045.csv");
    expect(mdPayload.filename).toBe("tsutefumi-history-20261207-153045.md");
  });

  it("passes only Q&A answers through the Markdown filter, with the user's own text", () => {
    const seen: Array<{ markdown: string; userText: string }> = [];
    const md = formatHistoriesAsMarkdown(
      SAMPLE_RECORDS.slice(0, 1),
      "2026-12-07T07:00:00.000Z",
      (markdown, userText) => {
        seen.push({ markdown, userText });
        return "[filtered answer]";
      },
    );
    const record = SAMPLE_RECORDS[0];
    const answers = record?.qa_messages.filter((msg) => msg.role === "assistant") ?? [];
    expect(seen.map((call) => call.markdown)).toEqual(answers.map((msg) => msg.content));
    expect(seen[0]?.userText).toContain(record?.source_text);
    expect(seen[0]?.userText).toContain("Is this polite enough?");
    expect(md).toContain("[filtered answer]");
    expect(md).toContain("Is this polite enough?");
  });
});
