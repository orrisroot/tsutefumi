import {
  DEFAULT_BATCH_MAX_CHARS,
  DEFAULT_BATCH_MAX_SEGMENTS,
  groupSegmentsIntoBatches,
} from "./chunking";
import {
  buildTranslatedFilename,
  type DocumentTranslationChunk,
  type ParsedDocument,
} from "./types";

interface PoMsgstrSlot {
  /** Plural index for `msgstr[n]`, or `null` for a singular `msgstr`. */
  pluralIndex: number | null;
  startLine: number;
  endLine: number;
}

interface PoEntry {
  msgidEndLine: number;
  msgid: string;
  msgidPlural: string | null;
  msgidPluralEndLine: number;
  msgstrSlots: PoMsgstrSlot[];
  /** Index into the flat unit list for the msgid translation. */
  msgidUnitIndex: number;
  /** Index into the flat unit list for the msgid_plural translation, if any. */
  pluralUnitIndex: number | null;
}

const MSGID_RE = /^msgid\s+/;
const MSGID_PLURAL_RE = /^msgid_plural\s+/;
const MSGSTR_RE = /^msgstr(?:\[(\d+)\])?\s+/;
const CONTINUATION_RE = /^\s*"/;

/** Decode one PO string literal starting at the opening quote in `line`. */
function decodePoStringLiteral(line: string): string {
  const start = line.indexOf('"');
  if (start === -1) return "";
  let out = "";
  let i = start + 1;
  while (i < line.length) {
    const ch = line[i] ?? "";
    if (ch === '"') break;
    if (ch !== "\\") {
      out += ch;
      i += 1;
      continue;
    }
    const next = line[i + 1] ?? "";
    switch (next) {
      case "n":
        out += "\n";
        i += 2;
        break;
      case "t":
        out += "\t";
        i += 2;
        break;
      case "r":
        out += "\r";
        i += 2;
        break;
      case '"':
        out += '"';
        i += 2;
        break;
      case "\\":
        out += "\\";
        i += 2;
        break;
      case "a":
        out += "\u0007";
        i += 2;
        break;
      case "b":
        out += "\b";
        i += 2;
        break;
      case "f":
        out += "\f";
        i += 2;
        break;
      case "v":
        out += "\v";
        i += 2;
        break;
      case "x": {
        const hex = /^[0-9a-fA-F]{1,2}/.exec(line.slice(i + 2))?.[0] ?? "";
        const code = hex ? Number.parseInt(hex, 16) : Number.NaN;
        out += Number.isFinite(code) ? String.fromCodePoint(code) : "x";
        i += 2 + hex.length;
        break;
      }
      case "u": {
        const hex = line.slice(i + 2, i + 6);
        const code = /^[0-9a-fA-F]{4}$/.test(hex) ? Number.parseInt(hex, 16) : Number.NaN;
        out += Number.isFinite(code) ? String.fromCodePoint(code) : "u";
        i += 2 + (Number.isFinite(code) ? 4 : 0);
        break;
      }
      case "U": {
        const hex = line.slice(i + 2, i + 10);
        const code = /^[0-9a-fA-F]{8}$/.test(hex) ? Number.parseInt(hex, 16) : Number.NaN;
        // Past the last Unicode code point, String.fromCodePoint throws
        const valid = code <= 0x10ffff;
        out += valid ? String.fromCodePoint(code) : "U";
        i += 2 + (valid ? 8 : 0);
        break;
      }
      default: {
        // Octal escapes (\ooo) and any other escaped character
        const octal = /^[0-7]{1,3}/.exec(line.slice(i + 1))?.[0] ?? "";
        if (octal && next >= "0" && next <= "7") {
          out += String.fromCodePoint(Number.parseInt(octal, 8));
          i += 1 + octal.length;
        } else {
          out += next;
          i += 2;
        }
        break;
      }
    }
  }
  return out;
}

/** Parse a (possibly multi-line) PO string value whose directive line is at `directiveLine`. */
function parsePoValue(
  lines: readonly string[],
  directiveLine: number,
): { value: string; endLine: number } {
  let value = decodePoStringLiteral(lines[directiveLine] ?? "");
  let endLine = directiveLine + 1;
  while (endLine < lines.length && CONTINUATION_RE.test(lines[endLine] ?? "")) {
    value += decodePoStringLiteral(lines[endLine] ?? "");
    endLine += 1;
  }
  return { value, endLine };
}

export function encodePoStringLiteral(text: string): string {
  let out = '"';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? "";
    const code = text.charCodeAt(i);
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (code < 0x20 || code === 0x7f) out += `\\u${code.toString(16).padStart(4, "0")}`;
    else out += ch;
  }
  return `${out}"`;
}

/**
 * Parse gettext PO entries. Only `msgid` (and `msgid_plural`) values of
 * non-header, non-obsolete entries are translated; comments, contexts,
 * references, flags, and the header entry are preserved verbatim. See
 * `parsePoDocument` for how plural `msgstr[n]` slots are filled.
 */
export function parsePoEntries(rawText: string): {
  lines: string[];
  entries: PoEntry[];
  totalEntryCount: number;
} {
  const normalized = rawText
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const entries: PoEntry[] = [];
  let totalEntryCount = 0;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!MSGID_RE.test(line)) {
      i += 1;
      continue;
    }

    const msgidParsed = parsePoValue(lines, i);
    let cursor = msgidParsed.endLine;

    let msgidPlural: string | null = null;
    let msgidPluralEndLine = msgidParsed.endLine;
    if (cursor < lines.length && MSGID_PLURAL_RE.test(lines[cursor] ?? "")) {
      const pluralParsed = parsePoValue(lines, cursor);
      msgidPlural = pluralParsed.value;
      msgidPluralEndLine = pluralParsed.endLine;
      cursor = pluralParsed.endLine;
    }

    const msgstrSlots: PoMsgstrSlot[] = [];
    while (cursor < lines.length) {
      const slotLine = lines[cursor] ?? "";
      const slotMatch = MSGSTR_RE.exec(slotLine);
      if (!slotMatch) break;
      const parsed = parsePoValue(lines, cursor);
      msgstrSlots.push({
        pluralIndex: slotMatch[1] !== undefined ? Number.parseInt(slotMatch[1], 10) : null,
        startLine: cursor,
        endLine: parsed.endLine,
      });
      cursor = parsed.endLine;
    }

    totalEntryCount += 1;

    // The header entry (empty msgid) carries metadata, not text to translate
    if (msgidParsed.value.trim()) {
      const entry: PoEntry = {
        msgidEndLine: msgidParsed.endLine,
        msgid: msgidParsed.value,
        msgidPlural,
        msgidPluralEndLine,
        msgstrSlots,
        // Assigned in the second pass below together with pluralUnitIndex.
        msgidUnitIndex: -1,
        pluralUnitIndex: null,
      };
      entries.push(entry);
    }

    i = cursor > i ? cursor : i + 1;
  }

  // Assign flat unit indexes: msgid always, msgid_plural only when non-empty
  let unitIndex = 0;
  for (const entry of entries) {
    entry.msgidUnitIndex = unitIndex;
    unitIndex += 1;
    if (entry.msgidPlural?.trim()) {
      entry.pluralUnitIndex = unitIndex;
      unitIndex += 1;
    }
  }

  return { lines, entries, totalEntryCount };
}

export function parsePoDocument(
  rawText: string,
  filename: string,
  fileSizeBytes: number,
  options?: { maxBatchChars?: number; maxBatchSegments?: number },
): ParsedDocument {
  const { lines, entries, totalEntryCount } = parsePoEntries(rawText);
  if (entries.length === 0) {
    throw new Error("No translatable entries were found in this PO file.");
  }

  const texts: string[] = [];
  for (const entry of entries) {
    texts.push(entry.msgid);
    if (entry.pluralUnitIndex !== null && entry.msgidPlural !== null) {
      texts.push(entry.msgidPlural);
    }
  }

  const batches = groupSegmentsIntoBatches(
    texts,
    options?.maxBatchChars ?? DEFAULT_BATCH_MAX_CHARS,
    options?.maxBatchSegments ?? DEFAULT_BATCH_MAX_SEGMENTS,
  );
  const chunks: DocumentTranslationChunk[] = batches.map((segments) => ({
    kind: "batch",
    segments,
  }));

  const sourceChars = texts.reduce((sum, text) => sum + text.length, 0);

  return {
    format: "po",
    filename,
    fileSizeBytes,
    sourcePreview: texts.join("\n\n"),
    previewIsMarkdown: false,
    stats: {
      sourceChars,
      unitCount: texts.length,
      chunkCount: chunks.length,
      preservedBlocks: Math.max(0, totalEntryCount - entries.length),
    },
    chunks,
    async rebuild(translatedChunks, targetLang) {
      const flatTranslated: string[] = [];
      for (const item of translatedChunks) {
        if (Array.isArray(item)) {
          flatTranslated.push(...item);
        } else if (typeof item === "string") {
          flatTranslated.push(item);
        }
      }

      interface LineEdit {
        startLine: number;
        endLine: number;
        newLines: string[];
      }
      const edits: LineEdit[] = [];

      for (const entry of entries) {
        const msgidTranslated = flatTranslated[entry.msgidUnitIndex] ?? entry.msgid;
        const pluralTranslated =
          (entry.pluralUnitIndex !== null ? flatTranslated[entry.pluralUnitIndex] : undefined) ??
          msgidTranslated;

        if (entry.msgstrSlots.length === 0) {
          // Incomplete entry without a msgstr: insert one after the msgid(s)
          const insertAt =
            entry.msgidPlural !== null ? entry.msgidPluralEndLine : entry.msgidEndLine;
          if (entry.msgidPlural !== null) {
            edits.push({
              startLine: insertAt,
              endLine: insertAt,
              newLines: [
                `msgstr[0] ${encodePoStringLiteral(msgidTranslated)}`,
                `msgstr[1] ${encodePoStringLiteral(pluralTranslated)}`,
              ],
            });
          } else {
            edits.push({
              startLine: insertAt,
              endLine: insertAt,
              newLines: [`msgstr ${encodePoStringLiteral(msgidTranslated)}`],
            });
          }
          continue;
        }

        for (const slot of entry.msgstrSlots) {
          const translated =
            slot.pluralIndex === null || slot.pluralIndex === 0
              ? msgidTranslated
              : pluralTranslated;
          const directive = slot.pluralIndex === null ? "msgstr" : `msgstr[${slot.pluralIndex}]`;
          edits.push({
            startLine: slot.startLine,
            endLine: slot.endLine,
            newLines: [`${directive} ${encodePoStringLiteral(translated)}`],
          });
        }
      }

      edits.sort((a, b) => b.startLine - a.startLine);
      const outLines = [...lines];
      for (const edit of edits) {
        outLines.splice(edit.startLine, edit.endLine - edit.startLine, ...edit.newLines);
      }
      const output = outLines.join("\n");

      return {
        filename: buildTranslatedFilename(filename, targetLang, ".po"),
        mimeType: "text/x-gettext-translation;charset=utf-8",
        outputExtension: ".po",
        data: output,
        previewText: flatTranslated.join("\n\n"),
        previewIsMarkdown: false,
        translatedChars: output.length,
      };
    },
  };
}
