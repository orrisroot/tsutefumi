import { describe, expect, it, vi } from "vitest";
import { lazyWithPreload } from "./lazyWithPreload";

function Dummy() {
  return null;
}

describe("lazyWithPreload", () => {
  it("does not load until preloaded and shares one in-flight load", async () => {
    const load = vi.fn(async () => Dummy);
    const chunk = lazyWithPreload(load);
    expect(load).not.toHaveBeenCalled();

    await Promise.all([chunk.preload(), chunk.preload()]);
    await chunk.preload();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("never rejects from preload and retries after a failed load", async () => {
    const load = vi
      .fn<() => Promise<typeof Dummy>>()
      .mockRejectedValueOnce(new Error("chunk fetch failed"))
      .mockResolvedValue(Dummy);
    const chunk = lazyWithPreload(load);

    await expect(chunk.preload()).resolves.toBeUndefined();
    await expect(chunk.preload()).resolves.toBeUndefined();
    await chunk.preload();
    expect(load).toHaveBeenCalledTimes(2);
  });
});
