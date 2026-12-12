import { describe, expect, it, vi } from "vitest";
import { streamChatCompletion } from "../services/llmClient.ts";
import { derivePromptCacheKey } from "../services/promptCache.ts";

describe("derivePromptCacheKey", () => {
  it("is stable for the same secret + history material and differs across histories", () => {
    const historyA = "client-1\0qa\0en\0ja\0business\0source text\0translated text";
    const historyB = "client-1\0qa\0en\0ja\0business\0other source\0translated text";
    const first = derivePromptCacheKey("server-secret", historyA);
    expect(first).toBe(derivePromptCacheKey("server-secret", historyA));
    expect(first).toMatch(/^tsutefumi-[0-9a-f]{32}$/);
    expect(first.length).toBeLessThanOrEqual(64);
    expect(derivePromptCacheKey("server-secret", historyB)).not.toBe(first);
    expect(derivePromptCacheKey("other-secret", historyA)).not.toBe(first);
  });

  it("never exposes the raw material and returns empty without a secret or material", () => {
    const key = derivePromptCacheKey("server-secret", "sensitive source text");
    expect(key).not.toContain("sensitive");
    expect(derivePromptCacheKey("", "material")).toBe("");
    expect(derivePromptCacheKey("server-secret", "  ")).toBe("");
  });
});

describe("streamChatCompletion prompt_cache_key and include_usage", () => {
  function capturingFetch(bodies: string[]): typeof fetch {
    return vi.fn(async (_url, init) => {
      bodies.push(String(init?.body ?? ""));
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as typeof fetch;
  }

  it("sends prompt_cache_key and stream_options.include_usage when requested", async () => {
    const bodies: string[] = [];
    for await (const _evt of streamChatCompletion(
      {
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "qwen3",
        messages: [{ role: "user", content: "Hi" }],
        promptCacheKey: "tsutefumi-0123456789abcdef0123456789abcdef",
        includeUsage: true,
        extraBody: { stream_options: { include_usage: false, other: "kept" } },
      },
      capturingFetch(bodies),
    )) {
      // drain
    }
    expect(bodies).toHaveLength(1);
    // The explicit request wins over extraBody, other stream_options keys are kept.
    expect(JSON.parse(bodies[0] ?? "{}")).toMatchObject({
      model: "qwen3",
      prompt_cache_key: "tsutefumi-0123456789abcdef0123456789abcdef",
      stream_options: { include_usage: true, other: "kept" },
    });
  });

  it("omits prompt_cache_key and strips include_usage when opted out", async () => {
    const bodies: string[] = [];
    for await (const _evt of streamChatCompletion(
      {
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "qwen3",
        messages: [{ role: "user", content: "Hi" }],
        includeUsage: false,
        extraBody: { stream_options: { include_usage: true, other: "kept" } },
      },
      capturingFetch(bodies),
    )) {
      // drain
    }
    const parsed = JSON.parse(bodies[0] ?? "{}") as Record<string, unknown>;
    expect(parsed).not.toHaveProperty("prompt_cache_key");
    expect(parsed.stream_options).toEqual({ other: "kept" });
  });

  it("does not retry when the provider rejects stream_options with HTTP 400", async () => {
    const bodies: string[] = [];
    const fetchFn: typeof fetch = vi.fn(async (_url, init) => {
      bodies.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ error: { message: "unknown stream_options" } }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    await expect(async () => {
      for await (const _evt of streamChatCompletion(
        {
          baseUrl: "http://127.0.0.1:1234/v1",
          model: "qwen3",
          messages: [{ role: "user", content: "Hi" }],
          includeUsage: true,
        },
        fetchFn,
      )) {
        // drain
      }
    }).rejects.toMatchObject({ statusCode: 400 });
    expect(bodies).toHaveLength(1);
    expect(JSON.parse(bodies[0] ?? "{}")).toMatchObject({
      stream_options: { include_usage: true },
    });
  });
});
