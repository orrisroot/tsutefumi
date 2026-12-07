import { describe, expect, it } from "vitest";
import { inferLanguageCodeFromText, resolveBackTranslationTargetLang } from "./languageDetect";

describe("languageDetect", () => {
  it("infers common scripts accurately", () => {
    expect(inferLanguageCodeFromText("本日はよろしくお願いいたします。")).toBe("ja");
    expect(inferLanguageCodeFromText("カタカナのみ")).toBe("ja");
    expect(inferLanguageCodeFromText("안녕하세요, 반갑습니다.")).toBe("ko");
    expect(inferLanguageCodeFromText("你好，欢迎使用翻译工具。")).toBe("zh-Hans");
    expect(inferLanguageCodeFromText("歡迎使用繁體中文翻譯工具。")).toBe("zh-Hant");
    expect(inferLanguageCodeFromText("Vielen Dank für Ihre Grüße")).toBe("de");
    expect(inferLanguageCodeFromText("¿Cómo estás mañana?")).toBe("es");
    expect(inferLanguageCodeFromText("Merci beaucoup, ça marche très bien.")).toBe("fr");
    expect(inferLanguageCodeFromText("Thank you for your prompt reply.")).toBe("en");
    expect(inferLanguageCodeFromText("   ")).toBeNull();
  });

  it("uses explicit sourceLang for back-translation when specified", () => {
    expect(
      resolveBackTranslationTargetLang({
        sourceLang: "ja",
        targetLang: "en",
        sourceText: "Hello",
        uiLocale: "en",
      }),
    ).toBe("ja");
  });

  it("infers back-translation target from sourceText when sourceLang is auto", () => {
    expect(
      resolveBackTranslationTargetLang({
        sourceLang: "auto",
        targetLang: "en",
        sourceText: "お世話になっております。",
        uiLocale: "en",
      }),
    ).toBe("ja");

    expect(
      resolveBackTranslationTargetLang({
        sourceLang: "auto",
        targetLang: "ja",
        sourceText: "Could we reschedule tomorrow's meeting?",
        uiLocale: "ja",
      }),
    ).toBe("en");
  });

  it("falls back away from targetLang when sourceText script is ambiguous", () => {
    expect(
      resolveBackTranslationTargetLang({
        sourceLang: "auto",
        targetLang: "en",
        sourceText: "12345",
        uiLocale: "ja",
      }),
    ).toBe("ja");

    expect(
      resolveBackTranslationTargetLang({
        sourceLang: "auto",
        targetLang: "ja",
        sourceText: "12345",
        uiLocale: "ja",
      }),
    ).toBe("en");
  });
});
