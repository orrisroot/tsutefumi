/**
 * RFC 4180 CSV / TSV import and export helpers for Custom Glossaries.
 * Uses linear-time parsing (no regex backtracking) and formula-injection-safe export.
 */

import {
  MAX_GLOSSARY_NOTE_CHARS,
  MAX_GLOSSARY_TERM_CHARS,
  MAX_PERSONALIZATION_IMPORT_RAW_ITEMS,
  VALID_TARGET_LANGS,
} from "../../shared/constants.ts";
import { sanitizeSingleLineText } from "../../shared/personalization.ts";
import type { CreateGlossaryEntryInput } from "../storage/personalizationStore";
import type { GlossaryEntryRecord } from "../types";
import { escapeCsvCell, removeCsvFormulaGuard } from "./historyExport";

export interface ParseGlossaryCsvDefaults {
  profileId?: string;
  sourceLang?: string | null;
  targetLang?: string | null;
}

export interface ParseGlossaryCsvResult {
  entries: CreateGlossaryEntryInput[];
  /** Rows not imported, including those counted in `invalidLanguage`. */
  skipped: number;
  /** Rows skipped because a language cell held an unsupported code. */
  invalidLanguage: number;
}

type ColumnKey =
  | "source_term"
  | "target_term"
  | "do_not_translate"
  | "case_sensitive"
  | "note"
  | "source_lang"
  | "target_lang";

const HEADER_ALIASES: Record<string, ColumnKey> = {
  source_term: "source_term",
  source: "source_term",
  term: "source_term",
  from: "source_term",
  original: "source_term",
  原文: "source_term",
  原文語: "source_term",
  用語: "source_term",

  target_term: "target_term",
  target: "target_term",
  translation: "target_term",
  to: "target_term",
  訳語: "target_term",
  訳文: "target_term",

  do_not_translate: "do_not_translate",
  dnt: "do_not_translate",
  untranslatable: "do_not_translate",
  翻訳禁止: "do_not_translate",
  そのまま: "do_not_translate",

  case_sensitive: "case_sensitive",
  case: "case_sensitive",
  大文字小文字: "case_sensitive",
  大文字小文字を区別: "case_sensitive",

  note: "note",
  notes: "note",
  comment: "note",
  context: "note",
  description: "note",
  メモ: "note",
  備考: "note",

  source_lang: "source_lang",
  src_lang: "source_lang",
  原文言語: "source_lang",

  target_lang: "target_lang",
  tgt_lang: "target_lang",
  訳文言語: "target_lang",
};

function detectDelimiter(text: string): "," | "\t" {
  // Inspect the first non-empty line outside quotes to choose TSV vs CSV.
  let inQuotes = false;
  let commas = 0;
  let tabs = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && (ch === "\n" || ch === "\r")) {
      if (commas > 0 || tabs > 0) break;
      continue;
    }
    if (!inQuotes) {
      if (ch === "\t") tabs += 1;
      else if (ch === ",") commas += 1;
    }
  }
  return tabs > commas ? "\t" : ",";
}

/**
 * Linear-time RFC 4180 delimited table parser capped to maxRows.
 */
function parseDelimitedRows(text: string, delimiter: "," | "\t", maxRows: number): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  const pushRow = () => {
    row.push(cell);
    cell = "";
    if (row.some((col) => col.trim().length > 0)) {
      rows.push(row);
    }
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
      continue;
    }
    if (ch === delimiter) {
      row.push(cell);
      cell = "";
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") {
        i += 1;
      }
      pushRow();
      if (rows.length >= maxRows) {
        return rows;
      }
      continue;
    }
    cell += ch;
  }

  if (cell.length > 0 || row.length > 0) {
    pushRow();
  }

  return rows;
}

function parseBoolCell(raw: string | undefined): boolean {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return (
    normalized === "true" ||
    normalized === "1" ||
    normalized === "yes" ||
    normalized === "y" ||
    normalized === "on" ||
    normalized === "はい" ||
    normalized === "○"
  );
}

const CANONICAL_LANG_BY_LOWER: ReadonlyMap<string, string> = new Map(
  Array.from(VALID_TARGET_LANGS, (code) => [code.toLowerCase(), code]),
);
const ANY_LANG_TOKENS: ReadonlySet<string> = new Set(["", "any", "auto", "*"]);

type LangCell = { kind: "absent" } | { kind: "value"; lang: string | null } | { kind: "invalid" };

/**
 * Resolve an optional language cell case-insensitively to a canonical code, or to null
 * for "any language". Unsupported codes are reported as invalid so the row is skipped
 * and counted, instead of silently falling back to a different (often wider) scope.
 */
function resolveLangCell(raw: string | undefined): LangCell {
  if (raw === undefined) return { kind: "absent" };
  const token = raw.trim().toLowerCase();
  if (ANY_LANG_TOKENS.has(token)) return { kind: "value", lang: null };
  const canonical = CANONICAL_LANG_BY_LOWER.get(token);
  return canonical ? { kind: "value", lang: canonical } : { kind: "invalid" };
}

/**
 * Parse a CSV or TSV string into glossary entry inputs.
 * Supports named headers (English/Japanese) as well as headerless 2-to-5-column tables:
 * `[source_term, target_term, note?, do_not_translate?, case_sensitive?]`.
 */
export function parseGlossaryCsv(
  rawText: string,
  defaults?: ParseGlossaryCsvDefaults,
): ParseGlossaryCsvResult {
  const cleaned = rawText.startsWith("\uFEFF") ? rawText.slice(1) : rawText;
  if (!cleaned.trim()) {
    return { entries: [], skipped: 0, invalidLanguage: 0 };
  }

  const delimiter = detectDelimiter(cleaned);
  // Allow +1 row for an optional header row.
  const rows = parseDelimitedRows(cleaned, delimiter, MAX_PERSONALIZATION_IMPORT_RAW_ITEMS + 1);
  if (rows.length === 0) {
    return { entries: [], skipped: 0, invalidLanguage: 0 };
  }

  const firstRow = rows[0] ?? [];
  const headerMap = new Map<ColumnKey, number>();
  for (let i = 0; i < firstRow.length; i++) {
    const token = (firstRow[i] ?? "").trim().toLowerCase().replace(/\s+/g, "_");
    const mapped = Object.hasOwn(HEADER_ALIASES, token) ? HEADER_ALIASES[token] : undefined;
    if (mapped && !headerMap.has(mapped)) {
      headerMap.set(mapped, i);
    }
  }

  const hasHeader = headerMap.has("source_term");
  const dataRows = hasHeader ? rows.slice(1) : rows;

  const entries: CreateGlossaryEntryInput[] = [];
  let skipped = 0;
  let invalidLanguage = 0;

  for (const cols of dataRows) {
    const getCol = (key: ColumnKey, positionalIndex: number): string => {
      const idx = hasHeader ? headerMap.get(key) : positionalIndex;
      const cell = idx !== undefined && idx >= 0 && idx < cols.length ? (cols[idx] ?? "") : "";
      // Our own export puts "'" before cells such as "-v" or "@user": read them back unchanged
      return removeCsvFormulaGuard(cell);
    };

    const sourceTerm = sanitizeSingleLineText(getCol("source_term", 0), MAX_GLOSSARY_TERM_CHARS);
    if (!sourceTerm) {
      skipped += 1;
      continue;
    }

    const doNotTranslate = parseBoolCell(getCol("do_not_translate", 3));
    const targetTerm = doNotTranslate
      ? ""
      : sanitizeSingleLineText(getCol("target_term", 1), MAX_GLOSSARY_TERM_CHARS);
    if (!doNotTranslate && !targetTerm) {
      skipped += 1;
      continue;
    }

    const caseSensitive = parseBoolCell(getCol("case_sensitive", 4));
    const note = sanitizeSingleLineText(getCol("note", 2), MAX_GLOSSARY_NOTE_CHARS);

    const sourceLangCell = resolveLangCell(
      hasHeader && headerMap.has("source_lang") ? getCol("source_lang", -1) : undefined,
    );
    const targetLangCell = resolveLangCell(
      hasHeader && headerMap.has("target_lang") ? getCol("target_lang", -1) : undefined,
    );
    if (sourceLangCell.kind === "invalid" || targetLangCell.kind === "invalid") {
      skipped += 1;
      invalidLanguage += 1;
      continue;
    }

    entries.push({
      ...(defaults?.profileId ? { profile_id: defaults.profileId } : {}),
      source_term: sourceTerm,
      target_term: targetTerm,
      do_not_translate: doNotTranslate,
      case_sensitive: caseSensitive,
      note,
      scope: {
        source_lang:
          sourceLangCell.kind === "value" ? sourceLangCell.lang : (defaults?.sourceLang ?? null),
        target_lang:
          targetLangCell.kind === "value" ? targetLangCell.lang : (defaults?.targetLang ?? null),
        tones: [],
      },
      enabled: true,
      origin: "import",
    });
  }

  return { entries, skipped, invalidLanguage };
}

/**
 * Serialize glossary entries to a formula-injection-safe UTF-8 CSV (with BOM for Excel).
 */
export function formatGlossaryAsCsv(entries: readonly GlossaryEntryRecord[]): string {
  const headers = [
    "source_term",
    "target_term",
    "do_not_translate",
    "case_sensitive",
    "note",
    "source_lang",
    "target_lang",
  ];

  const rows = entries.map((entry) =>
    [
      entry.source_term,
      entry.do_not_translate ? "" : entry.target_term,
      entry.do_not_translate ? "true" : "false",
      entry.case_sensitive ? "true" : "false",
      entry.note,
      entry.scope.source_lang ?? "",
      entry.scope.target_lang ?? "",
    ]
      .map(escapeCsvCell)
      .join(","),
  );

  return `\uFEFF${[headers.join(","), ...rows].join("\r\n")}\r\n`;
}
