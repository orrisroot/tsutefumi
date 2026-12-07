import { describe, expect, it } from "vitest";
import { SseBufferParser } from "./sse";

describe("SseBufferParser", () => {
  it("parses chunked SSE events split across boundaries", () => {
    const parser = new SseBufferParser<{ type: string; delta?: string }>();

    const first = parser.feed('data: {"type":"reasoning","del');
    expect(first).toEqual([]);

    const second = parser.feed('ta":"thinking"}\n\ndata: {"type":"content","delta":"Hello"}\n\n');
    expect(second).toEqual([
      { type: "reasoning", delta: "thinking" },
      { type: "content", delta: "Hello" },
    ]);
  });

  it("handles CRLF line endings and ignores [DONE]", () => {
    const parser = new SseBufferParser<{ type: string }>();
    const events = parser.feed('data: {"type":"start"}\r\n\r\ndata: [DONE]\r\n\r\n');
    expect(events).toEqual([{ type: "start" }]);
  });

  it("flushes trailing event without terminating blank line", () => {
    const parser = new SseBufferParser<{ type: string }>();
    expect(parser.feed('data: {"type":"done"}')).toEqual([]);
    expect(parser.flush()).toEqual([{ type: "done" }]);
  });

  it("throws when buffered stream exceeds configured maximum size", () => {
    const parser = new SseBufferParser<{ type: string }>(1024);
    expect(() => parser.feed("a".repeat(2048))).toThrow(/buffer size/i);
  });
});
