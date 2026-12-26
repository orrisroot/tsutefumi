import {
  DEFAULT_BATCH_MAX_CHARS,
  DEFAULT_BATCH_MAX_SEGMENTS,
  groupSegmentsIntoBatches,
} from "./chunking";
import { applyTextEdits, type TextEdit } from "./textEdits";
import {
  buildTranslatedFilename,
  type DocumentTranslationChunk,
  type ParsedDocument,
} from "./types";
import { decodeXmlEntities, escapeXmlText } from "./xmlText";

interface XmlTagInfo {
  /** Full qualified name, e.g. `source` or `xlf:source`. */
  fullName: string;
  localName: string;
  closing: boolean;
  selfClosing: boolean;
  /** Index of the closing `>` of the tag. */
  end: number;
}

const TAG_NAME_RE = /^<\s*(\/?)\s*([A-Za-z_][A-Za-z0-9_.-]*(?::[A-Za-z_][A-Za-z0-9_.-]*)?)/;

/** Index of the `>` closing the tag starting at `lt`, respecting quoted attribute values. */
function findTagEnd(xml: string, lt: number): number {
  let quote: string | null = null;
  for (let i = lt + 1; i < xml.length; i++) {
    const ch = xml[i] ?? "";
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

/** The tag at `lt`, null when it is not one, or "unterminated" when it never ends. */
function parseTagAt(xml: string, lt: number): XmlTagInfo | "unterminated" | null {
  const match = TAG_NAME_RE.exec(xml.slice(lt, lt + 128));
  if (!match) return null;
  const end = findTagEnd(xml, lt);
  if (end === -1) return "unterminated";
  const fullName = match[2] ?? "";
  const localName = fullName.includes(":")
    ? (fullName.split(":")[1] ?? fullName).toLowerCase()
    : fullName.toLowerCase();
  const selfClosing = /\/\s*>$/.test(xml.slice(lt, end + 1));
  return { fullName, localName, closing: match[1] === "/", selfClosing, end };
}

/** Find the end tag for `fullName` at or after `from`; returns its span or null. */
function findCloseTag(
  xml: string,
  fullName: string,
  from: number,
): { start: number; end: number } | null {
  const needle = `</${fullName}`;
  let pos = from;
  while (pos < xml.length) {
    const start = xml.indexOf(needle, pos);
    if (start === -1) return null;
    const after = xml.charAt(start + needle.length);
    if (after === ">" || (after !== "" && /\s/.test(after))) {
      const end = findTagEnd(xml, start);
      if (end === -1) return null;
      return { start, end };
    }
    pos = start + needle.length;
  }
  return null;
}

const PLACEHOLDER_RE = /\[\[PH(\d+)\]\]/g;
const PLACEHOLDER_TOKEN_RE = /\[\[PH\d+\]\]/;

/**
 * Split a `<source>` inner XML string into plain text and placeholder tokens.
 * Every markup tag becomes a `[[PHn]]` token (kept in order), so the translator
 * sees readable text while inline markup can be restored verbatim afterwards.
 */
function tokenizeSourceInner(inner: string): { text: string; placeholders: string[] } {
  const placeholders: string[] = [];
  let text = "";
  let pos = 0;
  while (pos < inner.length) {
    const lt = inner.indexOf("<", pos);
    if (lt === -1) {
      text += decodeXmlEntities(inner.slice(pos));
      break;
    }
    text += decodeXmlEntities(inner.slice(pos, lt));
    const gt = findTagEnd(inner, lt);
    if (gt === -1) {
      text += decodeXmlEntities(inner.slice(lt));
      break;
    }
    placeholders.push(inner.slice(lt, gt + 1));
    text += `[[PH${placeholders.length}]]`;
    pos = gt + 1;
  }
  return { text, placeholders };
}

/**
 * Rebuild `<source>` inner XML from a translated tokenized string: text parts
 * are XML-escaped and `[[PHn]]` tokens are replaced with the original markup.
 * Returns null when any token is missing or duplicated; the caller then keeps
 * the original source markup.
 */
export function restoreXliffPlaceholders(
  translated: string,
  placeholders: readonly string[],
): string | null {
  if (placeholders.length === 0) {
    return escapeXmlText(translated);
  }
  if (!PLACEHOLDER_TOKEN_RE.test(translated)) return null;
  for (let i = 1; i <= placeholders.length; i++) {
    const token = `[[PH${i}]]`;
    if (translated.split(token).length - 1 !== 1) return null;
  }
  let out = "";
  let lastIndex = 0;
  PLACEHOLDER_RE.lastIndex = 0;
  for (const match of translated.matchAll(PLACEHOLDER_RE)) {
    out += escapeXmlText(translated.slice(lastIndex, match.index));
    const idx = Number.parseInt(match[1] ?? "0", 10) - 1;
    out += placeholders[idx] ?? match[0];
    lastIndex = match.index + match[0].length;
  }
  out += escapeXmlText(translated.slice(lastIndex));
  // A stray token for a placeholder that does not exist means corrupted output
  return PLACEHOLDER_TOKEN_RE.test(translated.slice(lastIndex)) ? null : out;
}

interface XliffSourceUnit {
  text: string;
  placeholders: string[];
  originalInner: string;
  /** Replacement for the target element (or an insertion point after `</source>`). */
  editStart: number;
  editEnd: number;
  /** For an empty `<target/>` or `<target></target>`, the opening tag to build `<target>…</target>` from. */
  targetOpenTag: string | null;
  targetFullName: string;
}

function namespacePrefix(fullName: string): string {
  const idx = fullName.indexOf(":");
  return idx === -1 ? "" : fullName.slice(0, idx + 1);
}

/**
 * Extract translatable `<source>` units from XLIFF 1.2 (`<trans-unit>`) and
 * 2.0 (`<unit><segment>`) documents, skipping `<seg-source>` mirrors and
 * `<alt-trans>` copies. Inline markup inside `<source>` is tokenized as
 * `[[PHn]]` placeholders so it survives translation verbatim.
 */
export function extractXliffSourceUnits(xml: string): {
  units: XliffSourceUnit[];
  skipped: number;
} {
  const units: XliffSourceUnit[] = [];
  let skipped = 0;
  let segSourceDepth = 0;
  let altTransDepth = 0;
  let pos = 0;

  // The next close tag of each name. Searches only move forward, so one that is still ahead (or
  // missing) holds for later units too; without this, unclosed tags make the scan quadratic.
  const nextClose = new Map<string, { start: number; end: number } | null>();
  const closeTagAfter = (fullName: string, from: number) => {
    const known = nextClose.get(fullName);
    if (known === null || (known && known.start >= from)) return known;
    const found = findCloseTag(xml, fullName, from);
    nextClose.set(fullName, found);
    return found;
  };

  while (pos < xml.length) {
    const lt = xml.indexOf("<", pos);
    if (lt === -1) break;

    if (xml.startsWith("<!--", lt)) {
      const commentEnd = xml.indexOf("-->", lt + 4);
      pos = commentEnd === -1 ? xml.length : commentEnd + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const cdataEnd = xml.indexOf("]]>", lt + 9);
      pos = cdataEnd === -1 ? xml.length : cdataEnd + 3;
      continue;
    }
    if (xml.startsWith("<!", lt) || xml.startsWith("<?", lt)) {
      const declEnd = findTagEnd(xml, lt);
      pos = declEnd === -1 ? xml.length : declEnd + 1;
      continue;
    }

    const tag = parseTagAt(xml, lt);
    // Trying again at every later "<" would read the rest of the file each time
    if (tag === "unterminated") break;
    if (!tag) {
      pos = lt + 1;
      continue;
    }

    if (tag.localName === "seg-source") {
      if (tag.closing) segSourceDepth = Math.max(0, segSourceDepth - 1);
      else if (!tag.selfClosing) segSourceDepth += 1;
      pos = tag.end + 1;
      continue;
    }
    if (tag.localName === "alt-trans") {
      if (tag.closing) altTransDepth = Math.max(0, altTransDepth - 1);
      else if (!tag.selfClosing) altTransDepth += 1;
      pos = tag.end + 1;
      continue;
    }

    if (tag.localName !== "source" || tag.closing) {
      pos = tag.end + 1;
      continue;
    }

    if (segSourceDepth > 0 || altTransDepth > 0) {
      skipped += 1;
      pos = tag.end + 1;
      continue;
    }
    if (tag.selfClosing) {
      pos = tag.end + 1;
      continue;
    }

    const close = closeTagAfter(tag.fullName, tag.end + 1);
    if (!close) break;
    const innerStart = tag.end + 1;
    const originalInner = xml.slice(innerStart, close.start);
    const { text, placeholders } = tokenizeSourceInner(originalInner);
    const afterSource = close.end + 1;

    // A source consisting only of placeholders has nothing to translate
    const plainText = text.replace(/\[\[PH\d+\]\]/g, "");
    if (!plainText.trim()) {
      pos = afterSource;
      continue;
    }

    const prefix = namespacePrefix(tag.fullName);
    const targetFullName = `${prefix}target`;

    // Locate an existing <target> sibling (skipping whitespace between elements)
    let editStart = afterSource;
    let editEnd = afterSource;
    let targetOpenTag: string | null = null;
    let probe = afterSource;
    // Skip whitespace, comments, processing instructions and the segmented copy of the source
    // (<seg-source>) before <target>. A new <target> goes after <seg-source>, as XLIFF 1.2 orders.
    let nextTag: XmlTagInfo | null = null;
    for (;;) {
      while (probe < xml.length && /\s/.test(xml[probe] ?? "")) probe += 1;
      if (xml.startsWith("<!--", probe)) {
        const commentEnd = xml.indexOf("-->", probe + 4);
        if (commentEnd === -1) break;
        probe = commentEnd + 3;
        continue;
      }
      if (xml.startsWith("<?", probe)) {
        const piEnd = xml.indexOf("?>", probe + 2);
        if (piEnd === -1) break;
        probe = piEnd + 2;
        continue;
      }
      const sibling = xml[probe] === "<" ? parseTagAt(xml, probe) : null;
      nextTag = sibling === "unterminated" ? null : sibling;
      if (nextTag?.localName !== "seg-source" || nextTag.closing) break;
      const segSourceEnd = nextTag.selfClosing
        ? nextTag.end
        : closeTagAfter(nextTag.fullName, nextTag.end + 1)?.end;
      if (segSourceEnd === undefined) break;
      probe = segSourceEnd + 1;
      editStart = probe;
      editEnd = probe;
    }

    if (nextTag && nextTag.localName === "target" && !nextTag.closing) {
      if (nextTag.selfClosing) {
        editStart = probe;
        editEnd = nextTag.end + 1;
        targetOpenTag = xml.slice(probe, nextTag.end + 1).replace(/\s*\/\s*>$/, ">");
      } else {
        const targetClose = closeTagAfter(nextTag.fullName, nextTag.end + 1);
        if (targetClose && targetClose.start === nextTag.end + 1) {
          // Empty: replaced whole, since an edit of no length means there is no target yet
          editStart = probe;
          editEnd = targetClose.end + 1;
          targetOpenTag = xml.slice(probe, nextTag.end + 1);
        } else if (targetClose) {
          editStart = nextTag.end + 1;
          editEnd = targetClose.start;
        }
      }
    }

    units.push({
      text,
      placeholders,
      originalInner,
      editStart,
      editEnd,
      targetOpenTag,
      targetFullName,
    });
    pos = afterSource;
  }

  return { units, skipped };
}

const LANGUAGE_ATTR_RE = /\b(target-language|trgLang|targetLanguage)(\s*=\s*")([^"]*)(")/g;
const ROOT_OR_FILE_TAG_RE = /<(?:[A-Za-z_][\w.-]*:)?(?:xliff|file)\b[^>]*>/g;

/** Update `target-language`/`trgLang` attributes on `<xliff>`/`<file>` root tags. */
function updateTargetLanguageAttributes(xml: string, targetLang: string): string {
  const safeLang = targetLang.replace(/"/g, "&quot;");
  ROOT_OR_FILE_TAG_RE.lastIndex = 0;
  let out = "";
  let lastIndex = 0;
  for (const match of xml.matchAll(ROOT_OR_FILE_TAG_RE)) {
    const updatedTag = match[0].replace(
      LANGUAGE_ATTR_RE,
      (_m, name: string, eq: string, _v: string, close: string) =>
        `${name}${eq}${safeLang}${close}`,
    );
    out += xml.slice(lastIndex, match.index) + updatedTag;
    lastIndex = match.index + match[0].length;
  }
  return out + xml.slice(lastIndex);
}

export function parseXliffDocument(
  rawText: string,
  filename: string,
  fileSizeBytes: number,
  options?: { maxBatchChars?: number; maxBatchSegments?: number },
): ParsedDocument {
  const xml = rawText.replace(/^\uFEFF/, "");
  const { units, skipped } = extractXliffSourceUnits(xml);
  if (units.length === 0) {
    throw new Error("No translatable <source> text was found in this XLIFF file.");
  }

  const texts = units.map((unit) => unit.text);
  const batches = groupSegmentsIntoBatches(
    texts,
    options?.maxBatchChars ?? DEFAULT_BATCH_MAX_CHARS,
    options?.maxBatchSegments ?? DEFAULT_BATCH_MAX_SEGMENTS,
  );
  const chunks: DocumentTranslationChunk[] = batches.map((segments) => ({
    kind: "batch",
    segments,
  }));

  const sourceChars = texts.reduce(
    (sum, text) => sum + text.replace(/\[\[PH\d+\]\]/g, "").length,
    0,
  );
  const outputExtension = filename.toLowerCase().endsWith(".xlf") ? ".xlf" : ".xliff";

  return {
    format: "xliff",
    filename,
    fileSizeBytes,
    sourcePreview: texts.join("\n\n"),
    previewIsMarkdown: false,
    stats: {
      sourceChars,
      unitCount: units.length,
      chunkCount: chunks.length,
      preservedBlocks: skipped,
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

      const edits: TextEdit[] = [];
      const previewParts: string[] = [];

      units.forEach((unit, idx) => {
        const translated = flatTranslated[idx] ?? unit.text;
        previewParts.push(translated.replace(/\[\[PH\d+\]\]/g, "").trim());
        const restored = restoreXliffPlaceholders(translated, unit.placeholders);
        const targetInner = restored ?? unit.originalInner;

        if (unit.targetOpenTag) {
          edits.push({
            start: unit.editStart,
            end: unit.editEnd,
            replacement: `${unit.targetOpenTag}${targetInner}</${unit.targetFullName}>`,
          });
        } else if (unit.editStart === unit.editEnd) {
          // No existing <target>: insert one right after </source>
          edits.push({
            start: unit.editStart,
            end: unit.editEnd,
            replacement: `<${unit.targetFullName}>${targetInner}</${unit.targetFullName}>`,
          });
        } else {
          edits.push({ start: unit.editStart, end: unit.editEnd, replacement: targetInner });
        }
      });

      const output = updateTargetLanguageAttributes(applyTextEdits(xml, edits), targetLang);

      return {
        filename: buildTranslatedFilename(filename, targetLang, outputExtension),
        mimeType: "application/x-xliff+xml;charset=utf-8",
        outputExtension,
        data: output,
        previewText: previewParts.filter(Boolean).join("\n\n"),
        previewIsMarkdown: false,
        translatedChars: output.length,
      };
    },
  };
}
