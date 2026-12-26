import { describe, expect, it } from "vitest";
import { createLiveTranscript } from "./liveTranscript";

describe("createLiveTranscript", () => {
  it("adds final and tentative text after the text from before", () => {
    const transcript = createLiveTranscript("Notes");
    expect(transcript.sourceText()).toBe("Notes");
    transcript.partial("Good", 1);
    expect(transcript.sourceText()).toBe("Notes\nGood");
    transcript.final("Good morning.", 1);
    transcript.partial("How are", 2);
    expect(transcript.sourceText()).toBe("Notes\nGood morning. How are");
  });

  it("ignores late and repeated events of an utterance that is final", () => {
    const transcript = createLiveTranscript("");
    transcript.final("一つ目。", 1);
    expect(transcript.final("一つ目。", 1)).toBe(false);
    expect(transcript.partial("一つ", 1)).toBe(false);
    expect(transcript.sourceText()).toBe("一つ目。");
  });

  it("keeps the tentative text of a newer utterance when an older one becomes final", () => {
    const transcript = createLiveTranscript("");
    transcript.partial("一つ", 1);
    transcript.partial("二つ", 2);
    transcript.final("一つ目。", 1);
    expect(transcript.sourceText()).toBe("一つ目。二つ");
  });

  it("keeps the tentative text only of the utterance that failed", () => {
    const transcript = createLiveTranscript("");
    transcript.partial("二つ", 2);
    expect(transcript.utteranceFailed(1)).toBe(false);
    expect(transcript.utteranceFailed(2)).toBe(true);
    expect(transcript.partial("遅い", 2)).toBe(false);
    transcript.partial("三つ", 3);
    transcript.discardPartial();
    expect(transcript.sourceText()).toBe("二つ");
  });
});
