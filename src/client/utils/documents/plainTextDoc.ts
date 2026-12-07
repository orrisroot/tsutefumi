import { DEFAULT_TEXT_CHUNK_CHARS, splitTextIntoChunks } from "./chunking";
import {
  buildTranslatedFilename,
  type DocumentTranslationChunk,
  type ParsedDocument,
} from "./types";

export function parsePlainTextDocument(
  rawText: string,
  filename: string,
  fileSizeBytes: number,
  maxChunkChars = DEFAULT_TEXT_CHUNK_CHARS,
): ParsedDocument {
  const normalized = rawText.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const pieces = splitTextIntoChunks(normalized, maxChunkChars);
  const chunks: DocumentTranslationChunk[] = pieces.map((text) => ({
    kind: "text",
    text,
  }));

  return {
    format: "txt",
    filename,
    fileSizeBytes,
    sourcePreview: normalized,
    previewIsMarkdown: false,
    stats: {
      sourceChars: normalized.trim().length,
      unitCount: pieces.length,
      chunkCount: chunks.length,
    },
    chunks,
    async rebuild(translatedChunks, targetLang) {
      const joined = translatedChunks
        .map((item) => (typeof item === "string" ? item.trim() : ""))
        .filter(Boolean)
        .join("\n\n");
      const output = joined ? `${joined}\n` : "";
      return {
        filename: buildTranslatedFilename(filename, targetLang, ".txt"),
        mimeType: "text/plain;charset=utf-8",
        outputExtension: ".txt",
        data: output,
        previewText: output,
        previewIsMarkdown: false,
        translatedChars: output.length,
      };
    },
  };
}
