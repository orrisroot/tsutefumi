import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../app.ts";
import {
  fetchModels,
  LLMClientError,
  type StreamEvent,
  streamChatCompletion,
} from "../services/llmClient.ts";

const PROVIDERS = [
  {
    id: "local-lm",
    name: "Local LM",
    base_url: "http://127.0.0.1:1234/v1",
    default_model: "qwen3",
    is_default: true,
  },
];

async function* quickStream(): AsyncGenerator<StreamEvent> {
  yield { kind: "content", text: "Hello" };
}

describe("API security controls", () => {
  it("enforces body size limit (413), past_messages array cap, and identifier bounds", async () => {
    const app = createApp({
      registry: { providers: PROVIDERS },
      streamChatCompletion: quickStream,
      security: { maxBodyBytes: 1024 },
    });

    const oversizedRes = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source_text: "a".repeat(2000), target_lang: "en" }),
    });
    expect(oversizedRes.status).toBe(413);

    const appDefaultLimit = createApp({
      registry: { providers: PROVIDERS },
      streamChatCompletion: quickStream,
    });

    const tooManyPast = await appDefaultLimit.request("/api/qa/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source_text: "Hi",
        translated_text: "こんにちは",
        question: "Why?",
        past_messages: Array.from({ length: 51 }, () => ({ role: "user", content: "x" })),
      }),
    });
    expect(tooManyPast.status).toBe(400);
    expect(await tooManyPast.json()).toHaveProperty("past_messages");

    const badModel = await appDefaultLimit.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source_text: "Hi",
        target_lang: "ja",
        model: "bad\nmodel",
      }),
    });
    expect(badModel.status).toBe(400);
    expect(await badModel.json()).toHaveProperty("model");
  });

  it("enforces Content-Type: application/json and blocks cross-site / cross-origin POSTs", async () => {
    const app = createApp({
      registry: { providers: PROVIDERS },
      streamChatCompletion: quickStream,
    });

    // Reject simple CORS text/plain POST (415)
    const plainRes = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ source_text: "Hello", target_lang: "ja" }),
    });
    expect(plainRes.status).toBe(415);

    // Reject Sec-Fetch-Site: cross-site (403)
    const crossSiteRes = await app.request("/api/translate/stream", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Sec-Fetch-Site": "cross-site",
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ source_text: "Hello", target_lang: "ja" }),
    });
    expect(crossSiteRes.status).toBe(403);

    // Allow Sec-Fetch-Site: same-origin (including Vite dev proxy where Host may differ)
    const sameOriginRes = await app.request("/api/translate/stream", {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Sec-Fetch-Site": "same-origin",
        Origin: "http://localhost:5173",
        Host: "127.0.0.1:8000",
      },
      body: JSON.stringify({ source_text: "Hello", target_lang: "ja" }),
    });
    expect(sameOriginRes.status).toBe(200);
    await sameOriginRes.text();

    // Reject mismatched Origin vs Host when Sec-Fetch-Site is absent
    const mismatchedOriginRes = await app.request("/api/qa/stream", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
        Host: "translate.example.com",
      },
      body: JSON.stringify({
        source_text: "Hello",
        translated_text: "こんにちは",
        question: "Meaning?",
      }),
    });
    expect(mismatchedOriginRes.status).toBe(403);

    // Allow explicitly configured CORS origin
    const corsApp = createApp({
      registry: { providers: PROVIDERS },
      streamChatCompletion: quickStream,
      corsAllowedOrigins: ["https://trusted.example"],
    });
    const allowedCorsRes = await corsApp.request("/api/translate/stream", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Sec-Fetch-Site": "cross-site",
        Origin: "https://trusted.example",
      },
      body: JSON.stringify({ source_text: "Hello", target_lang: "ja" }),
    });
    expect(allowedCorsRes.status).toBe(200);
    await allowedCorsRes.text();
  });

  it("sets CSP and Permissions-Policy security headers", async () => {
    const app = createApp({ registry: { providers: PROVIDERS } });
    const res = await app.request("/api/health");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("img-src 'self' data:");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(res.headers.get("permissions-policy")).toBe("camera=(), microphone=(), geolocation=()");
  });

  it("enforces per-IP rate limiting and respects TRUST_PROXY setting", async () => {
    let now = 1_000_000;
    const appUntrusted = createApp({
      registry: { providers: PROVIDERS },
      streamChatCompletion: quickStream,
      security: {
        trustProxy: false,
        rateLimit: { windowSeconds: 60, maxRequests: 2, now: () => now },
      },
    });

    const postWithSpoofedIp = (app: ReturnType<typeof createApp>, ip: string) =>
      app.request("/api/translate/stream", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": ip,
        },
        body: JSON.stringify({ source_text: "Hello", target_lang: "ja" }),
      });

    // When trustProxy=false, spoofed X-Forwarded-For cannot bypass rate limit
    const r1 = await postWithSpoofedIp(appUntrusted, "1.1.1.1");
    expect(r1.status).toBe(200);
    await r1.text();
    const r2 = await postWithSpoofedIp(appUntrusted, "2.2.2.2");
    expect(r2.status).toBe(200);
    await r2.text();
    const r3 = await postWithSpoofedIp(appUntrusted, "3.3.3.3");
    expect(r3.status).toBe(429);
    expect(r3.headers.get("retry-after")).toBe("60");

    // Window expiry resets quota
    now += 61_000;
    const r4 = await postWithSpoofedIp(appUntrusted, "3.3.3.3");
    expect(r4.status).toBe(200);
    await r4.text();

    // When trustProxy=true, distinct X-Forwarded-For clients have separate buckets
    const appTrusted = createApp({
      registry: { providers: PROVIDERS },
      streamChatCompletion: quickStream,
      security: {
        trustProxy: true,
        rateLimit: { windowSeconds: 60, maxRequests: 1, now: () => now },
      },
    });
    const t1 = await postWithSpoofedIp(appTrusted, "10.0.0.1");
    expect(t1.status).toBe(200);
    await t1.text();
    const t2 = await postWithSpoofedIp(appTrusted, "10.0.0.2");
    expect(t2.status).toBe(200);
    await t2.text();
    const t3 = await postWithSpoofedIp(appTrusted, "10.0.0.1");
    expect(t3.status).toBe(429);
  });

  it("enforces concurrent stream limits and releases slots after stream completion", async () => {
    let releaseBlocked!: () => void;
    const blockedPromise = new Promise<void>((resolve) => {
      releaseBlocked = resolve;
    });

    const slowStream = async function* (): AsyncGenerator<StreamEvent> {
      await blockedPromise;
      yield { kind: "content", text: "Done" };
    };

    const app = createApp({
      registry: { providers: PROVIDERS },
      streamChatCompletion: slowStream,
      security: {
        concurrencyLimit: { maxGlobal: 1, maxPerIp: 1 },
      },
    });

    const res1 = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source_text: "First", target_lang: "ja" }),
    });
    expect(res1.status).toBe(200);

    // Start consuming res1 in background so stream stays open
    const read1 = res1.text();

    // Second concurrent stream must be rejected with 429
    const res2 = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source_text: "Second", target_lang: "ja" }),
    });
    expect(res2.status).toBe(429);
    expect(res2.headers.get("retry-after")).toBe("5");

    // Finish first stream and verify slot is released
    releaseBlocked();
    await read1;

    const res3 = await app.request("/api/translate/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source_text: "Third", target_lang: "ja" }),
    });
    expect(res3.status).toBe(200);
    await res3.text();
  });

  it("disables upstream redirects, truncates upstream errors, and caps SSE line buffer", async () => {
    const redirectFetch: typeof fetch = vi.fn(async (_input, init) => {
      expect(init?.redirect).toBe("error");
      throw new TypeError("unexpected redirect");
    });

    await expect(
      fetchModels(
        { baseUrl: "http://10.0.0.50:8000/v1", providerLabel: "Private LLM" },
        redirectFetch,
      ),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(LLMClientError);
      expect((err as LLMClientError).message).toContain("redirect");
      expect((err as LLMClientError).message).not.toContain("10.0.0.50");
      return true;
    });

    const longErrorFetch: typeof fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ error: { message: `bad\n${"x".repeat(600)}` } }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    });

    await expect(
      fetchModels({ baseUrl: "http://127.0.0.1:1234/v1", providerLabel: "Local" }, longErrorFetch),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(LLMClientError);
      const msg = (err as LLMClientError).message;
      expect(msg).not.toContain("\n");
      expect(msg.length).toBeLessThan(380);
      return true;
    });

    const hugeLineFetch: typeof fetch = vi.fn(async () => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode("a".repeat(1_100_000)));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    });

    await expect(async () => {
      for await (const _evt of streamChatCompletion(
        {
          baseUrl: "http://127.0.0.1:1234/v1",
          model: "qwen3",
          messages: [{ role: "user", content: "Hi" }],
          providerLabel: "Local",
        },
        hugeLineFetch,
      )) {
        // consume
      }
    }).rejects.toThrow(/buffer size/i);
  });

  it("blocks symlinks pointing outside the static directory", async () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "tsutefumi-symlink-"));
    const staticDir = path.join(tmpRoot, "dist-client");
    mkdirSync(staticDir, { recursive: true });
    const secretFile = path.join(tmpRoot, "providers.json");
    writeFileSync(secretFile, '{"api_key":"top-secret"}');
    writeFileSync(path.join(staticDir, "index.html"), "<html>SPA</html>");
    symlinkSync(secretFile, path.join(staticDir, "leak.json"));

    try {
      const app = createApp({
        registry: { providers: PROVIDERS },
        staticDir,
        serveStaticFiles: true,
      });

      const leakRes = await app.request("/leak.json");
      expect(leakRes.status).toBe(404);
      expect(await leakRes.text()).not.toContain("top-secret");
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
