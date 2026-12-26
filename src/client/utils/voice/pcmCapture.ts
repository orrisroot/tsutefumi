import { createPcm16Resampler } from "../audio";
import workletUrl from "./pcmCaptureWorklet.js?url&no-inline";

export interface PcmCapture {
  stop(): void;
}

/** Loads the audio thread code `startPcmCapture` needs into the context. */
export function loadPcmCapture(audioContext: AudioContext): Promise<void> {
  return audioContext.audioWorklet.addModule(workletUrl);
}

/** Captures microphone audio as 16 kHz PCM16 chunks, once `loadPcmCapture` has finished. */
export function startPcmCapture(
  audioContext: AudioContext,
  stream: MediaStream,
  onChunk: (chunk: Uint8Array<ArrayBuffer>) => void,
): PcmCapture {
  const source = audioContext.createMediaStreamSource(stream);
  const capture = new AudioWorkletNode(audioContext, "pcm-capture", {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    // Mixes a stereo microphone down to one channel
    channelCount: 1,
    channelCountMode: "explicit",
  });
  // Browsers only run nodes that lead to the output, so a muted one keeps the capture going
  const sink = audioContext.createGain();
  sink.gain.value = 0;
  source.connect(capture);
  capture.connect(sink);
  sink.connect(audioContext.destination);
  const toPcm16 = createPcm16Resampler(audioContext.sampleRate);
  capture.port.onmessage = (event: MessageEvent<Float32Array>) => {
    const pcm = toPcm16(event.data);
    if (pcm.byteLength > 0) onChunk(pcm);
  };
  void audioContext.resume().catch(() => {});
  return {
    stop() {
      capture.port.onmessage = null;
      try {
        source.disconnect();
        capture.disconnect();
        sink.disconnect();
      } catch {
        // Ignore disconnect errors during cleanup
      }
    },
  };
}
