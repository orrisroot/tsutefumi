import { describe, expect, it } from "vitest";
import { ApiError } from "./client";
import {
  isAbortError,
  type LlmStreamEvent,
  releaseAbortController,
  replaceAbortController,
  runLlmStream,
} from "./llmStream";

type Result = { text: string };
type Emit = (event: LlmStreamEvent<Result>) => void;

/** Lets the frame batcher (a 16ms timer without requestAnimationFrame) deliver progress. */
const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 40));

const START: LlmStreamEvent<Result> = {
  type: "start",
  provider_id: "p",
  provider_name: "Provider",
  model: "m",
};

describe("runLlmStream", () => {
  it("reports progress and the start, and ends with the done result", async () => {
    const progress: Array<{ content: string; reasoning: string }> = [];
    const starts: string[] = [];
    const outcome = await runLlmStream<Result>({
      request: async (emit: Emit) => {
        emit(START);
        emit({ type: "content", delta: "thinking" });
        emit({ type: "promote_to_reasoning", delta: "." });
        emit({ type: "content", delta: "Hel" });
        await nextFrame();
        emit({ type: "content", delta: "lo" });
        await nextFrame();
        emit({ type: "done", result: { text: "Hello" } });
      },
      onStart: (event) => starts.push(event.model),
      onProgress: (p) => progress.push(p),
      fallbackMessage: "fallback",
    });
    expect(outcome).toEqual({ status: "done", result: { text: "Hello" } });
    expect(starts).toEqual(["m"]);
    expect(progress).toEqual([
      { content: "Hel", reasoning: "thinking." },
      { content: "Hello", reasoning: "thinking." },
    ]);
  });

  it("turns an error event into an ApiError that keeps its rate-limit status", async () => {
    const progress: string[] = [];
    const outcome = await runLlmStream<Result>({
      request: async (emit: Emit) => {
        emit(START);
        emit({ type: "content", delta: "partial" });
        emit({ type: "error", message: "Slow down", status: 429, retry_after_seconds: 7 });
        // Nothing after the first terminal event counts
        emit({ type: "done", result: { text: "late" } });
      },
      onProgress: (p) => progress.push(p.content),
      fallbackMessage: "fallback",
    });
    expect(outcome.status).toBe("error");
    const error = outcome.status === "error" ? outcome.error : null;
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ message: "Slow down", status: 429, retryAfterSeconds: 7 });
    // What had arrived before the failure is shown right away
    expect(progress).toEqual(["partial"]);
  });

  it("reports failed requests as errors, with the fallback for non-Error values", async () => {
    const thrown = await runLlmStream<Result>({
      request: async () => {
        throw new ApiError("Request body is too large.", 413);
      },
      fallbackMessage: "fallback",
    });
    expect(thrown).toMatchObject({ status: "error", error: { status: 413 } });

    const odd = await runLlmStream<Result>({
      request: async () => {
        throw "not an error";
      },
      fallbackMessage: "fallback",
    });
    expect(odd.status === "error" && odd.error.message).toBe("fallback");

    // A stream that ends without done or error (streamPost normally rejects these itself)
    const silent = await runLlmStream<Result>({ request: async () => {}, fallbackMessage: "cut" });
    expect(silent.status === "error" && silent.error.message).toBe("cut");
  });

  it("reports an abort at any point as aborted and stops progress", async () => {
    const controller = new AbortController();
    const progress: string[] = [];
    const afterDone = await runLlmStream<Result>({
      request: async (emit: Emit) => {
        emit({ type: "content", delta: "a" });
        emit({ type: "done", result: { text: "a" } });
        controller.abort();
      },
      signal: controller.signal,
      onProgress: (p) => progress.push(p.content),
      fallbackMessage: "fallback",
    });
    expect(afterDone).toEqual({ status: "aborted" });

    const midway = new AbortController();
    const rejected = await runLlmStream<Result>({
      request: async (emit: Emit) => {
        emit({ type: "content", delta: "b" });
        midway.abort();
        await nextFrame();
        throw new DOMException("The operation was aborted.", "AbortError");
      },
      signal: midway.signal,
      onProgress: (p) => progress.push(p.content),
      fallbackMessage: "fallback",
    });
    expect(rejected).toEqual({ status: "aborted" });
    expect(progress).toEqual([]);
  });
});

describe("abort controller helpers", () => {
  it("keep one request per ref and let only the current one release it", () => {
    const ref: { current: AbortController | null } = { current: null };
    const first = replaceAbortController(ref);
    const second = replaceAbortController(ref);
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    expect(releaseAbortController(ref, first)).toBe(false);
    expect(ref.current).toBe(second);
    expect(releaseAbortController(ref, second)).toBe(true);
    expect(ref.current).toBeNull();
  });

  it("recognises abort errors and aborted signals", () => {
    const aborted = new AbortController();
    aborted.abort();
    expect(isAbortError(new DOMException("x", "AbortError"))).toBe(true);
    expect(isAbortError(new Error("boom"), aborted.signal)).toBe(true);
    expect(isAbortError(new Error("boom"), new AbortController().signal)).toBe(false);
  });
});
