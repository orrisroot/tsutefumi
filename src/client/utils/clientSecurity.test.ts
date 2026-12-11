import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_QA_PAST_MESSAGE_CHARS,
  MAX_QA_PAST_MESSAGES_TOTAL_CHARS,
} from "../../shared/constants.ts";
import { ApiError, api } from "../api/client";
import { sanitizeMarkdownUrl } from "../components/MarkdownPreview";
import { buildValidPastMessages } from "../hooks/useQaChat";
import type { QAMessage } from "../types";
import { createRafBatcher } from "./rafBatch";
import { createStreamAccumulator } from "./streamAccumulator";

describe("sanitizeMarkdownUrl", () => {
  it("allows http, https, and mailto URLs while blocking unsafe or relative schemes", () => {
    expect(sanitizeMarkdownUrl("https://example.com/docs?q=1")).toBe(
      "https://example.com/docs?q=1",
    );
    expect(sanitizeMarkdownUrl("http://localhost:8000/guide")).toBe("http://localhost:8000/guide");
    expect(sanitizeMarkdownUrl("mailto:test@example.com")).toBe("mailto:test@example.com");

    expect(sanitizeMarkdownUrl("javascript:alert(1)")).toBe("");
    expect(sanitizeMarkdownUrl("data:text/html,<script>alert(1)</script>")).toBe("");
    expect(sanitizeMarkdownUrl("vbscript:msgbox(1)")).toBe("");
    expect(sanitizeMarkdownUrl("file:///etc/passwd")).toBe("");
    expect(sanitizeMarkdownUrl("irc://irc.example.com/room")).toBe("");
    expect(sanitizeMarkdownUrl("/relative/path")).toBe("");
    expect(sanitizeMarkdownUrl("   ")).toBe("");
  });
});

describe("createStreamAccumulator", () => {
  it("accumulates reasoning, content, and content promoted to reasoning", () => {
    const acc = createStreamAccumulator();

    expect(acc.applyDelta({ type: "content", delta: "draft thought" })).toEqual({
      content: "draft thought",
      reasoning: "",
    });
    expect(acc.applyDelta({ type: "promote_to_reasoning", delta: " end" })).toEqual({
      content: "",
      reasoning: "draft thought end",
    });
    expect(acc.applyDelta({ type: "reasoning", delta: "!" })).toEqual({
      content: "",
      reasoning: "draft thought end!",
    });
    expect(acc.applyDelta({ type: "content", delta: "Final answer" })).toEqual({
      content: "Final answer",
      reasoning: "draft thought end!",
    });
  });
});

describe("buildValidPastMessages", () => {
  const makeMsg = (role: "user" | "assistant", content: string, idx: number): QAMessage => ({
    id: `m-${idx}`,
    role,
    content,
    reasoning_text: "",
    model_name: "qwen3",
    created_at: "2026-01-01T00:00:00Z",
  });

  it("normalizes irregular history into alternating completed (user, assistant) pairs", () => {
    const raw: QAMessage[] = [
      makeMsg("assistant", "stray leading assistant", 0),
      makeMsg("user", "q1", 1),
      makeMsg("user", "q2 replaces unpaired q1", 2),
      makeMsg("assistant", "a2", 3),
      makeMsg("assistant", "stray extra assistant", 4),
      makeMsg("user", "trailing unpaired user", 5),
    ];

    expect(buildValidPastMessages(raw)).toEqual([
      { role: "user", content: "q2 replaces unpaired q1" },
      { role: "assistant", content: "a2" },
    ]);
  });

  it("clamps oversized past messages and trims older pairs to satisfy server character budgets", () => {
    const raw: QAMessage[] = [
      makeMsg("user", "u1", 0),
      makeMsg("assistant", "a".repeat(12_000), 1),
      makeMsg("user", "u2", 2),
      makeMsg("assistant", "b".repeat(12_000), 3),
      makeMsg("user", "u3", 4),
      makeMsg("assistant", "c".repeat(12_000), 5),
      makeMsg("user", "u4", 6),
      makeMsg("assistant", "d".repeat(12_000), 7),
    ];

    const result = buildValidPastMessages(raw);
    expect(result.length % 2).toBe(0);
    expect(result.length).toBeGreaterThanOrEqual(2);
    for (const msg of result) {
      expect(msg.content.length).toBeLessThanOrEqual(MAX_QA_PAST_MESSAGE_CHARS);
    }
    const total = result.reduce((sum, item) => sum + item.content.length, 0);
    expect(total).toBeLessThanOrEqual(MAX_QA_PAST_MESSAGES_TOTAL_CHARS);
    // Most recent pair is preserved
    expect(result.at(-2)?.content).toBe("u4");
    expect(result.at(-1)?.content.startsWith("ddd")).toBe(true);
  });
});

describe("createRafBatcher", () => {
  it("coalesces multiple rapid updates into one scheduled frame and supports flush/cancel", () => {
    const frames = new Map<number, () => void>();
    let nextHandle = 1;
    const applied: string[] = [];

    const batcher = createRafBatcher<string>((value) => applied.push(value), {
      scheduleFrame: (cb) => {
        const handle = nextHandle++;
        frames.set(handle, cb);
        return handle;
      },
      cancelFrame: (handle) => {
        frames.delete(handle);
      },
    });

    batcher.schedule("a");
    batcher.schedule("ab");
    batcher.schedule("abc");
    expect(applied).toEqual([]);
    expect(frames.size).toBe(1);

    // Executing the single scheduled frame delivers only the latest coalesced value
    for (const cb of frames.values()) {
      cb();
    }
    frames.clear();
    expect(applied).toEqual(["abc"]);

    // flush() commits immediately and cancels the scheduled frame
    batcher.schedule("final");
    expect(frames.size).toBe(1);
    batcher.flush();
    expect(applied).toEqual(["abc", "final"]);
    expect(frames.size).toBe(0);

    // cancel() discards pending updates without invoking apply
    batcher.schedule("dropped");
    batcher.cancel();
    expect(frames.size).toBe(0);
    expect(applied).toEqual(["abc", "final"]);
  });
});

const DONE_EVENT = `data: ${JSON.stringify({
  type: "done",
  result: {
    provider_id: "local-lm",
    provider_name: "Local",
    model_name: "Test",
    translated_text: "こんにちは",
    reasoning_text: "",
  },
})}\n\n`;

const TRANSLATE_PAYLOAD = {
  provider_id: "local-lm",
  model: "m_test",
  source_text: "Hello",
  source_lang: "en",
  target_lang: "ja",
  tone: "standard",
  custom_instruction: "",
  previous_translation: "",
};

function mockSseFetch(chunks: string[]): typeof fetch {
  const encoder = new TextEncoder();
  return vi.fn(async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  }) as typeof fetch;
}

describe("api streaming idle timeout", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("aborts and throws ApiError(504) when an SSE stream stalls beyond idleTimeoutMs", async () => {
    globalThis.fetch = vi.fn(async () => {
      const stalledStream = new ReadableStream<Uint8Array>({
        start() {
          // Intentionally never enqueue chunks or close
        },
      });
      return new Response(stalledStream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as typeof fetch;

    await expect(
      api.streamTranslate(
        {
          provider_id: "local-lm",
          model: "m_test",
          source_text: "Hello",
          source_lang: "en",
          target_lang: "ja",
          tone: "standard",
          custom_instruction: "",
          previous_translation: "",
        },
        () => {},
        undefined,
        40,
      ),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(504);
      expect((err as ApiError).code).toBe("stream_timeout");
      expect((err as ApiError).message).toContain("timed out");
      return true;
    });
  });

  it("resets the idle timer on SSE keepalive comments so slow streams succeed", async () => {
    const encoder = new TextEncoder();
    const events: string[] = [];

    globalThis.fetch = vi.fn(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          setTimeout(() => controller.enqueue(encoder.encode(": keepalive\n\n")), 25);
          setTimeout(() => controller.enqueue(encoder.encode(": keepalive\n\n")), 50);
          setTimeout(() => {
            controller.enqueue(encoder.encode('data: {"type":"content","delta":"こんにちは"}\n\n'));
            controller.enqueue(encoder.encode(DONE_EVENT));
            controller.close();
          }, 75);
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as typeof fetch;

    await api.streamTranslate(
      {
        provider_id: "local-lm",
        model: "m_test",
        source_text: "Hello",
        source_lang: "en",
        target_lang: "ja",
        tone: "standard",
        custom_instruction: "",
        previous_translation: "",
      },
      (evt) => {
        if (evt.type === "content") {
          events.push(evt.delta);
        }
      },
      undefined,
      60,
    );

    expect(events).toEqual(["こんにちは"]);
  });

  it("rejects a stream that closes without a done or error event as cut off", async () => {
    globalThis.fetch = mockSseFetch(['data: {"type":"content","delta":"途中"}\n\n']);
    const types: string[] = [];

    await expect(
      api.streamTranslate(TRANSLATE_PAYLOAD, (evt) => types.push(evt.type)),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(502);
      expect((err as ApiError).code).toBe("stream_incomplete");
      expect((err as ApiError).message).toContain("ended before it was complete");
      return true;
    });
    // The partial content is still delivered; the caller learns it is incomplete.
    expect(types).toEqual(["content"]);
  });

  it("keeps the code, status and wait of an HTTP error response", async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            detail: 'Provider "X" is temporarily rate-limited.',
            code: "provider_rate_limited",
          }),
          { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "12" } },
        ),
    ) as typeof fetch;
    await expect(api.streamTranslate(TRANSLATE_PAYLOAD, () => {})).rejects.toSatisfy(
      (err: unknown) => {
        expect(err).toBeInstanceOf(ApiError);
        expect(err).toMatchObject({
          status: 429,
          retryAfterSeconds: 12,
          code: "provider_rate_limited",
          message: 'Provider "X" is temporarily rate-limited.',
        });
        return true;
      },
    );

    // Validation errors list problems per field and carry no code
    globalThis.fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ source_text: ["is required"] }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }),
    ) as typeof fetch;
    await expect(api.streamTranslate(TRANSLATE_PAYLOAD, () => {})).rejects.toMatchObject({
      status: 400,
      code: undefined,
      message: "source_text: is required",
    });
  });

  it("accepts streams that end with a done or error event", async () => {
    globalThis.fetch = mockSseFetch(['data: {"type":"content","delta":"こん"}\n\n', DONE_EVENT]);
    const types: string[] = [];
    await api.streamTranslate(TRANSLATE_PAYLOAD, (evt) => types.push(evt.type));
    expect(types).toEqual(["content", "done"]);

    // The final event may arrive without a trailing blank line before the body closes
    globalThis.fetch = mockSseFetch(['data: {"type":"error","message":"Upstream failed"}']);
    const messages: string[] = [];
    await api.streamTranslate(TRANSLATE_PAYLOAD, (evt) => {
      if (evt.type === "error") messages.push(evt.message);
    });
    expect(messages).toEqual(["Upstream failed"]);
  });
});
