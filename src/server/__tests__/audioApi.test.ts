import { describe, expect, it, vi } from "vitest";
import { createApp } from "../app.ts";
import { LLMClientError } from "../services/llmErrors.ts";
import type {
  SynthesizedSpeech,
  SynthesizedSpeechStream,
  SynthesizeSpeechParams,
  SynthesizeSpeechStreamParams,
  TranscribeAudioParams,
  TranscribeAudioResult,
} from "../services/speechClient.ts";

const PROVIDERS = [
  {
    id: "text-only",
    name: "Text Only",
    base_url: "https://llm.example/v1",
    api_key: "sk-llm-secret",
    models: ["text-model"],
    discover_models: false,
  },
];
const STT = {
  name: "Speech Provider",
  base_url: "https://stt.example/v1",
  api_key: "sk-stt-secret",
  model: "whisper",
};
const TTS = {
  name: "Speech Provider",
  base_url: "https://tts.example/v1",
  api_key: "sk-tts-secret",
  model: "qwen3-tts",
  voices: ["vivian", { id: "ryan", name: "Ryan" }],
  language_format: "name",
  streaming: true,
};
const SPEECH_CONFIG = { providers: PROVIDERS, speech: { stt: STT, tts: TTS } };

const AUDIO_DATA_URL = `data:audio/webm;base64,${Buffer.from("audio-bytes").toString("base64")}`;

function postJson(
  app: ReturnType<typeof createApp>,
  path: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return Promise.resolve(
    app.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

describe("Audio speech endpoints", () => {
  it("names the speech services and voices without leaking connection details", async () => {
    const app = createApp({ registry: { providers: SPEECH_CONFIG } });
    const res = await app.request("/api/speech");
    const raw = await res.text();
    expect(JSON.parse(raw)).toEqual({
      stt: { name: "Speech Provider" },
      tts: {
        name: "Speech Provider",
        streaming: true,
        voices: [
          { id: "vivian", name: "vivian" },
          { id: "ryan", name: "Ryan" },
        ],
      },
    });
    for (const secret of ["whisper", "qwen3-tts", "example", "sk-"]) {
      expect(raw).not.toContain(secret);
    }

    const withInstructions = createApp({
      registry: {
        providers: {
          providers: PROVIDERS,
          speech: {
            tts: {
              ...TTS,
              instructions: "internal-default-tone",
              voices: [{ id: "vivian", name: "Vivian", instructions: "internal-voice-tone" }],
            },
          },
        },
      },
    });
    const publicWithInstructions = await (await withInstructions.request("/api/speech")).text();
    expect(publicWithInstructions).not.toContain("internal-default-tone");
    expect(publicWithInstructions).not.toContain("internal-voice-tone");

    const noSpeech = createApp({ registry: { providers: PROVIDERS } });
    expect(await (await noSpeech.request("/api/speech")).json()).toEqual({ stt: null, tts: null });
    expect((await app.request("/api/speech", { method: "POST" })).status).toBe(405);
  });

  it("transcribes recorded audio with the configured STT service", async () => {
    const mockTranscribe = vi.fn(
      async (_params: TranscribeAudioParams): Promise<TranscribeAudioResult> => ({
        text: "  こんにちは世界  ",
      }),
    );
    const app = createApp({
      registry: { providers: SPEECH_CONFIG },
      transcribeAudio: mockTranscribe,
    });

    const res = await postJson(app, "/api/audio/transcribe", {
      source_lang: "ja",
      audio_data_url: AUDIO_DATA_URL,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, string>;
    expect(body).toEqual({ transcribed_text: "こんにちは世界" });

    expect(mockTranscribe).toHaveBeenCalledWith(
      expect.objectContaining({
        baseUrl: "https://stt.example/v1",
        model: "whisper",
        mimeType: "audio/webm",
        language: "ja",
        apiKey: "sk-stt-secret",
        providerLabel: "Speech Provider",
      }),
    );
    const call = mockTranscribe.mock.calls[0]?.[0];
    expect(Buffer.from(call?.audioData ?? []).toString()).toBe("audio-bytes");
  });

  it("maps Chinese source languages to zh and omits language for auto", async () => {
    const mockTranscribe = vi.fn(
      async (_params: TranscribeAudioParams): Promise<TranscribeAudioResult> => ({
        text: "你好",
      }),
    );
    const app = createApp({
      registry: { providers: SPEECH_CONFIG },
      transcribeAudio: mockTranscribe,
    });

    await postJson(app, "/api/audio/transcribe", {
      audio_data_url: AUDIO_DATA_URL,
      source_lang: "zh-Hans",
    });
    await postJson(app, "/api/audio/transcribe", {
      audio_data_url: AUDIO_DATA_URL,
      source_lang: "auto",
    });
    expect(mockTranscribe.mock.calls[0]?.[0]).toMatchObject({ language: "zh" });
    expect(mockTranscribe.mock.calls[1]?.[0]).toMatchObject({ language: undefined });
  });

  it("rejects missing STT configuration, empty transcripts, and malformed requests", async () => {
    const mockTranscribe = vi.fn(
      async (_params: TranscribeAudioParams): Promise<TranscribeAudioResult> => ({ text: " " }),
    );
    const app = createApp({
      registry: { providers: SPEECH_CONFIG },
      transcribeAudio: mockTranscribe,
    });

    const noSpeech = createApp({
      registry: { providers: PROVIDERS },
      transcribeAudio: mockTranscribe,
    });
    const unconfigured = await postJson(noSpeech, "/api/audio/transcribe", {
      audio_data_url: AUDIO_DATA_URL,
    });
    expect(unconfigured.status).toBe(400);
    expect(((await unconfigured.json()) as { code?: string }).code).toBe(
      "speech_to_text_not_configured",
    );

    const empty = await postJson(app, "/api/audio/transcribe", {
      audio_data_url: AUDIO_DATA_URL,
    });
    expect(empty.status).toBe(502);
    expect(((await empty.json()) as { code?: string }).code).toBe("empty_response");

    const invalid = await postJson(app, "/api/audio/transcribe", {
      audio_data_url: "data:video/webm;base64,AAAA",
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toHaveProperty("audio_data_url");

    expect((await app.request("/api/audio/transcribe")).status).toBe(405);
  });

  it("reports upstream transcription errors with a rate-limit code", async () => {
    const mockTranscribe = vi.fn(async (_params: TranscribeAudioParams) => {
      throw new LLMClientError("Too many requests whisper", 429, "upstream_http", 12);
    });
    const app = createApp({
      registry: { providers: SPEECH_CONFIG },
      transcribeAudio: mockTranscribe,
    });

    const res = await postJson(app, "/api/audio/transcribe", {
      audio_data_url: AUDIO_DATA_URL,
    });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("12");
    const raw = await res.text();
    expect(raw).toContain("provider_rate_limited");
    expect(raw).not.toContain("whisper");
  });

  it("synthesizes speech audio with the configured service and default voice", async () => {
    const mockSpeech = vi.fn(
      async (_params: SynthesizeSpeechParams): Promise<SynthesizedSpeech> => ({
        audio: new Uint8Array([1, 2, 3, 4]),
        contentType: "audio/mpeg",
      }),
    );
    const app = createApp({
      registry: { providers: SPEECH_CONFIG },
      synthesizeSpeech: mockSpeech,
    });

    const res = await postJson(app, "/api/audio/speech", {
      text: " こんにちは ",
      language: "ja",
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([1, 2, 3, 4]);
    expect(mockSpeech).toHaveBeenCalledWith(
      expect.objectContaining({
        baseUrl: "https://tts.example/v1",
        model: "qwen3-tts",
        input: "こんにちは",
        voice: "vivian",
        language: "Japanese",
        apiKey: "sk-tts-secret",
        providerLabel: "Speech Provider",
      }),
    );
  });

  it("reads with the voice the user chose, or the default when it is not offered", async () => {
    const mockSpeech = vi.fn(
      async (_params: SynthesizeSpeechParams): Promise<SynthesizedSpeech> => ({
        audio: new Uint8Array([1]),
        contentType: "audio/mpeg",
      }),
    );
    const app = createApp({
      registry: { providers: SPEECH_CONFIG },
      synthesizeSpeech: mockSpeech,
    });
    for (const voice of ["ryan", "removed", undefined]) {
      expect((await postJson(app, "/api/audio/speech", { text: "Hello", voice })).status).toBe(200);
    }
    expect(mockSpeech.mock.calls.map(([params]) => params.voice)).toEqual([
      "ryan",
      "vivian",
      "vivian",
    ]);
    const invalid = await postJson(app, "/api/audio/speech", { text: "Hello", voice: 5 });
    expect(invalid.status).toBe(400);
  });

  it("passes configured default and per-voice instructions for both buffered and streamed speech", async () => {
    const mockSpeech = vi.fn(
      async (_params: SynthesizeSpeechParams): Promise<SynthesizedSpeech> => ({
        audio: new Uint8Array([1]),
        contentType: "audio/mpeg",
      }),
    );
    const mockStream = vi.fn(
      async (_params: SynthesizeSpeechStreamParams): Promise<SynthesizedSpeechStream> => ({
        sampleRate: 24000,
        channels: 1,
        contentType: "audio/pcm",
        stream: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2]));
            controller.close();
          },
        }),
      }),
    );
    const app = createApp({
      registry: {
        providers: {
          providers: PROVIDERS,
          speech: {
            tts: {
              ...TTS,
              instructions: "Speak in a calm, neutral tone.",
              voices: [
                { id: "ono_anna", name: "Ono Anna" },
                { id: "ryan", name: "Ryan", instructions: "Warm, steady narration." },
                { id: "plain", name: "Plain", instructions: "" },
              ],
            },
          },
        },
      },
      synthesizeSpeech: mockSpeech,
      streamSynthesizeSpeech: mockStream,
    });

    for (const voice of ["ono_anna", "ryan", "plain"]) {
      expect((await postJson(app, "/api/audio/speech", { text: "Hello", voice })).status).toBe(200);
      expect(
        (await postJson(app, "/api/audio/speech", { text: "Hello", voice, stream: true })).status,
      ).toBe(200);
    }
    expect(mockSpeech.mock.calls.map(([params]) => params.instructions)).toEqual([
      "Speak in a calm, neutral tone.",
      "Warm, steady narration.",
      undefined,
    ]);
    expect(mockStream.mock.calls.map(([params]) => params.instructions)).toEqual([
      "Speak in a calm, neutral tone.",
      "Warm, steady narration.",
      undefined,
    ]);
  });

  it("streams PCM speech audio with format headers when stream is requested", async () => {
    const mockStream = vi.fn(
      async (_params: SynthesizeSpeechStreamParams): Promise<SynthesizedSpeechStream> => ({
        sampleRate: 24000,
        channels: 1,
        contentType: "audio/pcm",
        stream: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3, 4]));
            controller.enqueue(new Uint8Array([5, 6, 7, 8]));
            controller.close();
          },
        }),
      }),
    );
    const app = createApp({
      registry: { providers: SPEECH_CONFIG },
      streamSynthesizeSpeech: mockStream,
    });

    const res = await postJson(app, "/api/audio/speech", {
      text: " こんにちは ",
      language: "ja",
      stream: true,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/pcm");
    expect(res.headers.get("x-audio-sample-rate")).toBe("24000");
    expect(res.headers.get("x-audio-channels")).toBe("1");
    expect(res.headers.get("x-tts-streaming")).toBe("1");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(mockStream).toHaveBeenCalledWith(
      expect.objectContaining({
        baseUrl: "https://tts.example/v1",
        model: "qwen3-tts",
        input: "こんにちは",
        voice: "vivian",
        language: "Japanese",
        apiKey: "sk-tts-secret",
        providerLabel: "Speech Provider",
      }),
    );
  });

  it("rejects stream requests when streaming TTS is not configured", async () => {
    const mockStream = vi.fn(
      async (_params: SynthesizeSpeechStreamParams): Promise<SynthesizedSpeechStream> => ({
        sampleRate: 24000,
        channels: 1,
        contentType: "audio/pcm",
        stream: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.close();
          },
        }),
      }),
    );
    const app = createApp({
      registry: {
        providers: { providers: PROVIDERS, speech: { tts: { ...TTS, streaming: false } } },
      },
      streamSynthesizeSpeech: mockStream,
    });

    const res = await postJson(app, "/api/audio/speech", {
      text: "Hello",
      stream: true,
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code?: string; detail?: string };
    expect(body.code).toBe("text_to_speech_not_configured");
    expect(body.detail).toContain("Streaming");
    expect(mockStream).not.toHaveBeenCalled();
  });

  it("rejects missing TTS configuration, invalid text, and unsupported methods", async () => {
    const mockSpeech = vi.fn(
      async (_params: SynthesizeSpeechParams): Promise<SynthesizedSpeech> => ({
        audio: new Uint8Array([1]),
        contentType: "audio/mpeg",
      }),
    );
    const app = createApp({
      registry: { providers: SPEECH_CONFIG },
      synthesizeSpeech: mockSpeech,
    });

    const noSpeech = createApp({
      registry: { providers: PROVIDERS },
      synthesizeSpeech: mockSpeech,
    });
    const unconfigured = await postJson(noSpeech, "/api/audio/speech", {
      text: "Hello",
    });
    expect(unconfigured.status).toBe(400);
    expect(((await unconfigured.json()) as { code?: string }).code).toBe(
      "text_to_speech_not_configured",
    );

    const blank = await postJson(app, "/api/audio/speech", {
      text: "   ",
    });
    expect(blank.status).toBe(400);
    expect(await blank.json()).toHaveProperty("text");

    expect((await app.request("/api/audio/speech")).status).toBe(405);
    expect(mockSpeech).not.toHaveBeenCalled();
  });

  it("maps upstream TTS errors and redacts real model IDs", async () => {
    const mockSpeech = vi.fn(async (_params: SynthesizeSpeechParams) => {
      throw new LLMClientError(
        'Error from "Speech Provider" (400): Invalid voice for qwen3-tts',
        400,
        "upstream_http",
      );
    });
    const app = createApp({
      registry: { providers: SPEECH_CONFIG },
      synthesizeSpeech: mockSpeech,
    });

    const res = await postJson(app, "/api/audio/speech", {
      text: "Hello",
    });
    expect(res.status).toBe(502);
    const raw = await res.text();
    expect(raw).toContain("upstream_http");
    expect(raw).not.toContain("qwen3-tts");
  });

  function speechRequest(body: Record<string, unknown>, signal?: AbortSignal): Request {
    return new Request("http://localhost/api/audio/speech", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi", ...body }),
      signal,
    });
  }

  /** Synthesis that only ends when its signal aborts. */
  const synthesizeUntilAborted = ({ signal }: SynthesizeSpeechParams) =>
    new Promise<SynthesizedSpeech>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason));
    });

  it("treats a client that stops waiting as a cancellation, not a server error", async () => {
    const logger = {
      level: "debug" as const,
      format: "json" as const,
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const synthesizeSpeech = vi.fn(synthesizeUntilAborted);
    const app = createApp({ registry: { providers: SPEECH_CONFIG }, synthesizeSpeech, logger });

    const controller = new AbortController();
    const pending = app.request(speechRequest({}, controller.signal));
    await vi.waitFor(() => expect(synthesizeSpeech).toHaveBeenCalled());
    controller.abort();

    expect((await pending).status).toBe(499);
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith("llm.audio.cancelled", expect.anything());
  });

  it("ends pending speech requests when the server shuts down", async () => {
    const shutdown = new AbortController();
    const synthesizeSpeech = vi.fn(synthesizeUntilAborted);
    const app = createApp({
      registry: { providers: SPEECH_CONFIG },
      synthesizeSpeech,
      shutdownSignal: shutdown.signal,
    });
    const pending = app.request(speechRequest({}));
    await vi.waitFor(() => expect(synthesizeSpeech).toHaveBeenCalled());
    shutdown.abort(new Error("Server shutting down"));
    expect((await pending).status).toBe(503);
  });

  it("limits concurrent speech requests and frees the slot when they end", async () => {
    let finishSpeech: () => void = () => {};
    const synthesizeSpeech = vi.fn(
      () =>
        new Promise<SynthesizedSpeech>((resolve) => {
          finishSpeech = () => resolve({ audio: new Uint8Array([1]), contentType: "audio/mpeg" });
        }),
    );
    const app = createApp({
      registry: { providers: SPEECH_CONFIG },
      synthesizeSpeech,
      transcribeAudio: async () => ({ text: "ok" }),
      security: { concurrencyLimit: { maxGlobal: 10, maxPerIp: 1 } },
    });
    const transcribe = () =>
      postJson(app, "/api/audio/transcribe", {
        audio_data_url: AUDIO_DATA_URL,
      });

    const first = app.request(speechRequest({}));
    await vi.waitFor(() => expect(synthesizeSpeech).toHaveBeenCalled());
    for (const refused of [await app.request(speechRequest({})), await transcribe()]) {
      expect(refused.status).toBe(429);
      expect(((await refused.json()) as { code: string }).code).toBe("too_many_streams");
    }

    finishSpeech();
    expect((await first).status).toBe(200);
    expect((await transcribe()).status).toBe(200);
  });

  it("frees the slot of a speech stream that is cancelled or no longer read", async () => {
    const cancelUpstream = vi.fn();
    const app = createApp({
      registry: { providers: SPEECH_CONFIG },
      streamSynthesizeSpeech: async (): Promise<SynthesizedSpeechStream> => ({
        sampleRate: 24000,
        channels: 1,
        contentType: "audio/pcm",
        stream: new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.enqueue(new Uint8Array([1, 2]));
          },
          cancel: cancelUpstream,
        }),
      }),
      streamWriteStallMs: 50,
      security: { concurrencyLimit: { maxGlobal: 10, maxPerIp: 1 } },
    });

    const cancelled = await app.request(speechRequest({ stream: true }));
    expect(cancelled.status).toBe(200);
    expect((await app.request(speechRequest({ stream: true }))).status).toBe(429);
    await cancelled.body?.cancel();
    expect(cancelUpstream).toHaveBeenCalledTimes(1);

    const stalled = await app.request(speechRequest({ stream: true }));
    expect(stalled.status).toBe(200);
    await vi.waitFor(() => expect(cancelUpstream).toHaveBeenCalledTimes(2));
    await expect(stalled.arrayBuffer()).rejects.toThrow();
    expect((await app.request(speechRequest({ stream: true }))).status).toBe(200);
  });
});
