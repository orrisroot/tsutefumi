/**
 * Builds the page's accent palette from one brand color. Each generated shade has the hue of the
 * brand color and the luminance of the Tailwind shade it replaces, so contrast stays the same
 * whatever color is chosen.
 */

type Triple = readonly [number, number, number];

/** Tailwind's default accent shades as OKLCH lightness, chroma and hue. */
const REPLACED_SHADES: Readonly<Record<string, Triple>> = {
  "emerald-50": [0.979, 0.021, 166.113],
  "emerald-100": [0.95, 0.052, 163.051],
  "emerald-200": [0.905, 0.093, 164.15],
  "emerald-300": [0.845, 0.143, 164.978],
  "emerald-400": [0.765, 0.177, 163.223],
  "emerald-500": [0.696, 0.17, 162.48],
  "emerald-600": [0.596, 0.145, 163.225],
  "emerald-700": [0.508, 0.118, 165.612],
  "emerald-800": [0.432, 0.095, 166.913],
  "emerald-900": [0.378, 0.077, 168.94],
  "emerald-950": [0.262, 0.051, 172.552],
  "teal-50": [0.984, 0.014, 180.72],
  "teal-100": [0.953, 0.051, 180.801],
  "teal-200": [0.91, 0.096, 180.426],
  "teal-300": [0.855, 0.138, 181.071],
  "teal-400": [0.777, 0.152, 181.912],
  "teal-500": [0.704, 0.14, 182.503],
  "teal-600": [0.6, 0.118, 184.704],
  "teal-700": [0.511, 0.096, 186.391],
  "teal-800": [0.437, 0.078, 188.216],
  "teal-900": [0.386, 0.063, 188.416],
  "teal-950": [0.277, 0.046, 192.524],
};

/** Chroma of emerald-500, the shade a brand color's own chroma is matched to. */
const REFERENCE_CHROMA = 0.17;
const SEARCH_STEPS = 24;

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

function hexToLinear(hex: string): Triple {
  const channel = (start: number): number => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return [channel(1), channel(3), channel(5)];
}

function linearToHex(rgb: Triple): string {
  const channel = (raw: number): string => {
    const value = clamp01(raw);
    const encoded = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
    return Math.round(encoded * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${rgb.map(channel).join("")}`;
}

function luminance([r, g, b]: Triple): number {
  return 0.2126 * clamp01(r) + 0.7152 * clamp01(g) + 0.0722 * clamp01(b);
}

/** WCAG relative luminance of a `#rrggbb` color. */
export function relativeLuminance(hex: string): number {
  return luminance(hexToLinear(hex));
}

function linearToChromaHue([r, g, b]: Triple): { chroma: number; hue: number } {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const labA = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const labB = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { chroma: Math.hypot(labA, labB), hue: Math.atan2(labB, labA) };
}

function oklchToLinear(lightness: number, chroma: number, hue: number): Triple {
  const labA = chroma * Math.cos(hue);
  const labB = chroma * Math.sin(hue);
  const l = (lightness + 0.3963377774 * labA + 0.2158037573 * labB) ** 3;
  const m = (lightness - 0.1055613458 * labA - 0.0638541728 * labB) ** 3;
  const s = (lightness - 0.0894841775 * labA - 1.291485548 * labB) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const isInGamut = (rgb: Triple): boolean => rgb.every((v) => v >= -0.0005 && v <= 1.0005);

/** The color with this lightness and hue, its chroma lowered as far as sRGB requires. */
function fitToGamut(lightness: number, chroma: number, hue: number): Triple {
  const wanted = oklchToLinear(lightness, chroma, hue);
  if (isInGamut(wanted)) return wanted;
  let low = 0;
  let high = chroma;
  for (let i = 0; i < SEARCH_STEPS; i++) {
    const middle = (low + high) / 2;
    if (isInGamut(oklchToLinear(lightness, middle, hue))) low = middle;
    else high = middle;
  }
  return oklchToLinear(lightness, low, hue);
}

function shadeWithLuminance(target: number, chroma: number, hue: number): string {
  let low = 0;
  let high = 1;
  for (let i = 0; i < SEARCH_STEPS; i++) {
    const middle = (low + high) / 2;
    if (luminance(fitToGamut(middle, chroma, hue)) < target) low = middle;
    else high = middle;
  }
  return linearToHex(fitToGamut((low + high) / 2, chroma, hue));
}

/** Replacement colors by Tailwind color name (`emerald-500`), for a `#rrggbb` brand color. */
export function buildAccentPalette(color: string): Record<string, string> {
  const brand = linearToChromaHue(hexToLinear(color));
  return Object.fromEntries(
    Object.entries(REPLACED_SHADES).map(([name, [lightness, chroma, hue]]) => {
      const replaced = fitToGamut(lightness, chroma, (hue * Math.PI) / 180);
      const shade = shadeWithLuminance(
        luminance(replaced),
        brand.chroma * (chroma / REFERENCE_CHROMA),
        brand.hue,
      );
      return [name, shade];
    }),
  );
}
