import { describe, expect, it, vi } from "vitest";
import { createApp } from "../app.ts";
import {
  extractTokenUsage,
  type StreamEvent,
  streamChatCompletion,
} from "../services/llmClient.ts";
import { LLMClientError } from "../services/llmErrors.ts";
import { createLogger } from "../services/logger.ts";
import { estimateTokenCount, TelemetryCollector } from "../services/telemetry.ts";

const PROVIDERS = [
  {
    id: "primary-llm",
    name: "Primary LLM",
    base_url: "http://10.0.0.10:8000/v1",
    api_key: "sk-hidden-metrics-secret",
    models: ["qwen3-32b"],
    discover_models: true,
    is_default: true,
  },
  {
    id: "idle-llm",
    name: "Idle LLM",
    base_url: "http://10.0.0.11:8000/v1",
    models: ["gemma-3"],
    discover_models: false,
  },
];

describe("telemetry collector & token usage extraction", () => {
  it("estimates token counts for ASCII and CJK text", () => {
    expect(estimateTokenCount("   ")).toBe(0);
    expect(estimateTokenCount("Hello world from TsuteFumi")).toBeGreaterThanOrEqual(5);
    expect(estimateTokenCount("お世話になっております。")).toBeGreaterThanOrEqual(7);
  });

  it("extracts OpenAI and input/output token usage payloads", () => {
    expect(
      extractTokenUsage({ prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 }),
    ).toEqual({
      promptTokens: 120,
      completionTokens: 45,
      totalTokens: 165,
      cachedPromptTokens: null,
    });

    expect(extractTokenUsage({ input_tokens: 30, output_tokens: 15 })).toEqual({
      promptTokens: 30,
      completionTokens: 15,
      totalTokens: 45,
      cachedPromptTokens: null,
    });

    // Cached prompt tokens come from the nested OpenAI detail object...
    expect(
      extractTokenUsage({
        prompt_tokens: 1000,
        completion_tokens: 50,
        total_tokens: 1050,
        prompt_tokens_details: { cached_tokens: 800 },
      }),
    ).toMatchObject({ promptTokens: 1000, cachedPromptTokens: 800 });
    // ...or the top-level spellings other compatible providers use, clamped to the prompt size.
    expect(extractTokenUsage({ prompt_tokens: 100, prompt_cache_hit_tokens: 250 })).toMatchObject({
      cachedPromptTokens: 100,
    });
    expect(extractTokenUsage({ input_tokens: 40, cache_read_input_tokens: 12 })).toMatchObject({
      cachedPromptTokens: 12,
    });
    // Without a reported prompt count there is nothing to clamp against: keep the hits.
    expect(extractTokenUsage({ total_tokens: 100, prompt_cache_hit_tokens: 80 })).toMatchObject({
      promptTokens: 0,
      cachedPromptTokens: 80,
    });

    expect(extractTokenUsage(null)).toBeNull();
    expect(extractTokenUsage({})).toBeNull();
  });

  it("yields usage events from trailing SSE usage-only chunks and non-streaming JSON", async () => {
    const encoder = new TextEncoder();
    const sseChunks = [
      'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":5,"total_tokens":25}}\n\n',
      "data: [DONE]\n\n",
    ];

    const mockSseFetch: typeof fetch = vi.fn(async () => {
      const stream = new ReadableStream({
        start(controller) {
          for (const chunk of sseChunks) controller.enqueue(encoder.encode(chunk));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    });

    const sseEvents: StreamEvent[] = [];
    for await (const evt of streamChatCompletion(
      {
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "qwen3",
        messages: [{ role: "user", content: "Hi" }],
      },
      mockSseFetch,
    )) {
      sseEvents.push(evt);
    }

    expect(sseEvents).toEqual([
      { kind: "content", text: "Hello" },
      {
        kind: "usage",
        usage: { promptTokens: 20, completionTokens: 5, totalTokens: 25, cachedPromptTokens: null },
      },
    ]);

    const mockJsonFetch: typeof fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: "Bonjour" } }],
          usage: { prompt_tokens: 14, completion_tokens: 3, total_tokens: 17 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const jsonEvents: StreamEvent[] = [];
    for await (const evt of streamChatCompletion(
      {
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "qwen3",
        messages: [{ role: "user", content: "Hi" }],
      },
      mockJsonFetch,
    )) {
      jsonEvents.push(evt);
    }

    expect(jsonEvents).toEqual([
      { kind: "content", text: "Bonjour" },
      { kind: "finish", finishReason: "stop" },
      {
        kind: "usage",
        usage: { promptTokens: 14, completionTokens: 3, totalTokens: 17, cachedPromptTokens: null },
      },
    ]);
  });

  it("tracks provider health transitions, latency percentiles, and Prometheus formatting", () => {
    let clock = Date.UTC(2026, 11, 7, 7, 0, 0);
    const collector = new TelemetryCollector({ now: () => clock });

    collector.recordStreamOutcome({
      providerId: "p1",
      providerName: "Provider 1",
      model: "m1",
      outcome: "completed",
      durationMs: 200,
      ttftMs: 40,
      reportedUsage: {
        promptTokens: 50,
        completionTokens: 25,
        totalTokens: 75,
        cachedPromptTokens: 40,
      },
    });

    let snap = collector.getSnapshot([{ id: "p1", name: "Provider 1" }]);
    expect(snap.providers[0]?.status).toBe("healthy");
    expect(snap.tokens.reported).toEqual({
      requests: 1,
      prompt: 50,
      completion: 25,
      total: 75,
      cached_prompt: 40,
    });
    expect(snap.providers[0]?.tokens.reported_cached_prompt).toBe(40);

    // 1 failure -> degraded
    clock += 1000;
    collector.recordStreamOutcome({
      providerId: "p1",
      providerName: "Provider 1",
      model: "m1",
      outcome: "error",
      durationMs: 500,
      errorKind: "timeout",
    });
    expect(collector.getSnapshot().providers[0]?.status).toBe("degraded");

    // 2 more consecutive failures -> unhealthy
    collector.recordModelDiscovery({
      providerId: "p1",
      providerName: "Provider 1",
      durationMs: 300,
      ok: false,
      errorKind: "connect",
    });
    collector.recordModelDiscovery({
      providerId: "p1",
      providerName: "Provider 1",
      durationMs: 310,
      ok: false,
      errorKind: "connect",
    });
    snap = collector.getSnapshot();
    expect(snap.providers[0]?.status).toBe("unhealthy");
    expect(snap.providers[0]?.consecutive_failures).toBe(3);

    // Recovery on success -> healthy again
    collector.recordModelDiscovery({
      providerId: "p1",
      providerName: "Provider 1",
      durationMs: 80,
      ok: true,
    });
    expect(collector.getSnapshot().providers[0]?.status).toBe("healthy");

    const prom = collector.toPrometheusText([{ id: "p1", name: "Provider 1" }]);
    expect(prom).toContain('tsutefumi_tokens_total{source="reported",direction="prompt"} 50');
    expect(prom).toContain(
      'tsutefumi_tokens_total{source="reported",direction="cached_prompt"} 40',
    );
    expect(prom).toContain('tsutefumi_provider_health{provider_id="p1",status="healthy"} 1');
    expect(prom).toContain('tsutefumi_streams_total{outcome="completed"} 1');
  });
});

describe("active browsers", () => {
  it("counts each browser once and forgets it five minutes after its last request", () => {
    let now = 0;
    const collector = new TelemetryCollector({ now: () => now });
    const active = () => collector.getSnapshot().browsers.active;
    expect(active()).toBe(0);

    collector.recordBrowserActivity("browser-a");
    collector.recordBrowserActivity("browser-b");
    collector.recordBrowserActivity("browser-a");
    expect(active()).toBe(2);

    now = 200_000;
    collector.recordBrowserActivity("browser-a");
    now = 300_000;
    expect(active()).toBe(1);
    expect(collector.toPrometheusText()).toContain("\ntsutefumi_browsers_active 1\n");

    now = 500_000;
    expect(active()).toBe(0);
  });

  it("stops adding browsers at the limit but keeps following the ones it knows", () => {
    let now = 0;
    const collector = new TelemetryCollector({ now: () => now, maxTrackedBrowsers: 2 });
    for (const id of ["browser-a", "browser-b", "browser-c"]) collector.recordBrowserActivity(id);
    expect(collector.getSnapshot().browsers.active).toBe(2);

    now = 200_000;
    collector.recordBrowserActivity("browser-a");
    now = 300_000;
    collector.recordBrowserActivity("browser-c");
    expect(collector.getSnapshot().browsers.active).toBe(2);
  });

  it("counts browsers from POST requests only, without exposing or logging their IDs", async () => {
    const logs: string[] = [];
    const write = (line: string) => logs.push(line);
    const app = createApp({
      registry: { providers: PROVIDERS },
      logger: createLogger({
        level: "debug",
        format: "json",
        writeInfo: write,
        writeWarn: write,
        writeError: write,
      }),
      metrics: { enabled: true },
      streamChatCompletion: async function* () {
        yield { kind: "content", text: "Hello" };
        yield { kind: "finish", finishReason: "stop" };
      },
    });
    const translate = async (browserId?: string, headers: Record<string, string> = {}) => {
      const res = await app.request("/api/translate/stream", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(browserId ? { "X-TsuteFumi-Browser-Id": browserId } : {}),
          ...headers,
        },
        body: JSON.stringify({
          provider_id: "primary-llm",
          source_text: "こんにちは",
          source_lang: "ja",
          target_lang: "en",
        }),
      });
      await res.text();
      return res.status;
    };

    expect(await translate("0b9c5c1e-aaaa-4aaa-8aaa-000000000001")).toBe(200);
    expect(await translate("0b9c5c1e-aaaa-4aaa-8aaa-000000000001")).toBe(200);
    expect(await translate("0b9c5c1e-aaaa-4aaa-8aaa-000000000002")).toBe(200);
    // Not counted: no ID, a malformed ID, a request from another site, and a GET
    expect(await translate()).toBe(200);
    expect(await translate("not a valid id")).toBe(200);
    expect(
      await translate("0b9c5c1e-aaaa-4aaa-8aaa-000000000003", { Origin: "https://evil.example" }),
    ).toBe(403);
    const metaRes = await app.request("/api/meta", {
      headers: { "X-TsuteFumi-Browser-Id": "0b9c5c1e-aaaa-4aaa-8aaa-000000000004" },
    });
    expect(await metaRes.json()).toMatchObject({ count_browsers: true });

    const metrics = await (await app.request("/api/metrics")).text();
    expect(JSON.parse(metrics).browsers).toEqual({ active: 2, window_seconds: 300 });
    expect(metrics).not.toContain("0b9c5c1e");
    expect(logs.join("\n")).not.toContain("0b9c5c1e");
  });
});

describe("/api/metrics endpoint & structured logging integration", () => {
  it("hides /api/metrics by default and enforces Bearer auth when configured", async () => {
    const defaultApp = createApp({ registry: { providers: PROVIDERS } });
    const hiddenRes = await defaultApp.request("/api/metrics");
    expect(hiddenRes.status).toBe(404);
    // Browsers send their ID only to a server that counts them
    expect(await (await defaultApp.request("/api/meta")).json()).toMatchObject({
      count_browsers: false,
    });

    const protectedApp = createApp({
      registry: { providers: PROVIDERS },
      metrics: { enabled: true, authToken: "ops-secret-token" },
    });

    const unauth = await protectedApp.request("/api/metrics");
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toBe("Bearer");

    const wrong = await protectedApp.request("/api/metrics", {
      headers: { Authorization: "Bearer wrong-token" },
    });
    expect(wrong.status).toBe(401);

    const ok = await protectedApp.request("/api/metrics", {
      headers: { Authorization: "Bearer ops-secret-token" },
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
  });

  it("records latency, tokens, provider health, and structured logs without leaking secrets or user text", async () => {
    const logs: string[] = [];
    const logger = createLogger({
      level: "info",
      format: "json",
      writeInfo: (line) => logs.push(line),
      writeWarn: (line) => logs.push(line),
      writeError: (line) => logs.push(line),
    });

    let failDiscovery = false;
    const app = createApp({
      registry: { providers: PROVIDERS },
      logger,
      metrics: { enabled: true },
      fetchModels: async () => {
        if (failDiscovery) {
          throw new LLMClientError("upstream offline", 503, "connect");
        }
        return [{ id: "qwen3-32b", owned_by: "local" }];
      },
      streamChatCompletion: async function* () {
        yield { kind: "content", text: "Translated text output." };
        yield { kind: "finish", finishReason: "stop" };
        yield {
          kind: "usage",
          usage: {
            promptTokens: 42,
            completionTokens: 8,
            totalTokens: 50,
            cachedPromptTokens: null,
          },
        };
      },
    });

    // Trigger translate stream (reported usage)
    const trRes = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "primary-llm",
        source_text: "TOP_SECRET_USER_INPUT_TEXT",
        source_lang: "en",
        target_lang: "ja",
        tone: "standard",
      }),
    });
    expect(trRes.status).toBe(200);
    expect(trRes.headers.get("x-request-id")).toBeTruthy();
    await trRes.text();

    // Trigger model discovery failure; the configured default model remains available.
    failDiscovery = true;
    const modRes = await app.request("/api/providers/primary-llm/models");
    expect(modRes.status).toBe(200);
    const modBody = (await modRes.json()) as {
      models: Array<{ id: string }>;
      warning?: string;
    };
    expect(modBody.models).toHaveLength(1);
    expect(modBody.models[0]?.id).toMatch(/^m_[0-9a-f]{16}$/);
    expect(JSON.stringify(modBody)).not.toContain("qwen3-32b");
    expect(modBody.warning).toBeTruthy();

    // Inspect JSON metrics
    const metricsRes = await app.request("/api/metrics");
    expect(metricsRes.status).toBe(200);
    const metricsRaw = await metricsRes.text();
    expect(metricsRaw).not.toContain("10.0.0.10");
    expect(metricsRaw).not.toContain("sk-hidden-metrics-secret");
    expect(metricsRaw).not.toContain("TOP_SECRET_USER_INPUT_TEXT");

    const snap = JSON.parse(metricsRaw) as {
      streams: { completed: number; active: number };
      tokens: { reported: { prompt: number; completion: number; total: number } };
      providers: Array<{ provider_id: string; status: string; requests: { total: number } }>;
    };
    expect(snap.streams.completed).toBe(1);
    expect(snap.streams.active).toBe(0);
    expect(snap.tokens.reported).toMatchObject({ prompt: 42, completion: 8, total: 50 });

    const primary = snap.providers.find((p) => p.provider_id === "primary-llm");
    const idle = snap.providers.find((p) => p.provider_id === "idle-llm");
    expect(primary?.status).toBe("degraded");
    expect(primary?.requests.total).toBe(2);
    expect(idle?.status).toBe("unknown");

    // Inspect Prometheus metrics format (only explicit ?format=prometheus is accepted)
    const promAliasRes = await app.request("/api/metrics?format=prom");
    expect(promAliasRes.status).toBe(200);
    expect(promAliasRes.headers.get("content-type")).toContain("application/json");

    const promRes = await app.request("/api/metrics?format=prometheus");
    expect(promRes.status).toBe(200);
    expect(promRes.headers.get("content-type")).toContain("text/plain");
    const promText = await promRes.text();
    expect(promText).toContain('tsutefumi_tokens_total{source="reported",direction="prompt"} 42');
    expect(promText).toContain(
      'tsutefumi_tokens_total{source="reported",direction="completion"} 8',
    );
    expect(promText).toContain(
      'tsutefumi_provider_health{provider_id="primary-llm",status="degraded"} 1',
    );

    // Verify structured logs contain stream metrics without user source text or secrets
    const allLogsText = logs.join("\n");
    expect(allLogsText).not.toContain("TOP_SECRET_USER_INPUT_TEXT");
    expect(allLogsText).not.toContain("sk-hidden-metrics-secret");
    const parsedLogs = logs.map((line) => JSON.parse(line) as Record<string, unknown>);
    const completedLog = parsedLogs.find((entry) => entry.event === "llm.stream.completed");
    expect(completedLog).toMatchObject({
      kind: "translate",
      provider_id: "primary-llm",
      prompt_tokens: 42,
      completion_tokens: 8,
      total_tokens: 50,
      token_source: "upstream",
    });
  });
});
