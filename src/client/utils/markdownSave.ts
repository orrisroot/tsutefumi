import { triggerBlobDownload } from "./download";

export type DirectSaveVariant = "translation" | "bilingual" | "detailed";

export interface DirectMarkdownLabels {
  docTitle: string;
  translationHeading: string;
  sourceHeading: string;
  metaLang: string;
  metaTone: string;
  metaModel: string;
  metaSavedAt: string;
}

export interface BuildDirectMarkdownParams {
  variant: DirectSaveVariant;
  translatedText: string;
  sourceText: string;
  sourceLangLabel: string;
  targetLangLabel: string;
  toneLabel: string;
  modelLabel?: string;
  labels: DirectMarkdownLabels;
  savedAt?: Date;
}

const OUTER_MD_FENCE_OPEN_RE = /^(`{3,}|~{3,})\s*(?:markdown|md|mkd)\s*$/i;
const INNER_FENCE_OPEN_RE = /^(`{3,}|~{3,})\s*\S/;
const UNSAFE_FILENAME_CHARS_RE = /[<>:"/\\|?*]/g;
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function stripControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      out += input[i];
    }
  }
  return out;
}

/**
 * Unwraps an accidental outer ```markdown ... ``` fence emitted by an LLM around the entire
 * document, while leaving internal code blocks and normal Markdown untouched.
 */
export function unwrapOuterMarkdownFence(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const normalized = trimmed.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length < 3) return trimmed;

  const openMatch = OUTER_MD_FENCE_OPEN_RE.exec(lines[0] ?? "");
  if (!openMatch?.[1]) return trimmed;

  const fenceToken = openMatch[1];
  const fenceChar = fenceToken[0];
  const fenceLen = fenceToken.length;
  const closeRe = new RegExp(`^${fenceChar === "`" ? "`" : "~"}{${fenceLen},}\\s*$`);

  const lastLine = lines[lines.length - 1] ?? "";
  if (!closeRe.test(lastLine)) return trimmed;

  // Ensure the outer fence wasn't already closed in the middle (while allowing balanced inner code blocks).
  let innerFence: { char: string; len: number } | null = null;
  for (let i = 1; i < lines.length - 1; i++) {
    const line = lines[i] ?? "";
    if (innerFence) {
      const innerCloseRe = new RegExp(
        `^${innerFence.char === "`" ? "`" : "~"}{${innerFence.len},}\\s*$`,
      );
      if (innerCloseRe.test(line)) {
        innerFence = null;
      }
      continue;
    }

    const innerOpen = INNER_FENCE_OPEN_RE.exec(line);
    if (innerOpen?.[1]) {
      innerFence = { char: innerOpen[1][0], len: innerOpen[1].length };
      continue;
    }

    if (closeRe.test(line)) {
      return trimmed;
    }
  }

  if (innerFence) {
    return trimmed;
  }

  return lines.slice(1, -1).join("\n").trim();
}

function formatTimestampSlug(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    "-",
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join("");
}

function formatReadableTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function buildDirectMarkdown({
  variant,
  translatedText,
  sourceText,
  sourceLangLabel,
  targetLangLabel,
  toneLabel,
  modelLabel = "",
  labels,
  savedAt = new Date(),
}: BuildDirectMarkdownParams): string {
  const cleanTranslated = translatedText.trim();
  const cleanSource = sourceText.trim();

  if (variant === "translation") {
    return cleanTranslated ? `${cleanTranslated}\n` : "";
  }

  if (variant === "bilingual") {
    const sections: string[] = [];
    if (cleanTranslated) {
      sections.push(`## ${labels.translationHeading}\n\n${cleanTranslated}`);
    }
    if (cleanSource) {
      sections.push(`## ${labels.sourceHeading}\n\n${cleanSource}`);
    }
    return sections.length > 0 ? `${sections.join("\n\n---\n\n")}\n` : "";
  }

  // "detailed"
  const lines: string[] = [`# ${labels.docTitle}`, ""];
  lines.push(`- **${labels.metaLang}**: ${sourceLangLabel} → ${targetLangLabel}`);
  if (toneLabel) {
    lines.push(`- **${labels.metaTone}**: ${toneLabel}`);
  }
  if (modelLabel.trim()) {
    lines.push(`- **${labels.metaModel}**: \`${modelLabel.trim()}\``);
  }
  lines.push(`- **${labels.metaSavedAt}**: ${formatReadableTimestamp(savedAt)}`);
  lines.push("");

  if (cleanTranslated) {
    lines.push(`## ${labels.translationHeading}`, "", cleanTranslated, "");
  }
  if (cleanSource) {
    lines.push(`## ${labels.sourceHeading}`, "", cleanSource, "");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

const MAX_FILENAME_HEADING_SCAN_CHARS = 1000;

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_~]+/g, "")
    .replace(/\s+#+\s*$/, "")
    .trim();
}

function sanitizeFilenameBase(raw: string): string {
  return stripControlChars(raw)
    .replace(UNSAFE_FILENAME_CHARS_RE, " ")
    .replace(/\s+/g, "-")
    .replace(/^[.\-_]+|[.\-_]+$/g, "")
    .slice(0, 48)
    .replace(/[.\-_]+$/g, "");
}

export function suggestMarkdownFilename(
  content: string,
  prefix = "tsutefumi",
  now = new Date(),
): string {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < Math.min(lines.length, 10); i++) {
    const line = (lines[i] ?? "").trim();
    if (!line) continue;
    const match = /^#{1,3}\s+(.+)$/.exec(line);
    if (match?.[1]) {
      // The slug keeps at most 48 characters: cap the text first, since the inline-Markdown
      // regexes can take quadratic time on one very long crafted heading line.
      const slug = sanitizeFilenameBase(
        stripInlineMarkdown(match[1].slice(0, MAX_FILENAME_HEADING_SCAN_CHARS)),
      );
      if (slug) {
        return `${slug}.md`;
      }
    }
    // Stop scanning once we hit substantial non-heading body text
    if (!line.startsWith("---")) break;
  }

  return `${prefix}-${formatTimestampSlug(now)}.md`;
}

export function normalizeMarkdownFilename(raw: string, fallback: string): string {
  const cleaned = stripControlChars(raw)
    .trim()
    .replace(UNSAFE_FILENAME_CHARS_RE, "")
    .replace(/\s+/g, "-")
    .replace(/^\.+/, "")
    .replace(/\.+$/, "");

  const stemCheck = cleaned.replace(/\.(?:md|markdown|txt)$/i, "");
  if (!cleaned || !stemCheck || WINDOWS_RESERVED_NAME_RE.test(stemCheck)) {
    return fallback.endsWith(".md") ? fallback : `${fallback}.md`;
  }

  if (/\.(?:md|markdown|txt)$/i.test(cleaned)) {
    return cleaned;
  }
  return `${cleaned}.md`;
}

export function downloadMarkdownFile(content: string, filename: string): void {
  const normalized = normalizeMarkdownFilename(filename, "tsutefumi.md");
  triggerBlobDownload({
    data: content,
    mimeType: "text/markdown;charset=utf-8",
    filename: normalized,
    revokeDelayMs: 1000,
  });
}
