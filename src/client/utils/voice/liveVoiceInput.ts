import { type ApiMessage, localizeApiMessage } from "../../i18n/apiErrors";
import { getAudioContextConstructor } from "../audio";
import { createLiveTranscript, type LiveTranscript } from "./liveTranscript";
import { loadPcmCapture, type PcmCapture, startPcmCapture } from "./pcmCapture";
import { stopTracks, type VoiceInput, type VoiceInputOptions } from "./voiceInput";

const CONNECT_TIMEOUT_MS = 8_000;
/**
 * How long to wait after Stop without hearing from the server. It sends a heartbeat every 15
 * seconds while it still transcribes, however long that takes, so this means it is gone.
 */
const FINISH_TIMEOUT_MS = 45_000;

export interface LiveVoiceInputOptions extends VoiceInputOptions {
  /** Address of the realtime transcription endpoint, read when connecting. */
  url: () => string;
}

function parseServerEvent(data: unknown): Record<string, unknown> | null {
  if (typeof data !== "string") return null;
  try {
    const event: unknown = JSON.parse(data);
    return event && typeof event === "object" ? (event as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function toApiMessage(event: Record<string, unknown>): ApiMessage {
  return {
    message: typeof event.message === "string" ? event.message : "",
    code: typeof event.code === "string" ? event.code : undefined,
    retryAfterSeconds:
      typeof event.retry_after_seconds === "number" ? event.retry_after_seconds : undefined,
  };
}

/** Streams the microphone to the server and shows the transcript while the user speaks. */
export function startLiveVoiceInput(options: LiveVoiceInputOptions): VoiceInput {
  let ended = false;
  let stopping = false;
  let serverErrorShown = false;
  let audioContext: AudioContext | null = null;
  let stream: MediaStream | null = null;
  let capture: PcmCapture | null = null;
  let socket: WebSocket | null = null;
  /** Limits the wait for the connection, then for the last transcript. */
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Set once the server is ready and recording has begun. */
  let transcript: LiveTranscript | null = null;

  const failureMessage = () => options.messages().workspace.audioRealtimeErrorFallback;

  const setTimer = (ms: number, onTimeout: () => void) => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(onTimeout, ms);
  };

  const releaseMicrophone = () => {
    capture?.stop();
    capture = null;
    stopTracks(stream);
    stream = null;
    void audioContext?.close().catch(() => {});
    audioContext = null;
  };

  const cancel = () => {
    if (ended) return;
    ended = true;
    if (timer !== null) clearTimeout(timer);
    if (socket) {
      socket.onmessage = null;
      socket.onclose = null;
      try {
        socket.close();
      } catch {
        // Ignore socket close errors during cleanup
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

  const showTranscript = () => {
    if (transcript) options.onSourceText(transcript.sourceText());
  };

  /** Ends the input when no final transcript will arrive, keeping the tentative text. */
  const endWithPartial = (error?: string) => {
    if (ended) return;
    transcript?.commitPartial();
    showTranscript();
    end(error);
  };

  const waitForFinish = () => setTimer(FINISH_TIMEOUT_MS, () => endWithPartial(failureMessage()));

  const stop = () => {
    if (ended || stopping) return;
    if (!transcript || !socket) {
      end();
      return;
    }
    stopping = true;
    releaseMicrophone();
    if (socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
      endWithPartial();
      return;
    }
    options.onTranscribing();
    try {
      socket.send(JSON.stringify({ type: "stop" }));
    } catch {
      endWithPartial(failureMessage());
      return;
    }
    waitForFinish();
  };

  const beginRecording = (context: AudioContext, microphone: MediaStream, ws: WebSocket) => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    try {
      capture = startPcmCapture(context, microphone, (pcm) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        try {
          ws.send(pcm);
        } catch {
          // The close handler reports the failure
        }
      });
    } catch {
      end(failureMessage());
      return;
    }
    transcript = createLiveTranscript(options.sourceText());
    for (const track of microphone.getTracks()) {
      // The microphone was unplugged or its permission withdrawn; stopping it ourselves does
      // not fire this event.
      track.onended = stop;
    }
    options.onRecording();
  };

  const handleTranscriptEvent = (event: Record<string, unknown>, current: LiveTranscript) => {
    const utteranceId =
      typeof event.utterance_id === "number" && Number.isFinite(event.utterance_id)
        ? event.utterance_id
        : undefined;
    if (event.type === "partial" && typeof event.text === "string") {
      if (current.partial(event.text, utteranceId)) showTranscript();
    } else if (event.type === "final" && typeof event.text === "string") {
      if (current.final(event.text, utteranceId)) showTranscript();
    } else if (event.type === "error") {
      serverErrorShown = true;
      if (current.utteranceFailed(utteranceId)) showTranscript();
      options.onError(
        localizeApiMessage(toApiMessage(event), options.messages().apiErrors) || failureMessage(),
      );
    } else if (event.type === "done") {
      current.discardPartial();
      showTranscript();
      end();
    }
  };

  const connect = (context: AudioContext, microphone: MediaStream) => {
    const ws = new WebSocket(options.url());
    ws.binaryType = "arraybuffer";
    socket = ws;
    setTimer(CONNECT_TIMEOUT_MS, () => end(failureMessage()));
    ws.onmessage = (message) => {
      if (ended) return;
      // Any message, heartbeats included, shows the server is still working on the transcript
      if (stopping) waitForFinish();
      const event = parseServerEvent(message.data);
      if (!event) return;
      if (transcript) {
        handleTranscriptEvent(event, transcript);
      } else if (event.type === "ready") {
        beginRecording(context, microphone, ws);
      } else if (event.type === "error") {
        end(
          localizeApiMessage(toApiMessage(event), options.messages().apiErrors) || failureMessage(),
        );
      }
    };
    // A failed connection closes too, so there is no separate error handler
    ws.onclose = () => endWithPartial(serverErrorShown ? undefined : failureMessage());
  };

  const start = async () => {
    const AudioContextCtor = getAudioContextConstructor();
    let context: AudioContext;
    let microphone: MediaStream;
    try {
      if (!AudioContextCtor) throw new Error("Web Audio is not available.");
      // Created before anything is awaited: Safari only starts it during the click
      context = new AudioContextCtor();
      audioContext = context;
      // The capture resumes it again if this fails
      await context.resume().catch(() => {});
      if (ended) return;
      microphone = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
      });
    } catch {
      end(options.messages().workspace.audioMicrophoneError);
      return;
    }
    if (ended) {
      stopTracks(microphone);
      return;
    }
    stream = microphone;
    try {
      await loadPcmCapture(context);
      if (ended) return;
      connect(context, microphone);
    } catch {
      end(failureMessage());
    }
  };

  void start();
  return { stop, cancel };
}
