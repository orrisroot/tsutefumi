// @vitest-environment happy-dom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useStopStaleSpeech } from "./useStopStaleSpeech";

afterEach(cleanup);

/** Starts reading `text` from the source pane. */
function startReading(text: string) {
  const stop = vi.fn();
  const hook = renderHook(
    (props: { speakingKey: string | null; shownText: string }) =>
      useStopStaleSpeech({ ...props, stop }),
    { initialProps: { speakingKey: null as string | null, shownText: "" } },
  );
  hook.result.current(text);
  hook.rerender({ speakingKey: "source", shownText: text });
  expect(stop).not.toHaveBeenCalled();
  return {
    hook,
    stop,
    show: (shownText: string) => hook.rerender({ speakingKey: "source", shownText }),
  };
}

describe("useStopStaleSpeech", () => {
  it("stops when the text is replaced, as by opening a history record", () => {
    const { stop, show } = startReading("Old text.");
    show("Another record.");
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("stops when the text is cleared or its pane is hidden", () => {
    const { stop, show } = startReading("Old text.");
    show("");
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("keeps reading while the user edits the text, until nothing is left", () => {
    const { hook, stop, show } = startReading("Old text.");
    hook.result.current("Old text!");
    show("Old text!");
    expect(stop).not.toHaveBeenCalled();
    hook.result.current("");
    show("");
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
