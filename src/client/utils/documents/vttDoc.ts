import {
  DEFAULT_BATCH_MAX_CHARS,
  DEFAULT_BATCH_MAX_SEGMENTS,
  groupSegmentsIntoBatches,
} from "./chunking";
import { toCueText } from "./srtDoc";
import {
  buildTranslatedFilename,
  type DocumentTranslationChunk,
  type ParsedDocument,
} from "./types";

export interface WebVttCue {
  /** Optional cue identifier line, preserved verbatim. */
  identifier: string | null;
  /** Timing line including cue settings, preserved verbatim. */
  timing: string;
  text: string;
}

export type WebVttBlock =
  { kind: "passthrough"; content: string } | { kind: "cue"; cue: WebVttCue };

const TIMING_LINE_RE =
  /^(?:\d+:)?\d{2}:\d{2}\.\d{3}\s+-->\s+(?:\d+:)?\d{2}:\d{2}\.\d{3}(?:\s+\S.*)?$/;

function isPassthroughHeaderBlock(firstLine: string): boolean {
  const trimmed = firstLine.trim();
  return trimmed === "STYLE" || trimmed === "REGION";
}

function isNoteBlock(firstLine: string): boolean {
  const trimmed = firstLine.trim();
  return trimmed === "NOTE" || trimmed.startsWith("NOTE ") || trimmed.startsWith("NOTE\t");
}

/**
 * Split WebVTT text into cue blocks and passthrough blocks. The `WEBVTT`
 * header (with any metadata lines in the same block), `NOTE`, `STYLE`, and
 * `REGION` blocks, cue identifiers, and cue timing lines (including cue
 * settings) are preserved verbatim; only cue payload text is translated.
 */
export function parseWebVttBlocks(rawText: string): WebVttBlock[] {
  const normalized = rawText
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const trimmed = normalized.trim();
  if (!trimmed) return [];

  const blocks = trimmed.split(/\n{2,}/);
  const firstLine = (blocks[0] ?? "").split("\n")[0] ?? "";
  if (!firstLine.trim().startsWith("WEBVTT")) {
    throw new Error("Invalid WebVTT file: missing WEBVTT header.");
  }

  const parsed: WebVttBlock[] = [];
  blocks.forEach((block, blockIndex) => {
    if (blockIndex === 0) {
      parsed.push({ kind: "passthrough", content: block });
      return;
    }

    const lines = block.split("\n");
    const first = lines[0] ?? "";
    if (isPassthroughHeaderBlock(first) || isNoteBlock(first)) {
      parsed.push({ kind: "passthrough", content: block });
      return;
    }

    let timingIdx = -1;
    for (let i = 0; i < Math.min(lines.length, 2); i++) {
      if (TIMING_LINE_RE.test((lines[i] ?? "").trim())) {
        timingIdx = i;
        break;
      }
    }
    if (timingIdx === -1) {
      parsed.push({ kind: "passthrough", content: block });
      return;
    }

    const identifier = timingIdx > 0 ? (lines[timingIdx - 1] ?? "").trim() || null : null;
    parsed.push({
      kind: "cue",
      cue: {
        identifier,
        timing: (lines[timingIdx] ?? "").trim(),
        text: lines
          .slice(timingIdx + 1)
          .join("\n")
          .trim(),
      },
    });
  });

  return parsed;
}

export function serializeWebVttBlocks(blocks: readonly WebVttBlock[]): string {
  const parts = blocks.map((block) => {
    if (block.kind === "passthrough") return block.content;
    const { identifier, timing, text } = block.cue;
    return `${identifier ? `${identifier}\n` : ""}${timing}\n${text}`;
  });
  return `${parts.join("\n\n")}\n`;
}

export function parseVttDocument(
  rawText: string,
  filename: string,
  fileSizeBytes: number,
  options?: { maxBatchChars?: number; maxBatchSegments?: number },
): ParsedDocument {
  const blocks = parseWebVttBlocks(rawText);

  const translatableIndices: number[] = [];
  const translatableTexts: string[] = [];
  blocks.forEach((block, idx) => {
    if (block.kind === "cue" && block.cue.text.trim()) {
      translatableIndices.push(idx);
      translatableTexts.push(block.cue.text);
    }
  });

  if (translatableTexts.length === 0) {
    throw new Error("No valid WebVTT subtitle cues were found in this file.");
  }

  const batches = groupSegmentsIntoBatches(
    translatableTexts,
    options?.maxBatchChars ?? DEFAULT_BATCH_MAX_CHARS,
    options?.maxBatchSegments ?? DEFAULT_BATCH_MAX_SEGMENTS,
  );

  const chunks: DocumentTranslationChunk[] = batches.map((segments) => ({
    kind: "batch",
    segments,
  }));

  const sourceChars = translatableTexts.reduce((sum, text) => sum + text.length, 0);
  const preservedBlocks = blocks.filter((block) => block.kind === "passthrough").length;

  return {
    format: "vtt",
    filename,
    fileSizeBytes,
    sourcePreview: serializeWebVttBlocks(blocks),
    previewIsMarkdown: false,
    stats: {
      sourceChars,
      unitCount: translatableTexts.length,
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

      const rebuiltBlocks: WebVttBlock[] = blocks.map((block) =>
        block.kind === "cue" ? { kind: "cue", cue: { ...block.cue } } : block,
      );
      translatableIndices.forEach((blockIdx, i) => {
        const targetBlock = rebuiltBlocks[blockIdx];
        const translatedText = flatTranslated[i];
        if (targetBlock?.kind === "cue" && translatedText !== undefined) {
          // WebVTT does not allow "-->" in cue text
          targetBlock.cue.text = toCueText(translatedText).replaceAll("-->", "--&gt;");
        }
      });

      const output = serializeWebVttBlocks(rebuiltBlocks);
      return {
        filename: buildTranslatedFilename(filename, targetLang, ".vtt"),
        mimeType: "text/vtt;charset=utf-8",
        outputExtension: ".vtt",
        data: output,
        previewText: output,
        previewIsMarkdown: false,
        translatedChars: output.length,
      };
    },
  };
}
