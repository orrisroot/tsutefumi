import { useCallback, useEffect, useRef, useState } from "react";
import { api, resolveAudioRealtimeUrl } from "../api/client";
import type { Messages } from "../i18n";
import { isAudioRecordingSupported, isLiveAudioRecordingSupported } from "../utils/audio";
import { startLiveVoiceInput } from "../utils/voice/liveVoiceInput";
import { startRecordedVoiceInput } from "../utils/voice/recordedVoiceInput";
import type { VoiceInput, VoiceInputOptions } from "../utils/voice/voiceInput";

export type VoiceInputPhase = "idle" | "starting" | "recording" | "transcribing";

export interface UseVoiceInputParams {
  /** Whether the backend has a speech-to-text service. */
  enabled: boolean;
  /** Other work is writing to the source text or reading it, so voice input must not start. */
  blocked: boolean;
  messages: Messages;
  sourceText: string;
  sourceLang: string;
  /** Must be stable, like a dispatch function. */
  onSourceText: (text: string) => void;
  /** Called with null when a new input starts. Must be stable. */
  onError: (message: string | null) => void;
}

/** Dictation into the source text: live where the browser can, otherwise as a recorded clip. */
export function useVoiceInput(params: UseVoiceInputParams) {
  const { enabled, blocked, onSourceText, onError } = params;
  const [phase, setPhase] = useState<VoiceInputPhase>("idle");
  const inputRef = useRef<VoiceInput | null>(null);
  // A running input reads the text, language and messages as they are by then
  const latestRef = useRef(params);
  latestRef.current = params;

  /**
   * Drop any voice input, whether starting, recording or being transcribed, and release the
   * microphone. Nothing more of it reaches the source text.
   */
  const cancelVoiceInput = useCallback(() => {
    inputRef.current?.cancel();
    inputRef.current = null;
    setPhase("idle");
  }, []);

  useEffect(() => cancelVoiceInput, [cancelVoiceInput]);

  const start = useCallback(() => {
    if (blocked) return;
    const texts = latestRef.current.messages.workspace;
    if (!enabled) {
      onError(texts.audioButtonUnsupportedTitle);
      return;
    }
    if (!isAudioRecordingSupported()) {
      onError(texts.audioRecordingUnsupported);
      return;
    }

    onError(null);
    setPhase("starting");
    let over = false;
    const options: VoiceInputOptions = {
      messages: () => latestRef.current.messages,
      sourceText: () => latestRef.current.sourceText,
      onRecording: () => setPhase("recording"),
      onTranscribing: () => setPhase("transcribing"),
      onSourceText,
      onError,
      onEnd: () => {
        over = true;
        inputRef.current = null;
        setPhase("idle");
      },
    };
    const input = isLiveAudioRecordingSupported()
      ? startLiveVoiceInput({
          ...options,
          url: () => resolveAudioRealtimeUrl({ sourceLang: latestRef.current.sourceLang }),
        })
      : startRecordedVoiceInput({
          ...options,
          transcribe: async (audioDataUrl, signal) => {
            const result = await api.transcribeAudio(
              { audio_data_url: audioDataUrl, source_lang: latestRef.current.sourceLang },
              signal,
            );
            return result.transcribed_text;
          },
        });
    // It may fail before it returns
    if (!over) inputRef.current = input;
  }, [blocked, enabled, onError, onSourceText]);

  const toggleVoiceInput = useCallback(() => {
    if (inputRef.current) inputRef.current.stop();
    else start();
  }, [start]);

  return { phase, toggleVoiceInput, cancelVoiceInput };
}
