// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "../api/client";
import { useSpeechSynthesis } from "./useSpeechSynthesis";

vi.mock("../api/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api/client")>();
  return {
    ...original,
    api: { ...original.api, synthesizeSpeech: vi.fn(), streamSpeech: vi.fn() },
  };
});

class FakeAudio {
  src = "";
  /** What each play() call played. */
  played: string[] = [];
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  play = vi.fn(async () => {
    this.played.push(this.src);
    queueMicrotask(() => this.onended?.());
  });
  pause = vi.fn();

  constructor() {
    audioInstances.push(this);
  }
}

class FakeStreamAudioBuffer {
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

class FakeStreamSource {
  buffer: FakeStreamAudioBuffer | null = null;
  onended: (() => void) | null = null;
  connect = vi.fn();
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
  get startedAt(): number | undefined {
    return this.start.mock.calls[0]?.[0];
  }
}

let streamAudioContexts: FakeStreamAudioContext[] = [];

class FakeStreamAudioContext {
  sampleRate = 48000;
  currentTime = 0;
  destination = {};
  state = "running";
  sources: FakeStreamSource[] = [];
  createBuffer = vi.fn(
    (channels: number, length: number, sampleRate: number) =>
      new FakeStreamAudioBuffer(channels, length, sampleRate),
  );
  createBufferSource = vi.fn(() => {
    const source = new FakeStreamSource();
    this.sources.push(source);
    return source;
  });
  resume = vi.fn(async () => {});
  close = vi.fn(async () => {});
  constructor() {
    streamAudioContexts.push(this);
  }
}

let audioInstances: FakeAudio[] = [];

const times = (...seconds: number[]) => seconds.map((second) => expect.closeTo(second, 9));

const flush = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));

const PARAGRAPH_PARTS = [1, 2, 3].map((paragraph) =>
  Array.from({ length: 9 }, (_, i) => `Paragraph ${paragraph} sentence ${i + 1}.`).join(" "),
);
const THREE_PARAGRAPHS = PARAGRAPH_PARTS.join("\n\n");

beforeEach(() => {
  audioInstances = [];
  streamAudioContexts = [];
  vi.stubGlobal("Audio", FakeAudio);
  URL.createObjectURL = vi.fn((blob) =>
    (blob as Blob).type === "audio/wav" ? "blob:silence" : "blob:speech",
  );
  URL.revokeObjectURL = vi.fn();
  vi.mocked(api.synthesizeSpeech).mockResolvedValue(new Blob(["audio"], { type: "audio/mpeg" }));
  vi.mocked(api.streamSpeech).mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("useSpeechSynthesis with backend TTS", () => {
  it("requests speech in the chosen voice and plays the returned audio", async () => {
    const { result } = renderHook(() =>
      useSpeechSynthesis({ backend: { voice: "ryan", streaming: false } }),
    );
    expect(result.current.isSupported).toBe(true);

    act(() => {
      result.current.speak("target", "Short sentence.", "en");
    });
    expect(result.current.speakingKey).toBe("target");

    await vi.waitFor(() =>
      expect(api.synthesizeSpeech).toHaveBeenCalledWith(
        { text: "Short sentence.", language: "en", voice: "ryan" },
        expect.any(AbortSignal),
      ),
    );
    await vi.waitFor(() => expect(result.current.speakingKey).toBeNull());
    expect(audioInstances).toHaveLength(1);
    expect(audioInstances[0]?.played).toEqual(["blob:silence", "blob:speech"]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:silence");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:speech");
  });

  it("stops backend playback and aborts pending requests when toggled off", async () => {
    let resolveSpeech: (blob: Blob) => void = () => {};
    vi.mocked(api.synthesizeSpeech).mockImplementation(
      () =>
        new Promise<Blob>((resolve) => {
          resolveSpeech = resolve;
        }),
    );
    const { result } = renderHook(() =>
      useSpeechSynthesis({ backend: { voice: "ryan", streaming: false } }),
    );

    act(() => {
      result.current.speak("source", "Longer text", "en");
    });
    await vi.waitFor(() => expect(api.synthesizeSpeech).toHaveBeenCalled());
    act(() => {
      result.current.speak("source", "Longer text", "en");
    });
    expect(result.current.speakingKey).toBeNull();
    resolveSpeech(new Blob(["audio"], { type: "audio/mpeg" }));
    await Promise.resolve();
    expect(audioInstances[0]?.played).toEqual(["blob:silence"]);
    expect(audioInstances[0]?.pause).toHaveBeenCalled();
  });

  it("plays every chunk on the one element unlocked during the click", async () => {
    const { result } = renderHook(() =>
      useSpeechSynthesis({ backend: { voice: "ryan", streaming: false } }),
    );

    act(() => {
      result.current.speak("source", THREE_PARAGRAPHS, "en");
    });
    // Safari only allows this inside the click, before any speech has arrived
    expect(audioInstances[0]?.played).toEqual(["blob:silence"]);

    await vi.waitFor(() => expect(result.current.speakingKey).toBeNull());
    const requests = vi.mocked(api.synthesizeSpeech).mock.calls.length;
    expect(requests).toBeGreaterThan(1);
    expect(audioInstances).toHaveLength(1);
    expect(audioInstances[0]?.played).toHaveLength(1 + requests);
    expect(result.current.speechErrorKey).toBeNull();
  });

  it("flattens line breaks and merges short lines into one synthesis request", async () => {
    const text = Array.from({ length: 8 }, (_, i) => `Line ${i + 1}.`).join("\n");
    const { result } = renderHook(() =>
      useSpeechSynthesis({ backend: { voice: "ryan", streaming: false } }),
    );

    act(() => {
      result.current.speak("source", text, "en");
    });
    await vi.waitFor(() => expect(result.current.speakingKey).toBeNull());
    expect(vi.mocked(api.synthesizeSpeech).mock.calls.map(([payload]) => payload)).toEqual([
      { text: text.replace(/\n/g, " "), language: "en", voice: "ryan" },
    ]);
  });

  it("asks for the next part while one plays, and plays them in order", async () => {
    const names = new Map<Blob, string>();
    URL.createObjectURL = vi.fn((blob) => names.get(blob as Blob) ?? "blob:silence");
    const pending: { text: string; resolve: (blob: Blob) => void }[] = [];
    vi.mocked(api.synthesizeSpeech).mockImplementation(
      (payload) =>
        new Promise<Blob>((resolve) => {
          pending.push({ text: payload.text, resolve });
        }),
    );
    const answer = (index: number) => {
      const blob = new Blob([String(index)], { type: "audio/mpeg" });
      names.set(blob, `blob:part-${index}`);
      pending[index]?.resolve(blob);
    };
    const { result } = renderHook(() =>
      useSpeechSynthesis({ backend: { voice: "ryan", streaming: false } }),
    );

    act(() => result.current.speak("source", PARAGRAPH_PARTS[0] ?? "", "en"));
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    // The first part is short, so that reading starts soon
    expect(pending[0]?.text).toBe("Paragraph 1 sentence 1. Paragraph 1 sentence 2.");
    expect(pending[1]?.text).toMatch(/^Paragraph 1 sentence 3\. .* Paragraph 1 sentence 7\.$/);
    answer(1);
    await flush();
    expect(audioInstances[0]?.played).toEqual(["blob:silence"]);
    expect(pending).toHaveLength(2);

    answer(0);
    await vi.waitFor(() => expect(pending).toHaveLength(3));
    answer(2);
    await vi.waitFor(() => expect(result.current.speakingKey).toBeNull());
    expect(audioInstances[0]?.played).toEqual([
      "blob:silence",
      "blob:part-0",
      "blob:part-1",
      "blob:part-2",
    ]);
    expect(result.current.speechErrorKey).toBeNull();
  });

  it("stops reading when another voice is chosen, and reads with it next", async () => {
    vi.mocked(api.synthesizeSpeech).mockImplementationOnce(() => new Promise<Blob>(() => {}));
    const { result, rerender } = renderHook(
      ({ voice }) => useSpeechSynthesis({ backend: { voice, streaming: false } }),
      { initialProps: { voice: "vivian" } },
    );
    act(() => result.current.speak("source", "Hello", "en"));
    expect(result.current.speakingKey).toBe("source");

    rerender({ voice: "ryan" });
    expect(result.current.speakingKey).toBeNull();
    expect(vi.mocked(api.synthesizeSpeech).mock.calls[0]?.[1]?.aborted).toBe(true);

    act(() => result.current.speak("source", "Hello", "en"));
    expect(vi.mocked(api.synthesizeSpeech).mock.calls.map(([payload]) => payload.voice)).toEqual([
      "vivian",
      "ryan",
    ]);
  });

  it("shows an error state briefly when synthesis fails", async () => {
    vi.mocked(api.synthesizeSpeech).mockRejectedValue(new Error("TTS failed"));
    const { result } = renderHook(() =>
      useSpeechSynthesis({ backend: { voice: "ryan", streaming: false } }),
    );

    act(() => {
      result.current.speak("source", "Hello", "en");
    });
    await vi.waitFor(() => expect(result.current.speakingKey).toBeNull());
    expect(result.current.speechErrorKey).toBe("source");
  });
});

describe("useSpeechSynthesis streaming backend TTS", () => {
  function controlStreams() {
    const streams: {
      payload: unknown;
      signal: AbortSignal | undefined;
      send: (frames: number) => void;
      finish: () => void;
      fail: (error: unknown) => void;
    }[] = [];
    vi.mocked(api.streamSpeech).mockImplementation(
      (payload, handlers, signal) =>
        new Promise<void>((resolve, reject) => {
          signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
          streams.push({
            payload,
            signal,
            send: (frames) =>
              handlers.onAudio(new Uint8Array(frames * 2), { sampleRate: 24000, channels: 1 }),
            finish: resolve,
            fail: reject,
          });
        }),
    );
    return streams;
  }

  function renderStreaming() {
    vi.stubGlobal("AudioContext", FakeStreamAudioContext);
    return renderHook(() => useSpeechSynthesis({ backend: { voice: "ryan", streaming: true } }));
  }

  async function endSources(context: FakeStreamAudioContext | undefined, from = 0) {
    for (const source of context?.sources.slice(from) ?? []) {
      act(() => source.onended?.());
      await flush();
    }
  }

  it("plays each part as it arrives, asking for the next one while the one before plays", async () => {
    const streams = controlStreams();
    const { result } = renderStreaming();
    act(() => result.current.speak("target", THREE_PARAGRAPHS, "en"));
    expect(result.current.speakingKey).toBe("target");
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    expect(streams.map(({ payload }) => payload)).toEqual(
      PARAGRAPH_PARTS.slice(0, 2).map((text) => ({
        text,
        language: "en",
        voice: "ryan",
        stream: true,
      })),
    );
    const context = streamAudioContexts[0];

    streams[0]?.send(2400);
    expect(context?.sources).toHaveLength(0);
    streams[0]?.send(4800);
    expect(context?.sources.map((source) => source.startedAt)).toEqual(times(0.05, 0.15));
    streams[1]?.send(2400);
    streams[0]?.send(2400);
    expect(context?.sources.map((source) => source.startedAt)).toEqual(times(0.05, 0.15, 0.35));
    streams[0]?.finish();
    await vi.waitFor(() => expect(context?.sources).toHaveLength(4));
    expect(context?.sources[3]?.startedAt).toBeCloseTo(0.45);
    await flush();
    expect(streams).toHaveLength(2);
    await endSources(context);
    await vi.waitFor(() => expect(streams).toHaveLength(3));
    expect(streams[2]?.payload).toMatchObject({ text: PARAGRAPH_PARTS[2] });

    streams[1]?.finish();
    streams[2]?.send(2400);
    streams[2]?.finish();
    await vi.waitFor(() => expect(context?.sources).toHaveLength(5));
    await endSources(context, 3);
    await vi.waitFor(() => expect(result.current.speakingKey).toBeNull());
    expect(context?.close).toHaveBeenCalled();
    expect(result.current.speechErrorKey).toBeNull();
  });

  it("plays the audio that arrived before reporting a part that failed, and asks for no more", async () => {
    const streams = controlStreams();
    const { result } = renderStreaming();
    act(() => result.current.speak("target", THREE_PARAGRAPHS, "en"));
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    streams[1]?.fail(new Error("The stream was cut off"));
    streams[0]?.send(9600);
    streams[0]?.finish();
    const context = streamAudioContexts[0];
    await vi.waitFor(() => expect(context?.sources).toHaveLength(1));
    await flush();
    expect(context?.sources[0]?.stop).not.toHaveBeenCalled();
    expect(result.current.speakingKey).toBe("target");
    expect(result.current.speechErrorKey).toBeNull();

    await endSources(context);
    await vi.waitFor(() => expect(result.current.speechErrorKey).toBe("target"));
    expect(result.current.speakingKey).toBeNull();
    expect(streams).toHaveLength(2);
  });

  it("asks again for a part the server turned away while the one before it was running", async () => {
    const streams = controlStreams();
    const { result } = renderStreaming();
    act(() => result.current.speak("target", THREE_PARAGRAPHS, "en"));
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    streams[1]?.fail(new ApiError("Too many requests", { status: 429, code: "too_many_streams" }));
    await flush();
    expect(streams).toHaveLength(2);
    streams[0]?.send(9600);
    streams[0]?.finish();
    await vi.waitFor(() => expect(streams).toHaveLength(3));
    expect(streams[2]?.payload).toMatchObject({ text: PARAGRAPH_PARTS[1] });

    const context = streamAudioContexts[0];
    streams[2]?.send(9600);
    streams[2]?.finish();
    await vi.waitFor(() => expect(context?.sources).toHaveLength(2));
    await endSources(context);
    await vi.waitFor(() => expect(streams).toHaveLength(4));
    streams[3]?.send(9600);
    streams[3]?.finish();
    await vi.waitFor(() => expect(context?.sources).toHaveLength(3));
    await endSources(context, 2);
    await vi.waitFor(() => expect(result.current.speakingKey).toBeNull());
    expect(result.current.speechErrorKey).toBeNull();
  });

  it("does not ask again for a part cut off after its audio started", async () => {
    const streams = controlStreams();
    const { result } = renderStreaming();
    act(() => result.current.speak("target", THREE_PARAGRAPHS, "en"));
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    streams[0]?.send(9600);
    streams[0]?.fail(new ApiError("Too many requests", { status: 429, code: "too_many_streams" }));
    const context = streamAudioContexts[0];
    await vi.waitFor(() => expect(context?.sources).toHaveLength(1));
    await endSources(context);
    await vi.waitFor(() => expect(result.current.speechErrorKey).toBe("target"));
    expect(streams).toHaveLength(2);
  });

  it("aborts every request and stops scheduled audio when toggled off", async () => {
    const streams = controlStreams();
    const { result } = renderStreaming();
    act(() => result.current.speak("source", THREE_PARAGRAPHS, "en"));
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    streams[0]?.send(9600);
    const context = streamAudioContexts[0];
    expect(context?.sources).toHaveLength(1);

    act(() => result.current.speak("source", THREE_PARAGRAPHS, "en"));
    expect(result.current.speakingKey).toBeNull();
    expect(streams.every(({ signal }) => signal?.aborted)).toBe(true);
    expect(context?.sources[0]?.stop).toHaveBeenCalled();
    expect(context?.close).toHaveBeenCalled();
    await flush();
    expect(result.current.speechErrorKey).toBeNull();
    await flush();
    expect(streams).toHaveLength(2);
  });
});

describe("useSpeechSynthesis browser fallback", () => {
  it("keeps cached on-device voices when getVoices briefly returns an empty list", async () => {
    const localVoices = [{ lang: "ja-JP", localService: true, default: true, name: "JA Local" }];
    let returnEmpty = false;
    const spoken: Array<{ text: string; onend?: () => void }> = [];
    const synth = {
      getVoices: vi.fn(() => (returnEmpty ? [] : localVoices)),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      cancel: vi.fn(),
      speak: vi.fn((utterance: { text: string; onend?: () => void }) => {
        spoken.push(utterance);
        queueMicrotask(() => utterance.onend?.());
      }),
    };
    class FakeUtterance {
      lang = "";
      voice: unknown = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(public text: string) {}
    }
    vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: synth,
    });

    const { result } = renderHook(() => useSpeechSynthesis());
    expect(result.current.isSupported).toBe(true);

    act(() => {
      result.current.speak("source", "こんにちは", "ja");
    });
    await vi.waitFor(() => expect(result.current.speakingKey).toBeNull());
    expect(spoken).toHaveLength(1);
    expect(result.current.voiceUnavailableKey).toBeNull();

    returnEmpty = true;
    act(() => {
      result.current.speak("target", "ありがとう", "ja");
    });
    await vi.waitFor(() => expect(result.current.speakingKey).toBeNull());
    expect(spoken).toHaveLength(2);
    expect(result.current.voiceUnavailableKey).toBeNull();
  });
});
