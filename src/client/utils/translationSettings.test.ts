import { describe, expect, it } from "vitest";
import {
  formatStaleSettingItems,
  getStaleTranslationSettings,
  normalizeTonePreset,
  type TranslationSettingsSnapshot,
} from "./translationSettings";

const BASE_SNAPSHOT: TranslationSettingsSnapshot = {
  providerId: "local-lm",
  modelId: "m_alpha",
  modelName: "Qwen3 14B",
  sourceLang: "auto",
  targetLang: "en",
  tone: "standard",
  customInstruction: "",
};

describe("translationSettings utilities", () => {
  it("normalizes unknown tone ids to standard", () => {
    expect(normalizeTonePreset("business")).toBe("business");
    expect(normalizeTonePreset("standard")).toBe("standard");
    expect(normalizeTonePreset("unknown")).toBe("standard");
    expect(normalizeTonePreset(undefined)).toBe("standard");
  });

  it("returns no stale keys when settings match or when no snapshot exists", () => {
    expect(getStaleTranslationSettings(null, BASE_SNAPSHOT)).toEqual([]);
    expect(getStaleTranslationSettings(BASE_SNAPSHOT, { ...BASE_SNAPSHOT })).toEqual([]);
    // Whitespace-only edits to customInstruction are ignored
    expect(
      getStaleTranslationSettings(BASE_SNAPSHOT, {
        ...BASE_SNAPSHOT,
        customInstruction: "   ",
      }),
    ).toEqual([]);
  });

  it("detects model, provider, language, tone, and custom instruction changes", () => {
    expect(
      getStaleTranslationSettings(BASE_SNAPSHOT, {
        ...BASE_SNAPSHOT,
        modelId: "m_beta",
        modelName: "Qwen3 14B (High)",
      }),
    ).toEqual(["model"]);

    expect(
      getStaleTranslationSettings(BASE_SNAPSHOT, {
        ...BASE_SNAPSHOT,
        providerId: "cloud-llm",
      }),
    ).toEqual(["model"]);

    expect(
      getStaleTranslationSettings(BASE_SNAPSHOT, {
        ...BASE_SNAPSHOT,
        sourceLang: "ja",
        targetLang: "fr",
        tone: "business",
        customInstruction: "Use concise bullet points",
      }),
    ).toEqual(["sourceLang", "targetLang", "tone", "customInstruction"]);
  });

  it("falls back to modelName comparison for loaded history records without modelId", () => {
    const historySnapshot: TranslationSettingsSnapshot = {
      providerId: "local-lm",
      modelName: "Qwen3 14B",
      sourceLang: "ja",
      targetLang: "en",
      tone: "standard",
      customInstruction: "Polite phrasing",
    };

    expect(
      getStaleTranslationSettings(historySnapshot, {
        providerId: "local-lm",
        modelId: "m_alpha",
        modelName: "Qwen3 14B",
        sourceLang: "ja",
        targetLang: "en",
        tone: "standard",
        customInstruction: "Polite phrasing",
      }),
    ).toEqual([]);

    expect(
      getStaleTranslationSettings(historySnapshot, {
        providerId: "local-lm",
        modelId: "m_beta",
        modelName: "Llama 3.3",
        sourceLang: "ja",
        targetLang: "en",
        tone: "standard",
        customInstruction: "Polite phrasing",
      }),
    ).toEqual(["model"]);

    // Do not falsely flag model mismatch before providers finish initializing
    expect(
      getStaleTranslationSettings(historySnapshot, {
        providerId: "",
        modelId: "",
        modelName: "",
        sourceLang: "ja",
        targetLang: "en",
        tone: "standard",
        customInstruction: "Polite phrasing",
      }),
    ).toEqual([]);
  });

  it("detects personalization signature changes and skips snapshots without a signature", () => {
    const withPref: TranslationSettingsSnapshot = {
      ...BASE_SNAPSHOT,
      personalizationSignature: "style\u001fAvoid katakana",
    };

    // A snapshot without personalizationSignature is not compared on personalization
    expect(getStaleTranslationSettings(BASE_SNAPSHOT, withPref)).toEqual([]);

    // Live snapshot detects changes when rules are added, modified, or toggled
    expect(
      getStaleTranslationSettings(withPref, {
        ...withPref,
        personalizationSignature: "style\u001fAvoid katakana\u001etone\u001fKeep warm",
      }),
    ).toEqual(["personalization"]);

    expect(
      getStaleTranslationSettings(withPref, {
        ...withPref,
        personalizationSignature: "",
      }),
    ).toEqual(["personalization"]);
  });

  it("formats stale setting keys into a localized summary list", () => {
    expect(
      formatStaleSettingItems(
        ["model", "targetLang", "tone", "personalization"],
        {
          model: "モデル",
          sourceLang: "原文言語",
          targetLang: "出力言語",
          tone: "トーン",
          customInstruction: "追加指示",
          personalization: "パーソナライズ",
        },
        "・",
      ),
    ).toBe("モデル・出力言語・トーン・パーソナライズ");
  });
});
