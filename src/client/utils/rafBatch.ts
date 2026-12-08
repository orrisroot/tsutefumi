export interface RafBatcher<T> {
  /** Schedule the latest value to be committed on the next animation frame. */
  schedule(value: T): void;
  /** Synchronously commit any pending scheduled value immediately. */
  flush(): void;
  /** Cancel any pending scheduled update without committing it. */
  cancel(): void;
}

export interface RafBatcherOptions {
  scheduleFrame?: (callback: () => void) => number;
  cancelFrame?: (handle: number) => void;
}

const DEFAULT_FALLBACK_INTERVAL_MS = 16;

function defaultScheduleFrame(callback: () => void): number {
  if (typeof globalThis.requestAnimationFrame === "function") {
    return globalThis.requestAnimationFrame(() => callback());
  }
  return Number(globalThis.setTimeout(callback, DEFAULT_FALLBACK_INTERVAL_MS));
}

function defaultCancelFrame(handle: number): void {
  if (typeof globalThis.cancelAnimationFrame === "function") {
    globalThis.cancelAnimationFrame(handle);
    return;
  }
  globalThis.clearTimeout(handle);
}

/**
 * Coalesces high-frequency streaming updates (e.g. token-by-token SSE deltas)
 * to at most one React state update per animation frame, while ensuring final
 * completion/error states can be committed synchronously via `flush()`.
 */
export function createRafBatcher<T>(
  apply: (value: T) => void,
  options?: RafBatcherOptions,
): RafBatcher<T> {
  const scheduleFrame = options?.scheduleFrame ?? defaultScheduleFrame;
  const cancelFrame = options?.cancelFrame ?? defaultCancelFrame;

  let pendingHandle: number | null = null;
  let hasPendingValue = false;
  let pendingValue: T | undefined;

  const commit = () => {
    pendingHandle = null;
    if (!hasPendingValue) return;
    const value = pendingValue as T;
    hasPendingValue = false;
    pendingValue = undefined;
    apply(value);
  };

  return {
    schedule(value: T) {
      pendingValue = value;
      hasPendingValue = true;
      if (pendingHandle === null) {
        pendingHandle = scheduleFrame(commit);
      }
    },

    flush() {
      if (pendingHandle !== null) {
        cancelFrame(pendingHandle);
        pendingHandle = null;
      }
      commit();
    },

    cancel() {
      if (pendingHandle !== null) {
        cancelFrame(pendingHandle);
        pendingHandle = null;
      }
      hasPendingValue = false;
      pendingValue = undefined;
    },
  };
}
