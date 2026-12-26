/**
 * Server-side VAD and utterance segmentation for live microphone transcription.
 *
 * The browser streams raw 16 kHz mono PCM16 chunks over a WebSocket. This session
 * groups them into utterances using a simple energy threshold and silence window,
 * requests partial transcripts while the user speaks, and queues finalized
 * utterances so results always arrive in order.
 */

export const REALTIME_SAMPLE_RATE = 16000;
export const REALTIME_BYTES_PER_SAMPLE = 2;
/** Largest WebSocket message accepted: two seconds of audio, where browsers send under 0.3. */
export const REALTIME_MAX_MESSAGE_BYTES = 64 * 1024;

/** Normalized PCM16 RMS above which a chunk counts as speech. */
const DEFAULT_VAD_THRESHOLD = 0.015;
/** Silence needed after speech before the utterance is finalized. */
const DEFAULT_SILENCE_MS = 800;
/** Minimum utterance length before the first partial transcript is requested. */
const DEFAULT_MIN_PARTIAL_MS = 700;
/** Minimum new audio between partial transcript requests. */
const DEFAULT_PARTIAL_INTERVAL_MS = 1600;
/** Upper bound for one utterance before it is forcibly finalized. */
const DEFAULT_MAX_UTTERANCE_MS = 15000;
/** Audio kept, at least, before speech starts so the first syllable is not clipped. */
const DEFAULT_PREROLL_MS = 300;
/** Trailing silence kept after the last voiced chunk so quiet word endings survive. */
const DEFAULT_TAIL_MS = 200;
/**
 * Voiced audio an utterance needs before it is transcribed. Whisper-type models invent
 * phrases for clips that hold only a key click or a cough.
 */
const DEFAULT_MIN_SPEECH_MS = 200;
/** Utterances that may wait for a final transcript before newer ones are skipped. */
const DEFAULT_MAX_PENDING_FINALS = 20;

/**
 * Shorter pieces are joined before they are analyzed. Each kept chunk has a fixed cost, so
 * single-sample messages would otherwise grow one utterance to over 100 MB.
 */
const MIN_CHUNK_MS = 20;

/** The speech-to-text provider is too slow for the incoming audio, so speech was skipped. */
export class RealtimeBacklogError extends Error {
  constructor() {
    super("Speech recognition is falling behind, so some speech was skipped.");
    this.name = "RealtimeBacklogError";
  }
}

export type RealtimeTranscriptionEvent =
  | { type: "speech_started" }
  | { type: "speech_stopped" }
  | { type: "partial"; text: string; utteranceId: number }
  | { type: "final"; text: string; utteranceId: number }
  | { type: "error"; error: unknown; utteranceId: number };

export interface RealtimeTranscriptionSessionOptions {
  transcribe: (pcm16: Uint8Array, signal: AbortSignal) => Promise<string>;
  onEvent: (event: RealtimeTranscriptionEvent) => void;
  vadThreshold?: number;
  silenceMs?: number;
  minPartialMs?: number;
  partialIntervalMs?: number;
  maxUtteranceMs?: number;
  preRollMs?: number;
  tailMs?: number;
  minSpeechMs?: number;
  maxPendingFinals?: number;
  sampleRate?: number;
}

/** RMS of little-endian signed 16-bit PCM samples, normalized to 0..1. */
export function computePcm16Rms(pcm: Uint8Array): number {
  const sampleCount = Math.floor(pcm.byteLength / 2);
  if (sampleCount === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < sampleCount; i++) {
    const offset = i * 2;
    const lo = pcm[offset] ?? 0;
    const hi = pcm[offset + 1] ?? 0;
    const sample = ((lo | (hi << 8)) << 16) >> 16;
    sumSquares += sample * sample;
  }
  return Math.sqrt(sumSquares / sampleCount) / 32768;
}

function concatPcm(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    combined.set(part, offset);
    offset += part.byteLength;
  }
  return combined;
}

interface UtteranceChunk {
  pcm: Uint8Array;
  durationMs: number;
  voiced: boolean;
}

export class RealtimeTranscriptionSession {
  private readonly transcribe: RealtimeTranscriptionSessionOptions["transcribe"];
  private readonly onEvent: RealtimeTranscriptionSessionOptions["onEvent"];
  private readonly vadThreshold: number;
  private readonly silenceMs: number;
  private readonly minPartialMs: number;
  private readonly partialIntervalMs: number;
  private readonly maxUtteranceMs: number;
  private readonly preRollMs: number;
  private readonly tailMs: number;
  private readonly minSpeechMs: number;
  private readonly maxPendingFinals: number;
  private readonly sampleRate: number;

  /** Audio too short to analyze yet; `carryBytes` of it are filled. */
  private readonly carry: Uint8Array;
  private carryBytes = 0;
  private active = false;
  private utteranceId = 0;
  private utteranceParts: UtteranceChunk[] = [];
  private utteranceMs = 0;
  private utteranceSilenceMs = 0;
  private utteranceVoicedMs = 0;
  /** The last utterance was cut at the length limit, so the next chunk may finish its last word. */
  private cutMidSpeech = false;
  private lastPartialMs = 0;
  private preRoll: UtteranceChunk[] = [];
  private preRollMsTotal = 0;
  private partialController: AbortController | null = null;
  private finalController: AbortController | null = null;
  private finalChain: Promise<void> = Promise.resolve();
  private pendingFinals = 0;
  private backlogReported = false;
  private finished = false;
  private closed = false;
  private finishPromise: Promise<void> | null = null;

  constructor(options: RealtimeTranscriptionSessionOptions) {
    this.transcribe = options.transcribe;
    this.onEvent = options.onEvent;
    this.vadThreshold = options.vadThreshold ?? DEFAULT_VAD_THRESHOLD;
    this.silenceMs = options.silenceMs ?? DEFAULT_SILENCE_MS;
    this.minPartialMs = options.minPartialMs ?? DEFAULT_MIN_PARTIAL_MS;
    this.partialIntervalMs = options.partialIntervalMs ?? DEFAULT_PARTIAL_INTERVAL_MS;
    this.maxUtteranceMs = options.maxUtteranceMs ?? DEFAULT_MAX_UTTERANCE_MS;
    this.preRollMs = options.preRollMs ?? DEFAULT_PREROLL_MS;
    this.tailMs = options.tailMs ?? DEFAULT_TAIL_MS;
    this.minSpeechMs = options.minSpeechMs ?? DEFAULT_MIN_SPEECH_MS;
    this.maxPendingFinals = options.maxPendingFinals ?? DEFAULT_MAX_PENDING_FINALS;
    this.sampleRate = options.sampleRate ?? REALTIME_SAMPLE_RATE;
    const minChunkSamples = Math.max(1, Math.ceil((this.sampleRate * MIN_CHUNK_MS) / 1000));
    this.carry = new Uint8Array(minChunkSamples * REALTIME_BYTES_PER_SAMPLE);
  }

  appendPcm(rawChunk: Uint8Array): void {
    if (this.finished || this.closed) return;
    const byteLength = rawChunk.byteLength - (rawChunk.byteLength % REALTIME_BYTES_PER_SAMPLE);
    if (byteLength <= 0) return;
    const incoming = rawChunk.subarray(0, byteLength);
    if (this.carryBytes + byteLength < this.carry.byteLength) {
      this.carry.set(incoming, this.carryBytes);
      this.carryBytes += byteLength;
      return;
    }
    const chunk = concatPcm([this.carry.subarray(0, this.carryBytes), incoming]);
    this.carryBytes = 0;
    this.processChunk(chunk);
  }

  private processChunk(chunk: Uint8Array): void {
    const durationMs = (chunk.byteLength / REALTIME_BYTES_PER_SAMPLE / this.sampleRate) * 1000;
    const voiced = computePcm16Rms(chunk) >= this.vadThreshold;

    if (!this.active) {
      if (voiced) {
        this.active = true;
        this.utteranceId += 1;
        this.utteranceParts = [...this.preRoll, { pcm: chunk, durationMs, voiced }];
        this.utteranceMs = this.preRollMsTotal + durationMs;
        this.utteranceSilenceMs = 0;
        this.utteranceVoicedMs = durationMs;
        this.lastPartialMs = 0;
        this.preRoll = [];
        this.preRollMsTotal = 0;
        this.onEvent({ type: "speech_started" });
        this.maybeStartPartial();
      } else {
        this.cutMidSpeech = false;
        this.preRoll.push({ pcm: chunk, durationMs, voiced });
        this.preRollMsTotal += durationMs;
        let oldest = this.preRoll[0];
        while (oldest && this.preRollMsTotal - oldest.durationMs >= this.preRollMs) {
          this.preRoll.shift();
          this.preRollMsTotal -= oldest.durationMs;
          oldest = this.preRoll[0];
        }
      }
      return;
    }

    this.utteranceParts.push({ pcm: chunk, durationMs, voiced });
    this.utteranceMs += durationMs;
    this.utteranceSilenceMs = voiced ? 0 : this.utteranceSilenceMs + durationMs;
    if (voiced) this.utteranceVoicedMs += durationMs;

    if (this.utteranceSilenceMs >= this.silenceMs || this.utteranceMs >= this.maxUtteranceMs) {
      this.finalizeUtterance();
      return;
    }
    this.maybeStartPartial();
  }

  private finalizeUtterance(): void {
    if (!this.active) return;
    const utteranceId = this.utteranceId;
    const hasSpeech = this.cutMidSpeech || this.utteranceVoicedMs >= this.minSpeechMs;
    this.cutMidSpeech = this.utteranceSilenceMs === 0;
    // The pre-roll already bounds the leading silence; shorten only the silence that ended the
    // utterance, so the model focuses on speech.
    let end = this.utteranceParts.length;
    let keptSilenceMs = this.utteranceSilenceMs;
    while (end > 1) {
      const lastMs = this.utteranceParts[end - 1]?.durationMs ?? 0;
      if (keptSilenceMs - lastMs < this.tailMs) break;
      keptSilenceMs -= lastMs;
      end -= 1;
    }
    const parts = this.utteranceParts.slice(0, end);
    this.active = false;
    this.utteranceParts = [];
    this.utteranceMs = 0;
    this.utteranceSilenceMs = 0;
    this.utteranceVoicedMs = 0;
    this.lastPartialMs = 0;
    this.preRoll = [];
    this.preRollMsTotal = 0;
    this.cancelPartial();
    this.onEvent({ type: "speech_stopped" });
    if (!hasSpeech) return;
    if (this.pendingFinals >= this.maxPendingFinals) {
      // Report a backlog once, not for every utterance it costs.
      if (!this.backlogReported) {
        this.backlogReported = true;
        this.onEvent({ type: "error", error: new RealtimeBacklogError(), utteranceId });
      }
      return;
    }
    this.backlogReported = false;
    this.enqueueFinal(concatPcm(parts.map((item) => item.pcm)), utteranceId);
  }

  private cancelPartial(): void {
    if (!this.partialController) return;
    this.partialController.abort();
    this.partialController = null;
  }

  private maybeStartPartial(): void {
    if (this.closed || !this.active) return;
    if (this.pendingFinals > 0 || this.partialController) return;
    if (this.utteranceMs < this.minPartialMs || this.utteranceVoicedMs < this.minSpeechMs) return;
    if (this.lastPartialMs > 0 && this.utteranceMs - this.lastPartialMs < this.partialIntervalMs) {
      return;
    }

    const utteranceId = this.utteranceId;
    const pcm = concatPcm(this.utteranceParts.map((item) => item.pcm));
    this.lastPartialMs = this.utteranceMs;
    const controller = new AbortController();
    this.partialController = controller;
    void (async () => {
      try {
        const text = (await this.transcribe(pcm, controller.signal)).trim();
        if (
          this.closed ||
          this.partialController !== controller ||
          !this.active ||
          this.utteranceId !== utteranceId
        ) {
          return;
        }
        if (text) {
          this.onEvent({ type: "partial", text, utteranceId });
        }
      } catch {
        // Partial failures are retried with the next utterance window.
      } finally {
        if (this.partialController === controller) {
          this.partialController = null;
        }
      }
    })();
  }

  private enqueueFinal(pcm: Uint8Array, utteranceId: number): void {
    this.pendingFinals += 1;
    this.finalChain = this.finalChain.then(async () => {
      try {
        if (this.closed) return;
        const controller = new AbortController();
        this.finalController = controller;
        try {
          const text = (await this.transcribe(pcm, controller.signal)).trim();
          if (!this.closed && text) {
            this.onEvent({ type: "final", text, utteranceId });
          }
        } catch (error) {
          if (!this.closed && !controller.signal.aborted) {
            this.onEvent({ type: "error", error, utteranceId });
          }
        } finally {
          if (this.finalController === controller) {
            this.finalController = null;
          }
        }
      } finally {
        this.pendingFinals -= 1;
      }
    });
  }

  /** Flush the current utterance and wait for all queued final transcripts. */
  finish(): Promise<void> {
    if (this.finishPromise) return this.finishPromise;
    this.finished = true;
    if (this.carryBytes > 0) {
      this.processChunk(this.carry.slice(0, this.carryBytes));
      this.carryBytes = 0;
    }
    if (this.active) {
      this.finalizeUtterance();
    }
    this.cancelPartial();
    this.finishPromise = this.finalChain.then(() => {
      this.closed = true;
    });
    return this.finishPromise;
  }

  /** Abort pending transcription work immediately (client disconnected). */
  close(): void {
    this.closed = true;
    this.finished = true;
    this.cancelPartial();
    this.finalController?.abort();
    this.finalController = null;
    this.active = false;
    this.utteranceParts = [];
    this.preRoll = [];
  }
}
