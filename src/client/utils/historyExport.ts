import type { TranslationHistoryRecord } from "../types";
import { triggerBlobDownload } from "./download";

export type HistoryExportFormat = "json" | "csv" | "markdown";

export interface HistoryExportPayload {
  filename: string;
  mimeType: string;
  content: string;
}

// Neutralize leading control chars and whitespace-prefixed spreadsheet formulas.
const FORMULA_PREFIX_RE = /^[\t\r\n]|^\s*[=+\-@]/;
const LEADING_QUOTES_RE = /^'*/;

/**
 * Whether a cell gets a `'` in front on export. Values that already start with quotes before a
 * formula character get one more, so that {@link removeCsvFormulaGuard} can undo it exactly.
 */
function needsFormulaGuard(value: string): boolean {
  return FORMULA_PREFIX_RE.test(value.replace(LEADING_QUOTES_RE, ""));
}

/**
 * Escape a CSV field per RFC 4180 and neutralize spreadsheet formula injection
 * when cells start with =, +, -, @, tab, or CR.
 */
export function escapeCsvCell(value: string): string {
  const safe = needsFormulaGuard(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/** Removes the `'` that {@link escapeCsvCell} put in front of a formula-like cell. */
export function removeCsvFormulaGuard(cell: string): string {
  return cell.startsWith("'") && needsFormulaGuard(cell.slice(1)) ? cell.slice(1) : cell;
}

function formatQaTranscript(record: TranslationHistoryRecord): string {
  if (record.qa_messages.length === 0) return "";
  return record.qa_messages
    .map((msg) => `${msg.role === "user" ? "Q" : "A"}: ${msg.content}`)
    .join("\n\n");
}

function buildExportTimestampSlug(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    "-",
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join("");
}

function makeCodeFence(text: string): string {
  const matches = text.match(/`+/g);
  const longest = matches ? Math.max(...matches.map((m) => m.length)) : 0;
  return "`".repeat(Math.max(3, longest + 1));
}

export function formatHistoriesAsJson(
  records: readonly TranslationHistoryRecord[],
  exportedAt = new Date().toISOString(),
): string {
  return JSON.stringify(
    {
      format: "tsutefumi-history",
      version: 1,
      exported_at: exportedAt,
      count: records.length,
      records,
    },
    null,
    2,
  );
}

export function formatHistoriesAsCsv(records: readonly TranslationHistoryRecord[]): string {
  const headers = [
    "id",
    "created_at",
    "updated_at",
    "is_favorite",
    "source_lang",
    "target_lang",
    "tone",
    "custom_instruction",
    "provider_name",
    "model_name",
    "source_text",
    "translated_text",
    "qa_count",
    "qa_transcript",
  ];

  const rows = records.map((record) =>
    [
      record.id,
      record.created_at,
      record.updated_at,
      record.is_favorite ? "true" : "false",
      record.source_lang,
      record.target_lang,
      record.tone,
      record.custom_instruction,
      record.provider_name,
      record.model_name,
      record.source_text,
      record.translated_text,
      String(record.qa_messages.length),
      formatQaTranscript(record),
    ]
      .map(escapeCsvCell)
      .join(","),
  );

  // Prefix with UTF-8 BOM for clean Excel compatibility with non-ASCII text
  return `\uFEFF${[headers.join(","), ...rows].join("\r\n")}\r\n`;
}

/**
 * Rewrites model-written Markdown before export, given the text the user wrote themselves
 * (`neutralizeRemoteImages` from markdownImages.ts, passed in so this module stays light).
 */
export type MarkdownExportFilter = (markdown: string, userText: string) => string;

export function formatHistoriesAsMarkdown(
  records: readonly TranslationHistoryRecord[],
  exportedAt = new Date().toISOString(),
  filterAnswer?: MarkdownExportFilter,
): string {
  const lines: string[] = [
    "# TsuteFumi Translation History",
    "",
    `- Exported at: ${exportedAt}`,
    `- Records: ${records.length}`,
    "",
  ];

  records.forEach((record, index) => {
    const star = record.is_favorite ? " ★" : "";
    const model = [record.provider_name, record.model_name].filter(Boolean).join(" / ");
    lines.push(
      `## ${index + 1}. ${record.source_lang} → ${record.target_lang} (${record.tone})${star}`,
    );
    lines.push("");
    lines.push(`- Updated: ${record.updated_at || record.created_at}`);
    if (model) {
      lines.push(`- Model: ${model}`);
    }
    if (record.custom_instruction.trim()) {
      const singleLineInstruction = record.custom_instruction.trim().replace(/[\r\n]+/g, " ");
      lines.push(`- Custom instruction: ${singleLineInstruction}`);
    }
    lines.push("");

    const srcFence = makeCodeFence(record.source_text);
    lines.push("### Source");
    lines.push("");
    lines.push(`${srcFence}text`);
    lines.push(record.source_text);
    lines.push(srcFence);
    lines.push("");

    const dstFence = makeCodeFence(record.translated_text);
    lines.push("### Translation");
    lines.push("");
    lines.push(`${dstFence}text`);
    lines.push(record.translated_text);
    lines.push(dstFence);
    lines.push("");

    if (record.qa_messages.length > 0) {
      lines.push("### Follow-up Q&A");
      lines.push("");
      // Answers are the only Markdown here that is not inside a code fence
      const userText = [
        record.source_text,
        record.custom_instruction,
        ...record.qa_messages.filter((msg) => msg.role === "user").map((msg) => msg.content),
      ].join("\n");
      for (const msg of record.qa_messages) {
        const speaker = msg.role === "user" ? "**User**" : "**Assistant**";
        lines.push(`${speaker}:`);
        lines.push("");
        lines.push(
          msg.role === "assistant" && filterAnswer
            ? filterAnswer(msg.content, userText)
            : msg.content,
        );
        lines.push("");
      }
    }

    if (index < records.length - 1) {
      lines.push("---");
      lines.push("");
    }
  });

  return `${lines.join("\n").trimEnd()}\n`;
}

export function buildHistoryExport(
  records: readonly TranslationHistoryRecord[],
  format: HistoryExportFormat,
  options?: { now?: Date; favoritesOnly?: boolean; filterMarkdownAnswer?: MarkdownExportFilter },
): HistoryExportPayload {
  const now = options?.now ?? new Date();
  const iso = now.toISOString();
  const slug = buildExportTimestampSlug(now);
  const scope = options?.favoritesOnly ? "-favorites" : "";

  switch (format) {
    case "json":
      return {
        filename: `tsutefumi-history${scope}-${slug}.json`,
        mimeType: "application/json;charset=utf-8",
        content: formatHistoriesAsJson(records, iso),
      };
    case "csv":
      return {
        filename: `tsutefumi-history${scope}-${slug}.csv`,
        mimeType: "text/csv;charset=utf-8",
        content: formatHistoriesAsCsv(records),
      };
    case "markdown":
      return {
        filename: `tsutefumi-history${scope}-${slug}.md`,
        mimeType: "text/markdown;charset=utf-8",
        content: formatHistoriesAsMarkdown(records, iso, options?.filterMarkdownAnswer),
      };
  }
}

export function triggerFileDownload(payload: HistoryExportPayload): void {
  triggerBlobDownload({
    data: payload.content,
    mimeType: payload.mimeType,
    filename: payload.filename,
    revokeDelayMs: 1000,
  });
}
