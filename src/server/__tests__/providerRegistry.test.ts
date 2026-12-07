import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearProviderCache,
  loadProviders,
  parseProviderEntries,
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
    expect(providers[0]?.models).toEqual(["model-default", "model-a"]);
    expect(providers[0]?.discoverModels).toBe(false);
    expect(providers[0]?.isDefault).toBe(false);
    expect(providers[1]?.baseUrl).toBe("https://llm.internal/v1");
    expect(providers[1]?.isDefault).toBe(true);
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
