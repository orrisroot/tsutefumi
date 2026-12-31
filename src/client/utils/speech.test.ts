import { describe, expect, it } from "vitest";
import {
  pickBestVoice,
  resolveSpeechLang,
  resolveSpeechLanguageCode,
  splitTextForQuickStart,
  splitTextForSpeech,
} from "./speech";

describe("speech utilities", () => {
  it("resolves explicit and auto language codes to BCP 47 tags", () => {
    expect(resolveSpeechLang("ja", "hello")).toBe("ja-JP");
    expect(resolveSpeechLang("zh-Hans", "test")).toBe("zh-CN");
    expect(resolveSpeechLang("zh-Hant", "test")).toBe("zh-TW");
    expect(resolveSpeechLang("auto", "ありがとうございます。")).toBe("ja-JP");
    expect(resolveSpeechLang("auto", "Thank you very much.")).toBe("en-US");
    expect(resolveSpeechLang("auto", "12345", "ja")).toBe("ja-JP");
    expect(resolveSpeechLanguageCode("auto", "ありがとうございます。", "en")).toBe("ja");
    expect(resolveSpeechLanguageCode("auto", "12345", "ja")).toBe("ja");
    expect(resolveSpeechLanguageCode("zh-Hans", "hello", "en")).toBe("zh-Hans");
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

  it("coalesces many short lines instead of creating one chunk per newline", () => {
    const lines = Array.from({ length: 20 }, (_, i) => `Line ${i + 1}.`);
    const text = lines.join("\n");
    const chunks = splitTextForSpeech(text, 60);

    expect(chunks.length).toBeLessThan(lines.length);
    expect(chunks.every((chunk) => chunk.length <= 60)).toBe(true);
    expect(chunks.join("\n")).toContain("Line 1.");
    expect(chunks.join("\n")).toContain("Line 20.");
  });

  it("keeps the spacing between sentences as written", () => {
    const english = "Hello there. I paid 3.14 dollars. How are you today? Fine, thanks.";
    expect(splitTextForSpeech(english, 50)).toEqual([
      "Hello there. I paid 3.14 dollars.",
      "How are you today? Fine, thanks.",
    ]);
    const japanese = "今日は晴れです。明日は雨です。明後日は曇りです。";
    expect(splitTextForSpeech(japanese, 16)).toEqual([
      "今日は晴れです。明日は雨です。",
      "明後日は曇りです。",
    ]);
  });

  it("loses no text and cuts no number, address or emoji in half", () => {
    expect(splitTextForSpeech("...そして彼は言った。次の文です。", 12)).toEqual([
      "...そして彼は言った。",
      "次の文です。",
    ]);
    expect(splitTextForSpeech("Pi is about 3.14159. See example.com/?q=1 for more.", 32)).toEqual([
      "Pi is about 3.14159.",
      "See example.com/?q=1 for more.",
    ]);
    expect(splitTextForSpeech("The total is close to 1,234,567 yen in all", 27)).toEqual([
      "The total is close to",
      "1,234,567 yen in all",
    ]);
    expect(splitTextForSpeech(`a${"😀".repeat(6)}`, 6)).toEqual(["a😀😀", "😀😀😀", "😀"]);
    expect(splitTextForSpeech("これは（重要！）です。確認してください。", 12)).toEqual([
      "これは（重要！）です。",
      "確認してください。",
    ]);
    // Punctuation alone is nothing to read, so it stays with a sentence
    expect(splitTextForSpeech("Wait for it. ... Now it is done.", 20)).toEqual([
      "Wait for it.",
      "... Now it is done.",
    ]);
  });

  it("starts with a short part and lets the following ones grow", () => {
    const sentence = (n: number) => `${n}番目の${"文".repeat(45)}。`;
    const text = Array.from({ length: 14 }, (_, i) => sentence(i + 1)).join("");
    const parts = splitTextForQuickStart(text, 300);

    expect(parts.map((part) => part.split("。").length - 1)).toEqual([1, 2, 3, 5, 3]);
    expect(parts.join("")).toBe(text);
    // Everything after the first full-length part is split as usual
    expect(parts.slice(3)).toEqual(splitTextForSpeech(text, 300).slice(1));
  });

  it("does not cut sentences or send blank parts for a quick start", () => {
    expect(splitTextForQuickStart("", 300)).toEqual([]);
    expect(splitTextForQuickStart("Short. Also short.", 300)).toEqual(["Short. Also short."]);
    const long = `This one sentence, with ${"many words and ".repeat(8)}no pause, is long.`;
    const next = "The next sentence is read on its own.";
    expect(splitTextForQuickStart(`${long} ${next}`, 300)).toEqual([long, next]);
    // A few words are not worth a request of their own
    expect(splitTextForQuickStart(`${long} The end.`, 300)).toEqual([`${long} The end.`]);
    expect(splitTextForQuickStart(`Title\n\n${long}\n- item\n`, 300)).toEqual([
      "Title",
      `${long}\n- item`,
    ]);
  });
});
