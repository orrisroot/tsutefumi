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
import { readZipEntries, writeZipEntries, type ZipEntry } from "./zip";

export interface DocxTextRunSpan {
  start: number;
  end: number;
  openTag: string;
  text: string;
}

export interface DocxParagraphUnit {
  xmlPartName: string;
  runs: DocxTextRunSpan[];
  text: string;
  headingLevel: number | null;
}

const XML_ENTITY_MAP: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
};

export function decodeXmlEntities(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (match) => {
    if (match in XML_ENTITY_MAP) {
      return XML_ENTITY_MAP[match] ?? match;
    }
    if (match.startsWith("&#x")) {
      const code = Number.parseInt(match.slice(3, -1), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    if (match.startsWith("&#")) {
      const code = Number.parseInt(match.slice(2, -1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return match;
  });
}

function stripIllegalXmlChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // Keep valid XML 1.0 chars: TAB (0x09), LF (0x0A), CR (0x0D), and >= 0x20 excluding DEL (0x7F)
    if (code === 0x09 || code === 0x0a || code === 0x0d || (code >= 0x20 && code !== 0x7f)) {
      out += text[i];
    }
  }
  return out;
}

export function escapeXmlText(text: string): string {
  return stripIllegalXmlChars(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function ensurePreserveSpaceTag(openTag: string): string {
  if (/xml:space\s*=/.test(openTag)) {
    return openTag;
  }
  return openTag.replace(/>$/, ' xml:space="preserve">');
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

const WHITESPACE_CHAR_RE = /\s/;
const TEXT_CLOSE_TAG = "</w:t>";

/** Whether `xml` has `name` at `at`, followed by `>` or whitespace (so `<w:p` is not `<w:pPr`). */
function startsElement(xml: string, at: number, name: string): boolean {
  if (!xml.startsWith(name, at)) return false;
  const next = xml.charAt(at + name.length);
  return next === ">" || (next !== "" && WHITESPACE_CHAR_RE.test(next));
}

/**
 * The `<w:p …>`, `</w:p>` and `<w:t …>…</w:t>` tokens of `xml`, in order, found in linear time.
 * It yields what `/<\/?w:p(?:\s[^>]*)?>|<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g` would match, but the
 * regex rescans the rest of the part for every `<w:t>` left unclosed, which a crafted .docx can
 * use to freeze the page. Here each `>` and `</w:t>` search starts where the last one ended.
 */
function* scanDocxTokens(xml: string): Generator<{ token: string; start: number }> {
  let pos = 0;
  // Next ">" at or after the current "<" (-1: none left, so no further tag can complete)
  let nextGt = -2;
  // Next "</w:t>" after the current <w:t> open tag (-1: none left)
  let nextTextClose = -2;
  while (pos < xml.length) {
    const lt = xml.indexOf("<", pos);
    if (lt === -1) return;
    pos = lt + 1;

    const isParagraph = startsElement(xml, lt, "<w:p") || startsElement(xml, lt, "</w:p");
    const isText = !isParagraph && startsElement(xml, lt, "<w:t");
    if (!isParagraph && !isText) continue;

    if (nextGt !== -1 && nextGt <= lt) nextGt = xml.indexOf(">", lt + 1);
    if (nextGt === -1) return;
    const gt = nextGt;

    if (isParagraph) {
      yield { token: xml.slice(lt, gt + 1), start: lt };
      pos = gt + 1;
      continue;
    }

    if (nextTextClose !== -1 && nextTextClose <= gt) {
      nextTextClose = xml.indexOf(TEXT_CLOSE_TAG, gt + 1);
    }
    // Unclosed: like the regex, skip this <w:t> and keep looking for paragraph tags
    if (nextTextClose === -1) continue;
    const end = nextTextClose + TEXT_CLOSE_TAG.length;
    yield { token: xml.slice(lt, end), start: lt };
    pos = end;
  }
}

/**
 * Extract translatable `<w:p>` paragraph units from an OOXML part (e.g.
 * `word/document.xml`), handling nested paragraphs inside textboxes cleanly by
 * assigning each `<w:t>` run strictly to its innermost enclosing `<w:p>`.
 */
export function extractDocxParagraphs(xml: string, xmlPartName: string): DocxParagraphUnit[] {
  interface OpenParagraph {
    start: number;
    runs: DocxTextRunSpan[];
  }

  const stack: OpenParagraph[] = [];
  const paragraphs: DocxParagraphUnit[] = [];

  for (const { token, start } of scanDocxTokens(xml)) {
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
      const paragraphXml = xml.slice(closed.start, start + token.length);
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
  replacements: ReadonlyArray<{ runs: readonly DocxTextRunSpan[]; translatedText: string }>,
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

    const escaped = escapeXmlText(item.translatedText);
    const firstTag = ensurePreserveSpaceTag(firstRun.openTag);
    edits.push({
      start: firstRun.start,
      end: firstRun.end,
      replacement: `${firstTag}${escaped}</w:t>`,
    });

    for (const run of restRuns) {
      edits.push({
        start: run.start,
        end: run.end,
        replacement: `${run.openTag}</w:t>`,
      });
    }
  }

  // Apply edits from end to start so byte/character offsets remain valid
  edits.sort((a, b) => b.start - a.start);
  let updated = xml;
  for (const edit of edits) {
    updated = `${updated.slice(0, edit.start)}${edit.replacement}${updated.slice(edit.end)}`;
  }
  return updated;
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
        Array<{ runs: readonly DocxTextRunSpan[]; translatedText: string }>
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
