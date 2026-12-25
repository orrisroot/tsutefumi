/** Hands out read-aloud parts in order while requesting the next ones ahead. */
export interface SpeechPartQueue<T> {
  /** Resolves with part `index`, and lets the queue request up to `maxAhead` parts after it. */
  take(index: number): Promise<T>;
  close(): void;
}

export interface SpeechPartQueueOptions<T> {
  count: number;
  fetchPart: (index: number) => Promise<T>;
  maxInFlight: number;
  maxAhead: number;
  /** A busy failure is retried once another request of this queue finishes. */
  isBusy?: (error: unknown) => boolean;
}

const MAX_BUSY_RETRIES = 3;

export function createSpeechPartQueue<T>({
  count,
  fetchPart,
  maxInFlight,
  maxAhead,
  isBusy,
}: SpeechPartQueueOptions<T>): SpeechPartQueue<T> {
  const parts = Array.from({ length: count }, () => {
    let resolve: (value: T) => void = () => {};
    let reject: (error: unknown) => void = () => {};
    const promise = new Promise<T>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    // Parts nobody takes must not cause unhandled rejections.
    promise.catch(() => {});
    return { promise, resolve, reject, busyRetries: 0 };
  });
  let limit = Math.max(1, Math.floor(maxInFlight));
  let inFlight = 0;
  let nextIndex = 0;
  let horizon = 0;
  let closed = false;
  const waiting: number[] = [];

  const request = (index: number) => {
    const part = parts[index];
    if (!part) return;
    inFlight += 1;
    fetchPart(index).then(
      (value) => {
        inFlight -= 1;
        part.resolve(value);
        pump();
      },
      (error: unknown) => {
        inFlight -= 1;
        if (
          !closed &&
          inFlight > 0 &&
          part.busyRetries < MAX_BUSY_RETRIES &&
          isBusy?.(error) === true
        ) {
          part.busyRetries += 1;
          limit = Math.max(1, inFlight);
          waiting.push(index);
          waiting.sort((a, b) => a - b);
          return;
        }
        part.reject(error);
        pump();
      },
    );
  };

  const pump = () => {
    while (!closed && inFlight < limit) {
      const retry = waiting[0];
      if (retry !== undefined) {
        waiting.shift();
        request(retry);
        continue;
      }
      if (nextIndex >= count || nextIndex >= horizon) return;
      request(nextIndex);
      nextIndex += 1;
    }
  };

  return {
    take(index) {
      const part = parts[index];
      if (!part) return Promise.reject(new RangeError(`No read-aloud part ${index}.`));
      horizon = Math.max(horizon, index + maxAhead + 1);
      pump();
      return part.promise;
    },
    close() {
      closed = true;
    },
  };
}

/** Holds a part's values until `drainTo`, then passes them on as they arrive. */
export interface PartChannel<T> {
  push(value: T): void;
  drainTo(sink: (value: T) => void): void;
}

export function createPartChannel<T>(): PartChannel<T> {
  let sink: ((value: T) => void) | null = null;
  const held: T[] = [];
  return {
    push(value) {
      if (sink) sink(value);
      else held.push(value);
    },
    drainTo(target) {
      sink = target;
      for (const value of held.splice(0)) target(value);
    },
  };
}
