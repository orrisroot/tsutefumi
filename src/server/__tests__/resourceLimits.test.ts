import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../app.ts";
import {
  type ApiBindings,
  createLlmStreamHandler,
  type StreamEndpointSpec,
  type StreamHandlerDeps,
} from "../routes/streamHandler.ts";
import { StreamConcurrencyLimiter } from "../security.ts";
import { fetchModels, streamChatCompletion } from "../services/llmClient.ts";
import { LLMClientError } from "../services/llmErrors.ts";
import { createLogger } from "../services/logger.ts";
import { ModelDiscoveryCache } from "../services/modelDiscoveryCache.ts";
import { ProviderRateLimitGuard } from "../services/providerRateLimitGuard.ts";
import { RealtimeTranscriptionSession } from "../services/realtimeTranscription.ts";
import { TelemetryCollector } from "../services/telemetry.ts";

const PROVIDER = { id: "p", name: "P", base_url: "https://llm.example/v1", models: ["real-model"] };
const REGISTRY = {
  providers: {
    providers: [PROVIDER],
    speech: { stt: { name: "S", base_url: "https://stt.example/v1", model: "whisper" } },
  },
};

describe("Large upload slots", () => {
  it.each(["/api/audio/transcribe", "/api/translate/image/stream"])(
    "refuses uploads over the per-client limit on %s before reading them",
    async (path) => {
      const app = createApp({
        registry: REGISTRY,
        security: { concurrencyLimit: { maxGlobal: 10, maxPerIp: 1 } },
      });
      let endUpload = () => {};
      const upload = (body: ReadableStream<Uint8Array>) =>
        Promise.resolve(
          app.request(path, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Content-Length": "1000000" },
            body,
            duplex: "half",
          } as RequestInit),
        );
      const first = upload(
        new ReadableStream({
          start(controller) {
            endUpload = () => controller.close();
          },
        }),
      );

      const second = await upload(new ReadableStream());
      expect(second.status).toBe(429);
      expect(await second.json()).toMatchObject({ code: "too_many_streams" });

      endUpload();
      expect((await first).status).toBe(400);
      // The slot is free again
      const third = await app.request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(third.status).toBe(400);
    },
  );
});

describe("Stream slots", () => {
  it("frees the slot when building the prompt fails", async () => {
    const concurrencyLimiter = new StreamConcurrencyLimiter({ maxGlobal: 1, maxPerIp: 1 });
    const rateLimitGuard = new ProviderRateLimitGuard();
    const telemetry = new TelemetryCollector();
    const logger = createLogger({ level: "silent" });
    const deps: StreamHandlerDeps = {
      registryOpts: REGISTRY,
      discoveryCache: new ModelDiscoveryCache({
        fetchModels: async () => [],
        rateLimitGuard,
        telemetry,
        logger,
      }),
      streamChatFn: async function* () {},
      rateLimitGuard,
      concurrencyLimiter,
      telemetry,
      logger,
      maxStreamOutputChars: 1000,
      sseHeartbeatIntervalMs: 0,
      streamWriteStallMs: 0,
      isShuttingDown: () => false,
      getClientKey: () => "client",
    };
    const spec = {
      validate: () => ({ ok: true, data: {} }),
      getProviderSelection: () => ({ providerId: "p", model: "" }),
      buildMessages: () => {
        throw new Error("prompt failed");
      },
    } as unknown as StreamEndpointSpec<unknown, never>;
    const app = new Hono<ApiBindings>();
    app.onError((_err, c) => c.text("failed", 500));
    app.post("/", createLlmStreamHandler(deps, spec));

    expect((await app.request("/", { method: "POST", body: "{}" })).status).toBe(500);
    expect(concurrencyLimiter.acquire("client")).not.toBeNull();
  });
});

describe("Upstream connections", () => {
  function openBody(text: string) {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        if (text) controller.enqueue(new TextEncoder().encode(text));
      },
      cancel,
    });
    return { body, cancel };
  }

  it.each([
    ["an error event", 'data: {"error":{"message":"failed"}}\n\n'],
    ["[DONE]", 'data: {"choices":[{"delta":{"content":"a"}}]}\n\ndata: [DONE]\n\n'],
  ])("closes a chat stream left open after %s", async (_label, text) => {
    const { body, cancel } = openBody(text);
    const events = streamChatCompletion(
      { baseUrl: "https://llm.example/v1", model: "m", messages: [] },
      async () => new Response(body, { headers: { "Content-Type": "text/event-stream" } }),
    );
    try {
      for await (const _event of events) {
        // Read to the end
      }
    } catch (err) {
      expect(err).toBeInstanceOf(LLMClientError);
    }
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each([401, 500])("drops the unread body of an HTTP %i response", async (status) => {
    const { body, cancel } = openBody("");
    await expect(
      fetchModels(
        { baseUrl: "https://llm.example/v1" },
        async () => new Response(body, { status }),
      ),
    ).rejects.toBeInstanceOf(LLMClientError);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("does not repeat model discovery for unknown models during a cooldown", async () => {
    const discover = vi.fn(async () => {
      throw new LLMClientError("slow down", 429, "upstream_http", 60);
    });
    const app = createApp({
      registry: { providers: [{ ...PROVIDER, discover_models: true }] },
      fetchModels: discover,
    });
    for (const model of ["m_0000000000000001", "m_0000000000000002"]) {
      const res = await app.request("/api/translate/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider_id: "p", model, source_text: "hi", target_lang: "ja" }),
      });
      expect(await res.json()).toMatchObject({ code: "provider_rate_limited" });
    }
    expect(discover).toHaveBeenCalledOnce();
  });
});

describe("Health check under BASE_PATH", () => {
  it.each(["", "/translate", "/api-tools", "/api"])(
    "needs no authentication under %j",
    async (basePath) => {
      const app = createApp({
        registry: REGISTRY,
        basePath,
        authProvider: { required: true, authenticate: () => null },
      });
      expect((await app.request(`${basePath}/api/health`)).status).toBe(200);
      expect((await app.request(`${basePath}/api/providers`)).status).toBe(401);
    },
  );
});

describe("Live transcription of tiny messages", () => {
  it("joins single-sample messages without losing audio", async () => {
    const sent: Uint8Array[] = [];
    const session = new RealtimeTranscriptionSession({
      transcribe: async (pcm) => {
        sent.push(pcm);
        return "text";
      },
      onEvent: () => {},
      minPartialMs: 10_000,
    });
    // 500 ms of speech and half a chunk more, one sample at a time
    const samples = 16 * 510;
    for (let i = 0; i < samples; i++) session.appendPcm(new Uint8Array([i & 0xff, 0x40]));
    const parts = (session as unknown as { utteranceParts: unknown[] }).utteranceParts;
    expect(parts.length).toBeLessThanOrEqual(26);

    await session.finish();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.byteLength).toBe(samples * 2);
    expect(sent[0]?.every((byte, i) => byte === (i % 2 ? 0x40 : (i / 2) & 0xff))).toBe(true);
  });
});
