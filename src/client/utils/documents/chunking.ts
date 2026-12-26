export const DEFAULT_TEXT_CHUNK_CHARS = 3000;
export const DEFAULT_BATCH_MAX_CHARS = 2200;
export const DEFAULT_BATCH_MAX_SEGMENTS = 18;

export const SEGMENT_BATCH_INSTRUCTION =
  "Preserve every [[[SEG_N]]] and [[[/SEG_N]]] marker verbatim in the exact same order; translate only the text between each marker pair.";

export function createBatchMarkerNonce(): string {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(3);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return Math.floor(Math.random() * 0xffffff)
    .toString(16)
    .padStart(6, "0");
}

function markerPrefix(nonce?: string): string {
  const clean = (nonce ?? "").replace(/[^0-9a-f]/gi, "").slice(0, 8);
  return clean ? `SEG_${clean}_` : "SEG_";
}

export function buildSegmentBatchInstruction(nonce?: string): string {
  const prefix = markerPrefix(nonce);
  return `Preserve every [[[${prefix}N]]] and [[[/${prefix}N]]] marker verbatim in the exact same order; translate only the text between each marker pair.`;
}

/**
 * Split a long plain-text block into chunks of at most `maxChars` while
 * preferring paragraph, line, sentence, or whitespace boundaries.
 */
export function splitTextIntoChunks(text: string, maxChars = DEFAULT_TEXT_CHUNK_CHARS): string[] {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.trim()) return [];
  if (normalized.length <= maxChars) return [normalized];

  const paragraphs = normalized.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = "";

  const pushOversized = (block: string) => {
    let rest = block;
    while (rest.length > maxChars) {
      const window = rest.slice(0, maxChars);
      let splitAt = -1;

      const lastNewline = window.lastIndexOf("\n");
      if (lastNewline >= Math.floor(maxChars * 0.4)) {
        splitAt = lastNewline + 1;
      }

      if (splitAt === -1) {
        for (let i = window.length - 1; i >= Math.floor(maxChars * 0.4); i--) {
          const ch = window[i];
          if (ch === "." || ch === "!" || ch === "?" || ch === "。" || ch === "！" || ch === "？") {
            splitAt = i + 1;
            break;
          }
        }
      }

      if (splitAt === -1) {
        const lastSpace = window.lastIndexOf(" ");
        if (lastSpace >= Math.floor(maxChars * 0.4)) {
          splitAt = lastSpace + 1;
        }
      }

      if (splitAt === -1) {
        // Never between the two halves of an emoji or a rare kanji
        const splitsPair = maxChars > 1 && (rest.codePointAt(maxChars - 1) ?? 0) > 0xffff;
        splitAt = splitsPair ? maxChars - 1 : maxChars;
      }

      chunks.push(rest.slice(0, splitAt).trimEnd());
      rest = rest.slice(splitAt).replace(/^\n+/, "");
    }
    if (rest.trim()) {
      chunks.push(rest);
    }
  };

  for (const para of paragraphs) {
    if (para.length > maxChars) {
      if (current.trim()) {
        chunks.push(current);
        current = "";
      }
      pushOversized(para);
      continue;
    }

    const candidate = current ? `${current}\n\n${para}` : para;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current.trim()) chunks.push(current);
      current = para;
    }
  }

  if (current.trim()) {
    chunks.push(current);
  }

  return chunks;
}

/**
 * Group an array of discrete segments (e.g. SRT cues or DOCX paragraphs) into
 * bounded batches so context is shared across nearby segments without hitting
 * rate limits or output token caps.
 */
export function groupSegmentsIntoBatches(
  segments: readonly string[],
  maxChars = DEFAULT_BATCH_MAX_CHARS,
  maxSegments = DEFAULT_BATCH_MAX_SEGMENTS,
): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let currentChars = 0;

  for (const seg of segments) {
    const overhead = 28; // marker pair overhead
    const segLen = seg.length + overhead;
    if (current.length > 0 && (current.length >= maxSegments || currentChars + segLen > maxChars)) {
      batches.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(seg);
    currentChars += segLen;
  }

  if (current.length > 0) {
    batches.push(current);
  }

  return batches;
}

export function encodeSegmentBatch(segments: readonly string[], nonce?: string): string {
  const prefix = markerPrefix(nonce);
  return segments
    .map((seg, idx) => `[[[${prefix}${idx}]]]\n${seg}\n[[[/${prefix}${idx}]]]`)
    .join("\n\n");
}

/**
 * Parse a batched LLM response back into individual segments.
 * Returns null if any expected marker is missing or duplicated so the caller
 * can safely fall back to per-segment translation.
 */
export function decodeSegmentBatch(
  output: string,
  expectedCount: number,
  nonce?: string,
): string[] | null {
  if (expectedCount <= 0) return [];
  const prefix = markerPrefix(nonce);
  const results: string[] = [];

  for (let i = 0; i < expectedCount; i++) {
    const openCount = output.match(new RegExp(`\\[\\[\\[${prefix}${i}\\]\\]\\]`, "g"))?.length ?? 0;
    const closeCount =
      output.match(new RegExp(`\\[\\[\\[/${prefix}${i}\\]\\]\\]`, "g"))?.length ?? 0;
    if (openCount !== 1 || closeCount !== 1) {
      return null;
    }

    const pattern = new RegExp(
      `\\[\\[\\[${prefix}${i}\\]\\]\\]\\r?\\n?([\\s\\S]*?)\\r?\\n?\\[\\[\\[/${prefix}${i}\\]\\]\\]`,
      "g",
    );
    const matches = Array.from(output.matchAll(pattern));
    if (matches.length !== 1) {
      return null;
    }
    const content = matches[0]?.[1] ?? "";
    results.push(content.trim());
  }

  return results;
}
