import { appendTranscriptToSource, joinSpeechText } from "../audio";

/**
 * The source text while live voice input adds to it: the text from before, the utterances already
 * final, and the tentative text of the one being spoken. Events for an utterance that is already
 * final are ignored, since the server may send them late or twice.
 */
export interface LiveTranscript {
  sourceText(): string;
  /** Both return false when the event was stale and changed nothing. */
  partial(text: string, utteranceId?: number): boolean;
  final(text: string, utteranceId?: number): boolean;
  /** Keeps the tentative text of an utterance whose final transcript failed. */
  utteranceFailed(utteranceId?: number): boolean;
  /** Keeps the tentative text, whose final transcript will not arrive. */
  commitPartial(): void;
  discardPartial(): void;
}

export function createLiveTranscript(baseText: string): LiveTranscript {
  let committed = "";
  let partial = "";
  let partialId = 0;
  let lastFinalId = 0;

  const discardPartial = () => {
    partial = "";
    partialId = 0;
  };
  const commitPartial = () => {
    committed = joinSpeechText(committed, partial);
    discardPartial();
  };

  return {
    sourceText() {
      const transcript = joinSpeechText(committed, partial);
      return transcript ? appendTranscriptToSource(baseText, transcript) : baseText;
    },
    partial(text, utteranceId) {
      if (utteranceId !== undefined) {
        if (utteranceId <= lastFinalId || utteranceId < partialId) return false;
        partialId = utteranceId;
      }
      partial = text;
      return true;
    },
    final(text, utteranceId) {
      if (utteranceId !== undefined && utteranceId <= lastFinalId) return false;
      committed = joinSpeechText(committed, text);
      // A newer utterance's tentative text stays until its own final arrives
      if (utteranceId === undefined || partialId <= utteranceId) discardPartial();
      if (utteranceId !== undefined) lastFinalId = utteranceId;
      return true;
    },
    utteranceFailed(utteranceId) {
      if (utteranceId === undefined || utteranceId !== partialId) return false;
      lastFinalId = utteranceId;
      commitPartial();
      return true;
    },
    commitPartial,
    discardPartial,
  };
}
