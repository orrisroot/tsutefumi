import { describe, expect, it, vi } from "vitest";
import { encodePcm16Wav } from "../../shared/wav.ts";
import {
  computePcm16Rms,
  REALTIME_SAMPLE_RATE,
  RealtimeBacklogError,
  type RealtimeTranscriptionEvent,
  RealtimeTranscriptionSession,
} from "../services/realtimeTranscription.ts";

const BYTES_PER_MS = (REALTIME_SAMPLE_RATE * 2) / 1000; // 32 bytes per ms

function pcmChunk(ms: number, amplitude = 0): Uint8Array {
  const samples = Math.max(1, Math.round((REALTIME_SAMPLE_RATE * ms) / 1000));
  const bytes = new Uint8Array(samples * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples; i++) {
    view.setInt16(i * 2, amplitude, true);
  }
  return bytes;
}

async function flushTasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("PCM utilities", () => {
  it("computes normalized RMS and wraps PCM16 in a WAV container", () => {
    expect(computePcm16Rms(pcmChunk(100, 0))).toBe(0);
    expect(computePcm16Rms(pcmChunk(100, 16384))).toBeCloseTo(0.5, 2);

    const pcm = pcmChunk(100, 1000);
    const wav = encodePcm16Wav(pcm, REALTIME_SAMPLE_RATE);
    expect(wav.byteLength).toBe(44 + pcm.byteLength);
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    const ascii = (start: number, length: number) =>
      String.fromCharCode(...wav.slice(start, start + length));
    expect(ascii(0, 4)).toBe("RIFF");
    expect(ascii(8, 4)).toBe("WAVE");
    expect(ascii(12, 4)).toBe("fmt ");
    expect(ascii(36, 4)).toBe("data");
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(REALTIME_SAMPLE_RATE);
    expect(view.getUint32(28, true)).toBe(REALTIME_SAMPLE_RATE * 2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(pcm.byteLength);
    expect(view.getUint32(4, true)).toBe(36 + pcm.byteLength);
  });

  it("uses 100ms alternating chunks of expected byte size", () => {
    expect(pcmChunk(100).byteLength).toBe(BYTES_PER_MS * 100);
  });
});

describe("RealtimeTranscriptionSession", () => {
  it("detects speech, emits partials, and finalizes utterances in order", async () => {
    const events: RealtimeTranscriptionEvent[] = [];
    const transcribe = vi.fn(async (_pcm: Uint8Array, _signal: AbortSignal) => "こんにちは");
    const session = new RealtimeTranscriptionSession({
      transcribe,
      onEvent: (event) => events.push(event),
      vadThreshold: 0.02,
      silenceMs: 300,
      minPartialMs: 300,
      partialIntervalMs: 500,
      preRollMs: 200,
      maxUtteranceMs: 5000,
    });

    // Silence alone does not produce an utterance.
    session.appendPcm(pcmChunk(100, 0));
    expect(events).toEqual([]);

    // Speech starts; after enough audio a partial transcript is requested.
    session.appendPcm(pcmChunk(200, 5000));
    expect(events[0]).toEqual({ type: "speech_started" });
    session.appendPcm(pcmChunk(200, 5000));
    await flushTasks();
    expect(events).toContainEqual({ type: "partial", text: "こんにちは", utteranceId: 1 });

    // Silence ends the utterance and queues its final transcript.
    session.appendPcm(pcmChunk(100, 0));
    session.appendPcm(pcmChunk(100, 0));
    expect(events.some((event) => event.type === "speech_stopped")).toBe(false);
    session.appendPcm(pcmChunk(100, 0));
    expect(events.filter((event) => event.type === "speech_stopped")).toHaveLength(1);
    await session.finish();
    expect(events.at(-1)).toEqual({ type: "final", text: "こんにちは", utteranceId: 1 });
    expect(transcribe).toHaveBeenCalled();
    const sentPcm = transcribe.mock.calls.at(-1)?.[0];
    expect(sentPcm?.byteLength).toBeGreaterThan(0);
    expect((sentPcm?.byteLength ?? 0) % 2).toBe(0);
  });

  it("serializes final transcription results even when requests finish out of order", async () => {
    const events: RealtimeTranscriptionEvent[] = [];
    const resolvers: Array<() => void> = [];
    const texts = ["first", "second"];
    const transcribe = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          const text = texts[resolvers.length] ?? "extra";
          resolvers.push(() => resolve(text));
        }),
    );
    const session = new RealtimeTranscriptionSession({
      transcribe,
      onEvent: (event) => events.push(event),
      vadThreshold: 0.02,
      silenceMs: 200,
      minPartialMs: 10000,
      partialIntervalMs: 10000,
      maxUtteranceMs: 5000,
      minSpeechMs: 100,
    });

    session.appendPcm(pcmChunk(100, 5000));
    session.appendPcm(pcmChunk(100, 0));
    session.appendPcm(pcmChunk(100, 0));
    session.appendPcm(pcmChunk(100, 5000));
    session.appendPcm(pcmChunk(100, 0));
    session.appendPcm(pcmChunk(100, 0));
    await flushTasks();
    expect(transcribe).toHaveBeenCalledTimes(1);
    resolvers[0]?.();
    await flushTasks();
    expect(transcribe).toHaveBeenCalledTimes(2);
    resolvers[1]?.();
    await session.finish();
    const finals = events.filter((event) => event.type === "final").map((event) => event.text);
    expect(finals).toEqual(["first", "second"]);
  });

  it("flushes the active utterance on finish and reports transcription errors", async () => {
    const events: RealtimeTranscriptionEvent[] = [];
    const session = new RealtimeTranscriptionSession({
      transcribe: async () => {
        throw new Error("upstream failed");
      },
      onEvent: (event) => events.push(event),
      vadThreshold: 0.02,
      silenceMs: 500,
      minPartialMs: 10000,
      partialIntervalMs: 10000,
      maxUtteranceMs: 5000,
    });
    session.appendPcm(pcmChunk(200, 5000));
    await session.finish();
    expect(events.map((event) => event.type)).toEqual([
      "speech_started",
      "speech_stopped",
      "error",
    ]);
    expect(events.at(-1)?.type).toBe("error");
  });

  it("aborts in-flight work on close without emitting final results", async () => {
    const events: RealtimeTranscriptionEvent[] = [];
    let aborted = false;
    const transcribe = vi.fn(
      (_pcm: Uint8Array, signal: AbortSignal) =>
        new Promise<string>((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        }),
    );
    const session = new RealtimeTranscriptionSession({
      transcribe,
      onEvent: (event) => events.push(event),
      vadThreshold: 0.02,
      silenceMs: 200,
      minPartialMs: 10000,
      partialIntervalMs: 10000,
      maxUtteranceMs: 5000,
    });
    session.appendPcm(pcmChunk(200, 5000));
    session.appendPcm(pcmChunk(100, 0));
    session.appendPcm(pcmChunk(100, 0));
    await flushTasks();
    session.close();
    expect(aborted).toBe(true);
    await flushTasks();
    expect(events.some((event) => event.type === "final")).toBe(false);
  });

  /** A session that records what it would send to the provider, without partials. */
  function recordingSession(
    options: Partial<ConstructorParameters<typeof RealtimeTranscriptionSession>[0]> = {},
  ) {
    const sent: Uint8Array[] = [];
    const events: RealtimeTranscriptionEvent[] = [];
    const session = new RealtimeTranscriptionSession({
      transcribe: async (pcm) => {
        sent.push(pcm);
        return "text";
      },
      onEvent: (event) => events.push(event),
      minPartialMs: Number.POSITIVE_INFINITY,
      ...options,
    });
    const feed = (count: number, ms: number, amplitude: number) => {
      for (let i = 0; i < count; i++) session.appendPcm(pcmChunk(ms, amplitude));
    };
    return { session, sent, events, feed };
  }

  it("keeps the configured pre-roll and a short tail in the final request", async () => {
    const { session, sent, feed } = recordingSession();
    // 80 ms chunks, close to what browsers send
    feed(10, 80, 0);
    feed(10, 80, 5000);
    feed(10, 80, 0);
    await session.finish();

    expect(sent).toHaveLength(1);
    const pcm = sent[0] ?? new Uint8Array(0);
    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    const samples = Array.from({ length: pcm.byteLength / 2 }, (_, i) =>
      view.getInt16(i * 2, true),
    );
    const samplesPerMs = REALTIME_SAMPLE_RATE / 1000;
    expect(samples.findIndex((sample) => sample !== 0) / samplesPerMs).toBe(320);
    const lastVoiced = samples.findLastIndex((sample) => sample !== 0);
    expect((samples.length - 1 - lastVoiced) / samplesPerMs).toBe(240);
  });

  it("does not transcribe a click, however long the silence around it", async () => {
    const transcribe = vi.fn(async () => "Thank you.");
    const { session, events, feed } = recordingSession({ transcribe, minPartialMs: 100 });
    feed(5, 85, 0);
    feed(1, 85, 20000);
    feed(12, 85, 0);
    await session.finish();
    expect(transcribe).not.toHaveBeenCalled();
    expect(events.map((event) => event.type)).toEqual(["speech_started", "speech_stopped"]);
  });

  it("keeps the short end of a word cut at the utterance length limit", async () => {
    const { session, sent, feed } = recordingSession({ maxUtteranceMs: 1000 });
    feed(11, 100, 5000);
    await session.finish();
    expect(sent.map((pcm) => pcm.byteLength / BYTES_PER_MS)).toEqual([1000, 100]);
  });

  it("bounds the utterances waiting for a slow provider and reports the loss once", async () => {
    let finishTranscription: () => void = () => {};
    const transcribe = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finishTranscription = () => resolve("text");
        }),
    );
    const { session, events, feed } = recordingSession({ transcribe, maxPendingFinals: 2 });
    for (let i = 0; i < 5; i++) {
      feed(3, 100, 5000);
      feed(8, 100, 0);
    }
    const errors = events.filter((event) => event.type === "error");
    expect(errors).toEqual([
      { type: "error", error: expect.any(RealtimeBacklogError), utteranceId: 3 },
    ]);

    const finished = session.finish();
    for (let i = 0; i < 2; i++) {
      await flushTasks();
      finishTranscription();
    }
    await finished;
    expect(transcribe).toHaveBeenCalledTimes(2);
  });
});
