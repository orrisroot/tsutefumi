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

/** Elements whose content is passed through verbatim (code and raw-text elements). */
const RAW_TEXT_ELEMENTS = new Set(["script", "style", "textarea", "pre", "code", "xmp"]);

const TRANSLATABLE_ATTRIBUTES = new Set(["alt", "title", "placeholder", "aria-label"]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  copy: "©",
  reg: "®",
  trade: "™",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  middot: "·",
  deg: "°",
  plusmn: "±",
  times: "×",
  divide: "÷",
  yen: "¥",
  euro: "€",
  pound: "£",
  cent: "¢",
};

export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#\d+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]+);/g, (match, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

export function escapeHtmlText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeHtmlAttributeValue(text: string, quote: '"' | "'"): string {
  const escaped = escapeHtmlText(text).replace(/"/g, "&quot;");
  return quote === "'" ? escaped.replace(/'/g, "&#39;") : escaped;
}

interface HtmlTextUnit {
  start: number;
  end: number;
  text: string;
  attributeQuote?: '"' | "'";
}

/** Index of the `>` closing the tag starting at `lt`, respecting quoted attribute values. */
function findTagEnd(html: string, lt: number): number {
  let quote: string | null = null;
  for (let i = lt + 1; i < html.length; i++) {
    const ch = html[i] ?? "";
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

function tagNameAt(html: string, lt: number): { name: string; closing: boolean } | null {
  const match = /^<\s*(\/?)\s*([A-Za-z][A-Za-z0-9-]*)/.exec(html.slice(lt, lt + 64));
  if (!match) return null;
  return { name: (match[2] ?? "").toLowerCase(), closing: match[1] === "/" };
}

const ATTR_VALUE_RE = /(?:^|\s)([A-Za-z][A-Za-z0-9-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;

/** Collect translatable attribute values (`alt`, `title`, `placeholder`, `aria-label`) from a tag token. */
function collectAttributeUnits(
  html: string,
  tagStart: number,
  tagEnd: number,
  units: HtmlTextUnit[],
): void {
  const tagText = html.slice(tagStart, tagEnd + 1);
  ATTR_VALUE_RE.lastIndex = 0;
  for (const match of tagText.matchAll(ATTR_VALUE_RE)) {
    const attrName = (match[1] ?? "").toLowerCase();
    if (!TRANSLATABLE_ATTRIBUTES.has(attrName)) continue;
    const quoted = match[2] ?? "";
    const rawValue = match[3] ?? match[4] ?? "";
    if (!rawValue.trim()) continue;
    const quoteChar = (quoted[0] ?? '"') as '"' | "'";
    const valueStart = tagStart + match.index + match[0].indexOf(quoted) + 1;
    units.push({
      start: valueStart,
      end: valueStart + rawValue.length,
      text: decodeHtmlEntities(rawValue),
      attributeQuote: quoteChar,
    });
  }
}

function pushTextUnit(html: string, start: number, end: number, units: HtmlTextUnit[]): void {
  if (end <= start) return;
  const raw = html.slice(start, end);
  if (!raw.trim()) return;

  let lead = 0;
  while (lead < raw.length && /\s/.test(raw[lead] ?? "")) lead += 1;
  let trail = raw.length;
  while (trail > lead && /\s/.test(raw[trail - 1] ?? "")) trail -= 1;
  if (trail <= lead) return;

  const text = decodeHtmlEntities(raw.slice(lead, trail));
  if (!text.trim()) return;
  units.push({ start: start + lead, end: start + trail, text });
}

/**
 * Scan HTML into translatable units without a DOM: text nodes outside raw-text
 * elements (`script`, `style`, `pre`, `code`, `textarea`, `xmp`) plus
 * `alt`/`title`/`placeholder`/`aria-label` attribute values. Tags, comments,
 * declarations, and raw element content are preserved verbatim.
 */
export function extractHtmlTextUnits(html: string): {
  units: HtmlTextUnit[];
  preservedBlocks: number;
} {
  const units: HtmlTextUnit[] = [];
  const lower = html.toLowerCase();
  let preservedBlocks = 0;
  let pos = 0;

  while (pos < html.length) {
    const lt = html.indexOf("<", pos);
    if (lt === -1) {
      pushTextUnit(html, pos, html.length, units);
      break;
    }
    pushTextUnit(html, pos, lt, units);

    // Comments, CDATA sections, and declarations are passthroughs
    if (html.startsWith("<!--", lt)) {
      const commentEnd = html.indexOf("-->", lt + 4);
      pos = commentEnd === -1 ? html.length : commentEnd + 3;
      preservedBlocks += 1;
      continue;
    }
    if (html.startsWith("<![CDATA[", lt)) {
      const cdataEnd = html.indexOf("]]>", lt + 9);
      pos = cdataEnd === -1 ? html.length : cdataEnd + 3;
      preservedBlocks += 1;
      continue;
    }
    if (html.startsWith("<!", lt) || html.startsWith("<?", lt)) {
      const declEnd = findTagEnd(html, lt);
      pos = declEnd === -1 ? html.length : declEnd + 1;
      preservedBlocks += 1;
      continue;
    }

    const tagEnd = findTagEnd(html, lt);
    if (tagEnd === -1) {
      pushTextUnit(html, lt, html.length, units);
      break;
    }

    const tag = tagNameAt(html, lt);
    const tagText = html.slice(lt, tagEnd + 1);
    const selfClosing = /\/\s*>$/.test(tagText);

    if (tag && !tag.closing && RAW_TEXT_ELEMENTS.has(tag.name)) {
      collectAttributeUnits(html, lt, tagEnd, units);
      preservedBlocks += 1;
      if (selfClosing) {
        pos = tagEnd + 1;
        continue;
      }
      const closeStart = lower.indexOf(`</${tag.name}`, tagEnd + 1);
      if (closeStart === -1) {
        pos = html.length;
      } else {
        const closeEnd = findTagEnd(html, closeStart);
        pos = closeEnd === -1 ? html.length : closeEnd + 1;
      }
      continue;
    }

    if (tag && !tag.closing) {
      collectAttributeUnits(html, lt, tagEnd, units);
    }
    pos = tagEnd + 1;
  }

  return { units, preservedBlocks };
}

export function parseHtmlDocument(
  rawText: string,
  filename: string,
  fileSizeBytes: number,
  options?: { maxBatchChars?: number; maxBatchSegments?: number },
): ParsedDocument {
  const html = rawText.replace(/^\uFEFF/, "");
  const { units, preservedBlocks } = extractHtmlTextUnits(html);
  if (units.length === 0) {
    throw new Error("No translatable text was found in this HTML file.");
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

  const sourceChars = texts.reduce((sum, text) => sum + text.length, 0);

  return {
    format: "html",
    filename,
    fileSizeBytes,
    sourcePreview: texts.join("\n\n"),
    previewIsMarkdown: false,
    stats: {
      sourceChars,
      unitCount: units.length,
      chunkCount: chunks.length,
      preservedBlocks,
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

      interface Edit {
        start: number;
        end: number;
        replacement: string;
      }
      const edits: Edit[] = units.map((unit, idx) => {
        const translated = flatTranslated[idx] ?? unit.text;
        return {
          start: unit.start,
          end: unit.end,
          replacement: unit.attributeQuote
            ? escapeHtmlAttributeValue(translated, unit.attributeQuote)
            : escapeHtmlText(translated),
        };
      });
      // Single-pass assembly avoids copying the whole document per edit.
      edits.sort((a, b) => a.start - b.start);
      const parts: string[] = [];
      let cursor = 0;
      for (const edit of edits) {
        parts.push(html.slice(cursor, edit.start), edit.replacement);
        cursor = edit.end;
      }
      parts.push(html.slice(cursor));
      const output = parts.join("");

      return {
        filename: buildTranslatedFilename(filename, targetLang, ".html"),
        mimeType: "text/html;charset=utf-8",
        outputExtension: ".html",
        data: output,
        previewText: flatTranslated.join("\n\n"),
        previewIsMarkdown: false,
        translatedChars: output.length,
      };
    },
  };
}
