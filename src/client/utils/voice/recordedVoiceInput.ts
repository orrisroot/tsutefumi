import { MAX_AUDIO_BYTES, MAX_RECORDING_SECONDS } from "../../../shared/constants.ts";
import { localizeApiError } from "../../i18n/apiErrors";
import { appendTranscriptToSource, blobToAudioDataUrl, pickAudioRecorderMimeType } from "../audio";
import { stopTracks, type VoiceInput, type VoiceInputOptions } from "./voiceInput";

export interface RecordedVoiceInputOptions extends VoiceInputOptions {
  transcribe: (audioDataUrl: string, signal: AbortSignal) => Promise<string>;
}

/** Records a clip and transcribes it afterwards, for browsers without live voice input. */
export function startRecordedVoiceInput(options: RecordedVoiceInputOptions): VoiceInput {
  const request = new AbortController();
  const chunks: Blob[] = [];
  let ended = false;
  let stream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;
  let limitTimer: ReturnType<typeof setTimeout> | null = null;

  const texts = () => options.messages().workspace;

  const releaseMicrophone = () => {
    if (limitTimer !== null) clearTimeout(limitTimer);
    limitTimer = null;
    stopTracks(stream);
    stream = null;
  };

  const cancel = () => {
    if (ended) return;
    ended = true;
    request.abort();
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onerror = null;
      recorder.onstop = null;
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // Ignore cleanup errors from an already stopped recorder
        }
      }
    }
    releaseMicrophone();
  };

  const end = (error?: string) => {
    if (ended) return;
    cancel();
    if (error) options.onError(error);
    options.onEnd();
  };

  const transcribe = async (clip: Blob) => {
    if (clip.size === 0) {
      end(texts().audioRecordingFailed);
      return;
    }
    if (clip.size > MAX_AUDIO_BYTES) {
      end(texts().audioTooLarge);
      return;
    }
    options.onTranscribing();
    let audioDataUrl: string;
    try {
      audioDataUrl = await blobToAudioDataUrl(clip);
    } catch {
      end(texts().audioTranscribeErrorFallback);
      return;
    }
    if (ended) return;
    try {
      const transcript = (await options.transcribe(audioDataUrl, request.signal)).trim();
      if (ended) return;
      if (!transcript) {
        end(options.messages().apiErrors.emptyResponse);
        return;
      }
      options.onSourceText(appendTranscriptToSource(options.sourceText(), transcript));
      end();
    } catch (err) {
      const error = err instanceof Error ? err : new Error(texts().audioTranscribeErrorFallback);
      end(localizeApiError(error, options.messages().apiErrors).message);
    }
  };

  const stop = () => {
    if (ended) return;
    if (!recorder) {
      end();
      return;
    }
    // Already transcribing
    if (recorder.state === "inactive") return;
    try {
      recorder.stop();
    } catch {
      end(texts().audioRecordingFailed);
    }
  };

  const start = async () => {
    let microphone: MediaStream;
    try {
      microphone = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      end(texts().audioMicrophoneError);
      return;
    }
    if (ended) {
      stopTracks(microphone);
      return;
    }
    stream = microphone;
    try {
      const mimeType = pickAudioRecorderMimeType();
      const active = new MediaRecorder(microphone, mimeType ? { mimeType } : undefined);
      recorder = active;
      active.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunks.push(event.data);
      };
      active.onerror = () => end(texts().audioRecordingFailed);
      active.onstop = () => {
        releaseMicrophone();
        const type = active.mimeType || chunks[0]?.type || "audio/webm";
        void transcribe(new Blob(chunks, { type }));
      };
      active.start();
    } catch {
      end(texts().audioRecordingFailed);
      return;
    }
    options.onRecording();
    limitTimer = setTimeout(stop, MAX_RECORDING_SECONDS * 1000);
  };

  void start();
  return { stop, cancel };
}
