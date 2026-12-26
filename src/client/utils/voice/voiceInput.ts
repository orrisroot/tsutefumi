import type { Messages } from "../../i18n";

/** One voice input, from asking for the microphone until its text is in place. */
export interface VoiceInput {
  /** Ends the recording and transcribes it; drops an input that is not recording yet. */
  stop(): void;
  /** Drops the input and releases the microphone. No callback is called any more. */
  cancel(): void;
}

export interface VoiceInputOptions {
  /** The messages of the current language. */
  messages: () => Messages;
  /** The source text as it is now. */
  sourceText: () => string;
  onRecording: () => void;
  onTranscribing: () => void;
  /** The source text with what was heard so far. */
  onSourceText: (text: string) => void;
  onError: (message: string) => void;
  /** The input is over, whether it succeeded or failed. */
  onEnd: () => void;
}

export function stopTracks(stream: MediaStream | null): void {
  for (const track of stream?.getTracks() ?? []) track.stop();
}
