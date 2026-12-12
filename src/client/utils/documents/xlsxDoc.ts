import {
  DEFAULT_BATCH_MAX_CHARS,
  DEFAULT_BATCH_MAX_SEGMENTS,
  groupSegmentsIntoBatches,
} from "./chunking";
import { decodeXmlEntities, escapeXmlText } from "./docxDoc";
import {
  buildTranslatedFilename,
  type DocumentTranslationChunk,
  type ParsedDocument,
} from "./types";
import { readZipEntries, writeZipEntries, type ZipEntry } from "./zip";

export interface XlsxTextRunSpan {
  start: number;
  end: number;
  openTag: string;
  text: string;
}

export interface XlsxTextUnit {
  xmlPartName: string;
  runs: XlsxTextRunSpan[];
  text: string;
}

const WHITESPACE_CHAR_RE = /\s/;

/** Whether `xml` has `name` at `at`, followed by `>` or whitespace. */
function startsElement(xml: string, at: number, name: string): boolean {
  if (!xml.startsWith(name, at)) return false;
  const next = xml.charAt(at + name.length);
  return next === ">" || (next !== "" && WHITESPACE_CHAR_RE.test(next));
}

/**
 * Extract the `<t>` runs inside one `<si>` (shared string) or `<is>` (inline
 * string) container spanning `xml[innerStart..innerEnd]`. Phonetic runs
 * (`<rPh>`) are skipped so their guide text is never translated or cleared.
 */
function extractContainerRuns(
  xml: string,
  innerStart: number,
  innerEnd: number,
): XlsxTextRunSpan[] {
  const runs: XlsxTextRunSpan[] = [];
  let pos = innerStart;
  while (pos < innerEnd) {
    const lt = xml.indexOf("<", pos);
    if (lt === -1 || lt >= innerEnd) break;

    if (startsElement(xml, lt, "<rPh")) {
      const close = xml.indexOf("</rPh>", lt);
      pos = close === -1 || close > innerEnd ? innerEnd : close + "</rPh>".length;
      continue;
    }

    if (!startsElement(xml, lt, "<t")) {
      pos = lt + 1;
      continue;
    }

    const openEnd = xml.indexOf(">", lt);
    if (openEnd === -1 || openEnd >= innerEnd) break;
    const closeStart = xml.indexOf("</t>", openEnd + 1);
    if (closeStart === -1 || closeStart >= innerEnd) break;

    runs.push({
      start: lt,
      end: closeStart + "</t>".length,
      openTag: xml.slice(lt, openEnd + 1),
      text: decodeXmlEntities(xml.slice(openEnd + 1, closeStart)),
    });
    pos = closeStart + "</t>".length;
  }
  return runs;
}

/**
 * Extract translatable text units from an XML part. With container `"si"` this
 * reads shared strings (`xl/sharedStrings.xml`); with `"is"` it reads inline
 * strings from a worksheet part. Each unit's text is the concatenation of its
 * `<t>` runs; numeric and formula (`<f>`/`<v>`) cells are never touched.
 */
export function extractXlsxTextUnits(
  xml: string,
  xmlPartName: string,
  container: "si" | "is",
): XlsxTextUnit[] {
  const openName = `<${container}`;
  const closeTag = `</${container}>`;
  const units: XlsxTextUnit[] = [];

  let pos = 0;
  let nextGt = -2;
  while (pos < xml.length) {
    const lt = xml.indexOf("<", pos);
    if (lt === -1) break;
    pos = lt + 1;
    if (!startsElement(xml, lt, openName)) continue;

    if (nextGt !== -1 && nextGt <= lt) nextGt = xml.indexOf(">", lt + 1);
    if (nextGt === -1) break;
    const gt = nextGt;
    if (xml.slice(lt, gt + 1).endsWith("/>")) {
      pos = gt + 1;
      continue;
    }

    const closeStart = xml.indexOf(closeTag, gt + 1);
    if (closeStart === -1) break;

    const runs = extractContainerRuns(xml, gt + 1, closeStart);
    const combined = runs.map((r) => r.text).join("");
    if (runs.length > 0 && combined.trim()) {
      units.push({ xmlPartName, runs, text: combined });
    }
    pos = closeStart + closeTag.length;
  }

  return units;
}

function ensurePreserveSpaceTag(openTag: string): string {
  if (/xml:space\s*=/.test(openTag)) {
    return openTag;
  }
  return openTag.replace(/>$/, ' xml:space="preserve">');
}

/**
 * Replace unit text in an XML part while preserving rich-text run formatting
 * (`<rPr>`), phonetic runs (`<rPh>`), and all other cell markup. The first
 * `<t>` receives the translation; later runs in the same unit are cleared.
 */
export function applyTranslatedXlsxUnits(
  xml: string,
  replacements: ReadonlyArray<{ runs: readonly XlsxTextRunSpan[]; translatedText: string }>,
): string {
  interface Edit {
    start: number;
    end: number;
    replacement: string;
  }

  const edits: Edit[] = [];

  for (const item of replacements) {
    const [firstRun, ...restRuns] = item.runs;
    if (!firstRun) continue;

    edits.push({
      start: firstRun.start,
      end: firstRun.end,
      replacement: `${ensurePreserveSpaceTag(firstRun.openTag)}${escapeXmlText(item.translatedText)}</t>`,
    });

    for (const run of restRuns) {
      edits.push({
        start: run.start,
        end: run.end,
        replacement: `${run.openTag}</t>`,
      });
    }
  }

  edits.sort((a, b) => b.start - a.start);
  let updated = xml;
  for (const edit of edits) {
    updated = `${updated.slice(0, edit.start)}${edit.replacement}${updated.slice(edit.end)}`;
  }
  return updated;
}

const SHARED_STRINGS_PART = "xl/sharedStrings.xml";
const WORKSHEET_PART_RE = /^xl\/worksheets\/sheet(\d+)\.xml$/i;

interface XlsxPartRef {
  name: string;
  container: "si" | "is";
  label: string;
  sheetNumber?: number;
}

function collectXlsxParts(entries: readonly ZipEntry[]): XlsxPartRef[] {
  const parts: XlsxPartRef[] = [];
  for (const entry of entries) {
    if (entry.name.toLowerCase() === SHARED_STRINGS_PART.toLowerCase()) {
      parts.push({ name: entry.name, container: "si", label: "Shared strings" });
      continue;
    }
    const sheetMatch = WORKSHEET_PART_RE.exec(entry.name);
    if (sheetMatch?.[1]) {
      const sheetNumber = Number.parseInt(sheetMatch[1], 10);
      parts.push({
        name: entry.name,
        container: "is",
        label: `Sheet ${sheetNumber}`,
        sheetNumber,
      });
    }
  }
  parts.sort((a, b) => {
    if (a.container !== b.container) return a.container === "si" ? -1 : 1;
    return (a.sheetNumber ?? 0) - (b.sheetNumber ?? 0);
  });
  return parts;
}

function buildXlsxPreview(
  parts: readonly XlsxPartRef[],
  unitsByPart: ReadonlyMap<string, readonly XlsxTextUnit[]>,
  textsByPart?: ReadonlyMap<string, readonly string[]>,
): string {
  const sections: string[] = [];
  for (const part of parts) {
    const units = unitsByPart.get(part.name) ?? [];
    const texts = textsByPart?.get(part.name);
    const paragraphs = units.map((unit, idx) => (texts?.[idx] ?? unit.text).trim()).filter(Boolean);
    if (paragraphs.length === 0) continue;
    sections.push(`<!-- ${part.label} -->`, ...paragraphs);
  }
  return sections.join("\n\n");
}

export async function parseXlsxDocument(
  bytes: Uint8Array,
  filename: string,
  options?: { maxBatchChars?: number; maxBatchSegments?: number },
): Promise<ParsedDocument> {
  const entries = await readZipEntries(bytes);
  const decoder = new TextDecoder("utf-8");
  const encoder = new TextEncoder();

  const parts = collectXlsxParts(entries);
  const xmlPartMap = new Map<string, string>();
  const unitsByPart = new Map<string, XlsxTextUnit[]>();
  const allUnits: XlsxTextUnit[] = [];

  for (const part of parts) {
    const entry = entries.find((e) => e.name === part.name);
    if (!entry) continue;
    const xml = decoder.decode(entry.data);
    xmlPartMap.set(part.name, xml);
    const units = extractXlsxTextUnits(xml, part.name, part.container);
    unitsByPart.set(part.name, units);
    allUnits.push(...units);
  }

  if (allUnits.length === 0) {
    throw new Error("No translatable text cells were found in this XLSX file.");
  }

  const texts = allUnits.map((unit) => unit.text);
  const batches = groupSegmentsIntoBatches(
    texts,
    options?.maxBatchChars ?? DEFAULT_BATCH_MAX_CHARS,
    options?.maxBatchSegments ?? DEFAULT_BATCH_MAX_SEGMENTS,
  );
  const chunks: DocumentTranslationChunk[] = batches.map((segments) => ({
    kind: "batch",
    segments,
  }));

  const sourceChars = texts.reduce((sum, t) => sum + t.length, 0);
  const sourcePreview = buildXlsxPreview(parts, unitsByPart);

  return {
    format: "xlsx",
    filename,
    fileSizeBytes: bytes.byteLength,
    sourcePreview,
    previewIsMarkdown: true,
    stats: {
      sourceChars,
      unitCount: allUnits.length,
      chunkCount: chunks.length,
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

      const byPart = new Map<
        string,
        Array<{ runs: readonly XlsxTextRunSpan[]; translatedText: string }>
      >();
      const textsByPart = new Map<string, string[]>();

      allUnits.forEach((unit, idx) => {
        const translatedText = flatTranslated[idx] ?? unit.text;
        const list = byPart.get(unit.xmlPartName) ?? [];
        list.push({ runs: unit.runs, translatedText });
        byPart.set(unit.xmlPartName, list);
        const partTexts = textsByPart.get(unit.xmlPartName) ?? [];
        partTexts.push(translatedText);
        textsByPart.set(unit.xmlPartName, partTexts);
      });

      const rebuiltEntries: ZipEntry[] = entries.map((entry) => {
        const replacements = byPart.get(entry.name);
        const origXml = xmlPartMap.get(entry.name);
        if (!replacements || origXml === undefined) {
          return entry;
        }
        const nextXml = applyTranslatedXlsxUnits(origXml, replacements);
        return {
          name: entry.name,
          data: encoder.encode(nextXml),
          compressionMethod: entry.compressionMethod,
        };
      });

      const rebuiltZip = await writeZipEntries(rebuiltEntries);
      const previewText = buildXlsxPreview(parts, unitsByPart, textsByPart);

      return {
        filename: buildTranslatedFilename(filename, targetLang, ".xlsx"),
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        outputExtension: ".xlsx",
        data: rebuiltZip,
        previewText,
        previewIsMarkdown: true,
        translatedChars: previewText.length,
      };
    },
  };
}
