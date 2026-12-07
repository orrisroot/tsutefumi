import { describe, expect, it } from "vitest";
import { buildAutoTranslateSignature, shouldScheduleAutoTranslate } from "./autoTranslate";

describe("autoTranslate utilities", () => {
  it("builds stable signatures and ignores leading/trailing whitespace differences", () => {
    expect(
      buildAutoTranslateSignature({
        sourceLang: "ja",
        targetLang: "en",
        sourceText: "   \n  ",
      }),
    ).toBe("");

    const sig1 = buildAutoTranslateSignature({
      sourceLang: "ja",
      targetLang: "en",
      sourceText: "  こんにちは  ",
    });
    const sig2 = buildAutoTranslateSignature({
      sourceLang: "ja",
      targetLang: "en",
      sourceText: "こんにちは",
    });
    const sig3 = buildAutoTranslateSignature({
      sourceLang: "ja",
      targetLang: "fr",
      sourceText: "こんにちは",
    });

    expect(sig1).toBe(sig2);
    expect(sig1).not.toBe(sig3);
  });

  it("blocks scheduling when disabled, composing, missing provider, empty, or unchanged", () => {
    const base = {
      enabled: true,
      isComposing: false,
      hasProvider: true,
      sourceLang: "ja",
      targetLang: "en",
      sourceText: "おはようございます",
      lastCompletedSignature: "",
    };

    expect(shouldScheduleAutoTranslate(base)).toBe(true);
    expect(shouldScheduleAutoTranslate({ ...base, enabled: false })).toBe(false);
    expect(shouldScheduleAutoTranslate({ ...base, isComposing: true })).toBe(false);
    expect(shouldScheduleAutoTranslate({ ...base, hasProvider: false })).toBe(false);
    expect(shouldScheduleAutoTranslate({ ...base, sourceText: "   " })).toBe(false);

    const sameSig = buildAutoTranslateSignature(base);
    expect(shouldScheduleAutoTranslate({ ...base, lastCompletedSignature: sameSig })).toBe(false);
  });
});
