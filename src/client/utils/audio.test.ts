import { describe, expect, it, vi } from "vitest";
import {
  appendTranscriptToSource,
  concatBytes,
  createAudioBufferQueue,
  createPcm16Resampler,
  createPcmStreamPlayer,
  joinSpeechText,
  normalizeAudioMimeType,
  pcm16ToAudioBuffer,
  pickAudioRecorderMimeType,
} from "./audio";

describe("audio utilities", () => {
  it("normalizes recorded MIME types and chooses supported recorder codecs", () => {
    expect(normalizeAudioMimeType("audio/webm;codecs=opus")).toBe("audio/webm");
    expect(normalizeAudioMimeType("AUDIO/OGG;codecs=opus")).toBe("audio/ogg");
    expect(normalizeAudioMimeType("")).toBe("audio/webm");
    expect(
      pickAudioRecorderMimeType({
        isTypeSupported: (type) => type === "audio/ogg;codecs=opus",
      }),
    ).toBe("audio/ogg;codecs=opus");
    expect(
      pickAudioRecorderMimeType({
        isTypeSupported: () => false,
      }),
    ).toBe("");
  });

  it("appends dictated text on a new line without exceeding the source limit", () => {
    expect(appendTranscriptToSource("", "  こんにちは  ")).toBe("こんにちは");
    expect(appendTranscriptToSource("Existing", "more")).toBe("Existing\nmore");
    expect(appendTranscriptToSource("Existing\n", "more")).toBe("Existing\nmore");
    expect(appendTranscriptToSource("abc", "def", 5)).toBe("abc\nd");
    expect(appendTranscriptToSource("keep", "   ")).toBe("keep");
  });

  describe("createPcm16Resampler", () => {
    const tone = (frequency: number, sampleRate: number, seconds = 0.5) =>
      new Float32Array(sampleRate * seconds).map(
        (_, i) => 0.5 * Math.sin((2 * Math.PI * frequency * i) / sampleRate),
      );
    const toSamples = (pcm: Uint8Array) =>
      Array.from(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 2), (v) => v / 32768);
    const rms = (samples: number[]) =>
      Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);

    it("keeps speech and removes what 16 kHz cannot hold", () => {
      for (const rate of [44100, 48000]) {
        const speech = rms(toSamples(createPcm16Resampler(rate)(tone(1000, rate))));
        expect(speech).toBeCloseTo(0.354, 2);
        // Without a filter this tone would come back as a 5 kHz one at full strength
        const tooHigh = rms(toSamples(createPcm16Resampler(rate)(tone(11000, rate))));
        expect(tooHigh).toBeLessThan(0.005);
      }
    });

    it("gives the same result for one long chunk and many short ones", () => {
      const input = tone(440, 44100);
      const whole = toSamples(createPcm16Resampler(44100)(input));
      const resample = createPcm16Resampler(44100);
      const pieces: number[] = [];
      for (let i = 0; i < input.length; i += 4096) {
        pieces.push(...toSamples(resample(input.slice(i, i + 4096))));
      }
      expect(pieces).toEqual(whole);
      expect(whole.length).toBeGreaterThan(7980);
      expect(whole.length).toBeLessThanOrEqual(8000);
    });

    it("passes 16 kHz input through and rejects invalid rates", () => {
      const samples = toSamples(createPcm16Resampler(16000)(new Float32Array(1600).fill(0.5)));
      expect(samples.at(-1)).toBeCloseTo(0.5, 3);
      expect(createPcm16Resampler(48000)(new Float32Array(0)).byteLength).toBe(0);
      expect(() => createPcm16Resampler(0)).toThrow();
    });
  });

  it("joins live transcript fragments naturally for Latin and CJK text", () => {
    expect(joinSpeechText("Hello.", "World")).toBe("Hello. World");
    expect(joinSpeechText("こんにちは", "世界")).toBe("こんにちは世界");
    expect(joinSpeechText("これは", "API です")).toBe("これはAPI です");
    expect(joinSpeechText("你好。", "今天")).toBe("你好。今天");
    // Korean and accented Latin text need the space that English gets
    expect(joinSpeechText("안녕하세요", "저는 학생입니다")).toBe("안녕하세요 저는 학생입니다");
    expect(joinSpeechText("Il est allé", "au café")).toBe("Il est allé au café");
    expect(joinSpeechText("Hola.", "¿Cómo estás?")).toBe("Hola. ¿Cómo estás?");
    expect(joinSpeechText("Wait", ", please")).toBe("Wait, please");
    expect(joinSpeechText("", "text")).toBe("text");
    expect(joinSpeechText("text", "  ")).toBe("text");
  });
});

describe("PCM playback", () => {
  class FakeAudioBuffer {
    readonly duration: number;
    readonly channels: Float32Array[];
    constructor(
      numberOfChannels: number,
      readonly length: number,
      readonly sampleRate: number,
    ) {
      this.duration = length / sampleRate;
      this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    }
    getChannelData(channel: number): Float32Array {
      return this.channels[channel] ?? new Float32Array(0);
    }
  }

  class FakeBufferSource {
    buffer: FakeAudioBuffer | null = null;
    onended: (() => void) | null = null;
    connect = vi.fn();
    disconnect = vi.fn();
    start = vi.fn();
    stop = vi.fn();
  }

  function fakeContext() {
    const sources: FakeBufferSource[] = [];
    const context = {
      currentTime: 1,
      destination: {},
      state: "running",
      createBuffer: vi.fn(
        (channels: number, length: number, sampleRate: number) =>
          new FakeAudioBuffer(channels, length, sampleRate),
      ),
      createBufferSource: vi.fn(() => {
        const source = new FakeBufferSource();
        sources.push(source);
        return source;
      }),
      resume: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    return { context, audioContext: context as unknown as AudioContext, sources };
  }

  function pcm16(...samples: number[]): Uint8Array {
    const bytes = new Uint8Array(samples.length * 2);
    const view = new DataView(bytes.buffer);
    for (const [index, sample] of samples.entries()) view.setInt16(index * 2, sample, true);
    return bytes;
  }

  it("converts little-endian PCM16 into a buffer and drops a trailing partial frame", () => {
    const { audioContext, context } = fakeContext();
    const received = [
      pcm16(0, 16384).slice(0, 3),
      pcm16(0, 16384, -16384, -32768).slice(3),
      new Uint8Array([7]),
    ];
    const buffer = pcm16ToAudioBuffer(audioContext, concatBytes(received), {
      sampleRate: 24000,
      channels: 1,
    });
    expect(context.createBuffer).toHaveBeenCalledWith(1, 4, 24000);
    expect(Array.from(buffer?.getChannelData(0) ?? [])).toEqual([
      0,
      expect.closeTo(0.5),
      expect.closeTo(-0.5),
      -1,
    ]);
    expect(
      pcm16ToAudioBuffer(audioContext, new Uint8Array([1]), { sampleRate: 24000, channels: 1 }),
    ).toBeNull();
    expect(() =>
      pcm16ToAudioBuffer(audioContext, pcm16(1), { sampleRate: 0, channels: 1 }),
    ).toThrow();
  });

  it("deinterleaves stereo PCM", () => {
    const { audioContext } = fakeContext();
    const buffer = pcm16ToAudioBuffer(audioContext, pcm16(16384, -16384, 32767, 0), {
      sampleRate: 16000,
      channels: 2,
    });
    expect(buffer?.length).toBe(2);
    expect(Array.from(buffer?.getChannelData(0) ?? [])).toEqual([
      expect.closeTo(0.5),
      expect.closeTo(32767 / 32768),
    ]);
    expect(Array.from(buffer?.getChannelData(1) ?? [])).toEqual([expect.closeTo(-0.5), 0]);
  });

  it("plays buffers back to back, and starts anew after a gap", async () => {
    const { audioContext, context, sources } = fakeContext();
    const queue = createAudioBufferQueue(audioContext);
    const second = new FakeAudioBuffer(1, 24000, 24000) as unknown as AudioBuffer;
    const first = queue.play(new FakeAudioBuffer(1, 12000, 24000) as unknown as AudioBuffer);
    void queue.play(second);
    expect(sources.map((source) => source.start.mock.calls[0]?.[0])).toEqual([1.05, 1.55]);

    let played = false;
    void first.then(() => {
      played = true;
    });
    await Promise.resolve();
    expect(played).toBe(false);
    sources[0]?.onended?.();
    await first;
    expect(sources[0]?.disconnect).toHaveBeenCalled();

    context.currentTime = 10;
    void queue.play(second);
    expect(sources[2]?.start).toHaveBeenCalledWith(10.05);
  });

  it("plays a stream as it arrives once the lead is in, joining samples split between reads", async () => {
    const { audioContext, context, sources } = fakeContext();
    const player = createPcmStreamPlayer(audioContext, 0.3);
    const format = { sampleRate: 10, channels: 1 };
    const first = pcm16(100, 200, 300);
    player.append(first.slice(0, 5), format);
    expect(sources).toHaveLength(0);
    player.append(first.slice(5), format);
    expect(sources.map((source) => source.buffer?.length)).toEqual([2, 1]);
    expect(Array.from(sources[1]?.buffer?.getChannelData(0) ?? [])).toEqual([
      expect.closeTo(300 / 32768),
    ]);
    player.append(pcm16(1, 2), format);
    expect(sources.map((source) => source.start.mock.calls[0]?.[0])).toEqual([
      expect.closeTo(1.05),
      expect.closeTo(1.25),
      expect.closeTo(1.35),
    ]);

    let played = false;
    void player.whenPlayed().then(() => {
      played = true;
    });
    for (const source of sources.slice(0, 2)) source.onended?.();
    await Promise.resolve();
    expect(played).toBe(false);
    sources[2]?.onended?.();
    await vi.waitFor(() => expect(played).toBe(true));
    expect(context.createBuffer).toHaveBeenCalledTimes(3);
  });

  it("starts a stream shorter than the lead when it ends, and drops a split frame between streams", () => {
    const { audioContext, sources } = fakeContext();
    const player = createPcmStreamPlayer(audioContext, 0.3);
    const format = { sampleRate: 10, channels: 1 };
    player.append(pcm16(5), format);
    player.append(new Uint8Array([9]), format);
    expect(sources).toHaveLength(0);
    player.endStream();
    expect(sources).toHaveLength(1);
    player.append(pcm16(7), format);
    expect(Array.from(sources[1]?.buffer?.getChannelData(0) ?? [])).toEqual([
      expect.closeTo(7 / 32768),
    ]);
    player.cancel();
    player.append(pcm16(8), format);
    expect(sources).toHaveLength(2);
    expect(sources.every((source) => source.stop.mock.calls.length > 0)).toBe(true);
  });

  it("stops everything on cancel and resolves what was waiting", async () => {
    const { audioContext, sources } = fakeContext();
    const queue = createAudioBufferQueue(audioContext);
    const buffer = new FakeAudioBuffer(1, 2400, 24000) as unknown as AudioBuffer;
    const waiting = [queue.play(buffer), queue.play(buffer)];
    queue.cancel();
    await Promise.all(waiting);
    for (const source of sources) {
      expect(source.stop).toHaveBeenCalled();
      expect(source.disconnect).toHaveBeenCalled();
    }
    await queue.play(buffer);
    expect(sources).toHaveLength(2);
  });
});
