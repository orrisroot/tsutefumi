import { describe, expect, it } from "vitest";
import { nextTrappedFocus } from "./useModalDialog";

describe("nextTrappedFocus", () => {
  const items = ["close", "input", "save"];

  it("wraps around at either end of the dialog", () => {
    expect(nextTrappedFocus(items, "save", false)).toBe("close");
    expect(nextTrappedFocus(items, "close", true)).toBe("save");
  });

  it("lets the browser move focus between elements inside the dialog", () => {
    expect(nextTrappedFocus(items, "close", false)).toBeNull();
    expect(nextTrappedFocus(items, "input", true)).toBeNull();
  });

  it("brings focus back from the dialog box itself or from outside", () => {
    expect(nextTrappedFocus(items, "dialog", false)).toBe("close");
    expect(nextTrappedFocus(items, "dialog", true)).toBe("save");
    expect(nextTrappedFocus(items, null, false)).toBe("close");
  });

  it("keeps a single element in place and has no target without elements", () => {
    expect(nextTrappedFocus(["close"], "close", false)).toBe("close");
    expect(nextTrappedFocus(["close"], "close", true)).toBe("close");
    expect(nextTrappedFocus([], "dialog", false)).toBeNull();
  });
});
