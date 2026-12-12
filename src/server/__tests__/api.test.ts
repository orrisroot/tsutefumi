import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../app.ts";
import { normalizeBasePath } from "../config.ts";
import { StreamConcurrencyLimiter } from "../security.ts";
import {
  type FetchModelsParams,
  fetchModels,
  type StreamChatCompletionParams,
  type StreamEvent,
  streamChatCompletion,
} from "../services/llmClient.ts";
import { LLMClientError } from "../services/llmErrors.ts";
import { parseProviderEntries } from "../services/providerConfig.ts";
import { ProviderRateLimitGuard } from "../services/providerRateLimitGuard.ts";
import { toPublicModelId } from "../services/providerRegistry.ts";

const TEST_PROVIDERS = [
  {
    id: "local-lm",
    name: "Local LM Studio",
    description: "Local inference model",
    base_url: "http://127.0.0.1:1234/v1",
    api_key: "sk-super-secret-backend-only",
    models: ["qwen3-translate"],
    discover_models: true,
    temperature: 0.3,
    extra_headers: { "X-Internal-Secret": "hidden-token" },
    is_default: true,
  },
  {
    id: "curated-vllm",
    name: "Curated Model Server",
    description: "Allowlisted models only",
    base_url: "http://10.0.0.50:8000/v1",
    api_key: "sk-internal-only",
    models: ["qwen3-32b", "gemma-3-27b-it"],
    discover_models: false,
    is_default: false,
  },
  {
    id: "disabled-provider",
    name: "Disabled Provider",
    base_url: "http://10.0.0.99:8000/v1",
    enabled: false,
  },
];

async function parseSseResponse(res: Response): Promise<Array<Record<string, unknown>>> {
  const raw = await res.text();
  const events: Array<Record<string, unknown>> = [];
  for (const block of raw.split("\n\n")) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    for (const line of trimmed.split("\n")) {
      if (line.startsWith("data:")) {
        events.push(JSON.parse(line.slice(5).trim()) as Record<string, unknown>);
      }
    }
  }
  return events;
}

describe("Backend-managed provider API", () => {
  it("supports health and meta endpoints and rejects trailing slashes", async () => {
    const app = createApp({ registry: { providers: TEST_PROVIDERS } });

    const h1 = await app.request("/api/health");
    expect(h1.status).toBe(200);
    expect(await h1.json()).toEqual({ status: "ok" });

    const h2 = await app.request("/api/health/");
    expect(h2.status).toBe(404);
    expect(h2.headers.get("content-type")).toContain("application/json");

    const metaRes = await app.request("/api/meta");
    expect(metaRes.status).toBe(200);
    const meta = (await metaRes.json()) as {
      source_languages: Array<{ code: string; label: string }>;
      target_languages: Array<{ code: string; label: string }>;
      tones: Array<{ id: string; label: string }>;
      quick_qa_suggestions: string[];
    };
    expect(Array.isArray(meta.source_languages)).toBe(true);
    expect(Array.isArray(meta.target_languages)).toBe(true);
    expect(Array.isArray(meta.tones)).toBe(true);
    expect(Array.isArray(meta.quick_qa_suggestions)).toBe(true);
    // Backend metadata responses are always in English
    expect(meta.source_languages[0]).toMatchObject({ code: "auto", label: "Auto Detect" });
    expect(meta.tones[0]).toMatchObject({ id: "standard", label: "Standard" });
  });

  it("keeps providers endpoint read-only and never leaks secrets", async () => {
    const app = createApp({ registry: { providers: TEST_PROVIDERS } });

    const res = await app.request("/api/providers");
    expect(res.status).toBe(200);
    const rawBody = await res.text();
    const providers = JSON.parse(rawBody) as Array<Record<string, unknown>>;

    expect(providers.map((p) => p.id)).toEqual(["local-lm", "curated-vllm"]);
    for (const p of providers) {
      expect(p).not.toHaveProperty("base_url");
      expect(p).not.toHaveProperty("api_key");
      expect(p).not.toHaveProperty("extra_headers");
    }
    expect(rawBody).not.toContain("127.0.0.1:1234");
    expect(rawBody).not.toContain("sk-super-secret");
    expect(rawBody).not.toContain("hidden-token");

    // Providers endpoint is read-only
    const postRes = await app.request("/api/providers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Injected" }),
    });
    expect(postRes.status).toBe(405);
  });

  it("supports static and discovered provider models", async () => {
    const mockFetchModels = vi.fn(async (_params: FetchModelsParams) => [
      { id: "qwen3-translate", owned_by: "local" },
    ]);
    const app = createApp({
      registry: { providers: TEST_PROVIDERS },
      fetchModels: mockFetchModels,
    });

    const resStatic = await app.request("/api/providers/curated-vllm/models");
    expect(resStatic.status).toBe(200);
    const staticRaw = await resStatic.text();
    expect(staticRaw).not.toContain("qwen3-32b");
    expect(staticRaw).not.toContain("gemma-3-27b-it");
    const staticJson = JSON.parse(staticRaw) as { models: Array<{ id: string }> };
    expect(staticJson.models.map((m) => m.id)).toEqual([
      expect.stringMatching(/^m_[0-9a-f]{16}$/),
      expect.stringMatching(/^m_[0-9a-f]{16}$/),
    ]);
    expect(mockFetchModels).not.toHaveBeenCalled();

    const resDisc = await app.request("/api/providers/local-lm/models");
    expect(resDisc.status).toBe(200);
    const discRaw = await resDisc.text();
    expect(discRaw).not.toContain("qwen3-translate");
    const discJson = JSON.parse(discRaw) as { models: Array<{ id: string }> };
    expect(discJson.models[0]?.id).toMatch(/^m_[0-9a-f]{16}$/);
    expect(mockFetchModels).toHaveBeenCalledTimes(1);
    expect(mockFetchModels.mock.calls[0]?.[0]).toMatchObject({
      apiKey: "sk-super-secret-backend-only",
    });

    // Page loads within the cache TTL reuse the discovered list without contacting the provider
    const resCached = await app.request("/api/providers/local-lm/models");
    expect(await resCached.json()).toEqual(discJson);
    expect(mockFetchModels).toHaveBeenCalledTimes(1);

    // The model picker's refresh button asks for a fresh list
    const resRefreshed = await app.request("/api/providers/local-lm/models?refresh=1");
    expect(await resRefreshed.json()).toEqual(discJson);
    expect(mockFetchModels).toHaveBeenCalledTimes(2);

    const resUnknown = await app.request("/api/providers/unknown/models");
    expect(resUnknown.status).toBe(404);
  });

  it("tells why discovery failed with a code the client can localize", async () => {
    const mockFetchModels = vi
      .fn<(params: FetchModelsParams) => Promise<Array<{ id: string; owned_by: string }>>>()
      .mockRejectedValueOnce(new LLMClientError("Timed out.", null, "timeout"))
      .mockRejectedValueOnce(new LLMClientError("Too many requests.", 429, "upstream_http", 30));
    const app = createApp({
      registry: {
        providers: [
          {
            id: "dyn",
            name: "Dyn",
            base_url: "http://127.0.0.1:9999/v1",
            models: ["static-model"],
            discover_models: true,
          },
        ],
      },
      fetchModels: mockFetchModels,
    });
    const listModels = async () => {
      const res = await app.request("/api/providers/dyn/models");
      expect(res.status).toBe(200);
      return (await res.json()) as Record<string, unknown> & { models: unknown[] };
    };

    // The configured models are still listed
    const timedOut = await listModels();
    expect(timedOut.models).toHaveLength(1);
    expect(timedOut).toMatchObject({ warning: "Timed out.", warning_code: "upstream_timeout" });
    expect(timedOut).not.toHaveProperty("retry_after_seconds");

    const limited = await listModels();
    expect(limited).toMatchObject({
      warning_code: "provider_rate_limited",
      retry_after_seconds: 30,
    });

    // While the provider cools down, discovery is not attempted
    const cooling = await listModels();
    expect(cooling.warning_code).toBe("provider_rate_limited");
    expect(cooling.retry_after_seconds).toBeGreaterThan(0);
    expect(mockFetchModels).toHaveBeenCalledTimes(2);
  });

  it("never leaks internal base_url or api_key in fetchModels error messages", async () => {
    const failingFetch: typeof fetch = vi.fn(async () => {
      const err = new TypeError("fetch failed");
      (err as unknown as { cause: { code: string } }).cause = { code: "ECONNREFUSED" };
      throw err;
    });

    await expect(
      fetchModels(
        {
          baseUrl: "http://10.0.0.50:8000/v1",
          apiKey: "sk-secret",
          providerLabel: "Private Server",
        },
        failingFetch,
      ),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(LLMClientError);
      const message = (err as LLMClientError).message;
      expect(message).not.toContain("10.0.0.50");
      expect(message).not.toContain("sk-secret");
      expect(message).toContain("Private Server");
      return true;
    });
  });
});

describe("Translate and Q&A SSE streaming endpoints", () => {
  it("streams translation result and separates reasoning", async () => {
    const mockStream = vi.fn(async function* (
      _params: StreamChatCompletionParams,
    ): AsyncGenerator<StreamEvent> {
      yield { kind: "reasoning", text: "Considering polite business Japanese." };
      yield { kind: "content", text: "Thank you for " };
      yield { kind: "content", text: "sending the quotation." };
    });

    const app = createApp({
      registry: { providers: TEST_PROVIDERS },
      streamChatCompletion: mockStream,
    });

    const res = await app.request("/api/translate/stream", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify({
        provider_id: "local-lm",
        source_text: "お見積り拝見しました。",
        source_lang: "ja",
        target_lang: "en",
        tone: "business",
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("x-accel-buffering")).toBe("no");

    const events = await parseSseResponse(res);
    expect(events.map((e) => e.type)).toEqual(["start", "reasoning", "content", "content", "done"]);

    expect(mockStream.mock.calls[0]?.[0]).toMatchObject({
      model: "qwen3-translate",
      apiKey: "sk-super-secret-backend-only",
      extraHeaders: { "X-Internal-Secret": "hidden-token" },
    });

    const result = events.at(-1)?.result as Record<string, string>;
    expect(result).toEqual({
      provider_id: "local-lm",
      provider_name: "Local LM Studio",
      model_name: expect.stringMatching(/^m_[0-9a-f]{16}$/),
      translated_text: "Thank you for sending the quotation.",
      reasoning_text: "Considering polite business Japanese.",
    });
    expect(JSON.stringify(events)).not.toContain("qwen3-translate");
  });

  it("cools down a provider after an upstream 429 and skips it until Retry-After expires", async () => {
    let now = 1_000_000;
    const guard = new ProviderRateLimitGuard({ now: () => now });
    // biome-ignore lint/correctness/useYield: the mock always throws to simulate an upstream 429.
    const mockStream = vi.fn(async function* (): AsyncGenerator<StreamEvent> {
      throw new LLMClientError("Error from provider (429): rate limited", 429, "upstream_http", 30);
    });

    const app = createApp({
      registry: { providers: TEST_PROVIDERS },
      streamChatCompletion: mockStream,
      rateLimitGuard: guard,
    });

    const payload = JSON.stringify({
      provider_id: "local-lm",
      source_text: "こんにちは",
      source_lang: "ja",
      target_lang: "en",
      tone: "standard",
    });

    const first = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
    });
    expect(first.status).toBe(200);
    const events = await parseSseResponse(first);
    const errorEvent = events.at(-1);
    expect(errorEvent?.type).toBe("error");
    expect(String(errorEvent?.message)).toContain("temporarily rate-limited");
    // The in-stream error keeps the status and wait so clients can retry like an HTTP 429
    expect(errorEvent?.status).toBe(429);
    expect(errorEvent?.retry_after_seconds).toBe(30);
    expect(errorEvent?.code).toBe("provider_rate_limited");
    expect(mockStream).toHaveBeenCalledTimes(1);

    const second = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
    });
    expect(second.status).toBe(429);
    expect(second.headers.get("retry-after")).toBe("30");
    const secondBody = (await second.json()) as { detail: string; code?: string };
    expect(secondBody.detail).toContain("temporarily rate-limited");
    expect(secondBody.code).toBe("provider_rate_limited");
    expect(mockStream).toHaveBeenCalledTimes(1);

    now += 31_000;
    const third = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
    });
    expect(third.status).toBe(200);
    await third.text();
    expect(mockStream).toHaveBeenCalledTimes(2);
  });

  it("passes per-model reasoning effort and extra body settings to the client", async () => {
    const captured: StreamChatCompletionParams[] = [];
    const mockStream = vi.fn(async function* (
      params: StreamChatCompletionParams,
    ): AsyncGenerator<StreamEvent> {
      captured.push(params);
      yield { kind: "content", text: "ok" };
    });

    const app = createApp({
      registry: {
        providers: [
          {
            id: "per-model",
            name: "Per Model",
            base_url: "http://127.0.0.1:9999/v1",
            models: [
              {
                id: "reasoner-high",
                reasoning_effort: "high",
                extra_body: { verbosity: "low" },
              },
              "reasoner-default",
            ],
            discover_models: false,
            is_default: true,
          },
        ],
      },
      streamChatCompletion: mockStream,
    });

    const providersRes = await app.request("/api/providers");
    const providers = (await providersRes.json()) as Array<{ models: Array<{ id: string }> }>;
    const publicIds = providers[0]?.models.map((m) => m.id) ?? [];
    expect(publicIds).toHaveLength(2);

    for (const model of publicIds) {
      const res = await app.request("/api/translate/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider_id: "per-model",
          model,
          source_text: "こんにちは",
          source_lang: "ja",
          target_lang: "en",
          tone: "standard",
        }),
      });
      expect(res.status).toBe(200);
      await res.text();
    }

    expect(mockStream).toHaveBeenCalledTimes(2);
    expect(captured[0]).toMatchObject({
      model: "reasoner-high",
      reasoningEffort: "high",
      extraBody: { verbosity: "low" },
    });
    expect(captured[1]?.reasoningEffort).toBeUndefined();
    expect(captured[1]?.extraBody).toBeUndefined();
  });

  it("derives a stable per-history prompt_cache_key by default and respects opt-out", async () => {
    const captured: StreamChatCompletionParams[] = [];
    const mockStream = vi.fn(async function* (
      params: StreamChatCompletionParams,
    ): AsyncGenerator<StreamEvent> {
      captured.push(params);
      yield { kind: "content", text: "ok" };
    });

    const app = createApp({
      registry: {
        providers: [
          {
            id: "cache-opt-in",
            name: "Cache Opt In",
            base_url: "http://127.0.0.1:9999/v1",
            models: [{ id: "cached-model" }, "plain-model"],
            discover_models: false,
            is_default: true,
          },
          {
            id: "cache-opt-out",
            name: "Cache Opt Out",
            base_url: "http://127.0.0.1:9999/v1",
            models: ["opted-out-model"],
            prompt_cache_key: false,
            discover_models: false,
          },
        ],
      },
      streamChatCompletion: mockStream,
    });

    const providers = (await (await app.request("/api/providers")).json()) as Array<{
      models: Array<{ id: string }>;
    }>;
    const [cachedModelId, plainModelId] = providers[0]?.models.map((m) => m.id) ?? [];
    const optedOutModelId = providers[1]?.models[0]?.id ?? "";

    const postQa = async (
      providerId: string,
      model: string,
      sourceText: string,
      question: string,
      past: unknown[] = [],
      uiLang?: string,
    ) => {
      const res = await app.request("/api/qa/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider_id: providerId,
          model,
          source_text: sourceText,
          translated_text: "translated text",
          source_lang: "en",
          target_lang: "ja",
          tone: "standard",
          question,
          past_messages: past,
          ...(uiLang ? { ui_lang: uiLang } : {}),
        }),
      });
      expect(res.status).toBe(200);
      await res.text();
    };

    // Two turns of one history share a cache key; another history gets its own.
    await postQa("cache-opt-in", cachedModelId ?? "", "source text one", "first question?");
    await postQa("cache-opt-in", cachedModelId ?? "", "source text one", "second question?", [
      { role: "user", content: "first question?" },
      { role: "assistant", content: "ok" },
    ]);
    await postQa("cache-opt-in", cachedModelId ?? "", "source text two", "first question?");
    // ui_lang shapes the system prompt, so the same history under another UI
    // language is a different prefix and must not share the bucket.
    await postQa(
      "cache-opt-in",
      cachedModelId ?? "",
      "source text one",
      "first question?",
      [],
      "ja",
    );
    // An unconfigured provider gets the default key; prompt_cache_key: false
    // on the provider opts its models out.
    await postQa("cache-opt-in", plainModelId ?? "", "source text one", "first question?");
    await postQa("cache-opt-out", optedOutModelId, "source text one", "first question?");

    expect(captured).toHaveLength(6);
    const [turn1, turn2, otherHistory, otherUiLang, plain, optedOut] = captured;
    expect(turn1?.promptCacheKey).toMatch(/^tsutefumi-[0-9a-f]{32}$/);
    expect(turn2?.promptCacheKey).toBe(turn1?.promptCacheKey);
    expect(otherHistory?.promptCacheKey).toMatch(/^tsutefumi-[0-9a-f]{32}$/);
    expect(otherHistory?.promptCacheKey).not.toBe(turn1?.promptCacheKey);
    expect(otherUiLang?.promptCacheKey).toMatch(/^tsutefumi-[0-9a-f]{32}$/);
    expect(otherUiLang?.promptCacheKey).not.toBe(turn1?.promptCacheKey);
    expect(plain?.promptCacheKey).toMatch(/^tsutefumi-[0-9a-f]{32}$/);
    expect(optedOut?.promptCacheKey).toBeNull();
    // include_usage follows the same default-on/opt-out pattern, independently
    // of prompt_cache_key: every provider here gets it unless explicitly disabled.
    expect(turn1?.includeUsage).toBe(true);
    expect(plain?.includeUsage).toBe(true);
    expect(optedOut?.includeUsage).toBe(true);
    // The raw history material never becomes the key itself.
    expect(turn1?.promptCacheKey).not.toContain("source text one");
  });

  it("hides real model IDs behind opaque IDs and exposes display names to clients", async () => {
    const captured: StreamChatCompletionParams[] = [];
    let shouldFail = false;
    const mockStream = vi.fn(async function* (
      params: StreamChatCompletionParams,
    ): AsyncGenerator<StreamEvent> {
      captured.push(params);
      if (shouldFail) {
        throw new LLMClientError(
          "Upstream error for real-default and real-other",
          500,
          "upstream_http",
        );
      }
      yield { kind: "content", text: "ok" };
    });

    const rawProviders = [
      {
        id: "hidden",
        name: "Hidden Provider",
        base_url: "http://127.0.0.1:9999/v1",
        api_key: "sk-hidden-test",
        models: [{ id: "real-default", name: "Standard", is_default: true }, { id: "real-other" }],
        discover_models: false,
        is_default: true,
      },
    ];

    const app = createApp({
      registry: { providers: rawProviders },
      streamChatCompletion: mockStream,
      metrics: { enabled: true },
    });

    const providersRes = await app.request("/api/providers");
    const providersRaw = await providersRes.text();
    expect(providersRaw).not.toContain("real-default");
    expect(providersRaw).not.toContain("real-other");
    const providers = JSON.parse(providersRaw) as Array<{
      default_model: string;
      models: Array<{ id: string; name: string }>;
    }>;
    const standardId = providers[0]?.models[0]?.id ?? "";
    const otherId = providers[0]?.models[1]?.id ?? "";
    expect(standardId).toMatch(/^m_[0-9a-f]{16}$/);
    expect(otherId).toMatch(/^m_[0-9a-f]{16}$/);
    expect(providers[0]?.default_model).toBe(standardId);
    expect(providers[0]?.models).toEqual([
      { id: standardId, name: "Standard", owned_by: "", input: ["text"], output: ["text"] },
      { id: otherId, name: otherId, owned_by: "", input: ["text"], output: ["text"] },
    ]);

    const modelsRes = await app.request("/api/providers/hidden/models");
    const modelsRaw = await modelsRes.text();
    expect(modelsRaw).not.toContain("real-default");
    expect(modelsRaw).not.toContain("real-other");
    const models = JSON.parse(modelsRaw) as { models: Array<{ id: string; name: string }> };
    expect(models.models).toEqual([
      { id: standardId, name: "Standard", owned_by: "", input: ["text"], output: ["text"] },
      { id: otherId, name: otherId, owned_by: "", input: ["text"], output: ["text"] },
    ]);

    const payload = (model: string) =>
      JSON.stringify({
        provider_id: "hidden",
        model,
        source_text: "こんにちは",
        source_lang: "ja",
        target_lang: "en",
        tone: "standard",
      });

    const res = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload(standardId),
    });
    expect(res.status).toBe(200);
    const events = await parseSseResponse(res);
    expect(events[0]).toMatchObject({ type: "start", model: "Standard" });
    const done = events.at(-1)?.result as Record<string, string>;
    expect(done.model_name).toBe("Standard");
    expect(captured[0]?.model).toBe("real-default");
    expect(JSON.stringify(events)).not.toContain("real-default");
    expect(JSON.stringify(events)).not.toContain("real-other");

    const metricsRes = await app.request("/api/metrics");
    expect(metricsRes.status).toBe(200);
    const metricsRaw = await metricsRes.text();
    expect(metricsRaw).not.toContain("real-default");
    expect(metricsRaw).not.toContain("real-other");
    expect(metricsRaw).toContain("Standard");

    const realIdRes = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload("real-other"),
    });
    expect(realIdRes.status).toBe(400);
    const realIdBody = (await realIdRes.json()) as { detail: string };
    expect(realIdBody.detail).toContain("not allowed");
    expect(mockStream).toHaveBeenCalledTimes(1);

    shouldFail = true;
    const errorRes = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload(otherId),
    });
    expect(errorRes.status).toBe(200);
    const errorEvents = await parseSseResponse(errorRes);
    const errorEvent = errorEvents.at(-1);
    expect(errorEvent?.type).toBe("error");
    const errorMessage = String(errorEvent?.message);
    expect(errorMessage).not.toContain("real-default");
    expect(errorMessage).not.toContain("real-other");
    expect(errorMessage).toContain("Standard");
    expect(errorMessage).toContain(otherId);
    expect(mockStream).toHaveBeenCalledTimes(2);
  });

  it("serves nested reasoning-effort variants and auto-hides named models", async () => {
    const captured: StreamChatCompletionParams[] = [];
    let shouldFail = false;
    const mockStream = vi.fn(async function* (
      params: StreamChatCompletionParams,
    ): AsyncGenerator<StreamEvent> {
      captured.push(params);
      if (shouldFail) {
        throw new LLMClientError("Upstream error for qwen4-35b-a3b", 500, "upstream_http");
      }
      yield { kind: "content", text: "ok" };
    });

    const rawProviders = [
      {
        id: "variant-provider",
        name: "Variant Provider",
        base_url: "http://127.0.0.1:9999/v1",
        api_key: "sk-variant-test",
        models: [
          {
            id: "qwen4-35b-a3b",
            name: "Standard",
            extra_body: { verbosity: "low" },
            variants: [
              { name: "Fast", reasoning_effort: "low" },
              {
                name: "Deep",
                reasoning_effort: "high",
                extra_body: { enable_thinking: true },
                is_default: true,
              },
            ],
          },
        ],
        discover_models: false,
        is_default: true,
      },
    ];

    const app = createApp({
      registry: { providers: rawProviders },
      streamChatCompletion: mockStream,
      metrics: { enabled: true },
    });

    const providersRes = await app.request("/api/providers");
    const providersRaw = await providersRes.text();
    expect(providersRaw).not.toContain("qwen4-35b-a3b");
    const providers = JSON.parse(providersRaw) as Array<{
      default_model: string;
      models: Array<{ id: string; name: string }>;
    }>;
    const fast = providers[0]?.models[0];
    const deep = providers[0]?.models[1];
    expect(fast?.id).toMatch(/^m_[0-9a-f]{16}$/);
    expect(deep?.id).toMatch(/^m_[0-9a-f]{16}$/);
    expect(fast?.name).toBe("Standard (Fast)");
    expect(deep?.name).toBe("Standard (Deep)");
    expect(providers[0]?.default_model).toBe(deep?.id);

    const payload = (model?: string) =>
      JSON.stringify({
        provider_id: "variant-provider",
        ...(model !== undefined ? { model } : {}),
        source_text: "こんにちは",
        source_lang: "ja",
        target_lang: "en",
        tone: "standard",
      });

    for (const target of [
      { model: fast?.id ?? "", expectedName: "Standard (Fast)" },
      { model: deep?.id ?? "", expectedName: "Standard (Deep)" },
      { model: undefined, expectedName: "Standard (Deep)" },
    ]) {
      const res = await app.request("/api/translate/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload(target.model),
      });
      expect(res.status).toBe(200);
      const events = await parseSseResponse(res);
      expect(events[0]).toMatchObject({ type: "start", model: target.expectedName });
      const done = events.at(-1)?.result as Record<string, string>;
      expect(done.model_name).toBe(target.expectedName);
      expect(JSON.stringify(events)).not.toContain("qwen4-35b-a3b");
    }

    expect(captured.map((params) => params.model)).toEqual([
      "qwen4-35b-a3b",
      "qwen4-35b-a3b",
      "qwen4-35b-a3b",
    ]);
    expect(captured.map((params) => params.reasoningEffort)).toEqual(["low", "high", "high"]);
    expect(captured.map((params) => params.extraBody)).toEqual([
      { verbosity: "low" },
      { verbosity: "low", enable_thinking: true },
      { verbosity: "low", enable_thinking: true },
    ]);

    const metricsRes = await app.request("/api/metrics");
    const metricsRaw = await metricsRes.text();
    expect(metricsRaw).not.toContain("qwen4-35b-a3b");
    const metrics = JSON.parse(metricsRaw) as {
      providers: Array<{ provider_id: string; models: Record<string, { requests: number }> }>;
    };
    const variantMetrics = metrics.providers.find((p) => p.provider_id === "variant-provider");
    expect(variantMetrics?.models["Standard (Fast)"]?.requests).toBe(1);
    expect(variantMetrics?.models["Standard (Deep)"]?.requests).toBe(2);

    // Direct request with real upstream ID is always rejected
    const realIdRes = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload("qwen4-35b-a3b"),
    });
    expect(realIdRes.status).toBe(400);
    expect(mockStream).toHaveBeenCalledTimes(3);

    // Upstream errors redact the real model ID to the active variant display name
    shouldFail = true;
    const errorRes = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload(fast?.id ?? ""),
    });
    const errorEvents = await parseSseResponse(errorRes);
    const errorMessage = String(errorEvents.at(-1)?.message);
    expect(errorMessage).not.toContain("qwen4-35b-a3b");
    expect(errorMessage).toContain("Standard (Fast)");
  });

  it("hides discovered model IDs without duplicating configured variants", async () => {
    const captured: string[] = [];
    const mockStream = vi.fn(async function* (
      params: StreamChatCompletionParams,
    ): AsyncGenerator<StreamEvent> {
      captured.push(params.model);
      yield { kind: "content", text: "ok" };
    });
    const mockFetchModels = vi.fn(async () => [
      { id: "real-default", owned_by: "upstream" },
      { id: "discovered-secret", owned_by: "upstream" },
    ]);

    const app = createApp({
      registry: {
        providers: [
          {
            id: "hidden",
            name: "Hidden Provider",
            base_url: "http://127.0.0.1:9999/v1",
            api_key: "sk-hidden-test",
            models: [
              {
                id: "real-default",
                name: "Standard",
                variants: [
                  { name: "Fast", reasoning_effort: "low", is_default: true },
                  { name: "Deep", reasoning_effort: "high" },
                ],
              },
            ],
            discover_models: true,
            is_default: true,
          },
        ],
      },
      fetchModels: mockFetchModels,
      streamChatCompletion: mockStream,
    });

    const modelsRes = await app.request("/api/providers/hidden/models");
    const modelsRaw = await modelsRes.text();
    expect(modelsRaw).not.toContain("real-default");
    expect(modelsRaw).not.toContain("discovered-secret");
    const models = JSON.parse(modelsRaw) as { models: Array<{ id: string; name: string }> };
    expect(models.models).toHaveLength(3);
    expect(models.models.slice(0, 2).map((m) => m.name)).toEqual([
      "Standard (Fast)",
      "Standard (Deep)",
    ]);
    const discoveredModel = models.models[2];
    expect(discoveredModel?.id).toMatch(/^m_[0-9a-f]{16}$/);
    expect(discoveredModel?.name).toBe(discoveredModel?.id);
    if (!discoveredModel) return;

    const res = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "hidden",
        model: discoveredModel.id,
        source_text: "こんにちは",
        source_lang: "ja",
        target_lang: "en",
        tone: "standard",
      }),
    });
    expect(res.status).toBe(200);
    await res.text();
    expect(captured[0]).toBe("discovered-secret");
  });

  it("rejects disallowed model on curated and discover-only providers", async () => {
    const mockFetchModels = vi.fn(async () => [
      { id: "qwen3-translate", owned_by: "local" },
      { id: "gemma-3-local", owned_by: "local" },
    ]);
    const mockStream = vi.fn(async function* (): AsyncGenerator<StreamEvent> {
      yield { kind: "content", text: "Hello" };
    });
    const app = createApp({
      registry: { providers: TEST_PROVIDERS },
      fetchModels: mockFetchModels,
      streamChatCompletion: mockStream,
    });

    const res = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "curated-vllm",
        model: "unauthorized-model",
        source_text: "こんにちは",
        source_lang: "ja",
        target_lang: "en",
        tone: "standard",
      }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as { detail: string };
    expect(body.detail).toContain("not allowed");

    const [localProvider] = parseProviderEntries(TEST_PROVIDERS);
    expect(localProvider).toBeDefined();
    if (!localProvider) return;

    // Raw real IDs are rejected without hitting upstream discovery
    const rawRealIdRes = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "local-lm",
        model: "gemma-3-local",
        source_text: "こんにちは",
        source_lang: "ja",
        target_lang: "en",
        tone: "standard",
      }),
    });
    expect(rawRealIdRes.status).toBe(400);
    expect(mockFetchModels).toHaveBeenCalledTimes(0);

    // Discover-enabled provider lazily validates unknown opaque IDs
    const disallowedDiscovered = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "local-lm",
        model: "m_0000000000000000",
        source_text: "こんにちは",
        source_lang: "ja",
        target_lang: "en",
        tone: "standard",
      }),
    });
    expect(disallowedDiscovered.status).toBe(400);
    expect(mockFetchModels).toHaveBeenCalledTimes(1);

    // Discovered model opaque ID is allowed using cached discovery list without re-fetching
    const discoveredOpaqueId = toPublicModelId(localProvider, "gemma-3-local");
    const allowedDiscovered = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "local-lm",
        model: discoveredOpaqueId,
        source_text: "こんにちは",
        source_lang: "ja",
        target_lang: "en",
        tone: "standard",
      }),
    });
    expect(allowedDiscovered.status).toBe(200);
    await allowedDiscovered.text();
    expect(mockFetchModels).toHaveBeenCalledTimes(1);
  });

  it("deduplicates concurrent model discovery and invalidates cache when base_url changes", async () => {
    let releaseFetch!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    let currentEndpointModels = [{ id: "model-v1", owned_by: "local" }];
    const mockFetchModels = vi.fn(async (params: FetchModelsParams) => {
      if (params.baseUrl.includes(":1234")) {
        await gate;
      }
      return currentEndpointModels;
    });
    const mockStream = vi.fn(async function* (): AsyncGenerator<StreamEvent> {
      yield { kind: "content", text: "OK" };
    });

    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "tsutefumi-reload-"));
    const providersPath = path.join(tmpDir, "providers.json");
    const initialProviders = [
      {
        id: "dyn",
        name: "Dynamic",
        base_url: "http://127.0.0.1:1234/v1",
        models: ["default-m"],
        discover_models: true,
        is_default: true,
      },
    ];
    writeFileSync(providersPath, JSON.stringify(initialProviders));

    try {
      const [dynProvider] = parseProviderEntries(initialProviders);
      expect(dynProvider).toBeDefined();
      if (!dynProvider) return;
      const discoveredV1PublicId = toPublicModelId(dynProvider, "model-v1");

      const app = createApp({
        registry: { providersFile: providersPath },
        fetchModels: mockFetchModels,
        streamChatCompletion: mockStream,
      });

      const reqPayload = JSON.stringify({
        provider_id: "dyn",
        model: discoveredV1PublicId,
        source_text: "Hello",
        target_lang: "ja",
      });

      // Fire two concurrent requests on cold cache -> singleflight should invoke fetchModels once
      const p1 = app.request("/api/translate/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: reqPayload,
      });
      const p2 = app.request("/api/translate/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: reqPayload,
      });
      releaseFetch();
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      await Promise.all([r1.text(), r2.text()]);
      expect(mockFetchModels).toHaveBeenCalledTimes(1);

      // Hot-reload providers.json with a new base_url -> cache key changes, triggering fresh fetch
      currentEndpointModels = [{ id: "model-v2", owned_by: "local" }];
      writeFileSync(
        providersPath,
        JSON.stringify([
          {
            id: "dyn",
            name: "Dynamic",
            base_url: "http://127.0.0.1:56780/v1",
            models: ["default-m"],
            discover_models: true,
            is_default: true,
          },
        ]),
      );

      const staleModelRes = await app.request("/api/translate/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: reqPayload,
      });
      expect(staleModelRes.status).toBe(400);
      expect(mockFetchModels).toHaveBeenCalledTimes(2);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("returns 405 Method Not Allowed with Allow headers for unsupported methods on defined routes", async () => {
    const app = createApp({
      registry: { providers: TEST_PROVIDERS },
      metrics: { enabled: false },
    });

    const badHealth = await app.request("/api/health", { method: "POST" });
    expect(badHealth.status).toBe(405);
    expect(badHealth.headers.get("allow")).toBe("GET, HEAD");

    const badTranslate = await app.request("/api/translate/stream", { method: "GET" });
    expect(badTranslate.status).toBe(405);
    expect(badTranslate.headers.get("allow")).toBe("POST");

    const badFormat = await app.request("/api/format/stream", { method: "DELETE" });
    expect(badFormat.status).toBe(405);
    expect(badFormat.headers.get("allow")).toBe("POST");

    // Disabled /api/metrics stays hidden (404) even on unsupported methods
    const disabledMetrics = await app.request("/api/metrics", { method: "POST" });
    expect(disabledMetrics.status).toBe(404);

    const enabledApp = createApp({
      registry: { providers: TEST_PROVIDERS },
      metrics: { enabled: true },
    });
    const badMetrics = await enabledApp.request("/api/metrics", { method: "POST" });
    expect(badMetrics.status).toBe(405);
    expect(badMetrics.headers.get("allow")).toBe("GET, HEAD");
  });

  it("handles promote_to_reasoning events", async () => {
    const mockStream = vi.fn(async function* (): AsyncGenerator<StreamEvent> {
      yield { kind: "content", text: "Draft thought before close tag" };
      yield { kind: "promote_to_reasoning", text: " final thought" };
      yield { kind: "content", text: "Clean translation" };
    });

    const app = createApp({
      registry: { providers: TEST_PROVIDERS },
      streamChatCompletion: mockStream,
    });

    const res = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source_text: "こんにちは",
        source_lang: "ja",
        target_lang: "en",
        tone: "standard",
      }),
    });

    const events = await parseSseResponse(res);
    const done = events.at(-1)?.result as Record<string, string>;
    expect(done.translated_text).toBe("Clean translation");
    expect(done.reasoning_text).toBe("Draft thought before close tag final thought");
  });

  it("streams Q&A, trims past_messages to 12, preserves unset max_tokens, and reports upstream errors", async () => {
    const pastMessages = Array.from({ length: 16 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `msg-${i}`,
    }));

    let shouldFail = false;
    const mockStream = vi.fn(async function* (
      _params: StreamChatCompletionParams,
    ): AsyncGenerator<StreamEvent> {
      if (shouldFail) {
        throw new LLMClientError("connection reset");
      }
      yield { kind: "reasoning", text: "Explain nuance of 勝手なお願いですが." };
      yield { kind: "content", text: "この表現は丁寧な依頼のニュアンスを伝えます。" };
    });

    const app = createApp({
      registry: { providers: TEST_PROVIDERS },
      streamChatCompletion: mockStream,
    });

    const payload = {
      provider_id: "local-lm",
      source_text: "勝手なお願いですが、よろしくお願いいたします。",
      translated_text: "I apologize for the sudden request, and I appreciate your help.",
      source_lang: "ja",
      target_lang: "en",
      tone: "business",
      custom_instruction: "社外向け",
      past_messages: pastMessages,
      question: "この訳のニュアンスを教えてください。",
      ui_lang: "ja",
    };

    const res = await app.request("/api/qa/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    expect(res.status).toBe(200);
    const events = await parseSseResponse(res);
    expect(events.map((e) => e.type)).toEqual(["start", "reasoning", "content", "done"]);
    expect(events[0]).toMatchObject({
      provider_id: "local-lm",
      model: expect.stringMatching(/^m_[0-9a-f]{16}$/),
    });
    expect(JSON.stringify(events)).not.toContain("qwen3-translate");

    const result = events.at(-1)?.result as Record<string, string>;
    expect(result.content).toBe("この表現は丁寧な依頼のニュアンスを伝えます。");
    expect(result.reasoning_text).toBe("Explain nuance of 勝手なお願いですが.");

    const sentCall = mockStream.mock.calls[0]?.[0];
    const sentMessages = sentCall?.messages ?? [];
    expect(sentCall?.maxTokens).toBeNull();
    // Client-supplied past_messages are enclosed in a nonced untrusted block inside the user turn
    expect(sentMessages).toHaveLength(2);
    expect(sentMessages[0]?.role).toBe("system");
    expect(sentMessages[0]?.content).toContain("Japanese (日本語)");
    expect(sentMessages[0]?.content).toContain("Strict scope policy:");
    // Untrusted source text and custom instruction must stay outside system role
    expect(sentMessages[0]?.content).not.toContain("勝手なお願いですが");
    expect(sentMessages[0]?.content).not.toContain("社外向け");
    expect(sentMessages[1]?.role).toBe("user");
    expect(sentMessages[1]?.content).toContain("勝手なお願いですが");
    expect(sentMessages[1]?.content).toContain("社外向け");
    expect(sentMessages[1]?.content).not.toContain("msg-3");
    expect(sentMessages[1]?.content).toContain("msg-4");
    expect(sentMessages[1]?.content).toContain("msg-15");
    expect(sentMessages[1]?.content).toContain("この訳のニュアンスを教えてください。");

    // Verify English ui_lang sets English display language in Q&A system prompt
    const resEn = await app.request("/api/qa/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...payload,
        past_messages: [],
        question: "Any softer alternatives?",
        ui_lang: "en",
      }),
    });
    expect(resEn.status).toBe(200);
    await parseSseResponse(resEn);
    const enSystemPrompt = mockStream.mock.calls[1]?.[0]?.messages[0]?.content ?? "";
    expect(enSystemPrompt).toContain("User display language: English");

    shouldFail = true;
    const resErr = await app.request("/api/qa/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, past_messages: [], question: "別の表現はありますか？" }),
    });
    const errEvents = await parseSseResponse(resErr);
    expect(errEvents.at(-1)?.type).toBe("error");
    expect(String(errEvents.at(-1)?.message)).toContain("connection reset");
  });

  it("validates required Q&A translation context", async () => {
    const app = createApp({ registry: { providers: TEST_PROVIDERS } });

    const res = await app.request("/api/qa/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source_text: "   ",
        translated_text: "Hello",
        question: "意味は？",
      }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, string[]>;
    expect(body).toHaveProperty("source_text");
    expect(body.source_text?.[0]).toBe("Source text is required.");

    // Rejects overly long questions (> 1000 chars)
    const longRes = await app.request("/api/qa/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source_text: "Hello",
        translated_text: "こんにちは",
        question: "a".repeat(1001),
      }),
    });
    expect(longRes.status).toBe(400);
    const longBody = (await longRes.json()) as Record<string, string[]>;
    expect(longBody.question?.[0]).toContain("1000");
  });

  it("streams AI Markdown formatting and validates format template inputs", async () => {
    const mockStream = vi.fn(async function* (): AsyncGenerator<StreamEvent> {
      yield { kind: "reasoning", text: "Structuring headings." };
      yield { kind: "content", text: "# リリース概要\n\n- 高速起動" };
      yield { kind: "finish", finishReason: "stop" };
    });

    const app = createApp({
      registry: { providers: TEST_PROVIDERS },
      streamChatCompletion: mockStream,
    });

    const res = await app.request("/api/format/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source_text: "Fast startup.",
        translated_text: "高速に起動します。",
        source_lang: "en",
        target_lang: "ja",
        template: "document",
        custom_instruction: "箇条書きを強調",
        provider_id: "local-lm",
        ui_lang: "ja",
      }),
    });

    expect(res.status).toBe(200);
    const events = await parseSseResponse(res);
    expect(events[0]?.type).toBe("start");
    expect(events.at(-1)).toMatchObject({
      type: "done",
      result: {
        provider_id: "local-lm",
        formatted_text: "# リリース概要\n\n- 高速起動",
        reasoning_text: "Structuring headings.",
      },
    });

    // Rejects unsupported template
    const badTemplateRes = await app.request("/api/format/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        translated_text: "テスト",
        source_lang: "en",
        target_lang: "ja",
        template: "unknown_style",
      }),
    });
    expect(badTemplateRes.status).toBe(400);
    const badTemplateBody = (await badTemplateRes.json()) as Record<string, string[]>;
    expect(badTemplateBody).toHaveProperty("template");

    // Requires source_text when template is bilingual
    const missingSourceRes = await app.request("/api/format/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source_text: "   ",
        translated_text: "テスト",
        source_lang: "en",
        target_lang: "ja",
        template: "bilingual",
      }),
    });
    expect(missingSourceRes.status).toBe(400);
    const missingSourceBody = (await missingSourceRes.json()) as Record<string, string[]>;
    expect(missingSourceBody).toHaveProperty("source_text");
  });

  it("parses upstream SSE chat completion streams end-to-end", async () => {
    const encoder = new TextEncoder();
    const sseChunks = [
      'data: {"choices":[{"delta":{"content":"<think>check tone"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"</think>\\nHello!"}}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const mockFetch: typeof fetch = vi.fn(async () => {
      const stream = new ReadableStream({
        start(controller) {
          for (const chunk of sseChunks) {
            controller.enqueue(encoder.encode(chunk));
          }
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    });

    const events: StreamEvent[] = [];
    for await (const evt of streamChatCompletion(
      {
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "qwen3",
        messages: [{ role: "user", content: "Hi" }],
      },
      mockFetch,
    )) {
      events.push(evt);
    }

    expect(events).toEqual([
      { kind: "reasoning", text: "check tone" },
      { kind: "content", text: "Hello!" },
    ]);
  });

  it("rejects upstream streams that end without [DONE] or a finish_reason", async () => {
    const encoder = new TextEncoder();
    const fetchWith = (chunks: string[]): typeof fetch =>
      vi.fn(async () => {
        const stream = new ReadableStream({
          start(controller) {
            for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      });
    const collect = async (chunks: string[]) => {
      const events: StreamEvent[] = [];
      for await (const evt of streamChatCompletion(
        {
          baseUrl: "http://127.0.0.1:1234/v1",
          model: "qwen3",
          messages: [{ role: "user", content: "Hi" }],
        },
        fetchWith(chunks),
      )) {
        events.push(evt);
      }
      return events;
    };

    // Cut off mid-answer (upstream crash, proxy idle timeout)
    await expect(collect(['data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n'])).rejects.toThrow(
      /ended before it was complete/,
    );

    // A finish_reason without [DONE] is a complete answer
    expect(
      await collect(['data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":"stop"}]}\n\n']),
    ).toEqual([
      { kind: "content", text: "Hi" },
      { kind: "finish", finishReason: "stop" },
    ]);
  });

  it("drops clients that stop reading so their stream slot is released", async () => {
    const upstreamAborted: boolean[] = [];
    const mockStream = vi.fn(async function* (
      params: StreamChatCompletionParams,
    ): AsyncGenerator<StreamEvent> {
      try {
        // Far more output than the in-memory stream buffers hold, so an unread response blocks
        for (let i = 0; i < 1000 && !params.signal?.aborted; i++) {
          yield { kind: "content", text: `chunk ${i} `.repeat(50) };
        }
      } finally {
        upstreamAborted.push(Boolean(params.signal?.aborted));
      }
    });
    const app = createApp({
      registry: {
        providers: [
          { id: "local", name: "Local", base_url: "http://127.0.0.1:1234/v1", models: ["model-a"] },
        ],
      },
      streamChatCompletion: mockStream,
      concurrencyLimiter: new StreamConcurrencyLimiter({ maxGlobal: 1, maxPerIp: 1 }),
      sseHeartbeatIntervalMs: 0,
      streamWriteStallMs: 50,
    });
    const request = () =>
      app.request("/api/translate/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider_id: "local", source_text: "Hello", target_lang: "ja" }),
      });

    // The first client never reads its body and holds the only slot until its writes stall
    const stalled = await request();
    expect(stalled.status).toBe(200);
    expect((await request()).status).toBe(429);

    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(upstreamAborted).toEqual([true]);
    const next = await request();
    expect(next.status).toBe(200);
    await next.body?.cancel();
    await stalled.body?.cancel();
  });

  it("ends open streams with an error event when the server shuts down", async () => {
    const shutdown = new AbortController();
    const mockStream = vi.fn(async function* (
      params: StreamChatCompletionParams,
    ): AsyncGenerator<StreamEvent> {
      yield { kind: "content", text: "Partial" };
      await new Promise<void>((resolve) => {
        params.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
    });
    const app = createApp({
      registry: {
        providers: [
          { id: "local", name: "Local", base_url: "http://127.0.0.1:1234/v1", models: ["model-a"] },
        ],
      },
      streamChatCompletion: mockStream,
      shutdownSignal: shutdown.signal,
    });

    const res = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider_id: "local", source_text: "Hello", target_lang: "ja" }),
    });
    expect(res.status).toBe(200);
    setTimeout(() => shutdown.abort(), 20);
    const raw = await res.text();

    expect(raw).toContain('"type":"content"');
    expect(raw).toContain('"type":"error"');
    expect(raw).toContain("server is shutting down");
    expect(raw).toContain('"code":"server_shutting_down"');
    expect(raw).not.toContain('"type":"done"');
  });

  it("applies provider qa_max_tokens override and max_tokens fallback for Q&A", async () => {
    const mockStream = vi.fn(async function* (
      _params: StreamChatCompletionParams,
    ): AsyncGenerator<StreamEvent> {
      yield { kind: "content", text: "Answer" };
    });

    const app = createApp({
      registry: {
        providers: [
          {
            id: "with-max",
            name: "With Max Tokens",
            base_url: "http://127.0.0.1:1234/v1",
            models: ["model-a"],
            max_tokens: 4096,
          },
          {
            id: "with-qa-max",
            name: "With QA Max Tokens",
            base_url: "http://127.0.0.1:1234/v1",
            models: ["model-b"],
            max_tokens: 4096,
            qa_max_tokens: 8192,
          },
        ],
      },
      streamChatCompletion: mockStream,
    });

    const basePayload = {
      source_text: "Hello",
      translated_text: "こんにちは",
      question: "語彙について教えてください。",
    };

    const res1 = await app.request("/api/qa/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...basePayload, provider_id: "with-max" }),
    });
    expect(res1.status).toBe(200);
    await parseSseResponse(res1);
    expect(mockStream.mock.calls[0]?.[0]?.maxTokens).toBe(4096);

    const res2 = await app.request("/api/qa/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...basePayload, provider_id: "with-qa-max" }),
    });
    expect(res2.status).toBe(200);
    await parseSseResponse(res2);
    expect(mockStream.mock.calls[1]?.[0]?.maxTokens).toBe(8192);
  });

  it("reports specific error messages when response content is empty", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const qaPayload = {
        source_text: "Hello",
        translated_text: "こんにちは",
        question: "重要な語彙や文法・慣用表現について詳しく教えてください。",
      };

      const runQaCase = async (streamFn: () => AsyncGenerator<StreamEvent>) => {
        const app = createApp({
          registry: { providers: TEST_PROVIDERS },
          streamChatCompletion: streamFn,
        });
        const res = await app.request("/api/qa/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(qaPayload),
        });
        expect(res.status).toBe(200);
        return parseSseResponse(res);
      };

      const lengthEvents = await runQaCase(async function* () {
        yield { kind: "reasoning", text: "Long reasoning that hits max_tokens..." };
        yield { kind: "finish", finishReason: "length" };
      });
      expect(lengthEvents.at(-1)?.type).toBe("error");
      expect(String(lengthEvents.at(-1)?.message)).toContain("token limit while reasoning");
      expect(lengthEvents.at(-1)?.code).toBe("output_token_limit");

      const filterEvents = await runQaCase(async function* () {
        yield { kind: "finish", finishReason: "content_filter" };
      });
      expect(filterEvents.at(-1)?.type).toBe("error");
      expect(String(filterEvents.at(-1)?.message)).toContain("content filter");
      expect(filterEvents.at(-1)?.code).toBe("content_filter");

      const reasoningOnlyEvents = await runQaCase(async function* () {
        yield { kind: "reasoning", text: "Finished reasoning without outputting content." };
        yield { kind: "finish", finishReason: "stop" };
      });
      expect(reasoningOnlyEvents.at(-1)?.type).toBe("error");
      expect(String(reasoningOnlyEvents.at(-1)?.message)).toContain("only returned reasoning");
      expect(reasoningOnlyEvents.at(-1)?.code).toBe("reasoning_only");

      const trulyEmptyEvents = await runQaCase(async function* () {
        // yields nothing
      });
      expect(trulyEmptyEvents.at(-1)).toEqual({
        type: "error",
        message: "The model returned an empty response.",
        code: "empty_response",
      });

      const translateApp = createApp({
        registry: { providers: TEST_PROVIDERS },
        streamChatCompletion: async function* () {
          yield { kind: "reasoning", text: "Thinking about translation..." };
          yield { kind: "finish", finishReason: "length" };
        },
      });
      const translateRes = await translateApp.request("/api/translate/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source_text: "Hello", target_lang: "ja" }),
      });
      const translateEvents = await parseSseResponse(translateRes);
      expect(translateEvents.at(-1)?.type).toBe("error");
      expect(String(translateEvents.at(-1)?.message)).toContain(
        "token limit while reasoning before generating a translation",
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("merges extra_body fields without overriding core request fields", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = vi.fn(async (_url, init) => {
      capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response("data: [DONE]\n\n", {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    });

    for await (const _evt of streamChatCompletion(
      {
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "reasoner",
        messages: [{ role: "user", content: "Hi" }],
        temperature: 0.4,
        maxTokens: 123,
        reasoningEffort: "high",
        extraBody: {
          verbosity: "low",
          model: "ignored",
          messages: [],
          temperature: 0.99,
          stream: false,
          max_tokens: 999,
          reasoning_effort: "low",
        },
      },
      mockFetch,
    )) {
      // consume
    }

    const body = capturedBodies[0];
    expect(body?.model).toBe("reasoner");
    expect(body?.messages).toEqual([{ role: "user", content: "Hi" }]);
    expect(body?.temperature).toBe(0.4);
    expect(body?.stream).toBe(true);
    expect(body?.max_tokens).toBe(123);
    expect(body?.reasoning_effort).toBe("high");
    expect(body?.verbosity).toBe("low");
  });

  it("extracts finish_reason, reasoning fallback, and multipart content from SSE and JSON responses", async () => {
    const encoder = new TextEncoder();
    const sseChunks = [
      'data: {"choices":[{"delta":{"reasoning_content":"","reasoning":"step 1"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":[{"type":"text","text":"Hi there"}]},"finish_reason":"length"}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const mockSseFetch: typeof fetch = vi.fn(async () => {
      const stream = new ReadableStream({
        start(controller) {
          for (const chunk of sseChunks) {
            controller.enqueue(encoder.encode(chunk));
          }
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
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
      { kind: "reasoning", text: "step 1" },
      { kind: "content", text: "Hi there" },
      { kind: "finish", finishReason: "length" },
    ]);

    const mockJsonFetch: typeof fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "length",
              message: { reasoning_content: "", reasoning: "json thought", content: "" },
            },
          ],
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
      { kind: "reasoning", text: "json thought" },
      { kind: "finish", finishReason: "length" },
    ]);
  });
});

describe("Single-server static frontend & SPA fallback", () => {
  it("serves built SPA on /, immutable assets on /assets/*, JSON 404 on /api/*, and blocks traversal", async () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "tsutefumi-static-"));
    const staticDir = path.join(tmpRoot, "dist-client");
    mkdirSync(path.join(staticDir, "assets"), { recursive: true });
    writeFileSync(path.join(tmpRoot, "providers.json"), '{"secret":"do-not-leak"}');
    writeFileSync(
      path.join(staticDir, "index.html"),
      "<!doctype html><html><body>SPA</body></html>",
    );
    writeFileSync(path.join(staticDir, "assets", "app-1234.js"), "console.log('ok');");

    try {
      const app = createApp({
        registry: { providers: TEST_PROVIDERS },
        staticDir,
        serveStaticFiles: true,
      });

      // Root serves index.html with no-cache
      const rootRes = await app.request("/");
      expect(rootRes.status).toBe(200);
      expect(rootRes.headers.get("content-type")).toContain("text/html");
      expect(rootRes.headers.get("cache-control")).toBe("no-cache");
      expect(rootRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await rootRes.text()).toContain("<body>SPA</body>");

      // Hashed asset served with immutable cache header
      const assetRes = await app.request("/assets/app-1234.js");
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get("content-type")).toContain("text/javascript");
      expect(assetRes.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(await assetRes.text()).toBe("console.log('ok');");

      // Client-side SPA path falls back to index.html
      const spaRes = await app.request("/workspace");
      expect(spaRes.status).toBe(200);
      expect(await spaRes.text()).toContain("<body>SPA</body>");

      // Missing hashed asset returns 404, not index.html
      const missingAsset = await app.request("/assets/missing.js");
      expect(missingAsset.status).toBe(404);

      // Unknown /api routes always return JSON 404, never SPA HTML
      const apiRoot = await app.request("/api");
      expect(apiRoot.status).toBe(404);
      expect(apiRoot.headers.get("content-type")).toContain("application/json");

      const apiUnknown = await app.request("/api/does-not-exist");
      expect(apiUnknown.status).toBe(404);
      expect(apiUnknown.headers.get("content-type")).toContain("application/json");

      // Path traversal must never expose sibling providers.json
      const traversal1 = await app.request("/../providers.json");
      expect(traversal1.status).toBe(404);
      expect(await traversal1.text()).not.toContain("do-not-leak");

      const traversal2 = await app.request("/%2e%2e/providers.json");
      expect(traversal2.status).toBe(404);
      expect(await traversal2.text()).not.toContain("do-not-leak");

      const traversal3 = await app.request("/%5c..%5cproviders.json");
      expect(traversal3.status).toBe(400);
      expect(await traversal3.text()).not.toContain("do-not-leak");
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("supports subdirectory deployment via basePath with trailing-slash redirects, base href injection, and scoped routes", async () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "tsutefumi-subpath-"));
    const staticDir = path.join(tmpRoot, "dist-client");
    mkdirSync(path.join(staticDir, "assets"), { recursive: true });
    writeFileSync(path.join(tmpRoot, "providers.json"), '{"secret":"do-not-leak"}');
    writeFileSync(
      path.join(staticDir, "index.html"),
      '<!doctype html><html><head><title>TsuteFumi</title></head><body><script src="./assets/app-1234.js"></script></body></html>',
    );
    writeFileSync(path.join(staticDir, "assets", "app-1234.js"), "console.log('subpath ok');");
    writeFileSync(path.join(staticDir, "favicon.svg"), "<svg/>");

    try {
      const app = createApp({
        registry: { providers: TEST_PROVIDERS },
        basePath: "/translate/",
        staticDir,
        serveStaticFiles: true,
        corsAllowedOrigins: ["https://allowed.example"],
      });

      // Exact subpath without trailing slash redirects permanently while preserving query string
      const redirectRes = await app.request("/translate?lang=ja");
      expect(redirectRes.status).toBe(308);
      expect(redirectRes.headers.get("location")).toBe("/translate/?lang=ja");
      expect(redirectRes.headers.get("x-content-type-options")).toBe("nosniff");

      // Subpath root serves index.html with injected <base href="/translate/" />
      const rootRes = await app.request("/translate/");
      expect(rootRes.status).toBe(200);
      expect(rootRes.headers.get("cache-control")).toBe("no-cache");
      const rootHtml = await rootRes.text();
      expect(rootHtml).toContain('<base href="/translate/" />');
      expect(rootHtml).toContain("./assets/app-1234.js");

      // HEAD request reports the exact byte length of the injected HTML
      const headRes = await app.request("/translate/", { method: "HEAD" });
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get("content-length")).toBe(String(Buffer.byteLength(rootHtml)));

      // Hashed asset under subpath gets immutable caching
      const assetRes = await app.request("/translate/assets/app-1234.js");
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(await assetRes.text()).toBe("console.log('subpath ok');");

      // Static public file under subpath
      const faviconRes = await app.request("/translate/favicon.svg");
      expect(faviconRes.status).toBe(200);
      expect(faviconRes.headers.get("content-type")).toBe("image/svg+xml");

      // Deep SPA fallback under subpath still receives <base href="/translate/" />
      const spaRes = await app.request("/translate/workspace");
      expect(spaRes.status).toBe(200);
      expect(await spaRes.text()).toContain('<base href="/translate/" />');

      // Missing hashed asset returns 404
      const missingAsset = await app.request("/translate/assets/missing.js");
      expect(missingAsset.status).toBe(404);

      // API is mounted at /translate/api/*
      const healthRes = await app.request("/translate/api/health");
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({ status: "ok" });

      const corsRes = await app.request("/translate/api/health", {
        headers: { Origin: "https://allowed.example" },
      });
      expect(corsRes.headers.get("access-control-allow-origin")).toBe("https://allowed.example");

      const apiRoot = await app.request("/translate/api");
      expect(apiRoot.status).toBe(404);
      expect(apiRoot.headers.get("content-type")).toContain("application/json");

      const apiMissing = await app.request("/translate/api/unknown");
      expect(apiMissing.status).toBe(404);
      expect(apiMissing.headers.get("content-type")).toContain("application/json");

      // Requests outside basePath must not match the mounted app
      expect((await app.request("/")).status).toBe(404);
      expect((await app.request("/api/health")).status).toBe(404);
      expect((await app.request("/translate-other")).status).toBe(404);

      // Path traversal under basePath is blocked
      const traversal1 = await app.request("/translate/../providers.json");
      expect(traversal1.status).toBe(404);
      expect(await traversal1.text()).not.toContain("do-not-leak");

      const traversal2 = await app.request("/translate/%2e%2e/providers.json");
      expect(traversal2.status).toBe(404);
      expect(await traversal2.text()).not.toContain("do-not-leak");
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("normalizes valid BASE_PATH values and rejects unsafe prefixes", () => {
    expect(normalizeBasePath(undefined)).toBe("");
    expect(normalizeBasePath("")).toBe("");
    expect(normalizeBasePath("/")).toBe("");
    expect(normalizeBasePath("translate")).toBe("/translate");
    expect(normalizeBasePath("/translate/")).toBe("/translate");
    expect(normalizeBasePath("/tools/translate-v2/")).toBe("/tools/translate-v2");

    expect(() => normalizeBasePath("//evil.example")).toThrow(/Invalid BASE_PATH/);
    expect(() => normalizeBasePath("https://evil.example/translate")).toThrow(/Invalid BASE_PATH/);
    expect(() => normalizeBasePath("/translate?x=1")).toThrow(/Invalid BASE_PATH/);
    expect(() => normalizeBasePath("/translate/../etc")).toThrow(/Invalid BASE_PATH/);
    expect(() => normalizeBasePath('/translate/"onload')).toThrow(/Invalid BASE_PATH/);
  });

  it("isolates per-model 429 cooldowns, strips upstream owned_by, rejects blank providerId, sends SSE heartbeats, and drains on shutdown", async () => {
    const now = 1_000_000;
    const guard = new ProviderRateLimitGuard({ now: () => now });
    const multiProviders = [
      {
        id: "multi",
        name: "Multi Provider",
        base_url: "http://127.0.0.1:9999/v1",
        models: [
          { id: "model-limited", name: "Limited", is_default: true },
          { id: "model-healthy", name: "Healthy" },
        ],
        discover_models: true,
        is_default: true,
      },
    ];
    const [parsedMulti] = parseProviderEntries(multiProviders);
    expect(parsedMulti).toBeDefined();
    if (!parsedMulti) return;
    const limitedId = parsedMulti.modelVariants[0]?.publicModelId ?? "";
    const healthyId = parsedMulti.modelVariants[1]?.publicModelId ?? "";

    const mockFetchModels = vi.fn(async () => [{ id: "upstream-secret", owned_by: "secret-corp" }]);
    const mockStream = vi.fn(async function* (
      params: StreamChatCompletionParams,
    ): AsyncGenerator<StreamEvent> {
      if (params.model === "model-limited") {
        throw new LLMClientError("Error (429): rate limit", 429, "upstream_http", 30);
      }
      await new Promise((resolve) => setTimeout(resolve, 45));
      yield { kind: "content", text: "OK" };
    });

    let shuttingDown = false;
    const app = createApp({
      registry: { providers: multiProviders },
      fetchModels: mockFetchModels,
      streamChatCompletion: mockStream,
      rateLimitGuard: guard,
      isShuttingDown: () => shuttingDown,
      sseHeartbeatIntervalMs: 15,
    });

    // Blank providerId (%20) returns 404 instead of falling back to default provider
    const blankRes = await app.request("/api/providers/%20/models");
    expect(blankRes.status).toBe(404);

    // Discovered models strip upstream owned_by
    const modelsRes = await app.request("/api/providers/multi/models");
    expect(modelsRes.status).toBe(200);
    const modelsBody = (await modelsRes.json()) as { models: Array<{ owned_by: string }> };
    expect(modelsBody.models.every((m) => m.owned_by === "")).toBe(true);

    // 429 on model-limited does NOT block model-healthy on the same provider
    const firstLimited = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "multi",
        model: limitedId,
        source_text: "Hi",
        target_lang: "ja",
      }),
    });
    expect(firstLimited.status).toBe(200);
    await firstLimited.text();

    const blockedLimited = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "multi",
        model: limitedId,
        source_text: "Hi",
        target_lang: "ja",
      }),
    });
    expect(blockedLimited.status).toBe(429);

    const healthyRes = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "multi",
        model: healthyId,
        source_text: "Hi",
        target_lang: "ja",
      }),
    });
    expect(healthyRes.status).toBe(200);
    const healthyRaw = await healthyRes.text();
    // Heartbeat comment is emitted during slow streams and stream still completes cleanly
    expect(healthyRaw).toContain(": keepalive");
    expect(healthyRaw).toContain('"type":"done"');

    // Graceful shutdown returns 503 on /api/health and new stream requests
    shuttingDown = true;
    const drainingHealth = await app.request("/api/health");
    expect(drainingHealth.status).toBe(503);
    expect(await drainingHealth.json()).toEqual({ status: "shutting_down" });

    const drainingStream = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "multi",
        model: healthyId,
        source_text: "Hi",
        target_lang: "ja",
      }),
    });
    expect(drainingStream.status).toBe(503);
  });

  it("redacts configured model IDs on lazy model-discovery failures and handles unexpected errors as JSON 500", async () => {
    const mockFetchModels = vi.fn(async () => {
      throw new LLMClientError(
        'Failed to fetch models from "Dyn" (400): secret-model-xyz unavailable',
        400,
        "upstream_http",
      );
    });
    const app = createApp({
      registry: {
        providers: [
          {
            id: "dyn",
            name: "Dyn",
            base_url: "http://127.0.0.1:9999/v1",
            models: [{ id: "secret-model-xyz", name: "Public Alias" }],
            discover_models: true,
            is_default: true,
          },
        ],
      },
      fetchModels: mockFetchModels,
    });

    const res = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "dyn",
        model: "m_0000000000000000",
        source_text: "Hello",
        target_lang: "ja",
      }),
    });
    expect(res.status).toBe(502);
    const body = (await res.json()) as { detail: string };
    expect(body.detail).not.toContain("secret-model-xyz");
    expect(body.detail).toContain("Public Alias");

    // Unhandled exceptions in API routes return structured JSON 500 via app.onError
    const boomApp = createApp({
      registry: {
        providers: [
          {
            id: "dyn",
            name: "Dyn",
            base_url: "http://127.0.0.1:9999/v1",
            models: ["m1"],
            discover_models: true,
            is_default: true,
          },
        ],
      },
      fetchModels: async () => {
        throw new Error("unexpected boom");
      },
    });
    const errRes = await boomApp.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "dyn",
        model: "m_1111111111111111",
        source_text: "Hello",
        target_lang: "ja",
      }),
    });
    expect(errRes.status).toBe(500);
    expect(await errRes.json()).toEqual({
      detail: "Internal Server Error",
      code: "internal_error",
    });
  });
});

describe("Personalization & preference extraction API", () => {
  it("accepts validated user_preferences and glossary_terms on translate/qa and rejects oversized or malformed payloads", async () => {
    let capturedPrompt = "";
    const app = createApp({
      registry: { providers: TEST_PROVIDERS },
      streamChatCompletion: async function* (params: StreamChatCompletionParams) {
        capturedPrompt = params.messages.map((m) => m.content).join("\n");
        yield { kind: "content", text: "自然な日本語の訳文です。" };
        yield { kind: "finish", finishReason: "stop" };
      },
    });

    const okRes = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "local-lm",
        source_text: "Deploy TsuteFumi",
        source_lang: "en",
        target_lang: "ja",
        tone: "standard",
        user_preferences: [{ category: "style", rule: "カタカナ語は控えめに" }],
        glossary_terms: [{ source_term: "TsuteFumi", do_not_translate: true }],
      }),
    });
    expect(okRes.status).toBe(200);
    await okRes.text();
    expect(capturedPrompt).toContain("カタカナ語は控えめに");
    expect(capturedPrompt).toContain('"TsuteFumi" -> KEEP AS-IS');

    // Invalid category rejected with 400
    const badCat = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "local-lm",
        source_text: "Hello",
        target_lang: "ja",
        user_preferences: [{ category: "invalid", rule: "Test" }],
      }),
    });
    expect(badCat.status).toBe(400);

    // Control characters in preference rule rejected with 400
    const badCtrl = await app.request("/api/qa/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "local-lm",
        source_text: "Hello",
        translated_text: "こんにちは",
        source_lang: "en",
        target_lang: "ja",
        tone: "standard",
        question: "Any alternatives?",
        user_preferences: [{ category: "qa", rule: "Bad\nnewline" }],
      }),
    });
    expect(badCtrl.status).toBe(400);
  });

  it("reports model output that cannot be parsed with a code the client can localize", async () => {
    const app = createApp({
      registry: { providers: TEST_PROVIDERS },
      streamChatCompletion: async function* () {
        yield { kind: "content", text: "Sure! Here are some preferences." };
      },
    });
    const requests = [
      {
        path: "/api/preferences/extract/stream",
        body: {
          provider_id: "local-lm",
          source_text: "Could you take a look at this?",
          translated_text: "こちらをご確認いただけますでしょうか。",
          source_lang: "en",
          target_lang: "ja",
          tone: "standard",
          qa_messages: [
            { role: "user", content: "もう少し柔らかくしたいです。" },
            { role: "assistant", content: "「見てもらえますか？」などが自然です。" },
          ],
          existing_preferences: [],
          ui_lang: "ja",
        },
      },
      {
        path: "/api/preferences/consolidate/stream",
        body: {
          provider_id: "local-lm",
          rules: ["r1", "r2"].map((id) => ({
            id,
            category: "style",
            rule: `Rule ${id}`,
            applies_to: ["translate"],
            scope: { source_lang: "en", target_lang: "ja", tones: [] },
          })),
          ui_lang: "ja",
        },
      },
    ];
    for (const { path, body } of requests) {
      const res = await app.request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(res.status, path).toBe(200);
      const events = await parseSseResponse(res);
      expect(events.at(-1), path).toMatchObject({ type: "error", code: "unexpected_format" });
    }
  });

  it("streams reasoning and parsed candidates from /api/preferences/extract/stream without leaking raw JSON deltas", async () => {
    const app = createApp({
      registry: { providers: TEST_PROVIDERS },
      streamChatCompletion: async function* () {
        yield { kind: "reasoning", text: "Checking for recurring preferences..." };
        yield {
          kind: "content",
          text: JSON.stringify({
            candidates: [
              {
                kind: "preference",
                category: "tone",
                rule: "社内チャットでは過剰にへりくだらない表現を優先する",
                applies_to: ["translate", "qa"],
                scope: { source_lang: null, target_lang: "ja", tones: [] },
                reason: "社内向けの距離感を継続的に希望しているため",
              },
              {
                kind: "preference",
                category: "style",
                rule: "カタカナ語控えめ",
                reason: "既存と重複",
              },
            ],
          }),
        };
        yield { kind: "finish", finishReason: "stop" };
      },
    });

    const getRes = await app.request("/api/preferences/extract/stream");
    expect(getRes.status).toBe(405);

    const res = await app.request("/api/preferences/extract/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "local-lm",
        source_text: "Could you take a look at this?",
        translated_text: "こちらをご確認いただけますでしょうか。",
        source_lang: "en",
        target_lang: "ja",
        tone: "standard",
        qa_messages: [
          { role: "user", content: "社内チャットなので今後はもう少し柔らかくしたいです。" },
          { role: "assistant", content: "「こちら見てもらえますか？」などが自然です。" },
        ],
        existing_preferences: [{ category: "style", rule: "カタカナ語控えめ" }],
        ui_lang: "ja",
      }),
    });
    expect(res.status).toBe(200);
    const events = await parseSseResponse(res);

    expect(events.some((e) => e.type === "content")).toBe(false);
    expect(events.some((e) => e.type === "reasoning")).toBe(true);
    const doneEvt = events.find((e) => e.type === "done") as
      | {
          type: "done";
          result: {
            candidates: Array<{ kind: string; rule: string; category: string }>;
            reasoning_text: string;
          };
        }
      | undefined;
    expect(doneEvt).toBeTruthy();
    expect(doneEvt?.result.reasoning_text).toBe("Checking for recurring preferences...");
    // Duplicate rule was filtered out on the server
    expect(doneEvt?.result.candidates).toHaveLength(1);
    expect(doneEvt?.result.candidates[0]).toMatchObject({
      kind: "preference",
      category: "tone",
      rule: "社内チャットでは過剰にへりくだらない表現を優先する",
    });
  });

  it("returns an SSE error when extraction output is unparseable and enforces qa_messages validation", async () => {
    const app = createApp({
      registry: { providers: TEST_PROVIDERS },
      streamChatCompletion: async function* () {
        yield { kind: "content", text: "Not valid JSON at all." };
        yield { kind: "finish", finishReason: "stop" };
      },
    });

    // Empty qa_messages rejected with 400
    const badReq = await app.request("/api/preferences/extract/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "local-lm",
        source_text: "Hello",
        translated_text: "こんにちは",
        source_lang: "en",
        target_lang: "ja",
        tone: "standard",
        qa_messages: [],
      }),
    });
    expect(badReq.status).toBe(400);

    // Unparseable model output produces an SSE error event rather than fake empty candidates
    const badModelRes = await app.request("/api/preferences/extract/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "local-lm",
        source_text: "Hello",
        translated_text: "こんにちは",
        source_lang: "en",
        target_lang: "ja",
        tone: "standard",
        qa_messages: [
          { role: "user", content: "Make it warmer" },
          { role: "assistant", content: "Sure!" },
        ],
      }),
    });
    expect(badModelRes.status).toBe(200);
    const events = await parseSseResponse(badModelRes);
    expect(events.some((e) => e.type === "error")).toBe(true);
    expect(events.some((e) => e.type === "done")).toBe(false);
  });

  it("rejects prototype-property language bypasses and bidi/invisible chars, and does not poison provider health on parse errors", async () => {
    const app = createApp({
      registry: { providers: TEST_PROVIDERS },
      metrics: { enabled: true },
      streamChatCompletion: async function* () {
        yield { kind: "content", text: "Unparseable output" };
        yield { kind: "finish", finishReason: "stop" };
      },
    });

    // Prototype property names must be rejected on translate & extract endpoints
    const protoSource = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "local-lm",
        source_text: "Hello",
        source_lang: "constructor",
        target_lang: "ja",
      }),
    });
    expect(protoSource.status).toBe(400);

    const protoTarget = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "local-lm",
        source_text: "Hello",
        source_lang: "en",
        target_lang: "toString",
      }),
    });
    expect(protoTarget.status).toBe(400);

    // Bidi override characters inside user_preferences must be rejected with 400
    const bidiPref = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "local-lm",
        source_text: "Hello",
        source_lang: "en",
        target_lang: "ja",
        user_preferences: [{ category: "style", rule: "Keep\u202E hidden" }],
      }),
    });
    expect(bidiPref.status).toBe(400);

    // 3 consecutive extraction parse errors must NOT flip provider health to unhealthy
    for (let i = 0; i < 3; i++) {
      const res = await app.request("/api/preferences/extract/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider_id: "local-lm",
          source_text: "Hello",
          translated_text: "こんにちは",
          source_lang: "en",
          target_lang: "ja",
          tone: "standard",
          qa_messages: [
            { role: "user", content: "Prefer concise style" },
            { role: "assistant", content: "Noted" },
          ],
        }),
      });
      expect(res.status).toBe(200);
      await res.text();
    }

    const metricsRes = await app.request("/api/metrics");
    expect(metricsRes.status).toBe(200);
    const snap = (await metricsRes.json()) as {
      providers: Array<{ provider_id: string; status: string; consecutive_failures: number }>;
    };
    const localLm = snap.providers.find((p) => p.provider_id === "local-lm");
    expect(localLm?.consecutive_failures).toBe(0);
    expect(localLm?.status).toBe("healthy");
  });

  it("extracts mixed preference + glossary candidates while deduplicating existing_glossary, and consolidates rules via /api/preferences/consolidate/stream", async () => {
    const app = createApp({
      registry: { providers: TEST_PROVIDERS },
      streamChatCompletion: async function* (params: StreamChatCompletionParams) {
        const promptText = params.messages.map((m) => m.content).join("\n");
        if (promptText.includes("consolidate") || promptText.includes("propose merge groups")) {
          yield { kind: "reasoning", text: "Comparing rules..." };
          yield {
            kind: "content",
            text: JSON.stringify({
              groups: [
                {
                  source_rule_ids: ["r1", "r2"],
                  merged_rule: "Avoid loanwords and prefer natural Japanese phrasing",
                  category: "style",
                  reason: "Both target natural Japanese over loanwords",
                },
              ],
            }),
          };
        } else {
          yield {
            kind: "content",
            text: JSON.stringify({
              candidates: [
                {
                  kind: "glossary",
                  source_term: "Tenant",
                  target_term: "組織",
                  do_not_translate: false,
                  reason: "Duplicate of existing glossary",
                },
                {
                  kind: "glossary",
                  source_term: "TsuteFumi",
                  target_term: "",
                  do_not_translate: true,
                  note: "Product name",
                  reason: "User asked to keep brand name untranslated",
                },
              ],
            }),
          };
        }
        yield { kind: "finish", finishReason: "stop" };
      },
    });

    // Extract with include_glossary=true & existing_glossary deduplication
    const extractRes = await app.request("/api/preferences/extract/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "local-lm",
        source_text: "Tenant uses TsuteFumi",
        translated_text: "組織はTsuteFumiを利用します",
        source_lang: "en",
        target_lang: "ja",
        tone: "standard",
        qa_messages: [
          { role: "user", content: "Keep TsuteFumi untranslated always." },
          { role: "assistant", content: "Sure." },
        ],
        include_glossary: true,
        existing_glossary: [{ source_term: "Tenant", target_term: "組織" }],
        ui_lang: "en",
      }),
    });
    expect(extractRes.status).toBe(200);
    const extractEvents = await parseSseResponse(extractRes);
    const extractDone = extractEvents.find((e) => e.type === "done") as
      | { type: "done"; result: { candidates: Array<{ kind: string; source_term?: string }> } }
      | undefined;
    expect(extractDone?.result.candidates).toHaveLength(1);
    expect(extractDone?.result.candidates[0]).toMatchObject({
      kind: "glossary",
      source_term: "TsuteFumi",
    });

    // Consolidate route rejects GET (405) and <2 rules (400)
    expect((await app.request("/api/preferences/consolidate/stream")).status).toBe(405);
    const tooFewRes = await app.request("/api/preferences/consolidate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "local-lm",
        rules: [
          {
            id: "r1",
            category: "style",
            rule: "Only one rule",
            applies_to: ["translate"],
            scope: { source_lang: null, target_lang: "ja", tones: [] },
          },
        ],
      }),
    });
    expect(tooFewRes.status).toBe(400);

    // Valid consolidation stream returns parsed groups without emitting content deltas
    const consRes = await app.request("/api/preferences/consolidate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "local-lm",
        rules: [
          {
            id: "r1",
            category: "style",
            rule: "Avoid loanwords",
            applies_to: ["translate"],
            scope: { source_lang: "en", target_lang: "ja", tones: [] },
          },
          {
            id: "r2",
            category: "style",
            rule: "Prefer natural Japanese",
            applies_to: ["translate", "qa"],
            scope: { source_lang: "en", target_lang: "ja", tones: [] },
          },
        ],
        ui_lang: "en",
      }),
    });
    expect(consRes.status).toBe(200);
    const consEvents = await parseSseResponse(consRes);
    expect(consEvents.some((e) => e.type === "content")).toBe(false);
    expect(consEvents.some((e) => e.type === "reasoning")).toBe(true);
    const consDone = consEvents.find((e) => e.type === "done") as
      | {
          type: "done";
          result: { groups: Array<{ source_rule_ids: string[]; merged_rule: string }> };
        }
      | undefined;
    expect(consDone?.result.groups).toHaveLength(1);
    expect(consDone?.result.groups[0]?.source_rule_ids).toEqual(["r1", "r2"]);
  });
});

describe("Image transcription endpoint", () => {
  const IMAGE_PROVIDERS = [
    {
      id: "vision-local",
      name: "Vision Local",
      base_url: "http://127.0.0.1:1234/v1",
      discover_models: false,
      is_default: true,
      models: [{ id: "vision-model", input: ["text", "image"] }, "text-model"],
    },
  ];
  const imageProvider = parseProviderEntries(IMAGE_PROVIDERS)[0];
  if (!imageProvider) throw new Error("image fixture provider is missing");
  const visionPublicId = toPublicModelId(imageProvider, "vision-model");
  const textPublicId = toPublicModelId(imageProvider, "text-model");
  const PNG_DATA_URL = "data:image/png;base64,aGVsbG8=";

  const postImage = (app: ReturnType<typeof createApp>, body: Record<string, unknown>) =>
    app.request("/api/translate/image/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(body),
    });

  it("exposes input/output modalities for every model", async () => {
    const app = createApp({ registry: { providers: IMAGE_PROVIDERS } });
    const res = await app.request("/api/providers/vision-local/models");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      models: Array<{ id: string; input?: string[]; output?: string[] }>;
    };
    expect(body.models.find((m) => m.id === visionPublicId)?.input).toEqual(["text", "image"]);
    expect(body.models.find((m) => m.id === textPublicId)?.input).toEqual(["text"]);
    expect(body.models.every((m) => m.output?.join(",") === "text")).toBe(true);
  });

  it("streams a transcription with a multimodal message to a vision model", async () => {
    const mockStream = vi.fn(async function* (
      _params: StreamChatCompletionParams,
    ): AsyncGenerator<StreamEvent> {
      yield { kind: "content", text: "こんにちは" };
      yield { kind: "content", text: "世界" };
      yield { kind: "finish", finishReason: "stop" };
    });
    const app = createApp({
      registry: { providers: IMAGE_PROVIDERS },
      streamChatCompletion: mockStream,
    });

    const res = await postImage(app, {
      provider_id: "vision-local",
      model: visionPublicId,
      image_data_url: PNG_DATA_URL,
    });
    expect(res.status).toBe(200);

    const events = await parseSseResponse(res);
    expect(events.map((e) => e.type)).toEqual(["start", "content", "content", "done"]);
    const result = events.at(-1)?.result as Record<string, string>;
    expect(result.transcribed_text).toBe("こんにちは世界");

    const params = mockStream.mock.calls[0]?.[0] as StreamChatCompletionParams;
    expect(params.model).toBe("vision-model");
    expect(params.messages[1]?.content).toEqual([
      { type: "text", text: "Transcribe all text visible in this image:" },
      { type: "image_url", image_url: { url: PNG_DATA_URL } },
    ]);
  });

  it("rejects models that are not vision-capable before calling upstream", async () => {
    const mockStream = vi.fn(async function* (): AsyncGenerator<StreamEvent> {
      yield { kind: "content", text: "should not happen" };
    });
    const app = createApp({
      registry: { providers: IMAGE_PROVIDERS },
      streamChatCompletion: mockStream,
    });

    const res = await postImage(app, {
      provider_id: "vision-local",
      model: textPublicId,
      image_data_url: PNG_DATA_URL,
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("model_not_vision_capable");
    expect(mockStream).not.toHaveBeenCalled();
  });

  it("rejects text routes for audio-only models", async () => {
    const audioOnly = [
      {
        id: "audio-local",
        name: "Audio Local",
        base_url: "http://127.0.0.1:1234/v1",
        discover_models: false,
        is_default: true,
        models: [{ id: "asr-model", input: ["audio"], output: ["text"] }],
      },
    ];
    const audioProvider = parseProviderEntries(audioOnly)[0];
    if (!audioProvider) throw new Error("audio fixture provider is missing");
    const asrPublicId = toPublicModelId(audioProvider, "asr-model");
    const mockStream = vi.fn(async function* (): AsyncGenerator<StreamEvent> {
      yield { kind: "content", text: "should not happen" };
    });
    const app = createApp({ registry: { providers: audioOnly }, streamChatCompletion: mockStream });

    for (const endpoint of ["translate", "qa", "format"]) {
      const res =
        endpoint === "translate"
          ? await app.request(`/api/${endpoint}/stream`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                provider_id: "audio-local",
                model: asrPublicId,
                source_text: "Hello",
                source_lang: "en",
                target_lang: "ja",
                tone: "standard",
              }),
            })
          : await app.request(`/api/${endpoint}/stream`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(
                endpoint === "qa"
                  ? {
                      provider_id: "audio-local",
                      model: asrPublicId,
                      source_text: "Hello",
                      translated_text: "こんにちは",
                      source_lang: "en",
                      target_lang: "ja",
                      tone: "standard",
                      question: "Why?",
                    }
                  : {
                      provider_id: "audio-local",
                      model: asrPublicId,
                      translated_text: "こんにちは",
                      source_lang: "en",
                      target_lang: "ja",
                      template: "document",
                    },
              ),
            });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code?: string })?.code).toBe("model_not_text_capable");
    }

    const extractRes = await app.request("/api/preferences/extract/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "audio-local",
        model: asrPublicId,
        source_text: "Hello",
        translated_text: "こんにちは",
        source_lang: "en",
        target_lang: "ja",
        tone: "standard",
        qa_messages: [
          { role: "user", content: "Question" },
          { role: "assistant", content: "Answer" },
        ],
      }),
    });
    expect(extractRes.status).toBe(400);
    expect(((await extractRes.json()) as { code?: string }).code).toBe("model_not_text_capable");

    const rule = {
      category: "style",
      rule: "Prefer natural Japanese",
      applies_to: ["translate"],
      scope: { source_lang: "en", target_lang: "ja", tones: [] },
    };
    const consolidateRes = await app.request("/api/preferences/consolidate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: "audio-local",
        model: asrPublicId,
        rules: [
          { id: "r1", ...rule },
          { id: "r2", ...rule },
        ],
      }),
    });
    expect(consolidateRes.status).toBe(400);
    expect(((await consolidateRes.json()) as { code?: string }).code).toBe(
      "model_not_text_capable",
    );
    expect(mockStream).not.toHaveBeenCalled();
  });

  it("treats models without image input or discovery evidence as not vision-capable", async () => {
    const mockFetchModels = vi.fn(async (_params: FetchModelsParams) => [
      { id: "qwen3-translate", owned_by: "local" },
    ]);
    const mockStream = vi.fn(async function* (): AsyncGenerator<StreamEvent> {
      yield { kind: "content", text: "should not happen" };
    });
    const app = createApp({
      registry: { providers: TEST_PROVIDERS },
      fetchModels: mockFetchModels,
      streamChatCompletion: mockStream,
    });
    const models = (await (await app.request("/api/providers/local-lm/models")).json()) as {
      models: Array<{ id: string; input?: string[] }>;
    };
    const unconfiguredId = models.models.find((m) => m.input?.join(",") === "text")?.id;
    expect(unconfiguredId).toBeTruthy();

    const res = await postImage(app, {
      provider_id: "local-lm",
      model: unconfiguredId,
      image_data_url: PNG_DATA_URL,
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code?: string }).code).toBe("model_not_vision_capable");
    expect(mockStream).not.toHaveBeenCalled();
  });

  it("rejects image transcription when the model cannot produce text output", async () => {
    const audioOutputProviders = [
      {
        id: "image-to-audio",
        name: "Image to Audio",
        base_url: "http://127.0.0.1:1234/v1",
        discover_models: false,
        is_default: true,
        models: [{ id: "image-to-audio-model", input: ["text", "image"], output: ["audio"] }],
      },
    ];
    const provider = parseProviderEntries(audioOutputProviders)[0];
    if (!provider) throw new Error("fixture provider is missing");
    const publicId = toPublicModelId(provider, "image-to-audio-model");
    const mockStream = vi.fn(async function* (): AsyncGenerator<StreamEvent> {
      yield { kind: "content", text: "should not happen" };
    });
    const app = createApp({
      registry: { providers: audioOutputProviders },
      streamChatCompletion: mockStream,
    });

    const res = await postImage(app, {
      provider_id: "image-to-audio",
      model: publicId,
      image_data_url: PNG_DATA_URL,
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code?: string }).code).toBe("model_not_text_capable");
    expect(mockStream).not.toHaveBeenCalled();
  });

  it("rejects unsupported image data URLs and non-POST methods", async () => {
    const mockStream = vi.fn(async function* (): AsyncGenerator<StreamEvent> {
      yield { kind: "content", text: "should not happen" };
    });
    const app = createApp({
      registry: { providers: IMAGE_PROVIDERS },
      streamChatCompletion: mockStream,
    });

    const bad = await postImage(app, {
      provider_id: "vision-local",
      model: visionPublicId,
      image_data_url: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
    });
    expect(bad.status).toBe(400);
    const badBody = (await bad.json()) as Record<string, string[]>;
    expect(badBody.image_data_url?.join(" ")).toContain("base64 data URL");
    expect(mockStream).not.toHaveBeenCalled();

    const getRes = await app.request("/api/translate/image/stream");
    expect(getRes.status).toBe(405);
  });
});
