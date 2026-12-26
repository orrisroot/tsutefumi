import { afterEach, describe, expect, it, vi } from "vitest";
import {
  openSynthesizedSpeechStream,
  type SynthesizeSpeechParams,
  synthesizeSpeech,
  type TranscribeAudioParams,
  transcribeAudio,
} from "../services/speechClient.ts";
import { formatTtsLanguage } from "../services/speechLanguage.ts";
import {
  parseAudioDataUrl,
  validateAudioTranscribeRequest,
  validateSpeechSynthesisRequest,
} from "../validation.ts";

describe("TTS language formatting", () => {
  it("formats language names/codes and skips auto or disabled modes", () => {
    expect(formatTtsLanguage("ja", "name")).toBe("Japanese");
    expect(formatTtsLanguage("en", "name")).toBe("English");
    expect(formatTtsLanguage("zh-Hans", "name")).toBe("Chinese");
    expect(formatTtsLanguage("zh-Hant", "code")).toBe("zh");
    expect(formatTtsLanguage("ja", "code")).toBe("ja");
    expect(formatTtsLanguage("ja", "none")).toBeUndefined();
    expect(formatTtsLanguage("auto", "name")).toBeUndefined();
    expect(formatTtsLanguage("", "name")).toBeUndefined();
  });
});

describe("audio request validation", () => {
  const base64 = Buffer.from("hello audio").toString("base64");
  const audioUrl = `data:audio/webm;base64,${base64}`;

  it("accepts supported audio data URLs and decodes them", () => {
    const result = validateAudioTranscribeRequest({ audio_data_url: audioUrl, source_lang: "ja" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toEqual({
      source_lang: "ja",
      audio_data_url: audioUrl,
    });
    const decoded = parseAudioDataUrl(audioUrl);
    expect(decoded?.mimeType).toBe("audio/webm");
    expect(Buffer.from(decoded?.data ?? []).toString()).toBe("hello audio");
  });

  it("rejects unsupported or malformed audio and invalid language hints", () => {
    for (const audio_data_url of [
      `data:video/webm;base64,${base64}`,
      `data:audio/svg+xml;base64,${base64}`,
      "not-a-data-url",
      "",
    ]) {
      const result = validateAudioTranscribeRequest({ audio_data_url });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.audio_data_url).toBeTruthy();
    }
    const badLang = validateAudioTranscribeRequest({
      audio_data_url: audioUrl,
      source_lang: "xx",
    });
    expect(badLang.ok).toBe(false);
    if (!badLang.ok) expect(badLang.errors.source_lang).toBeTruthy();
  });

  it("validates speech synthesis text, language, and stream flag", () => {
    const ok = validateSpeechSynthesisRequest({ text: "  Hello  ", voice: "ryan" });
    expect(ok).toMatchObject({
      ok: true,
      data: { text: "Hello", voice: "ryan", language: "auto", stream: false },
    });
    expect(validateSpeechSynthesisRequest({ text: "こんにちは", language: "ja" })).toMatchObject({
      ok: true,
      data: { language: "ja" },
    });
    expect(validateSpeechSynthesisRequest({ text: "Hello", stream: true })).toMatchObject({
      ok: true,
      data: { stream: true },
    });
    expect(validateSpeechSynthesisRequest({ text: "   " }).ok).toBe(false);
    expect(validateSpeechSynthesisRequest({ text: "a".repeat(5000) }).ok).toBe(false);
    expect(validateSpeechSynthesisRequest({ text: "Hello", language: "xx" }).ok).toBe(false);
    const badStream = validateSpeechSynthesisRequest({ text: "Hello", stream: "yes" });
    expect(badStream.ok).toBe(false);
    if (!badStream.ok) expect(badStream.errors.stream).toBeTruthy();
  });
});

describe("audio provider client", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uploads recorded audio as multipart form data and parses the transcript", async () => {
    const fakeFetch = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(JSON.stringify({ text: "こんにちは" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    ) as unknown as typeof fetch;

    const params: TranscribeAudioParams = {
      baseUrl: "https://llm.example/v1/",
      model: "whisper",
      audioData: new Uint8Array([1, 2, 3]),
      mimeType: "audio/webm;codecs=opus",
      language: "ja",
      apiKey: "sk-test",
      providerLabel: "Speech",
    };
    const result = await transcribeAudio(params, fakeFetch);
    expect(result).toEqual({ text: "こんにちは" });

    const call = vi.mocked(fakeFetch).mock.calls[0];
    expect(call?.[0]).toBe("https://llm.example/v1/audio/transcriptions");
    const init = call?.[1];
    expect(init?.method).toBe("POST");
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer sk-test");
    expect(headers["Content-Type"]).toBeUndefined();
    const form = init?.body as FormData;
    expect(form.get("model")).toBe("whisper");
    expect(form.get("language")).toBe("ja");
    expect(form.get("response_format")).toBe("json");
    const file = form.get("file");
    expect(file).toBeInstanceOf(Blob);
    expect((file as Blob).type).toBe("audio/webm;codecs=opus");
  });

  it("lets fetch set the multipart boundary despite a provider-wide Content-Type", async () => {
    const fakeFetch = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(JSON.stringify({ text: "ok" })),
    );
    await transcribeAudio(
      {
        baseUrl: "https://llm.example/v1",
        model: "whisper",
        audioData: new Uint8Array([1]),
        mimeType: "audio/wav",
        extraHeaders: { "Content-Type": "application/json", "X-Team": "a" },
      },
      fakeFetch as unknown as typeof fetch,
    );
    const headers = fakeFetch.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(Object.keys(headers).map((name) => name.toLowerCase())).not.toContain("content-type");
    expect(headers["X-Team"]).toBe("a");
  });

  it("maps transcription transport errors and missing fields to LLMClientError", async () => {
    const failing = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(
      transcribeAudio(
        {
          baseUrl: "https://llm.example/v1",
          model: "whisper",
          audioData: new Uint8Array([1]),
          mimeType: "audio/webm",
        },
        failing,
      ),
    ).rejects.toMatchObject({ errorKind: "connect" });

    const badJson = vi.fn(
      async () =>
        new Response(JSON.stringify({ nope: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    ) as unknown as typeof fetch;
    await expect(
      transcribeAudio(
        {
          baseUrl: "https://llm.example/v1",
          model: "whisper",
          audioData: new Uint8Array([1]),
          mimeType: "audio/webm",
        },
        badJson,
      ),
    ).rejects.toMatchObject({ errorKind: "parse" });
  });

  it("requests speech synthesis audio bytes with the configured voice", async () => {
    const fakeFetch = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(new Uint8Array([4, 5, 6]), {
          status: 200,
          headers: { "Content-Type": "audio/mpeg" },
        }),
    ) as unknown as typeof fetch;

    const params: SynthesizeSpeechParams = {
      baseUrl: "https://llm.example/v1",
      model: "qwen3-tts",
      input: "こんにちは",
      voice: "vivian",
      language: "Japanese",
      apiKey: "sk-test",
      providerLabel: "Speech",
    };
    const result = await synthesizeSpeech(params, fakeFetch);
    expect(result.contentType).toBe("audio/mpeg");
    expect(Array.from(result.audio)).toEqual([4, 5, 6]);

    const call = vi.mocked(fakeFetch).mock.calls[0];
    expect(call?.[0]).toBe("https://llm.example/v1/audio/speech");
    const init = call?.[1];
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer sk-test");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual({
      model: "qwen3-tts",
      input: "こんにちは",
      voice: "vivian",
      response_format: "mp3",
      language: "Japanese",
    });
  });

  it("includes instructions in speech synthesis requests when configured and omits blank ones", async () => {
    const fakeFetch = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(new Uint8Array([1, 2]), {
          status: 200,
          headers: { "Content-Type": "audio/mpeg" },
        }),
    ) as unknown as typeof fetch;

    await synthesizeSpeech(
      {
        baseUrl: "https://llm.example/v1",
        model: "qwen3-tts",
        input: "こんにちは",
        voice: "ono_anna",
        instructions: "  Calm, neutral tone.  ",
      },
      fakeFetch,
    );
    await synthesizeSpeech(
      {
        baseUrl: "https://llm.example/v1",
        model: "qwen3-tts",
        input: "こんにちは",
        voice: "ono_anna",
        instructions: "   ",
      },
      fakeFetch,
    );

    expect(JSON.parse(String(vi.mocked(fakeFetch).mock.calls[0]?.[1]?.body))).toEqual({
      model: "qwen3-tts",
      input: "こんにちは",
      voice: "ono_anna",
      response_format: "mp3",
      instructions: "Calm, neutral tone.",
    });
    expect(JSON.parse(String(vi.mocked(fakeFetch).mock.calls[1]?.[1]?.body))).toEqual({
      model: "qwen3-tts",
      input: "こんにちは",
      voice: "ono_anna",
      response_format: "mp3",
    });
  });

  it("rejects non-audio synthesis responses and maps upstream errors", async () => {
    const jsonResponse = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: "Invalid voice" } }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }),
    ) as unknown as typeof fetch;
    await expect(
      synthesizeSpeech(
        {
          baseUrl: "https://llm.example/v1",
          model: "qwen3-tts",
          input: "hi",
          voice: "bad",
          providerLabel: "Speech",
        },
        jsonResponse,
      ),
    ).rejects.toMatchObject({
      statusCode: 400,
      errorKind: "upstream_http",
      message: expect.stringContaining("Invalid voice"),
    });

    const wrongType = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    ) as unknown as typeof fetch;
    await expect(
      synthesizeSpeech(
        {
          baseUrl: "https://llm.example/v1",
          model: "qwen3-tts",
          input: "hi",
          voice: "vivian",
        },
        wrongType,
      ),
    ).rejects.toMatchObject({ errorKind: "parse" });
  });
});

describe("streaming speech synthesis client", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("requests the vLLM SSE endpoint and streams decoded PCM chunks as they arrive", async () => {
    const encoder = new TextEncoder();
    const firstDelta = `event: speech.audio.delta\ndata: ${JSON.stringify({
      type: "speech.audio.delta",
      audio: Buffer.from([1, 2, 3, 4]).toString("base64"),
      sample_rate: 24000,
      channels: 1,
      response_format: "pcm",
    })}\n\n`;
    const secondDelta = `event: speech.audio.delta\ndata: ${JSON.stringify({
      type: "speech.audio.delta",
      audio: Buffer.from([5, 6, 7, 8]).toString("base64"),
      sample_rate: 24000,
      channels: 1,
      response_format: "pcm",
    })}\n\n`;
    const doneEvent = `event: speech.audio.done\ndata: {"type":"speech.audio.done","duration":0.01}\n\n`;

    let pushChunk: (chunk: Uint8Array) => void = () => {};
    let closeStream: () => void = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        pushChunk = (chunk) => controller.enqueue(chunk);
        closeStream = () => controller.close();
      },
    });
    const fakeFetch = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        }),
    ) as unknown as typeof fetch;

    const openedPromise = openSynthesizedSpeechStream(
      {
        baseUrl: "https://llm.example/v1",
        model: "qwen3-tts",
        input: "こんにちは",
        voice: "vivian",
        language: "Japanese",
        instructions: "Calm, neutral tone.",
        apiKey: "sk-test",
        providerLabel: "Speech",
      },
      fakeFetch,
    );
    await vi.waitFor(() => expect(fakeFetch).toHaveBeenCalled());
    const call = vi.mocked(fakeFetch).mock.calls[0];
    expect(call?.[0]).toBe("https://llm.example/vllm/audio/speech");
    const init = call?.[1];
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer sk-test");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual({
      model: "qwen3-tts",
      input: "こんにちは",
      voice: "vivian",
      response_format: "pcm",
      stream: true,
      stream_format: "sse",
      language: "Japanese",
      instructions: "Calm, neutral tone.",
    });

    // Split the first SSE frame across network chunks to verify buffering.
    const firstBytes = encoder.encode(firstDelta);
    pushChunk(firstBytes.slice(0, 20));
    pushChunk(firstBytes.slice(20));
    const opened = await openedPromise;
    expect(opened).toMatchObject({
      sampleRate: 24000,
      channels: 1,
      contentType: "audio/pcm",
    });

    const reader = opened.stream.getReader();
    const firstRead = await reader.read();
    expect(firstRead.done).toBe(false);
    expect(Array.from(firstRead.value ?? [])).toEqual([1, 2, 3, 4]);

    pushChunk(encoder.encode(secondDelta));
    const secondRead = await reader.read();
    expect(Array.from(secondRead.value ?? [])).toEqual([5, 6, 7, 8]);

    pushChunk(encoder.encode(doneEvent));
    closeStream();
    const finalRead = await reader.read();
    expect(finalRead.done).toBe(true);
  });

  it("maps upstream HTTP errors and rejects streams without audio or completion", async () => {
    const rateLimited = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: "Too many requests qwen3-tts" } }), {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": "12" },
        }),
    ) as unknown as typeof fetch;
    await expect(
      openSynthesizedSpeechStream(
        {
          baseUrl: "https://llm.example/v1",
          model: "qwen3-tts",
          input: "hi",
          voice: "vivian",
          providerLabel: "Speech",
        },
        rateLimited,
      ),
    ).rejects.toMatchObject({
      statusCode: 429,
      errorKind: "upstream_http",
      retryAfterSeconds: 12,
      message: expect.stringContaining("Too many requests"),
    });

    const empty = vi.fn(
      async () =>
        new Response('event: speech.audio.done\ndata: {"type":"speech.audio.done"}\n\n', {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
    ) as unknown as typeof fetch;
    await expect(
      openSynthesizedSpeechStream(
        {
          baseUrl: "https://llm.example/v1",
          model: "qwen3-tts",
          input: "hi",
          voice: "vivian",
          providerLabel: "Speech",
        },
        empty,
      ),
    ).rejects.toMatchObject({ errorKind: "parse", message: expect.stringContaining("empty") });

    const audioChunk = Buffer.from([1, 2]).toString("base64");
    const incomplete = vi.fn(
      async () =>
        new Response(
          `event: speech.audio.delta\ndata: ${JSON.stringify({
            type: "speech.audio.delta",
            audio: audioChunk,
            sample_rate: 24000,
            channels: 1,
            response_format: "pcm",
          })}\n\n`,
          {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          },
        ),
    ) as unknown as typeof fetch;
    const opened = await openSynthesizedSpeechStream(
      {
        baseUrl: "https://llm.example/v1",
        model: "qwen3-tts",
        input: "hi",
        voice: "vivian",
        providerLabel: "Speech",
      },
      incomplete,
    );
    const reader = opened.stream.getReader();
    expect(Array.from((await reader.read()).value ?? [])).toEqual([1, 2]);
    await expect(reader.read()).rejects.toMatchObject({
      errorKind: "stream",
      message: expect.stringContaining("before it was complete"),
    });
  });

  it("ends the upstream request when the stream is cancelled while it waits for audio", async () => {
    let upstreamSignal: AbortSignal | null | undefined;
    let requestBody = "";
    const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      upstreamSignal = init?.signal;
      requestBody = String(init?.body ?? "");
      const delta = JSON.stringify({ type: "speech.audio.delta", audio: "AQI=" });
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(`data: ${delta}\n\n`));
            // Like fetch, fail the body once the request is aborted
            init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    }) as typeof fetch;
    const opened = await openSynthesizedSpeechStream(
      {
        baseUrl: "https://llm.example/v1",
        model: "tts",
        input: "hi",
        voice: "v",
        instructions: " ",
      },
      fakeFetch,
    );
    const reader = opened.stream.getReader();
    await reader.read();
    const waiting = reader.read();
    await reader.cancel();
    expect(upstreamSignal?.aborted).toBe(true);
    expect((await waiting).done).toBe(true);
    expect(JSON.parse(requestBody)).not.toHaveProperty("instructions");
  });
});
