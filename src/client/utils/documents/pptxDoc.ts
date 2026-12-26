import {
  DEFAULT_BATCH_MAX_CHARS,
  DEFAULT_BATCH_MAX_SEGMENTS,
  groupSegmentsIntoBatches,
} from "./chunking";
import { applyRunReplacements, scanTextTokens, type TextRunSpan } from "./ooxmlText";
import {
  buildTranslatedFilename,
  type DocumentTranslationChunk,
  type ParsedDocument,
} from "./types";
import { decodeXmlEntities } from "./xmlText";
import { readZipEntries, writeZipEntries, type ZipEntry } from "./zip";

export interface PptxParagraphUnit {
  xmlPartName: string;
  runs: TextRunSpan[];
  text: string;
}

const TEXT_CLOSE_TAG = "</a:t>";

/**
 * Extract translatable `<a:p>` paragraph units from a slide or notes-slide XML
 * part. Each `<a:t>` run is assigned to its innermost enclosing `<a:p>`; a
 * paragraph's text is the concatenation of its runs.
 */
export function extractPptxParagraphs(xml: string, xmlPartName: string): PptxParagraphUnit[] {
  interface OpenParagraph {
    runs: TextRunSpan[];
  }

  const stack: OpenParagraph[] = [];
  const paragraphs: PptxParagraphUnit[] = [];

  for (const { token, start } of scanTextTokens(xml, "a:p", "a:t")) {
    if (token.startsWith("<a:t")) {
      const top = stack[stack.length - 1];
      if (!top) continue;
      const openEnd = token.indexOf(">");
      const closeStart = token.lastIndexOf(TEXT_CLOSE_TAG);
      if (openEnd === -1 || closeStart === -1 || closeStart <= openEnd) continue;
      top.runs.push({
        start,
        end: start + token.length,
        openTag: token.slice(0, openEnd + 1),
        text: decodeXmlEntities(token.slice(openEnd + 1, closeStart)),
      });
    } else if (token.startsWith("</a:p")) {
      const closed = stack.pop();
      if (!closed || closed.runs.length === 0) continue;
      const combined = closed.runs.map((r) => r.text).join("");
      if (!combined.trim()) continue;
      paragraphs.push({ xmlPartName, runs: closed.runs, text: combined });
    } else if (!token.endsWith("/>")) {
      stack.push({ runs: [] });
    }
  }

  return paragraphs;
}

/**
 * Replace paragraph text in a slide XML string while preserving all paragraph
 * properties, run formatting (`<a:rPr>`), shape structure, and tables.
 * The first `<a:t>` receives the translation; later runs are cleared.
 */
export function applyTranslatedPptxParagraphs(
  xml: string,
  replacements: ReadonlyArray<{ runs: readonly TextRunSpan[]; translatedText: string }>,
): string {
  return applyRunReplacements(xml, replacements, "a:t");
}

const SLIDE_PART_RE = /^ppt\/slides\/slide(\d+)\.xml$/i;
const NOTES_SLIDE_PART_RE = /^ppt\/notesSlides\/notesSlide(\d+)\.xml$/i;

interface PptxPartRef {
  name: string;
  kind: "slide" | "notes";
  number: number;
}

function collectPptxParts(entries: readonly ZipEntry[]): PptxPartRef[] {
  const parts: PptxPartRef[] = [];
  for (const entry of entries) {
    const slideMatch = SLIDE_PART_RE.exec(entry.name);
    if (slideMatch?.[1]) {
      parts.push({ name: entry.name, kind: "slide", number: Number.parseInt(slideMatch[1], 10) });
      continue;
    }
    const notesMatch = NOTES_SLIDE_PART_RE.exec(entry.name);
    if (notesMatch?.[1]) {
      parts.push({
        name: entry.name,
        kind: "notes",
        number: Number.parseInt(notesMatch[1], 10),
      });
    }
  }
  parts.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "slide" ? -1 : 1;
    return a.number - b.number;
  });
  return parts;
}

function partLabel(part: PptxPartRef): string {
  return part.kind === "slide" ? `Slide ${part.number}` : `Slide ${part.number} notes`;
}

function buildPptxPreview(
  parts: readonly PptxPartRef[],
  unitsByPart: ReadonlyMap<string, readonly PptxParagraphUnit[]>,
  textsByPart?: ReadonlyMap<string, readonly string[]>,
): string {
  const sections: string[] = [];
  for (const part of parts) {
    const units = unitsByPart.get(part.name) ?? [];
    const texts = textsByPart?.get(part.name);
    const paragraphs = units.map((unit, idx) => (texts?.[idx] ?? unit.text).trim()).filter(Boolean);
    if (paragraphs.length === 0) continue;
    sections.push(`<!-- ${partLabel(part)} -->`, ...paragraphs);
  }
  return sections.join("\n\n");
}

export async function parsePptxDocument(
  bytes: Uint8Array,
  filename: string,
  options?: { maxBatchChars?: number; maxBatchSegments?: number },
): Promise<ParsedDocument> {
  const entries = await readZipEntries(bytes);
  const decoder = new TextDecoder("utf-8");
  const encoder = new TextEncoder();

  const parts = collectPptxParts(entries);
  const xmlPartMap = new Map<string, string>();
  const unitsByPart = new Map<string, PptxParagraphUnit[]>();
  const allUnits: PptxParagraphUnit[] = [];

  for (const part of parts) {
    const entry = entries.find((e) => e.name === part.name);
    if (!entry) continue;
    const xml = decoder.decode(entry.data);
    xmlPartMap.set(part.name, xml);
    const units = extractPptxParagraphs(xml, part.name);
    unitsByPart.set(part.name, units);
    allUnits.push(...units);
  }

  if (allUnits.length === 0) {
    throw new Error("No translatable text paragraphs were found in this PPTX file.");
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
  const sourcePreview = buildPptxPreview(parts, unitsByPart);

  return {
    format: "pptx",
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
        Array<{ runs: readonly TextRunSpan[]; translatedText: string }>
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
        const nextXml = applyTranslatedPptxParagraphs(origXml, replacements);
        return {
          name: entry.name,
          data: encoder.encode(nextXml),
          compressionMethod: entry.compressionMethod,
        };
      });

      const rebuiltZip = await writeZipEntries(rebuiltEntries);
      const previewText = buildPptxPreview(parts, unitsByPart, textsByPart);

      return {
        filename: buildTranslatedFilename(filename, targetLang, ".pptx"),
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        outputExtension: ".pptx",
        data: rebuiltZip,
        previewText,
        previewIsMarkdown: true,
        translatedChars: previewText.length,
      };
    },
  };
}
