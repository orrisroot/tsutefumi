/** Finding and replacing text runs, shared by the Office formats (DOCX, PPTX and XLSX). */

import { applyTextEdits, type TextEdit } from "./textEdits";
import { escapeXmlText } from "./xmlText";

/** A text element such as `<w:t>…</w:t>`: its place in the XML and its decoded text. */
export interface TextRunSpan {
  start: number;
  end: number;
  openTag: string;
  text: string;
}

const WHITESPACE_CHAR_RE = /\s/;

/** Whether `xml` has `name` at `at`, followed by `>` or whitespace (so `<w:p` is not `<w:pPr`). */
export function startsElement(xml: string, at: number, name: string): boolean {
  if (!xml.startsWith(name, at)) return false;
  const next = xml.charAt(at + name.length);
  return next === ">" || (next !== "" && WHITESPACE_CHAR_RE.test(next));
}

/**
 * The open and close tags of `paragraphName` and the whole `textName` elements of `xml`, in
 * order. Each `>` and closing-tag search starts where the last one ended, so the scan is linear
 * even when a crafted file leaves many text tags unclosed. An empty `<w:t …/>` is skipped: it has
 * no closing tag, and taking the next run's would swallow the markup between them.
 */
export function* scanTextTokens(
  xml: string,
  paragraphName: string,
  textName: string,
): Generator<{ token: string; start: number }> {
  const paragraphOpen = `<${paragraphName}`;
  const paragraphClose = `</${paragraphName}`;
  const textOpen = `<${textName}`;
  const textClose = `</${textName}>`;
  let pos = 0;
  // Next ">" at or after the current "<" (-1: none left, so no further tag can complete)
  let nextGt = -2;
  // Next closing text tag after the current open one (-1: none left)
  let nextTextClose = -2;
  while (pos < xml.length) {
    const lt = xml.indexOf("<", pos);
    if (lt === -1) return;
    pos = lt + 1;

    const isParagraph =
      startsElement(xml, lt, paragraphOpen) || startsElement(xml, lt, paragraphClose);
    const isText = !isParagraph && startsElement(xml, lt, textOpen);
    if (!isParagraph && !isText) continue;

    if (nextGt !== -1 && nextGt <= lt) nextGt = xml.indexOf(">", lt + 1);
    if (nextGt === -1) return;
    const gt = nextGt;

    if (isParagraph) {
      yield { token: xml.slice(lt, gt + 1), start: lt };
      pos = gt + 1;
      continue;
    }
    if (xml.charAt(gt - 1) === "/") {
      pos = gt + 1;
      continue;
    }

    if (nextTextClose !== -1 && nextTextClose <= gt) {
      nextTextClose = xml.indexOf(textClose, gt + 1);
    }
    // An unclosed text tag is skipped; the scan keeps looking for paragraph tags
    if (nextTextClose === -1) continue;
    const end = nextTextClose + textClose.length;
    yield { token: xml.slice(lt, end), start: lt };
    pos = end;
  }
}

function ensurePreserveSpaceTag(openTag: string): string {
  if (/xml:space\s*=/.test(openTag)) {
    return openTag;
  }
  return openTag.replace(/>$/, ' xml:space="preserve">');
}

/**
 * Replaces the text of each item's runs and nothing else, so formatting and structure stay. The
 * first run receives the translation; the later ones are emptied.
 */
export function applyRunReplacements(
  xml: string,
  replacements: ReadonlyArray<{ runs: readonly TextRunSpan[]; translatedText: string }>,
  textName: string,
): string {
  const closeTag = `</${textName}>`;
  const edits: TextEdit[] = [];
  for (const { runs, translatedText } of replacements) {
    runs.forEach((run, index) => {
      edits.push({
        start: run.start,
        end: run.end,
        replacement:
          index === 0
            ? `${ensurePreserveSpaceTag(run.openTag)}${escapeXmlText(translatedText)}${closeTag}`
            : `${run.openTag}${closeTag}`,
      });
    });
  }
  return applyTextEdits(xml, edits);
}
