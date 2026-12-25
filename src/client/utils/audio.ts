import { MAX_SOURCE_TEXT_CHARS } from "../../shared/constants.ts";
import { encodePcm16Wav } from "../../shared/wav.ts";

/** Sample rate the realtime transcription endpoint expects. */
const CAPTURE_SAMPLE_RATE = 16000;

/** Preferred MediaRecorder MIME types, most broadly supported first. */
export const RECORDING_MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/mp4",
  "audio/wav",
] as const;

export function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === "undefined") return null;
  const w = window as typeof window & { webkitAudioContext?: typeof AudioContext };
  return window.AudioContext ?? w.webkitAudioContext ?? null;
}

export interface PcmStreamFormat {
  sampleRate: number;
  channels: number;
}

/** Converts little-endian PCM16 audio into a Web Audio buffer; a trailing partial frame is dropped. */
export function pcm16ToAudioBuffer(
  audioContext: BaseAudioContext,
  pcm: Uint8Array,
  format: PcmStreamFormat,
): AudioBuffer | null {
  if (
    !Number.isFinite(format.sampleRate) ||
    format.sampleRate <= 0 ||
    !Number.isInteger(format.channels) ||
    format.channels <= 0
  ) {
    throw new Error("Invalid PCM audio format.");
  }
  const frameCount = Math.floor(pcm.byteLength / (2 * format.channels));
  if (frameCount === 0) return null;
  const view = new DataView(pcm.buffer, pcm.byteOffset, frameCount * 2 * format.channels);
  const audioBuffer = audioContext.createBuffer(format.channels, frameCount, format.sampleRate);
  for (let channel = 0; channel < format.channels; channel++) {
    const target = audioBuffer.getChannelData(channel);
    for (let frame = 0; frame < frameCount; frame++) {
      target[frame] = view.getInt16((frame * format.channels + channel) * 2, true) / 32768;
    }
  }
  return audioBuffer;
}

/** Joins byte chunks, as received from a stream, into one array. */
export function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0] ?? new Uint8Array(0);
  const joined = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
}

/** Plays Web Audio buffers one after another without gaps between them. */
export interface AudioBufferQueue {
  /** Resolves once `buffer` has played. */
  play(buffer: AudioBuffer): Promise<void>;
  cancel(): void;
}

/** Keeps a buffer started after a gap from being scheduled in the past. */
const PLAYBACK_START_LEAD_SECONDS = 0.05;

export function createAudioBufferQueue(audioContext: AudioContext): AudioBufferQueue {
  let nextStartTime = 0;
  let cancelled = false;
  const active = new Map<AudioBufferSourceNode, () => void>();

  const release = (source: AudioBufferSourceNode) => {
    const resolve = active.get(source);
    if (!resolve) return;
    active.delete(source);
    source.onended = null;
    try {
      source.disconnect();
    } catch {
      // Ignore disconnect errors during cleanup
    }
    resolve();
  };

  const play = (buffer: AudioBuffer): Promise<void> => {
    if (cancelled) return Promise.resolve();
    const source = audioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(audioContext.destination);
    const ended = new Promise<void>((resolve) => active.set(source, resolve));
    source.onended = () => release(source);
    nextStartTime = Math.max(nextStartTime, audioContext.currentTime + PLAYBACK_START_LEAD_SECONDS);
    source.start(nextStartTime);
    nextStartTime += buffer.duration;
    if (audioContext.state === "suspended") {
      void audioContext.resume().catch(() => {});
    }
    return ended;
  };

  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    for (const source of [...active.keys()]) {
      try {
        source.stop();
      } catch {
        // Ignore stop errors during cleanup
      }
      release(source);
    }
  };

  return { play, cancel };
}

/** Plays PCM16 streams back to back as they arrive, after `startLeadSeconds` are buffered. */
export interface PcmStreamPlayer {
  append(chunk: Uint8Array, format: PcmStreamFormat): void;
  /** Starts any audio still buffered and drops a split frame left over. */
  endStream(): void;
  whenPlayed(): Promise<void>;
  cancel(): void;
}

export function createPcmStreamPlayer(
  audioContext: AudioContext,
  startLeadSeconds: number,
): PcmStreamPlayer {
  const queue = createAudioBufferQueue(audioContext);
  let carry = new Uint8Array(0);
  let held: AudioBuffer[] = [];
  let heldSeconds = 0;
  let started = false;
  let cancelled = false;
  let lastPlayed: Promise<void> = Promise.resolve();

  const start = () => {
    started = true;
    for (const buffer of held) lastPlayed = queue.play(buffer);
    held = [];
    heldSeconds = 0;
  };

  return {
    append(chunk, format) {
      if (cancelled) return;
      const bytes = carry.byteLength > 0 ? concatBytes([carry, chunk]) : chunk;
      const frameBytes = 2 * format.channels;
      const whole =
        Number.isInteger(format.channels) && format.channels > 0
          ? bytes.byteLength - (bytes.byteLength % frameBytes)
          : 0;
      // A read may end within a sample.
      const buffer = pcm16ToAudioBuffer(audioContext, bytes.subarray(0, whole), format);
      carry = bytes.slice(whole);
      if (!buffer) return;
      if (started) {
        lastPlayed = queue.play(buffer);
        return;
      }
      held.push(buffer);
      heldSeconds += buffer.duration;
      if (heldSeconds >= startLeadSeconds) start();
    },
    endStream() {
      carry = new Uint8Array(0);
      if (!started && !cancelled && held.length > 0) start();
    },
    whenPlayed() {
      return lastPlayed;
    },
    cancel() {
      cancelled = true;
      held = [];
      queue.cancel();
    },
  };
}

/** Whether live WebSocket microphone streaming is available in this browser. */
export function isLiveAudioRecordingSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.WebSocket !== "undefined" &&
    typeof getAudioContextConstructor() === "function" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function"
  );
}

/** Whether the browser can capture microphone audio for speech-to-text. */
export function isAudioRecordingSupported(): boolean {
  return (
    isLiveAudioRecordingSupported() ||
    (typeof navigator !== "undefined" &&
      typeof navigator.mediaDevices?.getUserMedia === "function" &&
      typeof MediaRecorder !== "undefined")
  );
}

/** A fraction of a second of silence, for unlocking an audio element during a click. */
export function createSilentAudioBlob(): Blob {
  return new Blob([encodePcm16Wav(new Uint8Array(320), CAPTURE_SAMPLE_RATE)], {
    type: "audio/wav",
  });
}

/** Zero crossings of the sinc kernel on each side; more gives a sharper low-pass filter. */
const RESAMPLER_ZERO_CROSSINGS = 8;
/** Fractional sample positions the kernel is tabulated for. */
const RESAMPLER_PHASES = 256;
/** Cutoff below the output's Nyquist frequency, leaving room for the filter to roll off. */
const RESAMPLER_CUTOFF = 0.9;

/**
 * Convert a stream of mono Float32 samples to little-endian PCM16 at another sample rate.
 *
 * Frequencies the target rate cannot hold are filtered out first; dropping samples alone would
 * fold them back into the speech band as noise. Each call continues where the previous chunk
 * ended, so chunk borders leave no clicks or lost samples.
 */
export function createPcm16Resampler(
  inputSampleRate: number,
  targetSampleRate = CAPTURE_SAMPLE_RATE,
): (input: Float32Array) => Uint8Array<ArrayBuffer> {
  if (!(inputSampleRate > 0) || !(targetSampleRate > 0)) {
    throw new Error("Invalid sample rate.");
  }
  const ratio = inputSampleRate / targetSampleRate;
  const cutoff = Math.min(1, 1 / ratio) * RESAMPLER_CUTOFF;
  const halfWidth = Math.ceil(RESAMPLER_ZERO_CROSSINGS / cutoff);
  const kernels = new Map<number, Float32Array>();

  /** Weights for the samples around a position `phase / RESAMPLER_PHASES` past a sample. */
  const kernelFor = (phase: number): Float32Array => {
    const cached = kernels.get(phase);
    if (cached) return cached;
    const kernel = new Float32Array(2 * halfWidth + 1);
    let sum = 0;
    for (let i = 0; i < kernel.length; i++) {
      const x = i - halfWidth - phase / RESAMPLER_PHASES;
      const angle = Math.PI * cutoff * x;
      const sinc = angle === 0 ? 1 : Math.sin(angle) / angle;
      const window = Math.abs(x) >= halfWidth ? 0 : 0.5 + 0.5 * Math.cos((Math.PI * x) / halfWidth);
      kernel[i] = sinc * window;
      sum += kernel[i] ?? 0;
    }
    for (let i = 0; i < kernel.length; i++) kernel[i] = (kernel[i] ?? 0) / sum;
    kernels.set(phase, kernel);
    return kernel;
  };

  let history = new Float32Array(halfWidth);
  /** Position of the next output sample within history + input. */
  let position = halfWidth;

  return (input) => {
    const samples = new Float32Array(history.length + input.length);
    samples.set(history);
    samples.set(input, history.length);

    const output: number[] = [];
    while (true) {
      let center = Math.floor(position);
      let phase = Math.round((position - center) * RESAMPLER_PHASES);
      if (phase === RESAMPLER_PHASES) {
        center += 1;
        phase = 0;
      }
      if (center + halfWidth >= samples.length) break;
      const kernel = kernelFor(phase);
      let value = 0;
      for (let i = 0; i < kernel.length; i++) {
        value += (samples[center - halfWidth + i] ?? 0) * (kernel[i] ?? 0);
      }
      output.push(Math.max(-1, Math.min(1, value)));
      position += ratio;
    }

    const consumed = Math.min(samples.length, Math.max(0, Math.floor(position) - halfWidth));
    history = samples.slice(consumed);
    position -= consumed;

    const bytes = new Uint8Array(output.length * 2);
    const view = new DataView(bytes.buffer);
    output.forEach((sample, i) => {
      view.setInt16(i * 2, Math.round(sample < 0 ? sample * 0x8000 : sample * 0x7fff), true);
    });
    return bytes;
  };
}

export interface PcmCapture {
  stop(): void;
}

/** Capture microphone audio from a Web Audio context as 16 kHz PCM16 chunks. */
export function startPcmCapture(
  audioContext: AudioContext,
  stream: MediaStream,
  onChunk: (chunk: Uint8Array<ArrayBuffer>) => void,
): PcmCapture {
  const source = audioContext.createMediaStreamSource(stream);
  const processor = audioContext.createScriptProcessor(4096, 1, 1);
  const sink = audioContext.createGain();
  sink.gain.value = 0;
  source.connect(processor);
  processor.connect(sink);
  sink.connect(audioContext.destination);
  const toPcm16 = createPcm16Resampler(audioContext.sampleRate);
  let stopped = false;
  processor.onaudioprocess = (event) => {
    if (stopped) return;
    const pcm = toPcm16(event.inputBuffer.getChannelData(0));
    if (pcm.byteLength > 0) {
      onChunk(pcm);
    }
  };
  void audioContext.resume().catch(() => {});
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      processor.onaudioprocess = null;
      try {
        source.disconnect();
        processor.disconnect();
        sink.disconnect();
      } catch {
        // Ignore disconnect errors during cleanup
      }
    },
  };
}

/** Japanese and Chinese characters and full-width punctuation, which take no spaces around them. */
const UNSPACED =
  "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\u3000-\\u303F\\u30FC\\uFF01-\\uFF60";
const ENDS_UNSPACED_RE = new RegExp(`[${UNSPACED}]$`, "u");
const STARTS_UNSPACED_RE = new RegExp(`^[${UNSPACED}]`, "u");
const STARTS_WITH_CLOSING_PUNCTUATION_RE = /^[.,!?;:)\]}%’”]/;

/**
 * Join consecutive live transcript fragments with a space, except next to Japanese or Chinese
 * text. Korean and accented Latin text are spaced like English.
 */
export function joinSpeechText(first: string, second: string): string {
  const left = first.trim();
  const right = second.trim();
  if (!left) return right;
  if (!right) return left;
  const joined =
    ENDS_UNSPACED_RE.test(left) ||
    STARTS_UNSPACED_RE.test(right) ||
    STARTS_WITH_CLOSING_PUNCTUATION_RE.test(right);
  return joined ? `${left}${right}` : `${left} ${right}`;
}

/**
 * Pick a MIME type the browser's MediaRecorder supports. Falls back to an empty
 * string so the browser can pick its own default container/codec.
 */
export function pickAudioRecorderMimeType(
  Recorder: Pick<typeof MediaRecorder, "isTypeSupported"> | undefined = typeof MediaRecorder !==
  "undefined"
    ? MediaRecorder
    : undefined,
): string {
  if (!Recorder) return "";
  for (const candidate of RECORDING_MIME_CANDIDATES) {
    try {
      if (Recorder.isTypeSupported(candidate)) return candidate;
    } catch {
      // Some implementations throw for unknown MIME types
    }
  }
  return "";
}

/** Strip codec parameters so the data URL type is accepted by the backend. */
export function normalizeAudioMimeType(mimeType: string): string {
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (base.startsWith("audio/")) return base;
  return "audio/webm";
}

/** Read a recorded blob as a base64 data URL with a parameter-free audio MIME type. */
export function blobToAudioDataUrl(blob: Blob): Promise<string> {
  const mimeType = normalizeAudioMimeType(blob.type);
  const normalized = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read the recording."));
    reader.readAsDataURL(normalized);
  });
}

/** Add a dictated transcript to the source text, starting a new line when needed. */
export function appendTranscriptToSource(
  sourceText: string,
  transcript: string,
  maxChars = MAX_SOURCE_TEXT_CHARS,
): string {
  const addition = transcript.trim();
  if (!addition) return sourceText;
  if (!sourceText.trim()) return addition.slice(0, maxChars);
  const separator = /\s$/.test(sourceText) ? "" : "\n";
  return `${sourceText}${separator}${addition}`.slice(0, maxChars);
}
