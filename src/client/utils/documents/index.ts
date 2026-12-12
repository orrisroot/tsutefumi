import { MAX_SOURCE_TEXT_CHARS } from "../../../shared/constants.ts";
import { ApiError } from "../../api/client";
import { triggerBlobDownload } from "../download";
import {
  buildSegmentBatchInstruction,
  createBatchMarkerNonce,
  decodeSegmentBatch,
  encodeSegmentBatch,
  splitTextIntoChunks,
} from "./chunking";
import { parseDocxDocument } from "./docxDoc";
import { parseHtmlDocument } from "./htmlDoc";
import { parseMarkdownDocument } from "./markdownDoc";
import { parsePdfDocument } from "./pdfDoc";
import { parsePlainTextDocument } from "./plainTextDoc";
import { parsePoDocument } from "./poDoc";
import { parsePptxDocument } from "./pptxDoc";
import { parseSrtDocument } from "./srtDoc";
import {
  type DocumentTranslationOutput,
  type DocumentTranslationProgress,
  detectDocumentFormat,
  formatFileSize,
  MAX_DOCUMENT_FILE_BYTES,
  type ParsedDocument,
  SUPPORTED_DOCUMENT_EXTENSIONS,
} from "./types";
import { parseVttDocument } from "./vttDoc";
import { parseXliffDocument } from "./xliffDoc";
import { parseXlsxDocument } from "./xlsxDoc";

export {
  buildTranslatedFilename,
  DOCUMENT_ACCEPT_ATTRIBUTE,
  type DocumentFormat,
  type DocumentStats,
  type DocumentTranslationOutput,
  type DocumentTranslationProgress,
  detectDocumentFormat,
  formatFileSize,
  MAX_DOCUMENT_FILE_BYTES,
  type ParsedDocument,
  SUPPORTED_DOCUMENT_EXTENSIONS,
} from "./types";

export async function parseDocumentFile(file: File): Promise<ParsedDocument> {
  if (file.size > MAX_DOCUMENT_FILE_BYTES) {
    throw new Error(
      `File size (${formatFileSize(file.size)}) exceeds the ${formatFileSize(MAX_DOCUMENT_FILE_BYTES)} limit.`,
    );
  }

  const format = detectDocumentFormat(file.name);
  if (!format) {
    throw new Error(
      `Unsupported file format. Supported formats: ${SUPPORTED_DOCUMENT_EXTENSIONS.join(", ")}.`,
    );
  }

  switch (format) {
    case "md": {
      const text = await file.text();
      const doc = parseMarkdownDocument(text, file.name, file.size);
      if (doc.chunks.length === 0) {
        throw new Error("No translatable text was found in this Markdown file.");
      }
      return doc;
    }
    case "txt": {
      const text = await file.text();
      const doc = parsePlainTextDocument(text, file.name, file.size);
      if (doc.chunks.length === 0) {
        throw new Error("This text file is empty.");
      }
      return doc;
    }
    case "srt": {
      const text = await file.text();
      return parseSrtDocument(text, file.name, file.size);
    }
    case "vtt": {
      const text = await file.text();
      return parseVttDocument(text, file.name, file.size);
    }
    case "html": {
      const text = await file.text();
      return parseHtmlDocument(text, file.name, file.size);
    }
    case "po": {
      const text = await file.text();
      return parsePoDocument(text, file.name, file.size);
    }
    case "xliff": {
      const text = await file.text();
      return parseXliffDocument(text, file.name, file.size);
    }
    case "docx": {
      const bytes = new Uint8Array(await file.arrayBuffer());
      return parseDocxDocument(bytes, file.name);
    }
    case "pptx": {
      const bytes = new Uint8Array(await file.arrayBuffer());
      return parsePptxDocument(bytes, file.name);
    }
    case "xlsx": {
      const bytes = new Uint8Array(await file.arrayBuffer());
      return parseXlsxDocument(bytes, file.name);
    }
    case "pdf": {
      const bytes = new Uint8Array(await file.arrayBuffer());
      return parsePdfDocument(bytes, file.name);
    }
  }
}

export interface TranslateChunkFnParams {
  text: string;
  extraInstruction?: string;
  onDelta?: (accumulatedText: string) => void;
  signal?: AbortSignal;
}

export interface TranslateDocumentParams {
  doc: ParsedDocument;
  targetLang: string;
  translateChunk: (params: TranslateChunkFnParams) => Promise<string>;
  onProgress?: (progress: DocumentTranslationProgress) => void;
  initialCompletedChunks?: ReadonlyArray<string | string[]>;
  onChunkCompleted?: (completedChunks: ReadonlyArray<string | string[]>) => void;
  signal?: AbortSignal;
}

const MAX_LIVE_PREVIEW_CHARS = 24_000;

function boundLivePreview(text: string): string {
  if (text.length <= MAX_LIVE_PREVIEW_CHARS) {
    return text;
  }
  return `…\n\n${text.slice(-MAX_LIVE_PREVIEW_CHARS)}`;
}

function buildPartialPreview(completedResults: ReadonlyArray<string | string[]>): string {
  const parts: string[] = [];
  for (const item of completedResults) {
    if (Array.isArray(item)) {
      parts.push(item.join("\n\n"));
    } else if (item) {
      parts.push(item);
    }
  }
  return boundLivePreview(parts.join("\n\n"));
}

function sanitizeInitialCompletedChunks(
  doc: ParsedDocument,
  initialCompletedChunks?: ReadonlyArray<string | string[]>,
): Array<string | string[]> {
  if (!initialCompletedChunks || initialCompletedChunks.length === 0) {
    return [];
  }
  const restored: Array<string | string[]> = [];
  const limit = Math.min(initialCompletedChunks.length, doc.chunks.length);
  for (let i = 0; i < limit; i++) {
    const chunk = doc.chunks[i];
    const entry = initialCompletedChunks[i];
    if (!chunk || entry === undefined) break;
    if (chunk.kind === "text") {
      if (typeof entry !== "string") break;
      restored.push(entry);
    } else {
      if (
        !Array.isArray(entry) ||
        entry.length !== chunk.segments.length ||
        !entry.every((item) => typeof item === "string")
      ) {
        break;
      }
      restored.push([...entry]);
    }
  }
  return restored;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Document translation aborted.", "AbortError");
  }
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Document translation aborted.", "AbortError"));
      return;
    }
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(new DOMException("Document translation aborted.", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function runChunkWithRateLimitRetry(
  translateChunk: (params: TranslateChunkFnParams) => Promise<string>,
  params: TranslateChunkFnParams,
  maxRetries = 2,
): Promise<string> {
  let attempt = 0;
  while (true) {
    try {
      return await translateChunk(params);
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.status === 429 &&
        attempt < maxRetries &&
        !params.signal?.aborted
      ) {
        const retrySec = Math.min(Math.max(err.retryAfterSeconds ?? 5, 1), 65);
        attempt += 1;
        await sleepAbortable(retrySec * 1000, params.signal);
        continue;
      }
      throw err;
    }
  }
}

async function translateSingleTextSafely(
  translateChunk: (params: TranslateChunkFnParams) => Promise<string>,
  text: string,
  signal: AbortSignal | undefined,
  onDelta?: (accumulatedText: string) => void,
): Promise<string> {
  if (text.length <= MAX_SOURCE_TEXT_CHARS) {
    return runChunkWithRateLimitRetry(translateChunk, { text, signal, onDelta });
  }
  const pieces = splitTextIntoChunks(text, MAX_SOURCE_TEXT_CHARS);
  const translatedParts: string[] = [];
  for (const piece of pieces) {
    throwIfAborted(signal);
    const part = await runChunkWithRateLimitRetry(translateChunk, { text: piece, signal });
    translatedParts.push(part);
    onDelta?.(translatedParts.join("\n\n"));
  }
  return translatedParts.join("\n\n");
}

/**
 * Translate a parsed document chunk-by-chunk using the provided streaming
 * translator callback. Batched segment chunks automatically fall back to
 * per-segment translation if an LLM alters any segment delimiter marker.
 */
export async function translateParsedDocument({
  doc,
  targetLang,
  translateChunk,
  onProgress,
  initialCompletedChunks,
  onChunkCompleted,
  signal,
}: TranslateDocumentParams): Promise<DocumentTranslationOutput> {
  const totalChunks = doc.chunks.length;
  const translatedChunks = sanitizeInitialCompletedChunks(doc, initialCompletedChunks);
  const startIndex = translatedChunks.length;

  onProgress?.({
    completedChunks: startIndex,
    totalChunks,
    activeChunkStreamingText: "",
    partialPreview: buildPartialPreview(translatedChunks),
  });

  for (let i = startIndex; i < totalChunks; i++) {
    throwIfAborted(signal);
    const chunk = doc.chunks[i];
    if (!chunk) continue;

    const previewPrefix = buildPartialPreview(translatedChunks);

    if (chunk.kind === "text") {
      const translated = await translateSingleTextSafely(
        translateChunk,
        chunk.text,
        signal,
        (streamingText) => {
          onProgress?.({
            completedChunks: i,
            totalChunks,
            activeChunkStreamingText: streamingText,
            partialPreview: boundLivePreview(
              previewPrefix ? `${previewPrefix}\n\n${streamingText}` : streamingText,
            ),
          });
        },
      );
      throwIfAborted(signal);
      translatedChunks.push(translated);
    } else if (chunk.segments.length === 1) {
      const onlySegment = chunk.segments[0] ?? "";
      const translated = await translateSingleTextSafely(
        translateChunk,
        onlySegment,
        signal,
        (streamingText) => {
          onProgress?.({
            completedChunks: i,
            totalChunks,
            activeChunkStreamingText: streamingText,
            partialPreview: boundLivePreview(
              previewPrefix ? `${previewPrefix}\n\n${streamingText}` : streamingText,
            ),
          });
        },
      );
      throwIfAborted(signal);
      translatedChunks.push([translated]);
    } else {
      const batchNonce = createBatchMarkerNonce();
      const encodedBatch = encodeSegmentBatch(chunk.segments, batchNonce);
      const rawBatchOutput =
        encodedBatch.length <= MAX_SOURCE_TEXT_CHARS
          ? await runChunkWithRateLimitRetry(translateChunk, {
              text: encodedBatch,
              extraInstruction: buildSegmentBatchInstruction(batchNonce),
              signal,
              onDelta: (streamingText) => {
                const cleanDisplay = streamingText
                  .replace(/\[\[\[\/?SEG_(?:[0-9a-f]+_)?\d+\]\]\]/gi, "")
                  .replace(/\n{3,}/g, "\n\n")
                  .trim();
                onProgress?.({
                  completedChunks: i,
                  totalChunks,
                  activeChunkStreamingText: cleanDisplay,
                  partialPreview: boundLivePreview(
                    previewPrefix
                      ? cleanDisplay
                        ? `${previewPrefix}\n\n${cleanDisplay}`
                        : previewPrefix
                      : cleanDisplay,
                  ),
                });
              },
            })
          : "";
      throwIfAborted(signal);

      let decoded = rawBatchOutput
        ? decodeSegmentBatch(rawBatchOutput, chunk.segments.length, batchNonce)
        : null;
      if (!decoded) {
        // Safe per-segment fallback when the model did not preserve batch delimiters or batch was oversized
        decoded = [];
        for (const seg of chunk.segments) {
          throwIfAborted(signal);
          const translatedSeg = await translateSingleTextSafely(translateChunk, seg, signal);
          decoded.push(translatedSeg);
        }
      }
      translatedChunks.push(decoded);
    }

    onChunkCompleted?.(translatedChunks.slice());

    onProgress?.({
      completedChunks: i + 1,
      totalChunks,
      activeChunkStreamingText: "",
      partialPreview: buildPartialPreview(translatedChunks),
    });
  }

  throwIfAborted(signal);
  return doc.rebuild(translatedChunks, targetLang);
}

export function triggerDocumentDownload(output: DocumentTranslationOutput): void {
  triggerBlobDownload({
    data: output.data,
    mimeType: output.mimeType,
    filename: output.filename,
  });
}
