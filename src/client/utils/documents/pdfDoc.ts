import { parseMarkdownDocument } from "./markdownDoc";
import type { ParsedDocument } from "./types";

export interface PdfTextSpan {
  str: string;
  x: number;
  y: number;
  fontSize: number;
  hasEOL?: boolean;
}

export interface PdfReconstructedLine {
  text: string;
  y: number;
  fontSize: number;
}

/**
 * Group positioned PDF text items on a single page into visual reading lines
 * while retaining representative font sizes for heading inference.
 */
export function reconstructPdfPageLines(spans: readonly PdfTextSpan[]): PdfReconstructedLine[] {
  const nonEmpty = spans.filter((s) => s.str.length > 0);
  if (nonEmpty.length === 0) return [];

  const lines: Array<{ y: number; fontSize: number; parts: PdfTextSpan[] }> = [];

  for (const span of nonEmpty) {
    const tolerance = Math.max(2.5, span.fontSize * 0.45);
    const current = lines[lines.length - 1];
    if (current && Math.abs(current.y - span.y) <= tolerance) {
      current.parts.push(span);
      current.fontSize = Math.max(current.fontSize, span.fontSize);
    } else {
      lines.push({
        y: span.y,
        fontSize: span.fontSize || 12,
        parts: [span],
      });
    }
  }

  return lines
    .map((line) => {
      const sorted = [...line.parts].sort((a, b) => a.x - b.x);
      let combined = "";
      for (const part of sorted) {
        if (!combined) {
          combined = part.str;
          continue;
        }
        const prevChar = combined[combined.length - 1] ?? "";
        const nextChar = part.str[0] ?? "";
        const needsSpace =
          !/\s/.test(prevChar) &&
          !/\s/.test(nextChar) &&
          /[A-Za-z0-9.,;:!?)]/.test(prevChar) &&
          /[A-Za-z0-9(]/.test(nextChar);
        combined += needsSpace ? ` ${part.str}` : part.str;
      }
      return {
        text: combined.replace(/\s+/g, " ").trim(),
        y: line.y,
        fontSize: line.fontSize,
      };
    })
    .filter((line) => line.text.length > 0);
}

/**
 * Convert extracted per-page lines into clean Markdown with inferred headings
 * (based on median body font size) and paragraph breaks.
 */
export function pdfPagesToMarkdown(pages: ReadonlyArray<readonly PdfReconstructedLine[]>): string {
  const allFontSizes: number[] = [];
  for (const page of pages) {
    for (const line of page) {
      if (line.fontSize > 0 && line.text.length >= 2) {
        allFontSizes.push(line.fontSize);
      }
    }
  }
  allFontSizes.sort((a, b) => a - b);
  const bodyFontSize =
    allFontSizes.length > 0 ? (allFontSizes[Math.floor(allFontSizes.length / 2)] ?? 12) : 12;

  const pageBlocks: string[] = [];

  pages.forEach((lines, pageIndex) => {
    if (lines.length === 0) return;
    const paragraphs: string[] = [];
    let currentLines: string[] = [];
    let prevY: number | null = null;
    let prevFontSize = bodyFontSize;

    const flushParagraph = () => {
      if (currentLines.length === 0) return;
      let joined = "";
      for (const l of currentLines) {
        if (!joined) {
          joined = l;
        } else if (joined.endsWith("-") && /^[a-z]/.test(l)) {
          joined = `${joined.slice(0, -1)}${l}`;
        } else {
          const prevChar = joined[joined.length - 1] ?? "";
          const nextChar = l[0] ?? "";
          const joiner =
            /[A-Za-z0-9.,;:!?)]/.test(prevChar) && /[A-Za-z0-9(]/.test(nextChar) ? " " : "";
          joined += `${joiner}${l}`;
        }
      }
      paragraphs.push(joined);
      currentLines = [];
    };

    for (const line of lines) {
      const ratio = bodyFontSize > 0 ? line.fontSize / bodyFontSize : 1;
      const isHeading = ratio >= 1.22 && line.text.length <= 120;

      if (isHeading) {
        flushParagraph();
        const level = ratio >= 1.5 ? "#" : "##";
        paragraphs.push(`${level} ${line.text}`);
        prevY = line.y;
        prevFontSize = line.fontSize;
        continue;
      }

      const verticalGap = prevY !== null ? Math.abs(prevY - line.y) : 0;
      const lineSpacingThreshold = Math.max(prevFontSize, line.fontSize) * 1.65;
      if (prevY !== null && verticalGap > lineSpacingThreshold) {
        flushParagraph();
      }

      currentLines.push(line.text);
      prevY = line.y;
      prevFontSize = line.fontSize;
    }

    flushParagraph();

    if (paragraphs.length > 0) {
      const pageBody = paragraphs.join("\n\n");
      if (pages.length > 1) {
        pageBlocks.push(`<!-- Page ${pageIndex + 1} -->\n\n${pageBody}`);
      } else {
        pageBlocks.push(pageBody);
      }
    }
  });

  return pageBlocks.join("\n\n");
}

export const MAX_PDF_PAGES = 200;

let pdfWorkerConfigured = false;

/**
 * Dynamically load `pdfjs-dist` on demand (keeping the main bundle unaffected)
 * and extract structured Markdown from a PDF binary.
 */
export async function parsePdfDocument(
  bytes: Uint8Array,
  filename: string,
): Promise<ParsedDocument> {
  const [pdfjs, workerModule] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);

  if (!pdfWorkerConfigured) {
    pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default;
    pdfWorkerConfigured = true;
  }

  const loadingTask = pdfjs.getDocument({
    data: bytes.slice(),
    useSystemFonts: true,
    // Text-only extraction does not need embedded PDF fonts loaded via browser FontFace APIs.
    disableFontFace: true,
  });

  const pdf = await loadingTask.promise;
  try {
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new Error(
        `This PDF has ${pdf.numPages} pages, which exceeds the ${MAX_PDF_PAGES}-page browser limit.`,
      );
    }
    const pages: PdfReconstructedLine[][] = [];

    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      const spans: PdfTextSpan[] = [];

      for (const item of textContent.items) {
        if (!("str" in item) || typeof item.str !== "string") continue;
        const transform = Array.isArray(item.transform) ? item.transform : [12, 0, 0, 12, 0, 0];
        const a = Number(transform[0] ?? 0);
        const b = Number(transform[1] ?? 0);
        const c = Number(transform[2] ?? 0);
        const d = Number(transform[3] ?? 0);
        const x = Number(transform[4] ?? 0);
        const y = Number(transform[5] ?? 0);
        const fontSize = Math.max(Math.hypot(a, b), Math.hypot(c, d)) || Number(item.height || 12);

        spans.push({
          str: item.str,
          x,
          y,
          fontSize,
          hasEOL: Boolean("hasEOL" in item && item.hasEOL),
        });
      }

      pages.push(reconstructPdfPageLines(spans));
      page.cleanup();
    }

    const markdown = pdfPagesToMarkdown(pages);
    if (!markdown.trim()) {
      throw new Error(
        "No selectable text was found in this PDF. Scanned image-only PDFs are not supported yet.",
      );
    }

    return parseMarkdownDocument(markdown, filename, bytes.byteLength, {
      format: "pdf",
      pageCount: pdf.numPages,
    });
  } finally {
    await pdf.cleanup();
    await loadingTask.destroy();
  }
}
