import type { ClientBranding, LocalizedText } from "../../shared/types";

const NO_BRANDING: ClientBranding = { title: null, tagline: null, logo_url: null };

/** The branding data block the server embeds in index.html; the Vite dev server has none. */
export function parseBranding(json: string | null | undefined): ClientBranding {
  if (!json) return NO_BRANDING;
  try {
    return { ...NO_BRANDING, ...(JSON.parse(json) as Partial<ClientBranding>) };
  } catch {
    return NO_BRANDING;
  }
}

export const branding: ClientBranding = parseBranding(
  typeof document === "undefined" ? null : document.getElementById("branding")?.textContent,
);

/** The text for a display language, else any configured one, else the default. */
export function resolveBrandingText(
  texts: LocalizedText | null,
  locale: string,
  fallback: string,
): string {
  if (!texts) return fallback;
  return texts[locale] ?? texts[""] ?? texts.en ?? Object.values(texts)[0] ?? fallback;
}
