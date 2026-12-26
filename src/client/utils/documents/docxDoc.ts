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

export interface DocxParagraphUnit {
  xmlPartName: string;
  runs: TextRunSpan[];
  text: string;
  headingLevel: number | null;
}

function detectHeadingLevel(paragraphXml: string): number | null {
  const styleMatch = /<w:pStyle\b[^>]*w:val="([^"]+)"/i.exec(paragraphXml);
  const val = styleMatch?.[1] ?? "";
  const headingMatch = /^(?:Heading|見出し)\s*([1-6])$/i.exec(val.trim());
  if (headingMatch?.[1]) {
    return Number.parseInt(headingMatch[1], 10);
  }
  if (/^Title$/i.test(val.trim())) {
    return 1;
  }
  return null;
}

/** How far into a paragraph its style is looked for: it comes first, in `<w:pPr>`. */
const PARAGRAPH_STYLE_SEARCH_CHARS = 2048;

/**
 * Extract translatable `<w:p>` paragraph units from an OOXML part (e.g.
 * `word/document.xml`), handling nested paragraphs inside textboxes cleanly by
 * assigning each `<w:t>` run strictly to its innermost enclosing `<w:p>`.
 */
export function extractDocxParagraphs(xml: string, xmlPartName: string): DocxParagraphUnit[] {
  interface OpenParagraph {
    start: number;
    runs: TextRunSpan[];
  }

  const stack: OpenParagraph[] = [];
  const paragraphs: DocxParagraphUnit[] = [];

  for (const { token, start } of scanTextTokens(xml, "w:p", "w:t")) {
    if (token.startsWith("<w:t")) {
      const top = stack[stack.length - 1];
      if (!top) continue;
      const openEnd = token.indexOf(">");
      const closeStart = token.lastIndexOf("</w:t>");
      if (openEnd === -1 || closeStart === -1 || closeStart <= openEnd) continue;
      const openTag = token.slice(0, openEnd + 1);
      const rawInner = token.slice(openEnd + 1, closeStart);
      top.runs.push({
        start,
        end: start + token.length,
        openTag,
        text: decodeXmlEntities(rawInner),
      });
    } else if (token.startsWith("</w:p")) {
      const closed = stack.pop();
      if (!closed || closed.runs.length === 0) continue;
      const combined = closed.runs.map((r) => r.text).join("");
      if (!combined.trim()) continue;
      const paragraphXml = xml.slice(
        closed.start,
        Math.min(start + token.length, closed.start + PARAGRAPH_STYLE_SEARCH_CHARS),
      );
      paragraphs.push({
        xmlPartName,
        runs: closed.runs,
        text: combined,
        headingLevel: detectHeadingLevel(paragraphXml),
      });
    } else if (!token.endsWith("/>")) {
      stack.push({ start, runs: [] });
    }
  }

  return paragraphs;
}

/**
 * Replace paragraph text in an OOXML XML string while preserving all paragraph
 * properties (`<w:pPr>`), run formatting (`<w:rPr>`), tables, drawings, and XML
 * structure. The first `<w:t>` in each paragraph receives the translated text
 * and subsequent `<w:t>` elements in the same paragraph are cleared.
 */
export function applyTranslatedParagraphsToXml(
  xml: string,
  replacements: ReadonlyArray<{ runs: readonly TextRunSpan[]; translatedText: string }>,
): string {
  return applyRunReplacements(xml, replacements, "w:t");
}

function buildDocxPreview(
  units: ReadonlyArray<{ text: string; headingLevel: number | null }>,
): string {
  return units
    .map((u) => {
      const trimmed = u.text.trim();
      if (!trimmed) return "";
      if (u.headingLevel && u.headingLevel >= 1 && u.headingLevel <= 6) {
        return `${"#".repeat(u.headingLevel)} ${trimmed}`;
      }
      return trimmed;
    })
    .filter(Boolean)
    .join("\n\n");
}

function isTranslatableDocxXmlPart(name: string): boolean {
  return (
    name === "word/document.xml" ||
    /^word\/header\d+\.xml$/i.test(name) ||
    /^word\/footer\d+\.xml$/i.test(name)
  );
}

export async function parseDocxDocument(
  bytes: Uint8Array,
  filename: string,
  options?: { maxBatchChars?: number; maxBatchSegments?: number },
): Promise<ParsedDocument> {
  const entries = await readZipEntries(bytes);
  const decoder = new TextDecoder("utf-8");
  const encoder = new TextEncoder();

  const documentEntry = entries.find((entry) => entry.name === "word/document.xml");
  if (!documentEntry) {
    throw new Error("Invalid DOCX file: word/document.xml was not found.");
  }

  const xmlPartMap = new Map<string, string>();
  const allUnits: DocxParagraphUnit[] = [];

  // Process main body first, then headers/footers in deterministic order
  const targetEntries = entries
    .filter((entry) => isTranslatableDocxXmlPart(entry.name))
    .sort((a, b) => {
      if (a.name === "word/document.xml") return -1;
      if (b.name === "word/document.xml") return 1;
      return a.name.localeCompare(b.name);
    });

  for (const entry of targetEntries) {
    const xml = decoder.decode(entry.data);
    xmlPartMap.set(entry.name, xml);
    const units = extractDocxParagraphs(xml, entry.name);
    allUnits.push(...units);
  }

  if (allUnits.length === 0) {
    throw new Error("No translatable text paragraphs were found in this DOCX file.");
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
  const sourcePreview = buildDocxPreview(allUnits);

  return {
    format: "docx",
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
      const previewUnits: Array<{ text: string; headingLevel: number | null }> = [];

      allUnits.forEach((unit, idx) => {
        const translatedText = flatTranslated[idx] ?? unit.text;
        previewUnits.push({ text: translatedText, headingLevel: unit.headingLevel });
        const list = byPart.get(unit.xmlPartName) ?? [];
        list.push({ runs: unit.runs, translatedText });
        byPart.set(unit.xmlPartName, list);
      });

      const rebuiltEntries: ZipEntry[] = entries.map((entry) => {
        const replacements = byPart.get(entry.name);
        const origXml = xmlPartMap.get(entry.name);
        if (!replacements || origXml === undefined) {
          return entry;
        }
        const nextXml = applyTranslatedParagraphsToXml(origXml, replacements);
        return {
          name: entry.name,
          data: encoder.encode(nextXml),
          compressionMethod: entry.compressionMethod,
        };
      });

      const rebuiltZip = await writeZipEntries(rebuiltEntries);
      const previewText = buildDocxPreview(previewUnits);

      return {
        filename: buildTranslatedFilename(filename, targetLang, ".docx"),
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        outputExtension: ".docx",
        data: rebuiltZip,
        previewText,
        previewIsMarkdown: true,
        translatedChars: previewText.length,
      };
    },
  };
}
