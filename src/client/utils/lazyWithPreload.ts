import { type ComponentType, createElement, type LazyExoticComponent, lazy } from "react";

export interface PreloadableComponent<P extends object> {
  Component: ComponentType<P>;
  /** Fetch the component's chunk ahead of the first render; never rejects. */
  preload: () => Promise<void>;
  /**
   * Call from the error boundary that caught a failed load (componentDidCatch), so the
   * next mount fetches again instead of rethrowing the cached error.
   */
  resetAfterError: () => void;
}

/**
 * React.lazy wrapper whose chunk can be fetched ahead of time. A rejected preload does not
 * poison the first render. React.lazy itself rethrows its first error for the rest of the
 * session, so `resetAfterError` swaps in a fresh lazy instance once a boundary has caught
 * the failure. Swapping any earlier would make React's post-rejection retry render the
 * new instance and suspend again, so the error would never reach the boundary.
 */
export function lazyWithPreload<P extends object>(
  load: () => Promise<ComponentType<P>>,
): PreloadableComponent<P> {
  let pending: Promise<ComponentType<P>> | null = null;
  const loadOnce = (): Promise<ComponentType<P>> => {
    pending ??= load().catch((err: unknown) => {
      pending = null;
      throw err;
    });
    return pending;
  };

  let failed = false;
  const createLazy = (): LazyExoticComponent<ComponentType<P>> =>
    lazy(async () => {
      try {
        return { default: await loadOnce() };
      } catch (err) {
        failed = true;
        throw err;
      }
    });
  let current = createLazy();

  // Called once per chunk at module scope (like React.lazy), so the component identity
  // is stable; only the inner lazy instance is swapped after a failed fetch.
  // biome-ignore lint/correctness/noComponentHookFactories: module-scope factory, same as React.lazy
  function Preloadable(props: P) {
    return createElement(current as ComponentType<P>, props);
  }

  return {
    Component: Preloadable,
    preload: () =>
      loadOnce().then(
        () => undefined,
        () => undefined,
      ),
    resetAfterError: () => {
      if (!failed) return;
      failed = false;
      current = createLazy();
    },
  };
}

/**
 * Run `task` once the browser is idle (falling back to a timer), so non-critical chunks
 * load after the first paint. Returns a cancel function for effect cleanup.
 */
export function runWhenIdle(task: () => void, timeoutMs = 2000): () => void {
  if (typeof window === "undefined") return () => {};
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(task, { timeout: timeoutMs });
    return () => window.cancelIdleCallback(handle);
  }
  const handle = window.setTimeout(task, Math.min(timeoutMs, 1000));
  return () => window.clearTimeout(handle);
}
