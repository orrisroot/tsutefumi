// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { LlmStreamEvent } from "../api/llmStream";
import { I18nProvider } from "../i18n";
import { useLlmStreamTask } from "./useLlmStreamTask";

interface Result {
  value: string;
  reasoning_text: string;
}

type Emit = (event: LlmStreamEvent<Result>) => void;

const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider>{children}</I18nProvider>;

/** A request that waits until the test sends its events and ends it. */
function heldRequest() {
  let emit: Emit = () => {};
  let finish: () => void = () => {};
  let signal: AbortSignal | null = null;
  const request = (onEvent: Emit, requestSignal: AbortSignal) => {
    emit = onEvent;
    signal = requestSignal;
    return new Promise<void>((resolve) => {
      finish = resolve;
    });
  };
  return {
    request,
    /** Sends the done event and ends the stream. */
    complete(value: string) {
      emit({ type: "done", result: { value, reasoning_text: `why ${value}` } });
      finish();
    },
    fail(message: string) {
      emit({ type: "error", message });
      finish();
    },
    get signal() {
      return signal;
    },
  };
}

function renderTask() {
  return renderHook(() => useLlmStreamTask<Result>(), { wrapper });
}

// Vitest exposes no globals, so Testing Library cannot register its own cleanup
afterEach(cleanup);

describe("useLlmStreamTask", () => {
  it("is running until the result arrives, then holds it with its reasoning", async () => {
    const { result } = renderTask();
    const held = heldRequest();

    let running!: Promise<void>;
    act(() => {
      running = result.current.run(held.request, "fallback");
    });
    expect(result.current.isRunning).toBe(true);
    expect(result.current.result).toBeNull();

    await act(async () => {
      held.complete("first");
      await running;
    });
    expect(result.current).toMatchObject({
      isRunning: false,
      result: { value: "first" },
      reasoning: "why first",
      error: null,
    });
  });

  it("reports an error event as the error, with no result", async () => {
    const { result } = renderTask();
    const held = heldRequest();

    await act(async () => {
      const running = result.current.run(held.request, "fallback");
      held.fail("upstream failed");
      await running;
    });
    expect(result.current).toMatchObject({
      isRunning: false,
      result: null,
      error: "upstream failed",
    });
  });

  it("ignores the result of a run that a newer run replaced", async () => {
    const { result } = renderTask();
    const older = heldRequest();
    const newer = heldRequest();

    let olderRun!: Promise<void>;
    let newerRun!: Promise<void>;
    act(() => {
      olderRun = result.current.run(older.request, "fallback");
    });
    act(() => {
      newerRun = result.current.run(newer.request, "fallback");
    });
    expect(older.signal?.aborted).toBe(true);

    // The older request ends first: the newer one is still running and nothing is shown yet
    await act(async () => {
      older.complete("older");
      await olderRun;
    });
    expect(result.current.isRunning).toBe(true);
    expect(result.current.result).toBeNull();

    await act(async () => {
      newer.complete("newer");
      await newerRun;
    });
    expect(result.current.result).toEqual({ value: "newer", reasoning_text: "why newer" });
    expect(result.current.isRunning).toBe(false);
  });

  it("ignores a result that arrives after clear, and stays idle", async () => {
    const { result } = renderTask();
    const held = heldRequest();

    let running!: Promise<void>;
    act(() => {
      running = result.current.run(held.request, "fallback");
    });
    act(() => {
      result.current.clear();
    });
    expect(held.signal?.aborted).toBe(true);

    await act(async () => {
      held.complete("late");
      await running;
    });
    expect(result.current).toMatchObject({
      isRunning: false,
      result: null,
      reasoning: "",
      error: null,
    });
  });

  it("cancels the request when the component goes away", () => {
    const { result, unmount } = renderTask();
    const held = heldRequest();

    act(() => {
      void result.current.run(held.request, "fallback");
    });
    unmount();
    expect(held.signal?.aborted).toBe(true);
  });
});
