export type DocumentFormat =
  | "md"
  | "txt"
  | "docx"
  | "pdf"
  | "srt"
  | "vtt"
  | "pptx"
  | "xlsx"
  | "html"
  | "po"
  | "xliff";

export const SUPPORTED_DOCUMENT_EXTENSIONS = [
  ".md",
  ".markdown",
  ".txt",
  ".docx",
  ".pdf",
  ".srt",
  ".vtt",
  ".pptx",
  ".xlsx",
  ".html",
  ".htm",
  ".po",
  ".xliff",
  ".xlf",
] as const;

export const DOCUMENT_ACCEPT_ATTRIBUTE = SUPPORTED_DOCUMENT_EXTENSIONS.join(",");

/** Maximum uploaded file size (10 MB) to keep browser parsing responsive and safe. */
export const MAX_DOCUMENT_FILE_BYTES = 10 * 1024 * 1024;

export interface DocumentStats {
  sourceChars: number;
  unitCount: number;
  chunkCount: number;
  preservedBlocks?: number;
  pageCount?: number;
}

export interface DocumentTranslationProgress {
  completedChunks: number;
  totalChunks: number;
  activeChunkStreamingText: string;
  partialPreview: string;
}

export interface DocumentTranslationOutput {
  filename: string;
  mimeType: string;
  outputExtension: string;
  data: string | Uint8Array;
  previewText: string;
  previewIsMarkdown: boolean;
  translatedChars: number;
}

export interface TextChunkItem {
  kind: "text";
  text: string;
}

export interface BatchChunkItem {
  kind: "batch";
  segments: string[];
}

export type DocumentTranslationChunk = TextChunkItem | BatchChunkItem;

export interface ParsedDocument {
  format: DocumentFormat;
  filename: string;
  fileSizeBytes: number;
  sourcePreview: string;
  previewIsMarkdown: boolean;
  stats: DocumentStats;
  chunks: DocumentTranslationChunk[];
  rebuild: (
    translatedChunks: Array<string | string[]>,
    targetLang: string,
  ) => Promise<DocumentTranslationOutput>;
}

export function detectDocumentFormat(filename: string): DocumentFormat | null {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "md";
  if (lower.endsWith(".txt")) return "txt";
  if (lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".srt")) return "srt";
  if (lower.endsWith(".vtt")) return "vtt";
  if (lower.endsWith(".pptx")) return "pptx";
  if (lower.endsWith(".xlsx")) return "xlsx";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  if (lower.endsWith(".po")) return "po";
  if (lower.endsWith(".xliff") || lower.endsWith(".xlf")) return "xliff";
  return null;
}

const UNSAFE_FILENAME_CHARS_RE = /[<>:"/\\|?*]/g;

function stripFilenameControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      out += input[i];
    }
  }
  return out;
}

export function buildTranslatedFilename(
  originalFilename: string,
  targetLang: string,
  outputExtension: string,
): string {
  const cleaned = stripFilenameControlChars(originalFilename)
    .trim()
    .replace(UNSAFE_FILENAME_CHARS_RE, "")
    .replace(/^\.+/, "");
  const sanitizedName = cleaned || "document";
  const lastDot = sanitizedName.lastIndexOf(".");
  const rawStem = lastDot > 0 ? sanitizedName.slice(0, lastDot) : sanitizedName;
  const stem = rawStem.replace(/\.+$/, "") || "document";
  const safeLang = targetLang.replace(/[^A-Za-z0-9_-]/g, "") || "translated";
  const ext = outputExtension.startsWith(".") ? outputExtension : `.${outputExtension}`;
  return `${stem}.${safeLang}${ext}`;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
