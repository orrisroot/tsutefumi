// @vitest-environment happy-dom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { TranslationSettingsSnapshot } from "../utils/translationSettings";
import type { TranslationScope } from "./usePromptPersonalization";
import {
  type UseTranslationSettingsParams,
  useTranslationSettings,
} from "./useTranslationSettings";

/** A signature that changes with the source text, as one from rules matching it would. */
const signatureOf = (scope: TranslationScope) =>
  `${scope.sourceLang}>${scope.targetLang}:${scope.tone}:${scope.sourceText}`;

const applied: TranslationSettingsSnapshot = {
  providerId: "p1",
  modelId: "m1",
  modelName: "Model",
  sourceLang: "auto",
  targetLang: "ja",
  tone: "standard",
  customInstruction: "",
  personalizationSignature: signatureOf({
    sourceLang: "auto",
    targetLang: "ja",
    tone: "standard",
    sourceText: "Hello",
  }),
};

const baseParams: UseTranslationSettingsParams = {
  activeProvider: null,
  selectedModel: "m1",
  selectedModelDisplayName: "Model",
  sourceLang: "auto",
  targetLang: "ja",
  selectedTone: "standard",
  customInstruction: "",
  staleReferenceSourceText: "Hello",
  computeTranslatePersonalizationSignature: signatureOf,
  docPersonalizationSignature: "doc-signature",
  text: { shown: true, busy: false, applied },
  doc: { shown: false, busy: false, applied: null },
};

function renderSettings(overrides: Partial<UseTranslationSettingsParams> = {}) {
  return renderHook((props: UseTranslationSettingsParams) => useTranslationSettings(props), {
    initialProps: { ...baseParams, ...overrides },
  });
}

// Vitest exposes no globals, so Testing Library cannot register its own cleanup
afterEach(cleanup);

describe("useTranslationSettings", () => {
  it("finds nothing stale while the settings are those the translation used", () => {
    const { result } = renderSettings();
    expect(result.current.textStaleSettings).toEqual([]);
  });

  it("names the settings changed since the shown translation", () => {
    const { result } = renderSettings({ selectedTone: "casual", targetLang: "en" });
    expect(result.current.textStaleSettings).toEqual(["targetLang", "tone", "personalization"]);
  });

  it("judges the rules by the shown translation's source text, not the text being edited", () => {
    const { result } = renderSettings({ staleReferenceSourceText: "Hello" });
    expect(result.current.textStaleSettings).toEqual([]);

    const edited = renderSettings({ staleReferenceSourceText: "Hello there" });
    expect(edited.result.current.textStaleSettings).toEqual(["personalization"]);
  });

  it("finds nothing stale while translating or with nothing shown", () => {
    const changed = { selectedTone: "casual" };
    const busy = renderSettings({ ...changed, text: { shown: true, busy: true, applied } });
    const empty = renderSettings({ ...changed, text: { shown: false, busy: false, applied } });

    expect(busy.result.current.textStaleSettings).toEqual([]);
    expect(empty.result.current.textStaleSettings).toEqual([]);
  });

  it("compares the document with the rules that apply to the document", () => {
    const docShown = (personalizationSignature: string) => ({
      doc: { shown: true, busy: false, applied: { ...applied, personalizationSignature } },
    });

    const unchanged = renderSettings(docShown("doc-signature"));
    expect(unchanged.result.current.docStaleSettings).toEqual([]);

    const changed = renderSettings(docShown("older-doc-signature"));
    expect(changed.result.current.docStaleSettings).toEqual(["personalization"]);
    // The text keeps its own rules
    expect(changed.result.current.currentTranslationSettings.personalizationSignature).toBe(
      applied.personalizationSignature,
    );
  });

  it("uses the provider's default model when none is picked", () => {
    const { result } = renderSettings({
      selectedModel: "",
      activeProvider: {
        id: "p1",
        name: "Provider",
        description: "",
        default_model: "m-default",
        models: [],
        discover_models: false,
        is_default: true,
      },
    });

    expect(result.current.currentTranslationSettings).toMatchObject({
      providerId: "p1",
      modelId: "m-default",
    });
  });
});
