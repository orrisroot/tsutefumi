import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

/** The parts of an mdast node this module reads. */
interface MdNode {
  type: string;
  url?: string;
  identifier?: string;
  value?: string;
  position?: { start: { offset?: number }; end: { offset?: number } };
  children?: MdNode[];
}

// "scheme://" or protocol-relative "//": fetched from the network when rendered. Anchored, so
// a long scheme-like word costs one pass.
const REMOTE_URL_RE = /^(?:[a-z][a-z0-9+.-]*:)?\/\//i;
// Everything from "//" up to a delimiter: the comparable part of a URL. Starts only at "//", so
// it never rescans ordinary text.
const URL_BODY_RE = /\/\/[^\s"'<>()]+/g;

const markdownParser = unified().use(remarkParse).use(remarkGfm);

function urlBody(url: string): string {
  const at = url.indexOf("//");
  return at === -1 ? url : url.slice(at);
}

/** The URLs a person wrote themselves, compared from "//" on so the scheme does not matter. */
function collectUrlBodies(text: string): Set<string> {
  return new Set(text.match(URL_BODY_RE) ?? []);
}

function walk(node: MdNode, visit: (node: MdNode) => void): void {
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

/**
 * Turns remote images that the user did not supply into plain links, for Markdown that leaves the
 * app. Viewers such as GitHub or an editor preview fetch an image as soon as the file is opened,
 * so an image URL a model was steered into writing (one that carries the text in its query, for
 * instance) would send the document to that server. An image counts as the user's when its URL
 * appears in `userText` (the text they wrote or pasted). Raw HTML that points at a remote URL of
 * someone else's is shown as text instead of being rendered. Code is left as it is.
 */
export function neutralizeRemoteImages(markdown: string, userText: string): string {
  if (!markdown.includes("//")) return markdown;

  const tree = markdownParser.parse(markdown) as MdNode;
  const userUrls = collectUrlBodies(userText);
  const isForeignRemote = (url: string | undefined): boolean =>
    Boolean(url && REMOTE_URL_RE.test(url.trim()) && !userUrls.has(urlBody(url.trim())));

  const definitions = new Map<string, string>();
  walk(tree, (node) => {
    if (node.type === "definition" && node.identifier && node.url !== undefined) {
      if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    }
  });

  const edits: Edit[] = [];
  walk(tree, (node) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;

    const url =
      node.type === "image"
        ? node.url
        : node.type === "imageReference" && node.identifier
          ? definitions.get(node.identifier)
          : undefined;
    if (url !== undefined) {
      // Dropping the "!" keeps the same text and target as a link, which is not fetched
      if (markdown[start] === "!" && isForeignRemote(url)) {
        edits.push({ start, end: start + 1, text: "" });
      }
      return;
    }

    if (node.type === "html" && typeof node.value === "string") {
      const foreign = (node.value.match(URL_BODY_RE) ?? []).some((body) => !userUrls.has(body));
      if (foreign) {
        edits.push({ start, end, text: markdown.slice(start, end).replaceAll("<", "&lt;") });
      }
    }
  });

  if (edits.length === 0) return markdown;
  edits.sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start < cursor) continue;
    out += markdown.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return out + markdown.slice(cursor);
}
