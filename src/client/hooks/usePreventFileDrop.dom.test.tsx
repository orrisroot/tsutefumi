// @vitest-environment happy-dom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { usePreventFileDrop } from "./usePreventFileDrop";

function drop(types: string[]): Event {
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.assign(event, { dataTransfer: { types, dropEffect: "copy" } });
  document.body.dispatchEvent(event);
  return event;
}

afterEach(cleanup);

describe("usePreventFileDrop", () => {
  it("stops the browser from opening a dropped file, but not from dropping text", () => {
    const { unmount } = renderHook(() => usePreventFileDrop());
    expect(drop(["Files"]).defaultPrevented).toBe(true);
    expect(drop(["text/plain"]).defaultPrevented).toBe(false);

    unmount();
    expect(drop(["Files"]).defaultPrevented).toBe(false);
  });
});
