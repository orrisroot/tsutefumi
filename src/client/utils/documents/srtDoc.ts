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

export interface SrtCue {
  index: string;
  timecode: string;
  text: string;
}

const TIMECODE_RE = /^\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[,.]\d{3}(?:\s+.*)?$/;

export function parseSrtCues(rawText: string): SrtCue[] {
  const normalized = rawText
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .trim();
  if (!normalized) return [];

  const blocks = normalized.split(/\n{2,}/);
  const cues: SrtCue[] = [];

  for (const block of blocks) {
    const lines = block.split("\n");
    if (lines.length < 2) continue;

    let timecodeIdx = -1;
    for (let i = 0; i < Math.min(lines.length, 3); i++) {
      if (TIMECODE_RE.test((lines[i] ?? "").trim())) {
        timecodeIdx = i;
        break;
      }
    }
    if (timecodeIdx === -1) continue;

    const index =
      timecodeIdx > 0 && (lines[timecodeIdx - 1] ?? "").trim()
        ? (lines[timecodeIdx - 1] ?? "").trim()
        : String(cues.length + 1);
    const timecode = (lines[timecodeIdx] ?? "").trim();
    const text = lines
      .slice(timecodeIdx + 1)
      .join("\n")
      .trim();

    cues.push({ index, timecode, text });
  }

  return cues;
}

/** A translation as cue text: a blank line in it would end the cue and lose what follows. */
export function toCueText(translated: string): string {
  return translated
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .join("\n");
}

export function serializeSrtCues(cues: readonly SrtCue[]): string {
  return `${cues.map((cue) => `${cue.index}\n${cue.timecode}\n${cue.text}`).join("\n\n")}\n`;
}

export function parseSrtDocument(
  rawText: string,
  filename: string,
  fileSizeBytes: number,
  options?: { maxBatchChars?: number; maxBatchSegments?: number },
): ParsedDocument {
  const cues = parseSrtCues(rawText);
  if (cues.length === 0) {
    throw new Error("No valid SRT subtitle cues were found in this file.");
  }

  // Only translate cues that have non-empty subtitle text
  const translatableIndices: number[] = [];
  const translatableTexts: string[] = [];
  cues.forEach((cue, idx) => {
    if (cue.text.trim()) {
      translatableIndices.push(idx);
      translatableTexts.push(cue.text);
    }
  });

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

  return {
    format: "srt",
    filename,
    fileSizeBytes,
    sourcePreview: serializeSrtCues(cues),
    previewIsMarkdown: false,
    stats: {
      sourceChars,
      unitCount: translatableTexts.length,
      chunkCount: chunks.length,
      preservedBlocks: cues.length,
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

      const rebuiltCues: SrtCue[] = cues.map((cue) => ({ ...cue }));
      translatableIndices.forEach((cueIdx, i) => {
        const targetCue = rebuiltCues[cueIdx];
        const translatedText = flatTranslated[i];
        if (targetCue && translatedText !== undefined) {
          targetCue.text = toCueText(translatedText);
        }
      });

      const output = serializeSrtCues(rebuiltCues);
      return {
        filename: buildTranslatedFilename(filename, targetLang, ".srt"),
        mimeType: "application/x-subrip;charset=utf-8",
        outputExtension: ".srt",
        data: output,
        previewText: output,
        previewIsMarkdown: false,
        translatedChars: output.length,
      };
    },
  };
}
