import { describe, expect, it } from "vitest";
import { parseBranding, resolveBrandingText } from "./branding";

describe("branding", () => {
  it("keeps the defaults without a usable data block", () => {
    const none = { title: null, tagline: null, logo_url: null };
    expect(parseBranding(null)).toEqual(none);
    expect(parseBranding("{broken")).toEqual(none);
    expect(parseBranding('{"title":{"":"A"}}')).toEqual({ ...none, title: { "": "A" } });
  });

  it("picks the text for the display language", () => {
    expect(resolveBrandingText(null, "ja", "default")).toBe("default");
    expect(resolveBrandingText({ ja: "あ", en: "a" }, "ja", "default")).toBe("あ");
    expect(resolveBrandingText({ "": "all" }, "ja", "default")).toBe("all");
    expect(resolveBrandingText({ ja: "あ" }, "en", "default")).toBe("あ");
    expect(resolveBrandingText({ "": "" }, "en", "default")).toBe("");
  });
});
