import type { AddressInfo } from "node:net";
import { createAdaptorServer } from "@hono/node-server";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { type CreateAppOptions, createApp } from "../app.ts";
import { LLMClientError } from "../services/llmErrors.ts";
import { ProviderRateLimitGuard } from "../services/providerRateLimitGuard.ts";
import { REALTIME_MAX_MESSAGE_BYTES } from "../services/realtimeTranscription.ts";
import type { TranscribeAudioParams, TranscribeAudioResult } from "../services/speechClient.ts";

const PROVIDERS = [
  {
    id: "text-only",
    name: "Text Only",
    base_url: "https://llm.example/v1",
    models: ["text-model"],
    discover_models: false,
  },
];
const SPEECH_CONFIG = {
  providers: PROVIDERS,
  speech: {
    stt: {
      name: "Realtime Service",
      base_url: "https://stt.example/v1",
      api_key: "sk-secret",
      model: "whisper",
    },
  },
};

function pcm(ms: number, amplitude = 0): Uint8Array {
  const samples = Math.round((16000 * ms) / 1000);
  const bytes = new Uint8Array(samples * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples; i++) {
    view.setInt16(i * 2, amplitude, true);
  }
  return bytes;
}

interface SocketHarness {
  ws: WebSocket;
  messages: Array<Record<string, unknown>>;
  waitForMessage: (
    predicate: (message: Record<string, unknown>) => boolean,
  ) => Promise<Record<string, unknown>>;
  close: () => Promise<void>;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

async function startServer(
  transcribeAudio: (params: TranscribeAudioParams) => Promise<TranscribeAudioResult>,
  options: Partial<CreateAppOptions> = {},
) {
  const app = createApp({
    registry: { providers: SPEECH_CONFIG },
    transcribeAudio,
    ...options,
  });
  const wss = new WebSocketServer({ noServer: true });
  const server = createAdaptorServer({
    fetch: app.fetch,
    websocket: { server: wss },
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        const httpServer = server as unknown as {
          close(callback: () => void): void;
          closeAllConnections?: () => void;
        };
        httpServer.close(() => resolve());
        httpServer.closeAllConnections?.();
      }),
  );
  return { port };
}

async function connect(url: string): Promise<SocketHarness> {
  const ws = new WebSocket(url);
  const messages: Array<Record<string, unknown>> = [];
  const waiters: Array<{
    predicate: (message: Record<string, unknown>) => boolean;
    resolve: (message: Record<string, unknown>) => void;
  }> = [];
  ws.on("message", (data) => {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(String(data)) as Record<string, unknown>;
    } catch {
      return;
    }
    messages.push(message);
    for (let i = waiters.length - 1; i >= 0; i--) {
      const waiter = waiters[i];
      if (waiter?.predicate(message)) {
        waiters.splice(i, 1);
        waiter.resolve(message);
      }
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  const waitForMessage = (
    predicate: (message: Record<string, unknown>) => boolean,
  ): Promise<Record<string, unknown>> => {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Timed out waiting for WebSocket message")),
        5000,
      );
      waiters.push({
        predicate,
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
      });
    });
  };
  return {
    ws,
    messages,
    waitForMessage,
    close: async () => {
      if (ws.readyState === WebSocket.CLOSED) return;
      await new Promise<void>((resolve) => {
        ws.once("close", () => resolve());
        ws.close();
      });
    },
  };
}

describe("Realtime audio WebSocket endpoint", () => {
  it("streams PCM audio, emits partial/final transcripts, and handles stop", async () => {
    const mockTranscribe = vi.fn(
      async (_params: TranscribeAudioParams): Promise<TranscribeAudioResult> => ({
        text: "こんにちは世界",
      }),
    );
    const { port } = await startServer(mockTranscribe);
    const socket = await connect(`ws://127.0.0.1:${port}/api/audio/realtime?source_lang=ja`);
    cleanups.push(socket.close);

    await socket.waitForMessage((message) => message.type === "ready");
    for (let i = 0; i < 8; i++) {
      socket.ws.send(pcm(100, 5000));
    }
    await socket.waitForMessage((message) => message.type === "partial");
    for (let i = 0; i < 8; i++) {
      socket.ws.send(pcm(100, 0));
    }
    const finalMessage = await socket.waitForMessage((message) => message.type === "final");
    expect(finalMessage.text).toBe("こんにちは世界");

    socket.ws.send(JSON.stringify({ type: "stop" }));
    await socket.waitForMessage((message) => message.type === "done");
    expect(socket.messages.map((message) => message.type)).toEqual(
      expect.arrayContaining(["ready", "partial", "final", "done"]),
    );

    const params = mockTranscribe.mock.calls[0]?.[0];
    expect(params).toMatchObject({
      baseUrl: "https://stt.example/v1",
      model: "whisper",
      mimeType: "audio/wav",
      filename: "speech.wav",
      language: "ja",
      apiKey: "sk-secret",
    });
    expect(Buffer.from(params?.audioData.slice(0, 4) ?? []).toString()).toBe("RIFF");
  });

  it("reports missing STT configuration before streaming", async () => {
    const mockTranscribe = vi.fn(
      async (_params: TranscribeAudioParams): Promise<TranscribeAudioResult> => ({
        text: "unused",
      }),
    );
    const { port } = await startServer(mockTranscribe, {
      registry: { providers: PROVIDERS },
    });
    const socket = await connect(`ws://127.0.0.1:${port}/api/audio/realtime?source_lang=en`);
    cleanups.push(socket.close);

    const error = await socket.waitForMessage((message) => message.type === "error");
    expect(error.code).toBe("speech_to_text_not_configured");
    expect(mockTranscribe).not.toHaveBeenCalled();
  });

  const transcribeNothing = async (): Promise<TranscribeAudioResult> => ({ text: "" });
  const realtimeUrl = (port: number) => `ws://127.0.0.1:${port}/api/audio/realtime?source_lang=ja`;
  const closeCode = (socket: SocketHarness): Promise<number> =>
    new Promise((resolve) => socket.ws.once("close", (code) => resolve(code)));

  it("limits concurrent sessions per client and frees the slot when one closes", async () => {
    const { port } = await startServer(transcribeNothing, {
      security: { concurrencyLimit: { maxGlobal: 10, maxPerIp: 1 } },
    });
    const first = await connect(realtimeUrl(port));
    cleanups.push(first.close);
    await first.waitForMessage((message) => message.type === "ready");

    const second = await connect(realtimeUrl(port));
    cleanups.push(second.close);
    const error = await second.waitForMessage((message) => message.type === "error");
    expect(error.code).toBe("too_many_streams");

    await first.close();
    await vi.waitFor(async () => {
      const third = await connect(realtimeUrl(port));
      cleanups.push(third.close);
      const reply = await third.waitForMessage(
        (message) => message.type === "ready" || message.type === "error",
      );
      expect(reply.type).toBe("ready");
    });
  });

  it("closes sessions that send oversized messages or nothing at all", async () => {
    const transcribe = vi.fn(transcribeNothing);
    const { port } = await startServer(transcribe, { realtimeIdleTimeoutMs: 100 });

    const oversized = await connect(realtimeUrl(port));
    cleanups.push(oversized.close);
    await oversized.waitForMessage((message) => message.type === "ready");
    const oversizedClosed = closeCode(oversized);
    oversized.ws.send(new Uint8Array(REALTIME_MAX_MESSAGE_BYTES + 2).fill(64));
    expect(await oversizedClosed).toBe(1009);

    const idle = await connect(realtimeUrl(port));
    cleanups.push(idle.close);
    const idleClosed = closeCode(idle);
    expect(await idleClosed).toBe(1001);
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("finalizes the transcript when the session reaches its time limit", async () => {
    const { port } = await startServer(async () => ({ text: "最後の発話" }), {
      realtimeMaxSessionMs: 200,
    });
    const socket = await connect(realtimeUrl(port));
    cleanups.push(socket.close);
    await socket.waitForMessage((message) => message.type === "ready");
    for (let i = 0; i < 4; i++) socket.ws.send(pcm(100, 5000));

    await socket.waitForMessage((message) => message.type === "done");
    expect(socket.messages).toContainEqual({
      type: "final",
      text: "最後の発話",
      utterance_id: 1,
    });
  });

  it("sends heartbeats while the last utterance is still being transcribed", async () => {
    let finishTranscription: (result: TranscribeAudioResult) => void = () => {};
    const { port } = await startServer(
      () =>
        new Promise<TranscribeAudioResult>((resolve) => {
          finishTranscription = resolve;
        }),
      { sseHeartbeatIntervalMs: 30 },
    );
    const socket = await connect(realtimeUrl(port));
    cleanups.push(socket.close);
    await socket.waitForMessage((message) => message.type === "ready");
    for (let i = 0; i < 4; i++) socket.ws.send(pcm(100, 5000));
    socket.ws.send(JSON.stringify({ type: "stop" }));

    await socket.waitForMessage((message) => message.type === "heartbeat");
    expect(socket.messages.some((message) => message.type === "done")).toBe(false);
    finishTranscription({ text: "遅い結果" });
    await socket.waitForMessage((message) => message.type === "done");
    expect(socket.messages.some((message) => message.text === "遅い結果")).toBe(true);
  });

  it("does not extend a provider cooldown with its own refusals", async () => {
    let now = 1_000_000;
    const rateLimitGuard = new ProviderRateLimitGuard({ now: () => now });
    const transcribe = vi.fn(async (): Promise<TranscribeAudioResult> => {
      throw new LLMClientError("Too many requests", 429, "upstream_http", 10);
    });
    const { port } = await startServer(transcribe, { rateLimitGuard });

    const dictateOnce = async () => {
      const socket = await connect(realtimeUrl(port));
      cleanups.push(socket.close);
      await socket.waitForMessage((message) => message.type === "ready");
      for (let i = 0; i < 3; i++) socket.ws.send(pcm(100, 5000));
      socket.ws.send(JSON.stringify({ type: "stop" }));
      await socket.waitForMessage((message) => message.type === "done");
      // The error is never overtaken by "done"
      return socket.messages.find((message) => message.type === "error");
    };

    expect(await dictateOnce()).toMatchObject({
      code: "provider_rate_limited",
      retry_after_seconds: 10,
      utterance_id: 1,
    });
    now += 9_500;
    expect(await dictateOnce()).toMatchObject({ retry_after_seconds: 1 });
    expect(transcribe).toHaveBeenCalledTimes(1);

    now += 500;
    await dictateOnce();
    expect(transcribe).toHaveBeenCalledTimes(2);
  });
});
