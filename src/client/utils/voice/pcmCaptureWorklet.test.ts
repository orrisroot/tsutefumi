import { afterEach, describe, expect, it, vi } from "vitest";

interface Processor {
  port: { postMessage: ReturnType<typeof vi.fn> };
  process(inputs: Float32Array[][]): boolean;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("pcmCaptureWorklet", () => {
  it("sends every sample in order, in chunks of 4096", async () => {
    let Registered: (new () => Processor) | undefined;
    vi.stubGlobal(
      "AudioWorkletProcessor",
      class {
        port = { postMessage: vi.fn() };
      },
    );
    vi.stubGlobal("registerProcessor", (_name: string, processor: new () => Processor) => {
      Registered = processor;
    });
    // @ts-expect-error -- plain JavaScript for the audio thread, without type declarations
    await import("./pcmCaptureWorklet.js");
    if (!Registered) throw new Error("the processor was not registered");
    const processor = new Registered();

    // Not a divisor of 4096, so blocks fall across the chunk borders
    const blockSize = 300;
    for (let block = 0; block < 30; block++) {
      const samples = Float32Array.from({ length: blockSize }, (_, i) => block * blockSize + i);
      expect(processor.process([[samples]])).toBe(true);
      // The microphone may deliver nothing for a while
      expect(processor.process([[]])).toBe(true);
    }

    const sent = processor.port.postMessage.mock.calls.map(([chunk]) => chunk as Float32Array);
    expect(sent.map((chunk) => chunk.length)).toEqual([4096, 4096]);
    expect(sent.flatMap((chunk) => [...chunk])).toEqual(Array.from({ length: 8192 }, (_, i) => i));
  });
});
