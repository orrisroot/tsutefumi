import { DEFAULT_TEXT_CHUNK_CHARS, splitTextIntoChunks } from "./chunking";
import {
  buildTranslatedFilename,
  type DocumentTranslationChunk,
  type ParsedDocument,
} from "./types";

interface MarkdownBlock {
  translatable: boolean;
  content: string;
}

const HEADING_RE = /^\s{0,3}#{1,6}\s+\S/;
const FENCE_OPEN_RE = /^(\s{0,3})(`{3,}|~{3,})/;
/**
 * How many "\n" a string starts or ends with. A loop rather than `/\n+$/`, which retries from
 * every newline in a long run that does not reach the end and so takes quadratic time.
 */
function countEdgeNewlines(text: string, edge: "start" | "end"): number {
  let count = 0;
  if (edge === "start") {
    while (count < text.length && text.charCodeAt(count) === 10) count += 1;
  } else {
    while (count < text.length && text.charCodeAt(text.length - 1 - count) === 10) count += 1;
  }
  return count;
}

const HR_RE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;

/**
 * Split Markdown into alternating passthrough blocks (YAML frontmatter, fenced
 * code blocks, HTML comment blocks, horizontal rules) and translatable prose/
 * heading/list/table blocks.
 */
export function tokenizeMarkdownBlocks(rawText: string): MarkdownBlock[] {
  const normalized = rawText.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  // Preserve leading YAML frontmatter verbatim
  if (lines[0]?.trim() === "---") {
    let closeIdx = -1;
    for (let j = 1; j < lines.length; j++) {
      const trimmed = lines[j]?.trim();
      if (trimmed === "---" || trimmed === "...") {
        closeIdx = j;
        break;
      }
    }
    if (closeIdx !== -1) {
      blocks.push({
        translatable: false,
        content: lines.slice(0, closeIdx + 1).join("\n"),
      });
      i = closeIdx + 1;
    }
  }

  let proseLines: string[] = [];
  const flushProse = () => {
    if (proseLines.length === 0) return;
    const joined = proseLines.join("\n");
    proseLines = [];
    if (!joined.trim()) {
      blocks.push({ translatable: false, content: joined });
    } else {
      blocks.push({ translatable: true, content: joined });
    }
  };

  while (i < lines.length) {
    const line = lines[i] ?? "";

    // Fenced code blocks (``` or ~~~)
    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      flushProse();
      const fenceChars = fenceMatch[2] ?? "```";
      const fenceChar = fenceChars[0] ?? "`";
      const fenceLen = fenceChars.length;
      const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);

      const codeLines: string[] = [line];
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i] ?? "";
        codeLines.push(nextLine);
        i += 1;
        if (closeRe.test(nextLine)) {
          break;
        }
      }
      blocks.push({ translatable: false, content: codeLines.join("\n") });
      continue;
    }

    // Standalone HTML comment blocks
    if (line.trimStart().startsWith("<!--")) {
      flushProse();
      const commentLines: string[] = [line];
      const closedSameLine = line.includes("-->");
      i += 1;
      if (!closedSameLine) {
        while (i < lines.length) {
          const nextLine = lines[i] ?? "";
          commentLines.push(nextLine);
          i += 1;
          if (nextLine.includes("-->")) {
            break;
          }
        }
      }
      blocks.push({ translatable: false, content: commentLines.join("\n") });
      continue;
    }

    // Horizontal rules
    if (HR_RE.test(line)) {
      flushProse();
      blocks.push({ translatable: false, content: line });
      i += 1;
      continue;
    }

    // Start a fresh translatable block at headings so chunking keeps sections coherent
    if (HEADING_RE.test(line) && proseLines.some((l) => l.trim().length > 0)) {
      flushProse();
    }

    proseLines.push(line);
    i += 1;
  }

  flushProse();
  return blocks;
}

export function parseMarkdownDocument(
  rawText: string,
  filename: string,
  fileSizeBytes: number,
  options?: {
    format?: "md" | "pdf";
    maxChunkChars?: number;
    pageCount?: number;
  },
): ParsedDocument {
  const normalized = rawText.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const blocks = tokenizeMarkdownBlocks(normalized);
  const maxChunkChars = options?.maxChunkChars ?? DEFAULT_TEXT_CHUNK_CHARS;

  // Map each block into either a passthrough slot or one/more translatable chunk indices
  type Slot =
    | { kind: "passthrough"; content: string }
    | { kind: "chunk"; chunkIndex: number; leadingNewlines: string; trailingNewlines: string };

  const slots: Slot[] = [];
  const chunks: DocumentTranslationChunk[] = [];
  let preservedBlocks = 0;

  let pendingParts: string[] = [];
  let pendingLen = 0;
  let pendingLeading = "";
  let pendingTrailing = "";

  const flushPendingTranslatable = () => {
    if (pendingParts.length === 0) return;
    const combined = pendingParts.join("\n");
    const split = splitTextIntoChunks(combined, maxChunkChars);
    split.forEach((piece, idx) => {
      const chunkIndex = chunks.length;
      chunks.push({ kind: "text", text: piece });
      slots.push({
        kind: "chunk",
        chunkIndex,
        leadingNewlines: idx === 0 ? pendingLeading : "\n",
        trailingNewlines: idx === split.length - 1 ? pendingTrailing : "",
      });
    });
    pendingParts = [];
    pendingLen = 0;
    pendingLeading = "";
    pendingTrailing = "";
  };

  for (const block of blocks) {
    if (!block.translatable) {
      flushPendingTranslatable();
      if (block.content.trim()) {
        preservedBlocks += 1;
      }
      slots.push({ kind: "passthrough", content: block.content });
      continue;
    }

    const leading = block.content.slice(0, countEdgeNewlines(block.content, "start"));
    const trailing = block.content.slice(
      block.content.length - countEdgeNewlines(block.content, "end"),
    );
    const core = block.content.slice(
      leading.length,
      trailing.length ? block.content.length - trailing.length : block.content.length,
    );

    // Flush before starting a new section if adding it would exceed maxChunkChars
    if (pendingParts.length > 0 && pendingLen + core.length + 2 > maxChunkChars) {
      flushPendingTranslatable();
    }

    if (pendingParts.length === 0) {
      pendingLeading = leading;
      pendingTrailing = trailing;
      pendingParts.push(core);
      pendingLen = core.length;
    } else {
      const sep = `${pendingTrailing || ""}\n${leading || ""}`;
      pendingParts.push(sep + core);
      pendingTrailing = trailing;
      pendingLen += sep.length + core.length;
    }
  }
  flushPendingTranslatable();

  const sourceChars = chunks.reduce(
    (sum, chunk) => sum + (chunk.kind === "text" ? chunk.text.length : 0),
    0,
  );

  const docFormat = options?.format ?? "md";

  return {
    format: docFormat,
    filename,
    fileSizeBytes,
    sourcePreview: normalized,
    previewIsMarkdown: true,
    stats: {
      sourceChars,
      unitCount: chunks.length,
      chunkCount: chunks.length,
      preservedBlocks,
      pageCount: options?.pageCount,
    },
    chunks,
    async rebuild(translatedChunks, targetLang) {
      const rebuiltLines: string[] = [];
      for (const slot of slots) {
        if (slot.kind === "passthrough") {
          rebuiltLines.push(slot.content);
        } else {
          const translated = translatedChunks[slot.chunkIndex];
          const text = typeof translated === "string" ? translated : "";
          rebuiltLines.push(`${slot.leadingNewlines}${text}${slot.trailingNewlines}`);
        }
      }
      // Remote images the model added to the translation (absent from the source document) are
      // saved as links. Loaded on demand to keep the Markdown parser out of the main bundle.
      const { neutralizeRemoteImages } = await import("../markdownImages");
      const finalMarkdown = neutralizeRemoteImages(
        `${rebuiltLines
          .join("\n")
          .replace(/\n{3,}/g, "\n\n")
          .trimEnd()}\n`,
        normalized,
      );
      return {
        filename: buildTranslatedFilename(filename, targetLang, ".md"),
        mimeType: "text/markdown;charset=utf-8",
        outputExtension: ".md",
        data: finalMarkdown,
        previewText: finalMarkdown,
        previewIsMarkdown: true,
        translatedChars: finalMarkdown.length,
      };
    },
  };
}
