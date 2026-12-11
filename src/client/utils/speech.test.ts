import { describe, expect, it } from "vitest";
import { pickBestVoice, resolveSpeechLang, splitTextForSpeech } from "./speech";

describe("speech utilities", () => {
  it("resolves explicit and auto language codes to BCP 47 tags", () => {
    expect(resolveSpeechLang("ja", "hello")).toBe("ja-JP");
    expect(resolveSpeechLang("zh-Hans", "test")).toBe("zh-CN");
    expect(resolveSpeechLang("zh-Hant", "test")).toBe("zh-TW");
    expect(resolveSpeechLang("auto", "ありがとうございます。")).toBe("ja-JP");
    expect(resolveSpeechLang("auto", "Thank you very much.")).toBe("en-US");
    expect(resolveSpeechLang("auto", "12345", "ja")).toBe("ja-JP");
  });

  it("picks exact local voices before remote or base-language fallbacks", () => {
    const voices = [
      { lang: "en-GB", localService: true, name: "UK Local" },
      { lang: "en-US", localService: false, name: "US Remote" },
      { lang: "en-US", localService: true, name: "US Local" },
      { lang: "ja-JP", localService: true, name: "JA Local" },
    ];

    expect(pickBestVoice(voices, "en-US")?.name).toBe("US Local");
    expect(pickBestVoice(voices, "en-AU")?.name).toBe("UK Local");
    expect(pickBestVoice(voices, "ja-JP")?.name).toBe("JA Local");
    expect(pickBestVoice(voices, "fr-FR")).toBeNull();
  });

  it("never picks remote voices, which send the text to an online speech service", () => {
    const voices = [
      { lang: "ja-JP", localService: false, default: true, name: "Google 日本語" },
      { lang: "en-US", localService: false, name: "Google US English" },
      { lang: "en-GB", localService: true, name: "UK Local" },
      { lang: "de-DE", name: "Unknown locality" },
    ];

    expect(pickBestVoice(voices, "ja-JP")).toBeNull();
    expect(pickBestVoice(voices, "en-US")?.name).toBe("UK Local");
    expect(pickBestVoice(voices, "de-DE")).toBeNull();
    expect(pickBestVoice([], "en-US")).toBeNull();
  });

  it("splits long text cleanly at sentence boundaries for reliable playback", () => {
    expect(splitTextForSpeech("   ")).toEqual([]);
    expect(splitTextForSpeech("Short sentence.")).toEqual(["Short sentence."]);

    const longText =
      "First sentence is here. Second sentence is also quite descriptive. " +
      "Third sentence keeps going to exceed the chunk limit cleanly.";
    const chunks = splitTextForSpeech(longText, 70);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(70);
    }
    expect(chunks.join(" ")).toContain("First sentence");
    expect(chunks.join(" ")).toContain("Third sentence");
  });
});
