/** Bounded in-memory telemetry for request latency, provider health, and token counts. */

import type { TokenUsage } from "./llmClient.ts";

export type TelemetryRouteKind =
  | "translate"
  | "transcribe"
  | "speech"
  | "qa"
  | "format"
  | "extract"
  | "consolidate"
  | "models"
  | "meta"
  | "health"
  | "other";
export type StreamOutcome = "completed" | "aborted" | "error" | "empty";
export type ProviderHealthStatus = "healthy" | "degraded" | "unhealthy" | "unknown";

export interface LatencySummary {
  count: number;
  avg: number;
  p50: number;
  p95: number;
  max: number;
}

export interface ProviderTelemetrySnapshot {
  provider_id: string;
  provider_name: string;
  status: ProviderHealthStatus;
  requests: {
    total: number;
    succeeded: number;
    failed: number;
    aborted: number;
  };
  consecutive_failures: number;
  last_success_at: string | null;
  last_error_at: string | null;
  last_error_kind: string | null;
  latency_ms: {
    avg: number;
    p95: number;
    last: number | null;
  };
  tokens: {
    reported_prompt: number;
    reported_completion: number;
    reported_total: number;
    /** Prompt tokens the upstream reported as served from its prompt cache. */
    reported_cached_prompt: number;
    estimated_prompt: number;
    estimated_completion: number;
    estimated_total: number;
  };
  models: Record<
    string,
    {
      requests: number;
      reported_tokens: number;
      estimated_tokens: number;
    }
  >;
}

export interface TelemetrySnapshot {
  started_at: string;
  uptime_seconds: number;
  requests: {
    total: number;
    by_route: Record<TelemetryRouteKind, number>;
    by_status: {
      "2xx": number;
      "4xx": number;
      "5xx": number;
      other: number;
    };
    rate_limited: number;
    concurrency_rejected: number;
  };
  streams: {
    active: number;
    completed: number;
    aborted: number;
    errors: number;
    empty_responses: number;
  };
  /** Browsers that sent a request within the last `window_seconds`; the IDs are never exposed. */
  browsers: {
    active: number;
    window_seconds: number;
  };
  latency_ms: {
    api: LatencySummary;
    stream_total: LatencySummary;
    stream_ttft: LatencySummary;
    model_discovery: LatencySummary;
  };
  tokens: {
    reported: {
      requests: number;
      prompt: number;
      completion: number;
      total: number;
      cached_prompt: number;
    };
    estimated: {
      requests: number;
      prompt: number;
      completion: number;
      total: number;
    };
  };
  providers: ProviderTelemetrySnapshot[];
}

export interface TelemetryCollectorOptions {
  now?: () => number;
  maxLatencySamples?: number;
  maxTrackedProviders?: number;
  maxTrackedModelsPerProvider?: number;
  maxTrackedBrowsers?: number;
}

const ACTIVE_BROWSER_WINDOW_SECONDS = 300;
const DEFAULT_MAX_BROWSERS = 10_000;
const DEFAULT_MAX_LATENCY_SAMPLES = 1000;
const DEFAULT_MAX_PROVIDERS = 100;
const DEFAULT_MAX_MODELS_PER_PROVIDER = 50;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

class BoundedLatencyTracker {
  private readonly samples: number[] = [];
  private readonly capacity: number;
  private cursor = 0;
  private count = 0;
  private sum = 0;
  private max = 0;
  private last: number | null = null;

  constructor(capacity: number) {
    this.capacity = Math.max(10, capacity);
  }

  record(rawMs: number): void {
    const ms = Number.isFinite(rawMs) && rawMs >= 0 ? rawMs : 0;
    this.count += 1;
    this.sum += ms;
    this.last = ms;
    if (ms > this.max) {
      this.max = ms;
    }

    if (this.samples.length < this.capacity) {
      this.samples.push(ms);
    } else {
      this.samples[this.cursor] = ms;
      this.cursor = (this.cursor + 1) % this.capacity;
    }
  }

  getLast(): number | null {
    return this.last === null ? null : round1(this.last);
  }

  summary(): LatencySummary {
    if (this.count === 0) {
      return { count: 0, avg: 0, p50: 0, p95: 0, max: 0 };
    }
    const sorted = [...this.samples].sort((a, b) => a - b);
    const percentile = (p: number) => {
      const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
      return sorted[idx] ?? 0;
    };

    return {
      count: this.count,
      avg: round1(this.sum / this.count),
      p50: round1(percentile(0.5)),
      p95: round1(percentile(0.95)),
      max: round1(this.max),
    };
  }
}

interface ProviderState {
  id: string;
  name: string;
  total: number;
  succeeded: number;
  failed: number;
  aborted: number;
  consecutiveFailures: number;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastErrorKind: string | null;
  latency: BoundedLatencyTracker;
  reportedPrompt: number;
  reportedCompletion: number;
  reportedTotal: number;
  reportedCachedPrompt: number;
  estimatedPrompt: number;
  estimatedCompletion: number;
  estimatedTotal: number;
  models: Map<string, { requests: number; reportedTokens: number; estimatedTokens: number }>;
}

/**
 * Lightweight, script-aware token count heuristic used ONLY when an upstream
 * OpenAI-compatible provider does not return a `usage` object.
 */
export function estimateTokenCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;

  let cjkChars = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (
      (code >= 0x3000 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkChars += 1;
    }
  }
  const nonCjkChars = trimmed.length - cjkChars;
  return Math.max(1, Math.ceil(cjkChars / 1.5 + nonCjkChars / 4));
}

export function classifyProviderHealth(
  total: number,
  succeeded: number,
  failed: number,
  consecutiveFailures: number,
): ProviderHealthStatus {
  if (total === 0 || (succeeded === 0 && failed === 0)) {
    return "unknown";
  }
  if (consecutiveFailures >= 3) {
    return "unhealthy";
  }
  if (consecutiveFailures >= 1) {
    return "degraded";
  }
  return "healthy";
}

function escapePromLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}

export class TelemetryCollector {
  private readonly now: () => number;
  private readonly startedAtMs: number;
  private readonly startedAtIso: string;
  private readonly maxLatencySamples: number;
  private readonly maxTrackedProviders: number;
  private readonly maxTrackedModelsPerProvider: number;
  private readonly maxTrackedBrowsers: number;

  private totalRequests = 0;
  private readonly routeCounts: Record<TelemetryRouteKind, number> = {
    translate: 0,
    transcribe: 0,
    speech: 0,
    qa: 0,
    format: 0,
    extract: 0,
    consolidate: 0,
    models: 0,
    meta: 0,
    health: 0,
    other: 0,
  };
  private readonly statusCounts = {
    "2xx": 0,
    "4xx": 0,
    "5xx": 0,
    other: 0,
  };
  private rateLimitedCount = 0;
  private concurrencyRejectedCount = 0;

  private activeStreams = 0;
  private completedStreams = 0;
  private abortedStreams = 0;
  private errorStreams = 0;
  private emptyStreams = 0;

  /** Browser ID to the time of its last request, least recent first. */
  private readonly browserLastSeen = new Map<string, number>();

  private readonly apiLatency: BoundedLatencyTracker;
  private readonly streamTotalLatency: BoundedLatencyTracker;
  private readonly streamTtftLatency: BoundedLatencyTracker;
  private readonly modelDiscoveryLatency: BoundedLatencyTracker;

  private reportedTokenRequests = 0;
  private reportedPromptTokens = 0;
  private reportedCompletionTokens = 0;
  private reportedTotalTokens = 0;
  private reportedCachedPromptTokens = 0;

  private estimatedTokenRequests = 0;
  private estimatedPromptTokens = 0;
  private estimatedCompletionTokens = 0;
  private estimatedTotalTokens = 0;

  private readonly providers = new Map<string, ProviderState>();

  constructor(options?: TelemetryCollectorOptions) {
    this.now = options?.now ?? (() => Date.now());
    this.startedAtMs = this.now();
    this.startedAtIso = new Date(this.startedAtMs).toISOString();
    this.maxLatencySamples = options?.maxLatencySamples ?? DEFAULT_MAX_LATENCY_SAMPLES;
    this.maxTrackedProviders = options?.maxTrackedProviders ?? DEFAULT_MAX_PROVIDERS;
    this.maxTrackedModelsPerProvider =
      options?.maxTrackedModelsPerProvider ?? DEFAULT_MAX_MODELS_PER_PROVIDER;
    this.maxTrackedBrowsers = options?.maxTrackedBrowsers ?? DEFAULT_MAX_BROWSERS;

    this.apiLatency = new BoundedLatencyTracker(this.maxLatencySamples);
    this.streamTotalLatency = new BoundedLatencyTracker(this.maxLatencySamples);
    this.streamTtftLatency = new BoundedLatencyTracker(this.maxLatencySamples);
    this.modelDiscoveryLatency = new BoundedLatencyTracker(this.maxLatencySamples);
  }

  private getOrCreateProvider(providerId: string, providerName: string): ProviderState | null {
    const existing = this.providers.get(providerId);
    if (existing) {
      if (providerName) {
        existing.name = providerName;
      }
      return existing;
    }
    if (this.providers.size >= this.maxTrackedProviders) {
      return null;
    }
    const created: ProviderState = {
      id: providerId,
      name: providerName || providerId,
      total: 0,
      succeeded: 0,
      failed: 0,
      aborted: 0,
      consecutiveFailures: 0,
      lastSuccessAt: null,
      lastErrorAt: null,
      lastErrorKind: null,
      latency: new BoundedLatencyTracker(Math.min(this.maxLatencySamples, 250)),
      reportedPrompt: 0,
      reportedCompletion: 0,
      reportedTotal: 0,
      reportedCachedPrompt: 0,
      estimatedPrompt: 0,
      estimatedCompletion: 0,
      estimatedTotal: 0,
      models: new Map(),
    };
    this.providers.set(providerId, created);
    return created;
  }

  recordHttpRequest(params: {
    route: TelemetryRouteKind;
    status: number;
    durationMs: number;
    rateLimited?: boolean;
    concurrencyRejected?: boolean;
  }): void {
    this.totalRequests += 1;
    this.routeCounts[params.route] += 1;

    if (params.status >= 200 && params.status < 300) {
      this.statusCounts["2xx"] += 1;
    } else if (params.status >= 400 && params.status < 500) {
      this.statusCounts["4xx"] += 1;
    } else if (params.status >= 500 && params.status < 600) {
      this.statusCounts["5xx"] += 1;
    } else {
      this.statusCounts.other += 1;
    }

    if (params.rateLimited) {
      this.rateLimitedCount += 1;
    }
    if (params.concurrencyRejected) {
      this.concurrencyRejectedCount += 1;
    }

    this.apiLatency.record(params.durationMs);
  }

  recordBrowserActivity(browserId: string): void {
    // Delete first: setting an existing key would keep its old place in the order
    this.browserLastSeen.delete(browserId);
    this.forgetInactiveBrowsers();
    if (this.browserLastSeen.size < this.maxTrackedBrowsers) {
      this.browserLastSeen.set(browserId, this.now());
    }
  }

  private forgetInactiveBrowsers(): void {
    const oldestActive = this.now() - ACTIVE_BROWSER_WINDOW_SECONDS * 1000;
    for (const [browserId, lastSeen] of this.browserLastSeen) {
      if (lastSeen > oldestActive) break;
      this.browserLastSeen.delete(browserId);
    }
  }

  recordModelDiscovery(params: {
    providerId: string;
    providerName: string;
    durationMs: number;
    ok: boolean;
    errorKind?: string | null;
  }): void {
    this.modelDiscoveryLatency.record(params.durationMs);
    const provider = this.getOrCreateProvider(params.providerId, params.providerName);
    if (!provider) return;

    const timestamp = new Date(this.now()).toISOString();
    provider.total += 1;
    provider.latency.record(params.durationMs);

    if (params.ok) {
      provider.succeeded += 1;
      provider.consecutiveFailures = 0;
      provider.lastSuccessAt = timestamp;
    } else {
      provider.failed += 1;
      provider.consecutiveFailures += 1;
      provider.lastErrorAt = timestamp;
      provider.lastErrorKind = params.errorKind ?? "error";
    }
  }

  recordStreamStart(): () => void {
    this.activeStreams += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeStreams = Math.max(0, this.activeStreams - 1);
    };
  }

  recordStreamOutcome(params: {
    providerId: string;
    providerName: string;
    model: string;
    outcome: StreamOutcome;
    durationMs: number;
    ttftMs?: number | null;
    errorKind?: string | null;
    reportedUsage?: TokenUsage | null;
    estimatedUsage?: TokenUsage | null;
  }): void {
    if (params.outcome === "completed") {
      this.completedStreams += 1;
    } else if (params.outcome === "aborted") {
      this.abortedStreams += 1;
    } else if (params.outcome === "empty") {
      this.emptyStreams += 1;
    } else {
      this.errorStreams += 1;
    }

    this.streamTotalLatency.record(params.durationMs);
    if (typeof params.ttftMs === "number" && Number.isFinite(params.ttftMs) && params.ttftMs >= 0) {
      this.streamTtftLatency.record(params.ttftMs);
    }

    const provider = this.getOrCreateProvider(params.providerId, params.providerName);
    const timestamp = new Date(this.now()).toISOString();

    if (provider) {
      provider.total += 1;
      provider.latency.record(params.durationMs);

      if (params.outcome === "completed") {
        provider.succeeded += 1;
        provider.consecutiveFailures = 0;
        provider.lastSuccessAt = timestamp;
      } else if (params.outcome === "aborted") {
        provider.aborted += 1;
      } else {
        provider.failed += 1;
        // Client-influenced structured parse errors should not poison upstream provider health
        if (params.errorKind !== "parse") {
          provider.consecutiveFailures += 1;
        }
        provider.lastErrorAt = timestamp;
        provider.lastErrorKind =
          params.errorKind ?? (params.outcome === "empty" ? "empty_response" : "error");
      }
    }

    const reported = params.reportedUsage;
    const estimated = !reported ? params.estimatedUsage : null;

    if (reported) {
      this.reportedTokenRequests += 1;
      this.reportedPromptTokens += reported.promptTokens;
      this.reportedCompletionTokens += reported.completionTokens;
      this.reportedTotalTokens += reported.totalTokens;
      const cachedPromptTokens =
        typeof reported.cachedPromptTokens === "number" &&
        Number.isFinite(reported.cachedPromptTokens) &&
        reported.cachedPromptTokens > 0
          ? reported.cachedPromptTokens
          : 0;
      this.reportedCachedPromptTokens += cachedPromptTokens;
      if (provider) {
        provider.reportedPrompt += reported.promptTokens;
        provider.reportedCompletion += reported.completionTokens;
        provider.reportedTotal += reported.totalTokens;
        provider.reportedCachedPrompt += cachedPromptTokens;
      }
    } else if (estimated && estimated.totalTokens > 0) {
      this.estimatedTokenRequests += 1;
      this.estimatedPromptTokens += estimated.promptTokens;
      this.estimatedCompletionTokens += estimated.completionTokens;
      this.estimatedTotalTokens += estimated.totalTokens;
      if (provider) {
        provider.estimatedPrompt += estimated.promptTokens;
        provider.estimatedCompletion += estimated.completionTokens;
        provider.estimatedTotal += estimated.totalTokens;
      }
    }

    if (provider && params.model) {
      let modelEntry = provider.models.get(params.model);
      if (!modelEntry && provider.models.size < this.maxTrackedModelsPerProvider) {
        modelEntry = { requests: 0, reportedTokens: 0, estimatedTokens: 0 };
        provider.models.set(params.model, modelEntry);
      }
      if (modelEntry) {
        modelEntry.requests += 1;
        if (reported) {
          modelEntry.reportedTokens += reported.totalTokens;
        } else if (estimated) {
          modelEntry.estimatedTokens += estimated.totalTokens;
        }
      }
    }
  }

  getSnapshot(knownProviders?: ReadonlyArray<{ id: string; name: string }>): TelemetrySnapshot {
    const providerSnapshots: ProviderTelemetrySnapshot[] = [];
    const seenIds = new Set<string>();

    const buildProviderSnapshot = (state: ProviderState): ProviderTelemetrySnapshot => {
      const lat = state.latency.summary();
      const modelsObj: ProviderTelemetrySnapshot["models"] = {};
      for (const [modelName, stats] of state.models.entries()) {
        modelsObj[modelName] = {
          requests: stats.requests,
          reported_tokens: stats.reportedTokens,
          estimated_tokens: stats.estimatedTokens,
        };
      }
      return {
        provider_id: state.id,
        provider_name: state.name,
        status: classifyProviderHealth(
          state.total,
          state.succeeded,
          state.failed,
          state.consecutiveFailures,
        ),
        requests: {
          total: state.total,
          succeeded: state.succeeded,
          failed: state.failed,
          aborted: state.aborted,
        },
        consecutive_failures: state.consecutiveFailures,
        last_success_at: state.lastSuccessAt,
        last_error_at: state.lastErrorAt,
        last_error_kind: state.lastErrorKind,
        latency_ms: {
          avg: lat.avg,
          p95: lat.p95,
          last: state.latency.getLast(),
        },
        tokens: {
          reported_prompt: state.reportedPrompt,
          reported_completion: state.reportedCompletion,
          reported_total: state.reportedTotal,
          reported_cached_prompt: state.reportedCachedPrompt,
          estimated_prompt: state.estimatedPrompt,
          estimated_completion: state.estimatedCompletion,
          estimated_total: state.estimatedTotal,
        },
        models: modelsObj,
      };
    };

    if (knownProviders) {
      for (const kp of knownProviders) {
        seenIds.add(kp.id);
        const existing = this.providers.get(kp.id);
        if (existing) {
          providerSnapshots.push(
            buildProviderSnapshot({ ...existing, name: kp.name || existing.name }),
          );
        } else {
          providerSnapshots.push({
            provider_id: kp.id,
            provider_name: kp.name,
            status: "unknown",
            requests: { total: 0, succeeded: 0, failed: 0, aborted: 0 },
            consecutive_failures: 0,
            last_success_at: null,
            last_error_at: null,
            last_error_kind: null,
            latency_ms: { avg: 0, p95: 0, last: null },
            tokens: {
              reported_prompt: 0,
              reported_completion: 0,
              reported_total: 0,
              reported_cached_prompt: 0,
              estimated_prompt: 0,
              estimated_completion: 0,
              estimated_total: 0,
            },
            models: {},
          });
        }
      }
    }

    for (const state of this.providers.values()) {
      if (!seenIds.has(state.id)) {
        providerSnapshots.push(buildProviderSnapshot(state));
      }
    }

    this.forgetInactiveBrowsers();

    return {
      started_at: this.startedAtIso,
      uptime_seconds: Math.max(0, Math.floor((this.now() - this.startedAtMs) / 1000)),
      requests: {
        total: this.totalRequests,
        by_route: { ...this.routeCounts },
        by_status: { ...this.statusCounts },
        rate_limited: this.rateLimitedCount,
        concurrency_rejected: this.concurrencyRejectedCount,
      },
      streams: {
        active: this.activeStreams,
        completed: this.completedStreams,
        aborted: this.abortedStreams,
        errors: this.errorStreams,
        empty_responses: this.emptyStreams,
      },
      browsers: {
        active: this.browserLastSeen.size,
        window_seconds: ACTIVE_BROWSER_WINDOW_SECONDS,
      },
      latency_ms: {
        api: this.apiLatency.summary(),
        stream_total: this.streamTotalLatency.summary(),
        stream_ttft: this.streamTtftLatency.summary(),
        model_discovery: this.modelDiscoveryLatency.summary(),
      },
      tokens: {
        reported: {
          requests: this.reportedTokenRequests,
          prompt: this.reportedPromptTokens,
          completion: this.reportedCompletionTokens,
          total: this.reportedTotalTokens,
          cached_prompt: this.reportedCachedPromptTokens,
        },
        estimated: {
          requests: this.estimatedTokenRequests,
          prompt: this.estimatedPromptTokens,
          completion: this.estimatedCompletionTokens,
          total: this.estimatedTotalTokens,
        },
      },
      providers: providerSnapshots,
    };
  }

  toPrometheusText(knownProviders?: ReadonlyArray<{ id: string; name: string }>): string {
    const snap = this.getSnapshot(knownProviders);
    const lines: string[] = [
      "# HELP tsutefumi_uptime_seconds Process uptime in seconds.",
      "# TYPE tsutefumi_uptime_seconds gauge",
      `tsutefumi_uptime_seconds ${snap.uptime_seconds}`,
      "# HELP tsutefumi_http_requests_total Total API HTTP requests by route.",
      "# TYPE tsutefumi_http_requests_total counter",
    ];

    for (const [route, count] of Object.entries(snap.requests.by_route)) {
      lines.push(`tsutefumi_http_requests_total{route="${escapePromLabel(route)}"} ${count}`);
    }

    lines.push(
      "# HELP tsutefumi_http_requests_rejected_total Rejected requests due to rate or concurrency limits.",
      "# TYPE tsutefumi_http_requests_rejected_total counter",
      `tsutefumi_http_requests_rejected_total{reason="rate_limit"} ${snap.requests.rate_limited}`,
      `tsutefumi_http_requests_rejected_total{reason="concurrency_limit"} ${snap.requests.concurrency_rejected}`,
      "# HELP tsutefumi_streams_active Currently active SSE translation and Q&A streams.",
      "# TYPE tsutefumi_streams_active gauge",
      `tsutefumi_streams_active ${snap.streams.active}`,
      `# HELP tsutefumi_browsers_active Browsers that sent a POST request in the last ${snap.browsers.window_seconds} seconds.`,
      "# TYPE tsutefumi_browsers_active gauge",
      `tsutefumi_browsers_active ${snap.browsers.active}`,
      "# HELP tsutefumi_streams_total Completed, aborted, error, and empty SSE streams.",
      "# TYPE tsutefumi_streams_total counter",
      `tsutefumi_streams_total{outcome="completed"} ${snap.streams.completed}`,
      `tsutefumi_streams_total{outcome="aborted"} ${snap.streams.aborted}`,
      `tsutefumi_streams_total{outcome="error"} ${snap.streams.errors}`,
      `tsutefumi_streams_total{outcome="empty"} ${snap.streams.empty_responses}`,
      "# HELP tsutefumi_stream_latency_ms Stream latency percentiles in milliseconds.",
      "# TYPE tsutefumi_stream_latency_ms gauge",
      `tsutefumi_stream_latency_ms{metric="total",stat="avg"} ${snap.latency_ms.stream_total.avg}`,
      `tsutefumi_stream_latency_ms{metric="total",stat="p50"} ${snap.latency_ms.stream_total.p50}`,
      `tsutefumi_stream_latency_ms{metric="total",stat="p95"} ${snap.latency_ms.stream_total.p95}`,
      `tsutefumi_stream_latency_ms{metric="ttft",stat="avg"} ${snap.latency_ms.stream_ttft.avg}`,
      `tsutefumi_stream_latency_ms{metric="ttft",stat="p95"} ${snap.latency_ms.stream_ttft.p95}`,
      "# HELP tsutefumi_tokens_total Accumulated prompt and completion tokens.",
      "# TYPE tsutefumi_tokens_total counter",
      `tsutefumi_tokens_total{source="reported",direction="prompt"} ${snap.tokens.reported.prompt}`,
      `tsutefumi_tokens_total{source="reported",direction="completion"} ${snap.tokens.reported.completion}`,
      `tsutefumi_tokens_total{source="reported",direction="cached_prompt"} ${snap.tokens.reported.cached_prompt}`,
      `tsutefumi_tokens_total{source="estimated",direction="prompt"} ${snap.tokens.estimated.prompt}`,
      `tsutefumi_tokens_total{source="estimated",direction="completion"} ${snap.tokens.estimated.completion}`,
    );

    if (snap.providers.length > 0) {
      lines.push(
        "# HELP tsutefumi_provider_health Provider health indicator (1 = current status).",
        "# TYPE tsutefumi_provider_health gauge",
      );
      const statuses: ProviderHealthStatus[] = ["healthy", "degraded", "unhealthy", "unknown"];
      for (const p of snap.providers) {
        const pid = escapePromLabel(p.provider_id);
        for (const st of statuses) {
          lines.push(
            `tsutefumi_provider_health{provider_id="${pid}",status="${st}"} ${p.status === st ? 1 : 0}`,
          );
        }
      }

      lines.push(
        "# HELP tsutefumi_provider_requests_total Provider upstream request counts by outcome.",
        "# TYPE tsutefumi_provider_requests_total counter",
      );
      for (const p of snap.providers) {
        const pid = escapePromLabel(p.provider_id);
        lines.push(
          `tsutefumi_provider_requests_total{provider_id="${pid}",outcome="succeeded"} ${p.requests.succeeded}`,
        );
        lines.push(
          `tsutefumi_provider_requests_total{provider_id="${pid}",outcome="failed"} ${p.requests.failed}`,
        );
        lines.push(
          `tsutefumi_provider_requests_total{provider_id="${pid}",outcome="aborted"} ${p.requests.aborted}`,
        );
      }
    }

    return `${lines.join("\n")}\n`;
  }
}
