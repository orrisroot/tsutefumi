/**
 * Site branding from `branding.json`: title, tagline, logo, accent color and background images.
 * Everything is optional; an invalid entry is dropped with a warning and keeps the default.
 */

import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { ClientBranding, LocalizedText } from "../../shared/types.ts";
import { buildAccentPalette } from "./brandTheme.ts";
import type { StructuredLogger } from "./logger.ts";
import { hasControlChars } from "./providerConfig.ts";

const MAX_TITLE_CHARS = 60;
const MAX_TAGLINE_CHARS = 120;
const MAX_LOGO_BYTES = 1024 * 1024;
const MAX_BACKGROUND_BYTES = 5 * 1024 * 1024;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const LANGUAGE_RE = /^[a-z]{2,3}$/;

/** Allowed image types. Nothing else in the configuration directory can be served. */
const IMAGE_TYPES: Readonly<Record<string, string>> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};

export type BrandingImageName = "logo" | "background-light" | "background-dark";

export interface BrandingImage {
  path: string;
  size: number;
  mtimeMs: number;
}

export interface Branding {
  title: LocalizedText | null;
  tagline: LocalizedText | null;
  color: string | null;
  images: Readonly<Partial<Record<BrandingImageName, BrandingImage>>>;
}

type Warn = (message: string) => void;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseText(raw: unknown, field: string, maxChars: number, warn: Warn): string | null {
  const text = typeof raw === "string" ? raw.trim() : null;
  if (text === null || text.length > maxChars || hasControlChars(text)) {
    warn(`Ignoring ${field}: use one line of text with up to ${maxChars} characters.`);
    return null;
  }
  return text;
}

function parseLocalizedText(
  raw: unknown,
  name: string,
  maxChars: number,
  warn: Warn,
): LocalizedText | null {
  if (raw === undefined) return null;
  const entries = isRecord(raw) ? Object.entries(raw) : [["", raw] as const];
  const texts: Record<string, string> = {};
  for (const [language, value] of entries) {
    if (language && !LANGUAGE_RE.test(language)) {
      warn(`Ignoring ${name}.${JSON.stringify(language)}: use a language code such as "en".`);
      continue;
    }
    const text = parseText(value, language ? `${name}.${language}` : name, maxChars, warn);
    if (text !== null) texts[language] = text;
  }
  return Object.keys(texts).length > 0 ? texts : null;
}

/** Like other localized text, without empty entries: they would leave the page without a name. */
function parseTitle(raw: unknown, warn: Warn): LocalizedText | null {
  const texts = parseLocalizedText(raw, "title", MAX_TITLE_CHARS, warn);
  const named = Object.entries(texts ?? {}).filter(([, text]) => text !== "");
  return named.length > 0 ? Object.fromEntries(named) : null;
}

function resolveImagePath(raw: unknown, field: string, dir: string, warn: Warn): string | null {
  if (raw === undefined) return null;
  const name = typeof raw === "string" ? raw.trim() : "";
  const resolved = path.resolve(dir, name);
  if (
    !name ||
    name.includes("\0") ||
    !resolved.startsWith(dir.endsWith(path.sep) ? dir : `${dir}${path.sep}`)
  ) {
    warn(`Ignoring ${field}: use the name of a file next to branding.json.`);
    return null;
  }
  if (!(path.extname(resolved).toLowerCase() in IMAGE_TYPES)) {
    warn(`Ignoring ${field}: use an SVG, PNG, WebP or JPEG file.`);
    return null;
  }
  return resolved;
}

interface BrandingFile {
  title: LocalizedText | null;
  tagline: LocalizedText | null;
  color: string | null;
  imagePaths: Partial<Record<BrandingImageName, string>>;
}

const EMPTY_FILE: BrandingFile = { title: null, tagline: null, color: null, imagePaths: {} };

function parseBrandingFile(raw: unknown, dir: string, warn: Warn): BrandingFile {
  if (!isRecord(raw)) {
    warn("Ignoring the branding file: it must be a JSON object.");
    return EMPTY_FILE;
  }
  const section = (value: unknown, field: string): Record<string, unknown> => {
    if (value === undefined) return {};
    if (isRecord(value)) return value;
    warn(`Ignoring ${field}: it must be an object.`);
    return {};
  };
  const theme = section(raw.theme, "theme");
  const background = section(theme.background, "theme.background");

  let color: string | null = null;
  if (typeof theme.color === "string" && COLOR_RE.test(theme.color.trim())) {
    color = theme.color.trim().toLowerCase();
  } else if (theme.color !== undefined) {
    warn('Ignoring theme.color: use the form "#2563eb".');
  }

  const imagePaths: BrandingFile["imagePaths"] = {};
  const images: [BrandingImageName, string, unknown][] = [
    ["logo", "logo", raw.logo],
    ["background-light", "theme.background.light", background.light],
    ["background-dark", "theme.background.dark", background.dark],
  ];
  for (const [name, field, value] of images) {
    const resolved = resolveImagePath(value, field, dir, warn);
    if (resolved) imagePaths[name] = resolved;
  }

  return {
    title: parseTitle(raw.title, warn),
    tagline: parseLocalizedText(raw.tagline, "tagline", MAX_TAGLINE_CHARS, warn),
    color,
    imagePaths,
  };
}

export type BrandingLoader = () => Promise<Branding | null>;

/**
 * Reads the branding file again whenever it changes. Resolves to null when there is none; a file
 * that cannot be parsed keeps the last good one.
 */
export function createBrandingLoader(
  filePath: string,
  logger?: Pick<StructuredLogger, "warn">,
): BrandingLoader {
  const dir = path.dirname(path.resolve(filePath));
  let version = "";
  let current: BrandingFile | null = null;
  const reportedImages = new Map<string, string>();
  const warn: Warn = (message) => logger?.warn("branding.config_warning", { detail: message });

  const loadImage = async (
    name: BrandingImageName,
    imagePath: string,
  ): Promise<BrandingImage | null> => {
    const maxBytes = name === "logo" ? MAX_LOGO_BYTES : MAX_BACKGROUND_BYTES;
    let problem = "it cannot be read";
    try {
      const info = await stat(imagePath);
      if (info.isFile() && info.size <= maxBytes) {
        reportedImages.delete(name);
        return { path: imagePath, size: info.size, mtimeMs: info.mtimeMs };
      }
      if (info.isFile()) problem = `it is larger than ${maxBytes / 1024 / 1024} MB`;
    } catch {
      // Reported below
    }
    // Once per problem, not once per page view
    const report = `Ignoring the ${name} image ${path.basename(imagePath)}: ${problem}.`;
    if (reportedImages.get(name) !== report) {
      reportedImages.set(name, report);
      warn(report);
    }
    return null;
  };

  return async () => {
    let nextVersion: string;
    try {
      const info = await stat(filePath);
      nextVersion = `${info.mtimeMs}-${info.size}-${info.ino}`;
    } catch {
      version = "";
      current = null;
      return null;
    }
    if (nextVersion !== version) {
      version = nextVersion;
      try {
        current = parseBrandingFile(JSON.parse(await readFile(filePath, "utf-8")), dir, warn);
      } catch {
        warn(`Failed to read or parse the branding file (${filePath}).`);
      }
    }
    if (!current) return null;

    const file = current;
    const images: Partial<Record<BrandingImageName, BrandingImage>> = {};
    for (const [name, imagePath] of Object.entries(file.imagePaths) as [
      BrandingImageName,
      string,
    ][]) {
      const image = await loadImage(name, imagePath);
      if (image) images[name] = image;
    }
    return { title: file.title, tagline: file.tagline, color: file.color, images };
  };
}

/** Matches a path such as `/branding/logo` to the image it stands for. */
export function brandingImageName(subPath: string): BrandingImageName | null {
  const name = /^\/branding\/(logo|background-light|background-dark)$/.exec(subPath)?.[1];
  return (name as BrandingImageName | undefined) ?? null;
}

function imageUrl(name: BrandingImageName, image: BrandingImage): string {
  // The version makes browsers fetch a replaced image right away
  const version = `${image.size.toString(36)}-${Math.trunc(image.mtimeMs).toString(36)}`;
  return `./branding/${name}?v=${version}`;
}

function themeCss({ color, images }: Branding): string {
  const rules: string[] = [];
  if (color) {
    const variables = Object.entries(buildAccentPalette(color))
      .map(([name, value]) => `--color-${name}:${value}`)
      .join(";");
    rules.push(`:root{${variables}}`);
  }
  const backgrounds = [
    ["html:not(.dark)", "background-light"],
    ["html.dark", "background-dark"],
  ] as const;
  for (const [scope, name] of backgrounds) {
    const image = images[name];
    if (!image) continue;
    rules.push(
      `${scope} .app-backdrop{background:url("${imageUrl(name, image)}") center/cover no-repeat}`,
    );
  }
  // The watercolor accents are green, and would cover a custom image
  if (rules.length > 0) {
    rules.push(".app-backdrop::before,.app-backdrop::after{display:none}");
  }
  return rules.join("");
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Applies the branding to index.html, so the page never shows the default look first. */
export function applyBranding(html: string, branding: Branding): string {
  const { title, tagline, images } = branding;
  const logoUrl = images.logo ? imageUrl("logo", images.logo) : null;
  let result = html;
  // The page is built as English; the client sets the title again for the display language
  const pageTitle = title && (title[""] ?? title.en ?? Object.values(title)[0]);
  if (pageTitle) {
    result = result.replace(
      /<title>[^<]*<\/title>/i,
      () => `<title>${escapeHtml(pageTitle)}</title>`,
    );
  }
  if (images.logo && logoUrl) {
    const type = IMAGE_TYPES[path.extname(images.logo.path).toLowerCase()];
    result = result
      .replace(/<link rel="icon"[^>]*>/i, `<link rel="icon" type="${type}" href="${logoUrl}" />`)
      // iOS takes PNG only; without the link it uses a picture of the page
      .replace(
        /<link rel="apple-touch-icon"[^>]*>/i,
        type === "image/png" ? `<link rel="apple-touch-icon" href="${logoUrl}" />` : "",
      );
  }

  const client: ClientBranding = { title, tagline, logo_url: logoUrl };
  // A data block: never executed, so the page's script policy does not apply to it
  const data = JSON.stringify(client).replaceAll("<", "\\u003c");
  const css = themeCss(branding);
  const head = `<script type="application/json" id="branding">${data}</script>${css ? `<style>${css}</style>` : ""}`;
  return result.replace(/<\/head>/i, () => `${head}</head>`);
}
