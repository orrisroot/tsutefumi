import { describe, expect, it, vi } from "vitest";
import { createPartChannel, createSpeechPartQueue } from "./speechQueue";

function controlledFetch() {
  const calls: {
    index: number;
    resolve: (value: string) => void;
    reject: (error: unknown) => void;
  }[] = [];
  const fetchPart = vi.fn(
    (index: number) =>
      new Promise<string>((resolve, reject) => {
        calls.push({ index, resolve, reject });
      }),
  );
  const call = (index: number) => {
    const found = [...calls].reverse().find((c) => c.index === index);
    if (!found) throw new Error(`part ${index} was not requested`);
    return found;
  };
  const requested = () => fetchPart.mock.calls.map(([index]) => index);
  return { fetchPart, call, requested };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const busy = Object.assign(new Error("busy"), { busy: true });
const isBusy = (error: unknown) => (error as { busy?: boolean }).busy === true;

describe("createSpeechPartQueue", () => {
  it("requests a few parts at once and hands them out in order", async () => {
    const { fetchPart, call, requested } = controlledFetch();
    const queue = createSpeechPartQueue({ count: 6, fetchPart, maxInFlight: 3, maxAhead: 3 });
    expect(requested()).toEqual([]);

    const first = queue.take(0);
    expect(requested()).toEqual([0, 1, 2]);
    call(1).resolve("one");
    await flush();
    expect(requested()).toEqual([0, 1, 2, 3]);
    call(0).resolve("zero");
    await expect(first).resolves.toBe("zero");
    await expect(queue.take(1)).resolves.toBe("one");
    await flush();
    expect(requested()).toEqual([0, 1, 2, 3, 4]);
    call(2).resolve("two");
    call(3).resolve("three");
    call(4).resolve("four");
    await flush();
    expect(requested()).toEqual([0, 1, 2, 3, 4]);
    queue.take(2);
    await flush();
    expect(requested()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("asks again for a part turned away while its other requests run, sending fewer at once", async () => {
    const { fetchPart, call, requested } = controlledFetch();
    const queue = createSpeechPartQueue({
      count: 5,
      fetchPart,
      maxInFlight: 3,
      maxAhead: 4,
      isBusy,
    });
    const first = queue.take(0);
    call(2).reject(busy);
    await flush();
    expect(requested()).toEqual([0, 1, 2]);

    call(0).resolve("zero");
    await expect(first).resolves.toBe("zero");
    await flush();
    expect(requested()).toEqual([0, 1, 2, 2]);
    call(2).resolve("two");
    await flush();
    expect(requested()).toEqual([0, 1, 2, 2, 3]);
    call(1).resolve("one");
    await expect(queue.take(2)).resolves.toBe("two");
  });

  it("fails a part turned away when none of its own requests holds the slots", async () => {
    const { fetchPart, call } = controlledFetch();
    const queue = createSpeechPartQueue({
      count: 2,
      fetchPart,
      maxInFlight: 1,
      maxAhead: 1,
      isBusy,
    });
    const first = queue.take(0);
    call(0).reject(busy);
    await expect(first).rejects.toBe(busy);
  });

  it("reports a failed part to whoever takes it, and stops requesting once closed", async () => {
    const { fetchPart, call, requested } = controlledFetch();
    const queue = createSpeechPartQueue({ count: 4, fetchPart, maxInFlight: 2, maxAhead: 3 });
    const first = queue.take(0);
    const failure = new Error("synthesis failed");
    call(1).reject(failure);
    await flush();
    queue.close();
    call(0).resolve("zero");
    await expect(first).resolves.toBe("zero");
    call(2).reject(new Error("never taken"));
    await flush();
    await expect(queue.take(1)).rejects.toBe(failure);
    expect(requested()).toEqual([0, 1, 2]);
    await expect(queue.take(9)).rejects.toThrow(RangeError);
  });
});

describe("createPartChannel", () => {
  it("holds values until drained, then passes each on as it arrives", () => {
    const channel = createPartChannel<number>();
    channel.push(1);
    channel.push(2);
    const received: number[] = [];
    channel.drainTo((value) => received.push(value));
    expect(received).toEqual([1, 2]);
    channel.push(3);
    expect(received).toEqual([1, 2, 3]);
  });
});
