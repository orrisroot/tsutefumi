import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import {
  loadProvidersAsync,
  loadSpeechConfigAsync,
  parseBackendConfig,
} from "../services/providerRegistry.ts";
import {
  parseSpeechConfig,
  resolveInstructions,
  resolveVoice,
  toPublicSpeech,
} from "../services/speechConfig.ts";

const PROVIDER = { id: "llm", name: "LLM", base_url: "https://llm.example/v1", models: ["m"] };
const STT = {
  name: "Whisper Server",
  base_url: "https://stt.example/v1/",
  api_key: "sk-stt",
  model: "whisper-1",
};
const TTS = {
  name: "Voice Server",
  base_url: "https://tts.example/v1/audio/speech",
  api_key: "sk-tts",
  model: "qwen3-tts",
  voices: ["vivian", { id: "ryan", name: "Ryan（男性）" }],
  language_format: "name",
  streaming: true,
  instructions: "Speak in a calm, neutral tone with a steady pace.",
};

let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
});
const warnings = () => warn.mock.calls.map(([message]) => String(message));

describe("speech configuration", () => {
  it("reads the two services independently of the providers", () => {
    const { providers, speech } = parseBackendConfig({
      providers: [PROVIDER],
      speech: { stt: STT, tts: TTS },
    });
    expect(providers.map(({ id }) => id)).toEqual(["llm"]);
    expect(speech.stt).toEqual({
      id: "speech.stt",
      name: "Whisper Server",
      baseUrl: "https://stt.example/v1",
      apiKey: "sk-stt",
      model: "whisper-1",
      timeoutSeconds: 120,
      rateLimitCooldownSeconds: 60,
      extraHeaders: {},
    });
    expect(speech.tts).toMatchObject({
      id: "speech.tts",
      baseUrl: "https://tts.example/v1",
      model: "qwen3-tts",
      voices: [
        { id: "vivian", name: "vivian" },
        { id: "ryan", name: "Ryan（男性）" },
      ],
      languageFormat: "name",
      streaming: true,
      instructions: "Speak in a calm, neutral tone with a steady pace.",
    });
    expect(warnings()).toEqual([]);
  });

  it("tells clients the names and voices, but no connection details or model IDs", () => {
    const speech = parseSpeechConfig({ stt: STT, tts: TTS });
    expect(toPublicSpeech(speech)).toEqual({
      stt: { name: "Whisper Server" },
      tts: {
        name: "Voice Server",
        streaming: true,
        voices: [
          { id: "vivian", name: "vivian" },
          { id: "ryan", name: "Ryan（男性）" },
        ],
      },
    });
    expect(toPublicSpeech(parseSpeechConfig(undefined))).toEqual({ stt: null, tts: null });
  });

  it("works with only one service, and without any in a plain provider array", () => {
    expect(parseSpeechConfig({ stt: STT }).tts).toBeNull();
    expect(parseSpeechConfig({ tts: TTS }).stt).toBeNull();
    expect(parseSpeechConfig({ stt: { ...STT, enabled: false } }).stt).toBeNull();
    expect(parseBackendConfig([PROVIDER]).speech).toEqual({ stt: null, tts: null });
    expect(warnings()).toEqual([]);
  });

  it("disables a service it cannot use and says why", () => {
    for (const broken of [
      "whisper",
      { ...STT, name: "" },
      { ...STT, model: 123 },
      { ...STT, base_url: "ftp://stt.example" },
    ]) {
      warn.mockClear();
      const speech = parseSpeechConfig({ stt: broken, tts: TTS });
      expect(speech.stt).toBeNull();
      expect(speech.tts).not.toBeNull();
      expect(warnings()).toHaveLength(1);
      expect(warnings()[0]).toContain("speech.stt");
      expect(warnings()[0]).not.toContain("sk-stt");
    }
  });

  it("falls back to one default voice and skips unusable entries", () => {
    const voicesOf = (voices: unknown) =>
      parseSpeechConfig({ tts: { ...TTS, voices } }).tts?.voices.map(({ id }) => id);
    expect(voicesOf(undefined)).toEqual(["alloy"]);
    expect(voicesOf([])).toEqual(["alloy"]);
    expect(warnings()).toEqual([]);
    expect(voicesOf("vivian")).toEqual(["alloy"]);
    expect(voicesOf(["vivian", "bad\nvoice", 5, "vivian", { name: "No ID" }, "ryan"])).toEqual([
      "vivian",
      "ryan",
    ]);
    expect(warnings()).toHaveLength(5);
  });

  it("reads with the requested voice, or the default one when it is unknown", () => {
    const { tts } = parseSpeechConfig({ tts: TTS });
    if (!tts) throw new Error("fixture has no TTS");
    expect(resolveVoice(tts, "ryan")).toBe("ryan");
    expect(resolveVoice(tts, "")).toBe("vivian");
    expect(resolveVoice(tts, "removed")).toBe("vivian");
  });

  it("parses service and per-voice tone instructions and resolves overrides", () => {
    const { tts } = parseSpeechConfig({
      tts: {
        ...TTS,
        instructions: "  Calm, neutral delivery.\nSteady pace.  ",
        voices: [
          { id: "ono_anna", name: "Ono Anna" },
          { id: "ryan", name: "Ryan", instructions: "  Warm, steady narration. " },
          { id: "raw", name: "Raw", instructions: "" },
          { id: "cleared", name: "Cleared", instructions: null },
        ],
      },
    });
    if (!tts) throw new Error("fixture has no TTS");
    expect(tts.instructions).toBe("Calm, neutral delivery.\nSteady pace.");
    expect(resolveInstructions(tts, "ono_anna")).toBe("Calm, neutral delivery.\nSteady pace.");
    expect(resolveInstructions(tts, "ryan")).toBe("Warm, steady narration.");
    expect(resolveInstructions(tts, "raw")).toBeUndefined();
    expect(resolveInstructions(tts, "cleared")).toBeUndefined();
    expect(resolveInstructions(tts, "removed")).toBe("Calm, neutral delivery.\nSteady pace.");
    expect(toPublicSpeech({ stt: null, tts })).toEqual({
      stt: null,
      tts: {
        name: "Voice Server",
        streaming: true,
        voices: [
          { id: "ono_anna", name: "Ono Anna" },
          { id: "ryan", name: "Ryan" },
          { id: "raw", name: "Raw" },
          { id: "cleared", name: "Cleared" },
        ],
      },
    });
    expect(warnings()).toEqual([]);
  });

  it("defaults instructions to empty and warns on invalid instruction values", () => {
    const { tts: withoutInstructions } = parseSpeechConfig({
      tts: { ...TTS, instructions: undefined },
    });
    expect(withoutInstructions?.instructions).toBe("");
    expect(
      withoutInstructions && resolveInstructions(withoutInstructions, "vivian"),
    ).toBeUndefined();
    expect(warnings()).toEqual([]);

    for (const bad of [123, "bad\u0000text", "a".repeat(4097)]) {
      warn.mockClear();
      const { tts } = parseSpeechConfig({
        tts: {
          ...TTS,
          instructions: bad,
          voices: [{ id: "vivian", instructions: bad }],
        },
      });
      expect(tts?.instructions).toBe("");
      expect(tts?.voices[0].instructions).toBeUndefined();
      expect(warnings()).toHaveLength(2);
    }
  });

  it("warns that speech settings on a provider are ignored", () => {
    const { speech } = parseBackendConfig([
      { ...PROVIDER, stt_model: "whisper-1", tts_voice: "vivian" },
    ]);
    expect(speech).toEqual({ stt: null, tts: null });
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain('"stt_model", "tts_voice"');
    expect(warnings()[0]).toContain('"speech"');
  });

  it("picks up speech changes in the providers file without a restart", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "tsutefumi-speech-"));
    try {
      const providersFile = path.join(dir, "providers.json");
      writeFileSync(providersFile, JSON.stringify([PROVIDER]));
      expect(await loadSpeechConfigAsync({ providersFile })).toEqual({ stt: null, tts: null });

      writeFileSync(providersFile, JSON.stringify({ providers: [PROVIDER], speech: { stt: STT } }));
      const later = new Date(Date.now() + 5000);
      utimesSync(providersFile, later, later);
      expect((await loadSpeechConfigAsync({ providersFile })).stt?.name).toBe("Whisper Server");
      expect((await loadProvidersAsync({ providersFile })).map(({ id }) => id)).toEqual(["llm"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
