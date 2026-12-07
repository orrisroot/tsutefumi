import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearProviderCache,
  loadProviders,
  parseProviderEntries,
  resolveProviderAndModel,
  toPublicModelId,
  toPublicProvider,
} from "../services/providerRegistry.ts";

describe("providerRegistry", () => {
  afterEach(() => {
    clearProviderCache();
  });

  it("normalizes base_url, filters invalid/disabled entries, and guarantees one default", () => {
    const providers = parseProviderEntries([
      {
        id: "disabled",
        name: "Disabled",
        base_url: "http://127.0.0.1:11434/v1",
        enabled: false,
      },
      {
        id: "bad-proto",
        name: "Bad Protocol",
        base_url: "file:///etc/passwd",
      },
      {
        id: "cred-url",
        name: "Embedded Creds",
        base_url: "https://user:secret@llm.internal/v1",
      },
      {
        id: "query-url",
        name: "Query String",
        base_url: "https://llm.internal/v1?api_key=leak",
      },
      {
        id: "lm",
        name: "LM Studio",
        base_url: "http://localhost:1234/v1/chat/completions/",
        models: ["model-a"],
        default_model: "model-default",
        extra_headers: {
          "X-Valid": "ok",
          "X-Bad\r\nHeader": "nope",
          "X-Injected": "val\r\nEvil: 1",
        },
      },
      {
        id: "vllm",
        name: "vLLM",
        base_url: "https://llm.internal/v1/models",
        is_default: true,
      },
    ]);

    expect(providers.map((p) => p.id)).toEqual(["lm", "vllm"]);
    expect(providers[0]?.baseUrl).toBe("http://localhost:1234/v1");
    expect(providers[0]?.extraHeaders).toEqual({ "X-Valid": "ok" });
    expect(providers[0]?.models).toEqual(["model-a"]);
    expect(providers[0]?.defaultModel).toBe("model-a");
    expect(providers[0]?.defaultAlias).toBe("model-a");
    expect(providers[0]?.discoverModels).toBe(false);
    expect(providers[0]?.isDefault).toBe(false);
    expect(providers[1]?.baseUrl).toBe("https://llm.internal/v1");
    expect(providers[1]?.isDefault).toBe(true);
  });

  it("parses per-model reasoning_effort and extra_body settings", () => {
    const providers = parseProviderEntries([
      {
        id: "per-model",
        name: "Per Model",
        base_url: "https://llm.example/v1",
        default_model: "model-a",
        models: [
          {
            id: "model-a",
            reasoning_effort: "high",
            extra_body: { verbosity: "low", model: "ignored" },
          },
          {
            id: "model-b",
            reasoning_effort: 2048,
            extra_body: { enable_thinking: true },
          },
          "model-c",
          {
            id: "model-d",
            extra_body: { model: "ignored", temperature: 1.5 },
          },
        ],
        discover_models: false,
      },
    ]);

    const provider = providers[0];
    expect(provider).toBeDefined();
    if (!provider) return;

    expect(provider.models).toEqual(["model-a", "model-b", "model-c", "model-d"]);
    const variantSettings = (realModelId: string) =>
      provider.modelVariants.find((variant) => variant.realModelId === realModelId)?.settings;
    expect(variantSettings("model-a")).toEqual({
      reasoningEffort: "high",
      extraBody: { verbosity: "low" },
    });
    expect(variantSettings("model-b")).toEqual({
      reasoningEffort: 2048,
      extraBody: { enable_thinking: true },
    });
    expect(variantSettings("model-c")).toEqual({});
    expect(variantSettings("model-d")).toEqual({});

    const publicProvider = toPublicProvider(provider);
    expect(publicProvider).not.toHaveProperty("modelSettings");
    expect(JSON.stringify(publicProvider)).not.toContain("reasoning");
  });

  it("hides real model IDs behind explicit aliases and generated opaque IDs", () => {
    const raw = [
      {
        id: "hidden",
        name: "Hidden",
        base_url: "https://llm.example/v1",
        api_key: "sk-hidden-test",
        default_model: "real-default",
        hide_model_ids: true,
        models: [{ id: "real-default", alias: "standard" }, { id: "real-other" }],
        discover_models: false,
      },
    ];
    const providers = parseProviderEntries(raw);
    const provider = providers[0];
    expect(provider).toBeDefined();
    if (!provider) return;

    expect(provider.hideModelIds).toBe(true);
    expect(
      provider.modelVariants.find((variant) => variant.realModelId === "real-default")
        ?.publicModelId,
    ).toBe("standard");

    const generated = toPublicModelId(provider, "real-other");
    expect(generated).toMatch(/^m_[0-9a-f]{16}$/);
    expect(toPublicModelId(provider, "real-other")).toBe(generated);

    const publicProvider = toPublicProvider(provider);
    expect(publicProvider.default_model).toBe("standard");
    expect(publicProvider.models.map((m) => m.id)).toEqual(["standard", generated]);
    expect(JSON.stringify(publicProvider)).not.toContain("real-default");
    expect(JSON.stringify(publicProvider)).not.toContain("real-other");
  });

  it("resolves aliases and generated IDs while rejecting real IDs when hiding is enabled", () => {
    const raw = [
      {
        id: "hidden",
        name: "Hidden",
        base_url: "https://llm.example/v1",
        api_key: "sk-hidden-test",
        default_model: "real-default",
        hide_model_ids: true,
        models: [{ id: "real-default", alias: "standard" }, { id: "real-other" }],
        discover_models: false,
      },
    ];
    const providers = parseProviderEntries(raw);
    const provider = providers[0];
    expect(provider).toBeDefined();
    if (!provider) return;
    const generated = toPublicModelId(provider, "real-other");

    expect(resolveProviderAndModel({ providers: raw }, "hidden", "standard", null).model).toBe(
      "real-default",
    );
    expect(resolveProviderAndModel({ providers: raw }, "hidden", generated, null).model).toBe(
      "real-other",
    );
    expect(() => resolveProviderAndModel({ providers: raw }, "hidden", "real-other", null)).toThrow(
      /not allowed/,
    );
  });

  it("uses aliases selectively when hide_model_ids is disabled", () => {
    const raw = [
      {
        id: "partial",
        name: "Partial",
        base_url: "https://llm.example/v1",
        models: [{ id: "real-a", alias: "label-a" }, "real-b"],
        discover_models: false,
      },
    ];
    const providers = parseProviderEntries(raw);
    const provider = providers[0];
    expect(provider).toBeDefined();
    if (!provider) return;

    expect(toPublicProvider(provider).models.map((m) => m.id)).toEqual(["label-a", "real-b"]);
    expect(resolveProviderAndModel({ providers: raw }, "partial", "label-a", null).model).toBe(
      "real-a",
    );
    expect(resolveProviderAndModel({ providers: raw }, "partial", "real-a", null).model).toBe(
      "real-a",
    );
  });

  it("supports multiple public variants for the same real model", () => {
    const raw = [
      {
        id: "variant-provider",
        name: "Variants",
        base_url: "https://llm.example/v1",
        api_key: "sk-variant-test",
        default_model: "qwen4-35b-a3b",
        default_alias: "standard-high",
        hide_model_ids: true,
        models: [
          { id: "qwen4-35b-a3b", alias: "standard-low", reasoning_effort: "low" },
          { id: "qwen4-35b-a3b", alias: "standard-high", reasoning_effort: "high" },
        ],
        discover_models: false,
      },
    ];
    const providers = parseProviderEntries(raw);
    const provider = providers[0];
    expect(provider).toBeDefined();
    if (!provider) return;

    expect(provider.models).toEqual(["qwen4-35b-a3b"]);
    expect(provider.defaultAlias).toBe("standard-high");
    expect(provider.modelVariants).toEqual([
      {
        realModelId: "qwen4-35b-a3b",
        publicModelId: "standard-low",
        settings: { reasoningEffort: "low" },
      },
      {
        realModelId: "qwen4-35b-a3b",
        publicModelId: "standard-high",
        settings: { reasoningEffort: "high" },
      },
    ]);

    const publicProvider = toPublicProvider(provider);
    expect(publicProvider.default_model).toBe("standard-high");
    expect(publicProvider.models.map((m) => m.id)).toEqual(["standard-low", "standard-high"]);
    expect(JSON.stringify(publicProvider)).not.toContain("qwen4-35b-a3b");

    expect(
      resolveProviderAndModel({ providers: raw }, "variant-provider", "standard-low", null),
    ).toMatchObject({
      model: "qwen4-35b-a3b",
      publicModel: "standard-low",
      settings: { reasoningEffort: "low" },
    });
    expect(
      resolveProviderAndModel({ providers: raw }, "variant-provider", "standard-high", null),
    ).toMatchObject({
      model: "qwen4-35b-a3b",
      publicModel: "standard-high",
      settings: { reasoningEffort: "high" },
    });
    expect(() =>
      resolveProviderAndModel({ providers: raw }, "variant-provider", "qwen4-35b-a3b", null),
    ).toThrow(/not allowed/);
  });

  it("does not expose a default_model that is absent from configured models", () => {
    const providers = parseProviderEntries([
      {
        id: "bad-default",
        name: "Bad Default",
        base_url: "https://llm.example/v1",
        default_model: "missing-model",
        models: [{ id: "real-a", alias: "a" }],
        discover_models: false,
      },
    ]);
    const provider = providers[0];
    expect(provider).toBeDefined();
    if (!provider) return;

    expect(provider.models).toEqual(["real-a"]);
    expect(provider.modelVariants.map((variant) => variant.publicModelId)).toEqual(["a"]);
    expect(provider.defaultModel).toBe("real-a");
    expect(provider.defaultAlias).toBe("a");
    expect(toPublicProvider(provider).models.map((model) => model.id)).toEqual(["a"]);
    expect(JSON.stringify(toPublicProvider(provider))).not.toContain("missing-model");
  });

  it("accepts a public alias in default_model", () => {
    const providers = parseProviderEntries([
      {
        id: "alias-default",
        name: "Alias Default",
        base_url: "https://llm.example/v1",
        default_model: "a",
        models: [
          { id: "real-a", alias: "a" },
          { id: "real-a", alias: "b" },
        ],
        discover_models: false,
      },
    ]);
    const provider = providers[0];
    expect(provider).toBeDefined();
    if (!provider) return;

    expect(provider.defaultModel).toBe("real-a");
    expect(provider.defaultAlias).toBe("a");
  });

  it("parses and clamps rate_limit_cooldown_seconds", () => {
    const providers = parseProviderEntries([
      { id: "default", name: "Default", base_url: "https://llm.example/v1" },
      {
        id: "zero",
        name: "Zero",
        base_url: "https://llm.example/v1",
        rate_limit_cooldown_seconds: 0,
      },
      {
        id: "high",
        name: "High",
        base_url: "https://llm.example/v1",
        rate_limit_cooldown_seconds: 9999,
      },
      {
        id: "low",
        name: "Low",
        base_url: "https://llm.example/v1",
        rate_limit_cooldown_seconds: -5,
      },
      {
        id: "bad",
        name: "Bad",
        base_url: "https://llm.example/v1",
        rate_limit_cooldown_seconds: "abc",
      },
    ]);

    expect(providers.map((p) => p.rateLimitCooldownSeconds)).toEqual([60, 0, 3600, 0, 60]);
  });

  it("hot-reloads providers.json when modified on disk", () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "tsutefumi-reg-"));
    try {
      const filePath = path.join(tmpDir, "providers.json");
      writeFileSync(
        filePath,
        JSON.stringify([{ id: "first", name: "First", base_url: "http://127.0.0.1:1234/v1" }]),
      );

      const initial = loadProviders({ providersFile: filePath });
      expect(initial.map((p) => p.id)).toEqual(["first"]);

      // Update file content and advance mtime
      writeFileSync(
        filePath,
        JSON.stringify([
          { id: "first", name: "First", base_url: "http://127.0.0.1:1234/v1" },
          { id: "second", name: "Second", base_url: "http://127.0.0.1:11434/v1" },
        ]),
      );
      const future = new Date(Date.now() + 5000);
      utimesSync(filePath, future, future);

      const reloaded = loadProviders({ providersFile: filePath });
      expect(reloaded.map((p) => p.id)).toEqual(["first", "second"]);

      // Keep last-known-good providers across transient JSON syntax errors during non-atomic saves
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        writeFileSync(filePath, "{ invalid-json");
        const later = new Date(Date.now() + 10000);
        utimesSync(filePath, later, later);

        const fallback = loadProviders({ providersFile: filePath });
        expect(fallback.map((p) => p.id)).toEqual(["first", "second"]);
      } finally {
        errorSpy.mockRestore();
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
