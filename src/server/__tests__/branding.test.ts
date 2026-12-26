import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.ts";
import { loadServerConfig } from "../config.ts";
import { createBrandingLoader } from "../services/branding.ts";
import { buildAccentPalette, relativeLuminance } from "../services/brandTheme.ts";

const INDEX_HTML = `<!doctype html><html lang="en"><head>
<link rel="icon" type="image/svg+xml" href="./favicon.svg" />
<link rel="apple-touch-icon" sizes="180x180" href="./apple-touch-icon.png" />
<title>TsuteFumi</title></head><body></body></html>`;

let root: string;
let configDir: string;
const warn = vi.fn();

function setup(branding?: unknown, basePath = "") {
  if (branding !== undefined) {
    writeFileSync(
      path.join(configDir, "branding.json"),
      typeof branding === "string" ? branding : JSON.stringify(branding),
    );
  }
  const app = createApp({
    registry: { providers: [] },
    basePath,
    staticDir: path.join(root, "client"),
    loadBranding: createBrandingLoader(path.join(configDir, "branding.json"), { warn }),
  });
  const get = (url: string, headers?: Record<string, string>) =>
    app.request(`http://localhost${basePath}${url}`, { headers });
  return { get, html: async () => (await get("/")).text() };
}

const warnings = () => warn.mock.calls.map(([, fields]) => String(fields.detail)).join("\n");

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "branding-"));
  configDir = path.join(root, "config");
  mkdirSync(configDir);
  mkdirSync(path.join(root, "client"));
  writeFileSync(path.join(root, "client", "index.html"), INDEX_HTML);
  writeFileSync(path.join(configDir, "logo.svg"), "<svg/>");
  writeFileSync(path.join(configDir, "logo.png"), "png");
  writeFileSync(path.join(configDir, "light.webp"), "light");
  writeFileSync(path.join(configDir, "providers.json"), '{"api_key":"secret"}');
  warn.mockReset();
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("branding file", () => {
  it("is looked up next to the providers file unless BRANDING_FILE is set", () => {
    expect(
      loadServerConfig({ LLM_PROVIDERS_FILE: "/app/config/providers.json" }).brandingFile,
    ).toBe("/app/config/branding.json");
    expect(loadServerConfig({ BRANDING_FILE: "/etc/site.json" }).brandingFile).toBe(
      "/etc/site.json",
    );
  });

  it("leaves the page as built when there is none", async () => {
    const { get, html } = setup();
    expect(await html()).toBe(INDEX_HTML);
    expect((await get("/branding/logo")).status).toBe(404);
    expect(warn).not.toHaveBeenCalled();
  });

  it("applies the title, tagline and logo, escaping the text", async () => {
    const { get, html } = setup({
      title: "A & B </title><script>x</script>",
      tagline: { ja: "あ</script>", en: "$& a" },
      logo: "logo.svg",
    });
    const page = await html();
    expect(page).toContain("<title>A &amp; B &lt;/title&gt;&lt;script&gt;x&lt;/script&gt;</title>");
    expect(page).toMatch(/<link rel="icon" type="image\/svg\+xml" href="\.\/branding\/logo\?v=/);
    expect(page).not.toContain("apple-touch-icon");
    expect(page.match(/<\/script>/g)).toHaveLength(1);
    const data = /id="branding">(.*?)<\/script>/.exec(page)?.[1] ?? "";
    expect(JSON.parse(data)).toMatchObject({
      title: { "": "A & B </title><script>x</script>" },
      tagline: { ja: "あ</script>", en: "$& a" },
    });
    expect(page).not.toContain("<style>");

    const logo = await get("/branding/logo");
    expect(logo.headers.get("content-type")).toBe("image/svg+xml");
    expect(logo.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(await logo.text()).toBe("<svg/>");
  });

  it("loads the bundled sample without warnings", async () => {
    const sample = path.resolve("examples/branding/branding.json");
    const branding = await createBrandingLoader(sample, { warn })();
    expect(warn).not.toHaveBeenCalled();
    expect(branding?.color).toBe("#2563eb");
    expect(Object.keys(branding?.images ?? {})).toHaveLength(3);
  });

  it("accepts a title for each display language", async () => {
    const page = await setup({
      title: { ja: "社内翻訳", en: "Example Translate", fr: " " },
    }).html();
    expect(page).toContain("<title>Example Translate</title>");
    expect(page).toContain('"title":{"ja":"社内翻訳","en":"Example Translate"}');
    expect(await setup({ title: { ja: "社内翻訳" } }).html()).toContain("<title>社内翻訳</title>");
    expect(await setup({ title: "" }).html()).toContain("<title>TsuteFumi</title>");
  });

  it("uses a PNG logo as the iOS icon too, and works under a base path", async () => {
    const { get, html } = setup({ logo: "logo.png" }, "/translate");
    const page = await html();
    expect(page).toContain('<base href="/translate/" />');
    expect(page).toContain('<link rel="apple-touch-icon" href="./branding/logo?v=');
    expect((await get("/branding/logo")).status).toBe(200);
  });

  it("removes the watercolor for a color or a background, and keeps it otherwise", async () => {
    const watercolorOff = ".app-backdrop::before,.app-backdrop::after{display:none}";
    expect(await setup({ title: "T" }).html()).not.toContain(watercolorOff);

    const colored = await setup({ theme: { color: "#2563EB" } }).html();
    expect(colored).toContain("--color-emerald-600:#");
    expect(colored).toContain(watercolorOff);
    expect(colored).not.toContain("background:url");

    const { get, html } = setup({ theme: { background: { light: "light.webp" } } });
    const page = await html();
    expect(page).toContain(
      'html:not(.dark) .app-backdrop{background:url("./branding/background-light',
    );
    expect(page).not.toContain("html.dark");
    expect(page).not.toContain("--color-emerald");
    expect(page).toContain(watercolorOff);
    expect(await (await get("/branding/background-light")).text()).toBe("light");
    expect((await get("/branding/background-dark")).status).toBe(404);
  });

  it("drops invalid entries with a warning and keeps the rest", async () => {
    writeFileSync(path.join(root, "outside.png"), "x");
    writeFileSync(path.join(configDir, "huge.png"), Buffer.alloc(1024 * 1024 + 1));
    const { html, get } = setup({
      title: "Kept",
      tagline: { en: 1, "x-y": "a" },
      logo: "huge.png",
      theme: {
        color: "red;}body{display:none",
        background: { light: "../outside.png", dark: "providers.json" },
      },
    });
    const page = await html();
    await html();
    expect(page).toContain("<title>Kept</title>");
    expect(page).toContain("./favicon.svg");
    expect(page).not.toContain("<style>");
    for (const name of ["logo", "background-light", "background-dark"]) {
      expect((await get(`/branding/${name}`)).status).toBe(404);
    }
    for (const field of [
      "tagline.en",
      "x-y",
      "theme.color",
      "background.light",
      "background.dark",
    ]) {
      expect(warnings()).toContain(field);
    }
    expect(warnings().match(/huge\.png/g)).toHaveLength(1);
  });

  it("follows edits, and keeps the last good version while the file is broken", async () => {
    const { get, html } = setup({ title: "First" });
    const etag = (await get("/")).headers.get("etag") ?? "";
    expect((await get("/", { "if-none-match": etag })).status).toBe(304);

    writeFileSync(path.join(configDir, "branding.json"), '{"title":"Second one"}');
    expect((await get("/", { "if-none-match": etag })).status).toBe(200);
    expect(await html()).toContain("<title>Second one</title>");

    writeFileSync(path.join(configDir, "branding.json"), "{");
    expect(await html()).toContain("<title>Second one</title>");
    expect(warnings()).toContain("Failed to read or parse");

    rmSync(path.join(configDir, "branding.json"));
    expect(await html()).toBe(INDEX_HTML);
  });
});

describe("accent palette", () => {
  it.each(["#2563eb", "#dc2626", "#ffff00", "#7c3aed", "#000000", "#ffffff", "#0000ff"])(
    "keeps the contrast of the default shades for %s",
    (color) => {
      const contrast = (a: string, b: string) => {
        const [low = 0, high = 0] = [relativeLuminance(a), relativeLuminance(b)].sort(
          (x, y) => x - y,
        );
        return (high + 0.05) / (low + 0.05);
      };
      const palette = buildAccentPalette(color);
      const shade = (name: string) => palette[name] ?? "";
      expect(Object.values(palette).every((value) => /^#[0-9a-f]{6}$/.test(value))).toBe(true);
      // Tailwind's own values: emerald-700 on white 5.5, emerald-300 on emerald-950 10.2
      expect(contrast(shade("emerald-700"), "#ffffff")).toBeGreaterThan(5.2);
      expect(contrast(shade("emerald-300"), shade("emerald-950"))).toBeGreaterThan(9);
      expect(contrast(shade("teal-700"), shade("teal-50"))).toBeGreaterThan(4.9);
    },
  );

  it("follows the hue of the brand color, and stays gray for gray", () => {
    const blue = buildAccentPalette("#2563eb")["emerald-600"] ?? "";
    expect(Number.parseInt(blue.slice(5), 16)).toBeGreaterThan(
      Number.parseInt(blue.slice(1, 3), 16),
    );
    const gray = buildAccentPalette("#808080")["emerald-600"] ?? "";
    expect(gray.slice(1, 3)).toBe(gray.slice(3, 5));
  });
});
