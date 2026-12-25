import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  api,
  resolveApiBase,
  resolveAudioRealtimeUrl,
  resolveWebSocketUrl,
} from "./client";

describe("resolveApiBase", () => {
  it("uses explicit VITE_API_BASE_URL when provided", () => {
    expect(resolveApiBase("https://api.example.com/translate/api/", "./")).toBe(
      "https://api.example.com/translate/api",
    );
    expect(resolveApiBase("/custom-api/", "/")).toBe("/custom-api");
  });

  it("resolves to relative ./api for portable production builds", () => {
    expect(resolveApiBase("", "./")).toBe("./api");
    expect(resolveApiBase(undefined, "./")).toBe("./api");
    expect(resolveApiBase(undefined, "")).toBe("./api");
  });

  it("prefixes /api with Vite BASE_URL during root or subpath development", () => {
    expect(resolveApiBase("", "/")).toBe("/api");
    expect(resolveApiBase("", "/translate/")).toBe("/translate/api");
    expect(resolveApiBase("", "/tools/translate/")).toBe("/tools/translate/api");
  });

  it("builds ws/wss URLs for API paths using relative or absolute API bases", () => {
    expect(
      resolveWebSocketUrl("/audio/realtime", {
        apiBase: "./api",
        locationHref: "https://app.example.com/translate/",
        query: { source_lang: "ja" },
      }),
    ).toBe("wss://app.example.com/translate/api/audio/realtime?source_lang=ja");
    expect(
      resolveAudioRealtimeUrl(
        { sourceLang: "auto" },
        { apiBase: "http://127.0.0.1:8000/api", locationHref: "http://localhost:5173/" },
      ),
    ).toBe("ws://127.0.0.1:8000/api/audio/realtime?source_lang=auto");
    expect(
      resolveWebSocketUrl("/audio/realtime", {
        apiBase: "https://api.example.com/api/",
        locationHref: "https://app.example.com/",
      }),
    ).toBe("wss://api.example.com/api/audio/realtime");
  });
});

describe("streamSpeech", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts stream: true and forwards PCM chunks with response format headers", async () => {
    const fetchMock = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array([1, 2]));
              controller.enqueue(new Uint8Array([3, 4]));
              controller.close();
            },
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "audio/pcm",
              "X-Audio-Sample-Rate": "24000",
              "X-Audio-Channels": "1",
            },
          },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const chunks: number[][] = [];
    const formats: Array<{ sampleRate: number; channels: number }> = [];

    await api.streamSpeech(
      { text: "こんにちは", language: "ja" },
      {
        onAudio: (chunk, format) => {
          chunks.push(Array.from(chunk));
          formats.push(format);
        },
      },
    );

    expect(chunks).toEqual([
      [1, 2],
      [3, 4],
    ]);
    expect(formats).toEqual([
      { sampleRate: 24000, channels: 1 },
      { sampleRate: 24000, channels: 1 },
    ]);
    const call = fetchMock.mock.calls[0];
    expect(String(call?.[0])).toMatch(/\/api\/audio\/speech$/);
    const init = call?.[1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      text: "こんにちは",
      language: "ja",
      stream: true,
    });
  });

  it("maps HTTP errors and rejects responses without PCM format headers", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              detail: "Streaming TTS is off",
              code: "text_to_speech_not_configured",
            }),
            {
              status: 400,
              headers: { "Content-Type": "application/json" },
            },
          ),
      ),
    );
    await expect(api.streamSpeech({ text: "Hello" }, { onAudio: () => {} })).rejects.toMatchObject({
      status: 400,
      code: "text_to_speech_not_configured",
      message: "Streaming TTS is off",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("audio", {
            status: 200,
            headers: { "Content-Type": "audio/pcm" },
          }),
      ),
    );
    await expect(api.streamSpeech({ text: "Hello" }, { onAudio: () => {} })).rejects.toBeInstanceOf(
      ApiError,
    );
  });
});
