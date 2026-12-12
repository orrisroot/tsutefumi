import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelModality } from "../../shared/types.ts";
import { createLogger } from "../services/logger.ts";
import { parseProviderEntries } from "../services/providerConfig.ts";
import {
  clearProviderCache,
  loadProvidersAsync,
  ProviderResolutionError,
  resolveProviderAndModelAsync,
  toPublicMetricsModelName,
  toPublicModelId,
  toPublicProvider,
} from "../services/providerRegistry.ts";

describe("providerRegistry", () => {
  afterEach(() => {
    clearProviderCache();
  });

  it("normalizes base_url, filters invalid/disabled entries, and guarantees one default", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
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
      expect(providers[0]?.defaultPublicModelId).toMatch(/^m_[0-9a-f]{16}$/);
      expect(providers[0]?.discoverModels).toBe(false);
      expect(providers[0]?.isDefault).toBe(false);
      expect(providers[1]?.baseUrl).toBe("https://llm.internal/v1");
      expect(providers[1]?.isDefault).toBe(true);
      expect(
        parseProviderEntries({
          providers: [{ id: "wrapped", name: "Wrapped", base_url: "https://llm.internal/v1" }],
        }),
      ).toEqual([]);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("parses per-model reasoning_effort and extra_body settings", () => {
    const providers = parseProviderEntries([
      {
        id: "per-model",
        name: "Per Model",
        base_url: "https://llm.example/v1",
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

    expect(JSON.stringify(publicProvider)).not.toContain("model-a");
    expect(JSON.stringify(publicProvider)).not.toContain("model-c");
  });

  it("always hides real model IDs behind opaque IDs and exposes configured display names", async () => {
    const raw = [
      {
        id: "always-hidden",
        name: "Always Hidden",
        base_url: "https://llm.example/v1",
        api_key: "sk-hidden-test",
        models: [
          { id: "real-default", name: "Standard", is_default: true },
          { id: "real-other" },
          { id: "real-same-name", name: "real-same-name" },
        ],
        discover_models: false,
      },
    ];
    const providers = parseProviderEntries(raw);
    const provider = providers[0];
    expect(provider).toBeDefined();
    if (!provider) return;

    const defaultId = toPublicModelId(provider, "real-default");
    const otherId = toPublicModelId(provider, "real-other");
    const sameNameId = toPublicModelId(provider, "real-same-name");
    expect(defaultId).toMatch(/^m_[0-9a-f]{16}$/);
    expect(otherId).toMatch(/^m_[0-9a-f]{16}$/);
    expect(sameNameId).toMatch(/^m_[0-9a-f]{16}$/);
    expect(new Set([defaultId, otherId, sameNameId]).size).toBe(3);
    expect(toPublicModelId(provider, "real-other")).toBe(otherId);

    const publicProvider = toPublicProvider(provider);
    expect(publicProvider.default_model).toBe(defaultId);
    expect(publicProvider.models).toEqual([
      { id: defaultId, name: "Standard", owned_by: "", input: ["text"], output: ["text"] },
      { id: otherId, name: otherId, owned_by: "", input: ["text"], output: ["text"] },
      { id: sameNameId, name: sameNameId, owned_by: "", input: ["text"], output: ["text"] },
    ]);
    expect(JSON.stringify(publicProvider)).not.toContain("real-default");
    expect(JSON.stringify(publicProvider)).not.toContain("real-other");
    expect(JSON.stringify(publicProvider)).not.toContain("real-same-name");

    expect(
      await resolveProviderAndModelAsync({ providers: raw }, "always-hidden", defaultId, null),
    ).toMatchObject({
      model: "real-default",
      publicModel: defaultId,
      displayName: "Standard",
    });
    expect(
      await resolveProviderAndModelAsync({ providers: raw }, "always-hidden", otherId, null),
    ).toMatchObject({
      model: "real-other",
      publicModel: otherId,
      displayName: otherId,
    });
    await expect(
      resolveProviderAndModelAsync({ providers: raw }, "always-hidden", "real-default", null),
    ).rejects.toThrow(/not allowed/);
    await expect(
      resolveProviderAndModelAsync({ providers: raw }, "always-hidden", "real-other", null),
    ).rejects.toThrow(/not allowed/);
  });

  it("gives each provider resolution failure a code the client can localize", async () => {
    const raw = [{ id: "local", name: "Local", base_url: "http://127.0.0.1:1/v1", models: ["m"] }];
    const codeOf = (promise: Promise<unknown>) =>
      promise.then(
        () => null,
        (err: unknown) => (err instanceof ProviderResolutionError ? err.code : "other"),
      );
    expect(await codeOf(resolveProviderAndModelAsync({ providers: raw }, "missing"))).toBe(
      "provider_not_found",
    );
    expect(await codeOf(resolveProviderAndModelAsync({ providers: [] }, null))).toBe(
      "no_providers",
    );
    expect(
      await codeOf(resolveProviderAndModelAsync({ providers: raw }, "local", "nope", null)),
    ).toBe("model_not_allowed");
  });

  it("supports nested variants with combined display names, inherited settings, and default flag", async () => {
    const raw = [
      {
        id: "variant-provider",
        name: "Variants",
        base_url: "https://llm.example/v1",
        api_key: "sk-variant-test",
        models: [
          {
            id: "qwen4-35b-a3b",
            name: "Standard",
            reasoning_effort: "medium",
            extra_body: { verbosity: "low" },
            variants: [
              { name: "Off", reasoning_effort: null },
              { name: "Fast", reasoning_effort: "low" },
              {
                name: "Deep",
                reasoning_effort: "high",
                extra_body: { enable_thinking: true },
                is_default: true,
              },
            ],
          },
        ],
        discover_models: false,
      },
    ];
    const providers = parseProviderEntries(raw);
    const provider = providers[0];
    expect(provider).toBeDefined();
    if (!provider) return;

    expect(provider.models).toEqual(["qwen4-35b-a3b"]);
    expect(provider.modelVariants).toHaveLength(3);

    const [off, fast, deep] = provider.modelVariants;
    expect(off).toMatchObject({
      realModelId: "qwen4-35b-a3b",
      displayName: "Standard (Off)",
      modelDisplayName: "Standard",
      settings: { extraBody: { verbosity: "low" } },
    });
    expect(off?.settings.reasoningEffort).toBeUndefined();
    expect(fast).toMatchObject({
      realModelId: "qwen4-35b-a3b",
      displayName: "Standard (Fast)",
      modelDisplayName: "Standard",
      settings: { reasoningEffort: "low", extraBody: { verbosity: "low" } },
    });
    expect(deep).toMatchObject({
      realModelId: "qwen4-35b-a3b",
      displayName: "Standard (Deep)",
      modelDisplayName: "Standard",
      settings: {
        reasoningEffort: "high",
        extraBody: { verbosity: "low", enable_thinking: true },
      },
    });

    const ids = provider.modelVariants.map((v) => v.publicModelId);
    for (const id of ids) {
      expect(id).toMatch(/^m_[0-9a-f]{16}$/);
    }
    expect(new Set(ids).size).toBe(3);

    expect(provider.defaultModel).toBe("qwen4-35b-a3b");
    expect(provider.defaultPublicModelId).toBe(deep?.publicModelId);

    const publicProvider = toPublicProvider(provider);
    expect(publicProvider.default_model).toBe(deep?.publicModelId);
    expect(publicProvider.models.map((m) => m.name)).toEqual([
      "Standard (Off)",
      "Standard (Fast)",
      "Standard (Deep)",
    ]);
    expect(JSON.stringify(publicProvider)).not.toContain("qwen4-35b-a3b");

    // Resolving omitted model selects the default variant
    expect(
      await resolveProviderAndModelAsync({ providers: raw }, "variant-provider", "", null),
    ).toMatchObject({
      model: "qwen4-35b-a3b",
      publicModel: deep?.publicModelId,
      displayName: "Standard (Deep)",
      settings: { reasoningEffort: "high" },
    });

    // Resolving each variant by its opaque ID
    expect(
      await resolveProviderAndModelAsync(
        { providers: raw },
        "variant-provider",
        fast?.publicModelId ?? "",
        null,
      ),
    ).toMatchObject({
      model: "qwen4-35b-a3b",
      publicModel: fast?.publicModelId,
      displayName: "Standard (Fast)",
      settings: { reasoningEffort: "low" },
    });

    // Real model ID is always rejected
    await expect(
      resolveProviderAndModelAsync({ providers: raw }, "variant-provider", "qwen4-35b-a3b", null),
    ).rejects.toThrow(/not allowed/);

    // Metrics mapping maps opaque IDs back to variant display names
    expect(toPublicMetricsModelName(provider, fast?.publicModelId ?? "")).toBe("Standard (Fast)");
    expect(toPublicMetricsModelName(provider, deep?.publicModelId ?? "")).toBe("Standard (Deep)");
  });

  it("keeps variant opaque IDs stable when variant order or default flag changes", () => {
    const baseModel = {
      id: "reasoner-a",
      name: "Reasoner",
    };
    const [first] = parseProviderEntries([
      {
        id: "stable",
        name: "Stable",
        base_url: "https://llm.example/v1",
        api_key: "sk-stable",
        models: [
          {
            ...baseModel,
            variants: [
              { name: "Fast", reasoning_effort: "low", is_default: true },
              { name: "Deep", reasoning_effort: "high" },
            ],
          },
        ],
      },
    ]);
    const [reordered] = parseProviderEntries([
      {
        id: "stable",
        name: "Stable",
        base_url: "https://llm.example/v1",
        api_key: "sk-stable",
        models: [
          {
            ...baseModel,
            variants: [
              { name: "Deep", reasoning_effort: "high", is_default: true },
              { name: "Fast", reasoning_effort: "low" },
            ],
          },
        ],
      },
    ]);

    const firstByName = new Map(first?.modelVariants.map((v) => [v.displayName, v.publicModelId]));
    const reorderedByName = new Map(
      reordered?.modelVariants.map((v) => [v.displayName, v.publicModelId]),
    );
    expect(reorderedByName.get("Reasoner (Fast)")).toBe(firstByName.get("Reasoner (Fast)"));
    expect(reorderedByName.get("Reasoner (Deep)")).toBe(firstByName.get("Reasoner (Deep)"));
  });

  it("hides real model IDs for unnamed models with variants", async () => {
    const raw = [
      {
        id: "unnamed-variants",
        name: "Unnamed Variants",
        base_url: "https://llm.example/v1",
        api_key: "sk-hidden",
        models: [
          {
            id: "secret-model",
            variants: [{ reasoning_effort: "low" }, { reasoning_effort: "high", is_default: true }],
          },
        ],
        discover_models: false,
      },
    ];
    const [provider] = parseProviderEntries(raw);
    expect(provider).toBeDefined();
    if (!provider) return;

    const publicProvider = toPublicProvider(provider);
    expect(JSON.stringify(publicProvider)).not.toContain("secret-model");
    expect(publicProvider.models.map((m) => m.name)).toEqual([
      expect.stringMatching(/^m_[0-9a-f]{16} \(low\)$/),
      expect.stringMatching(/^m_[0-9a-f]{16} \(high\)$/),
    ]);
    expect(publicProvider.default_model).toBe(publicProvider.models[1]?.id);
    await expect(
      resolveProviderAndModelAsync({ providers: raw }, "unnamed-variants", "secret-model", null),
    ).rejects.toThrow(/not allowed/);
  });

  it("supports model-level default flag and skips duplicate top-level IDs", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const providers = parseProviderEntries([
        {
          id: "model-default",
          name: "Model Default",
          base_url: "https://llm.example/v1",
          models: [
            { id: "real-a", name: "First" },
            {
              id: "real-b",
              name: "Second",
              is_default: true,
              variants: [
                { name: "Fast", reasoning_effort: "low" },
                { name: "Deep", reasoning_effort: "high" },
              ],
            },
            { id: "real-a", name: "Duplicate Ignored" },
          ],
          discover_models: false,
        },
        {
          id: "discover-only",
          name: "Discover Only",
          base_url: "https://llm.example/v1",
          models: [],
          discover_models: true,
        },
      ]);

      const firstProvider = providers[0];
      expect(firstProvider?.models).toEqual(["real-a", "real-b"]);
      expect(firstProvider?.modelVariants.map((v) => v.displayName)).toEqual([
        "First",
        "Second (Fast)",
        "Second (Deep)",
      ]);
      expect(firstProvider?.defaultModel).toBe("real-b");
      expect(firstProvider?.defaultPublicModelId).toBe(
        firstProvider?.modelVariants[1]?.publicModelId,
      );

      const secondProvider = providers[1];
      expect(secondProvider?.models).toEqual([]);
      expect(secondProvider?.modelVariants).toEqual([]);
      expect(secondProvider?.defaultModel).toBe("");
      expect(secondProvider?.defaultPublicModelId).toBe("");
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("only honours literal JSON booleans for config flags", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const providers = parseProviderEntries([
        {
          id: "string-flags",
          name: "String Flags",
          base_url: "https://llm.example/v1",
          models: [
            { id: "model-a" },
            { id: "model-b", is_default: "true" },
            { id: "model-c" },
            {
              id: "model-d",
              variants: [{ name: "Bad" }, { name: "Off" }],
            },
          ],
          discover_models: "false",
          prompt_cache_key: "true",
          include_usage: "false",
          is_default: "true",
        },
        {
          id: "real-flags",
          name: "Real Flags",
          base_url: "https://llm.example/v1",
          models: ["model-b"],
          discover_models: false,
          include_usage: false,
          is_default: true,
        },
      ]);

      // "false" is a truthy string, but must not enable discovery.
      expect(providers[0]?.discoverModels).toBe(false);
      // "true" is a string, so the second model is not treated as the default.
      expect(providers[0]?.modelVariants).toHaveLength(5);
      expect(providers[0]?.defaultModel).toBe("model-a");
      // String "true"/"false" on provider flags warn and fall back to the
      // enabled default, while a literal false (real-flags) disables.
      expect(providers[0]?.promptCacheKey).toBe(true);
      expect(providers[0]?.includeUsage).toBe(true);
      expect(providers[1]?.promptCacheKey).toBe(true);
      expect(providers[1]?.includeUsage).toBe(false);
      // The explicit boolean provider default still wins.
      expect(providers[0]?.isDefault).toBe(false);
      expect(providers[1]?.isDefault).toBe(true);

      const warnings = warnSpy.mock.calls.map(([message]) => String(message));
      expect(warnings).toEqual(
        expect.arrayContaining([
          expect.stringContaining('"discover_models" must be a JSON boolean'),
          expect.stringContaining('"is_default" must be a JSON boolean'),
          expect.stringContaining('"prompt_cache_key" must be a JSON boolean'),
          expect.stringContaining('"include_usage" must be a JSON boolean'),
        ]),
      );
    } finally {
      warnSpy.mockRestore();
    }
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

    expect(providers.map((p) => p.rateLimitCooldownSeconds)).toEqual([60, 0, 300, 0, 60]);
  });

  it("derives opaque model IDs from MODEL_ID_SECRET independently of api_key and caches LLM_PROVIDERS_JSON", async () => {
    const baseEntry = {
      id: "local-lm",
      name: "Local LM",
      base_url: "http://127.0.0.1:1234/v1",
      models: ["qwen3-32b"],
      discover_models: false,
    };

    // Changing api_key must not change opaque IDs when modelIdSecret is fixed
    const [pKeyA] = parseProviderEntries([{ ...baseEntry, api_key: "sk-key-a" }], {
      modelIdSecret: "stable-secret-1",
    });
    const [pKeyB] = parseProviderEntries([{ ...baseEntry, api_key: "sk-key-b" }], {
      modelIdSecret: "stable-secret-1",
    });
    const [pOtherSecret] = parseProviderEntries([{ ...baseEntry, api_key: "sk-key-a" }], {
      modelIdSecret: "stable-secret-2",
    });
    expect(pKeyA?.defaultPublicModelId).toBe(pKeyB?.defaultPublicModelId);
    expect(pKeyA?.defaultPublicModelId).not.toBe(pOtherSecret?.defaultPublicModelId);

    // Even with empty api_key, opaque IDs do not use public providerId as HMAC key
    const [emptyKeyProvider] = parseProviderEntries([{ ...baseEntry, api_key: "" }]);
    expect(emptyKeyProvider?.defaultPublicModelId).toMatch(/^m_[0-9a-f]{16}$/);

    // Invalid LLM_PROVIDERS_JSON logs via structured logger without echoing secret substrings
    const errorLines: string[] = [];
    const logger = createLogger({
      level: "error",
      format: "json",
      writeError: (line) => errorLines.push(line),
    });
    const bad = await loadProvidersAsync({
      providersJson: '[{"id":"x","api_key":"sk-super-secret-json-value", invalid}]',
      logger,
    });
    expect(bad).toEqual([]);
    expect(errorLines).toHaveLength(1);
    expect(errorLines[0]).not.toContain("sk-super-secret-json-value");

    // Valid LLM_PROVIDERS_JSON is cached and returned consistently via async loader
    const jsonStr = JSON.stringify([baseEntry]);
    const first = await loadProvidersAsync({ providersJson: jsonStr, modelIdSecret: "s1" });
    const second = await loadProvidersAsync({ providersJson: jsonStr, modelIdSecret: "s1" });
    expect(first[0]?.defaultPublicModelId).toBe(second[0]?.defaultPublicModelId);
  });

  it("hot-reloads providers.json when modified on disk", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "tsutefumi-reg-"));
    try {
      const filePath = path.join(tmpDir, "providers.json");
      writeFileSync(
        filePath,
        JSON.stringify([{ id: "first", name: "First", base_url: "http://127.0.0.1:1234/v1" }]),
      );

      const initial = await loadProvidersAsync({ providersFile: filePath });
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

      const reloaded = await loadProvidersAsync({ providersFile: filePath });
      expect(reloaded.map((p) => p.id)).toEqual(["first", "second"]);

      // Keep last-known-good providers across transient JSON syntax errors during non-atomic saves
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        writeFileSync(filePath, "{ invalid-json");
        const later = new Date(Date.now() + 10000);
        utimesSync(filePath, later, later);

        const fallback = await loadProvidersAsync({ providersFile: filePath });
        expect(fallback.map((p) => p.id)).toEqual(["first", "second"]);
      } finally {
        errorSpy.mockRestore();
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("parses input/output modalities at model level with variant inheritance", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const providers = parseProviderEntries([
        {
          id: "modalities",
          name: "Modalities",
          base_url: "http://127.0.0.1:1234/v1",
          models: [
            "plain-model",
            { id: "vision-model", input: ["text", "image"] },
            {
              id: "audio-model",
              input: ["text", "audio", "image", "image"],
              output: ["text"],
              variants: [{ name: "Fast" }, { name: "Deep" }],
            },
            { id: "bad-input-model", input: "image" },
            { id: "bad-value-model", input: ["nope"] },
          ],
        },
      ]);

      const variants = providers[0]?.modelVariants ?? [];
      expect(variants.map((v) => [v.realModelId, v.inputModalities, v.outputModalities])).toEqual([
        ["plain-model", ["text"], ["text"]],
        ["vision-model", ["text", "image"], ["text"]],
        ["audio-model", ["text", "audio", "image"], ["text"]],
        ["audio-model", ["text", "audio", "image"], ["text"]],
        ["bad-input-model", ["text"], ["text"]],
        ["bad-value-model", ["text"], ["text"]],
      ]);

      // The public provider view always exposes effective modalities.
      const firstProvider = providers[0];
      if (!firstProvider) throw new Error("fixture provider is missing");
      const publicModels = toPublicProvider(firstProvider).models;
      expect(publicModels.map((m) => m.input)).toEqual([
        ["text"],
        ["text", "image"],
        ["text", "audio", "image"],
        ["text", "audio", "image"],
        ["text"],
        ["text"],
      ]);
      expect(publicModels.every((m) => m.output?.join(",") === "text")).toBe(true);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("resolves configured and discovery-inferred input modalities", async () => {
    const raw = [
      {
        id: "resolver",
        name: "Resolver",
        base_url: "http://127.0.0.1:1234/v1",
        models: [{ id: "vision-model", input: ["text", "image"] }],
      },
    ];
    const provider = parseProviderEntries(raw)[0];
    if (!provider) throw new Error("fixture provider is missing");
    const configured = await resolveProviderAndModelAsync(
      { providers: raw },
      "resolver",
      provider.defaultPublicModelId,
    );
    expect(configured.inputModalities).toEqual(["text", "image"]);

    const discoveredMap = new Map([["m_discovered", "llava-1.6"]]);
    const discoveredModalities = new Map<string, readonly ModelModality[]>([
      ["m_discovered", ["text", "image"]],
    ]);
    const discovered = await resolveProviderAndModelAsync(
      { providers: raw },
      "resolver",
      "m_discovered",
      discoveredMap,
      discoveredModalities,
    );
    expect(discovered.inputModalities).toEqual(["text", "image"]);
    expect(discovered.outputModalities).toEqual(["text"]);
    expect(discovered.model).toBe("llava-1.6");
  });
});
