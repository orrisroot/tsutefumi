import { useMemo } from "react";
import type { LLMProvider } from "../types";
import {
  getStaleTranslationSettings,
  normalizeTonePreset,
  type StaleSettingKey,
  type TranslationSettingsSnapshot,
} from "../utils/translationSettings";
import type { TranslationScope } from "./usePromptPersonalization";

/** A shown result and the settings it was made with. */
export interface ShownResult {
  /** Something is shown: a translation or a translated document. */
  shown: boolean;
  /** It is still being made, so nothing about it can be stale yet. */
  busy: boolean;
  applied: TranslationSettingsSnapshot | null;
}

export interface UseTranslationSettingsParams {
  activeProvider: LLMProvider | null;
  selectedModel: string;
  selectedModelDisplayName: string;
  sourceLang: string;
  targetLang: string;
  selectedTone: string;
  customInstruction: string;
  /**
   * Source text of the shown translation: its record's when there is one. Editing the live
   * text under sourceLang="auto" then never falsely flags the personalization as changed.
   */
  staleReferenceSourceText: string;
  computeTranslatePersonalizationSignature: (scope: TranslationScope) => string;
  /** Signature of the rules that apply to the loaded document. */
  docPersonalizationSignature: string | undefined;
  text: ShownResult;
  doc: ShownResult;
}

export interface TranslationSettings {
  /** The workspace's current settings, as a translation started now would use them. */
  currentTranslationSettings: TranslationSettingsSnapshot;
  /** Settings changed since the shown text translation was made. */
  textStaleSettings: StaleSettingKey[];
  /** Settings changed since the shown document translation was made. */
  docStaleSettings: StaleSettingKey[];
}

/**
 * The settings a translation started now would use, and which of them differ from those the
 * shown text and document translations were made with.
 */
export function useTranslationSettings({
  activeProvider,
  selectedModel,
  selectedModelDisplayName,
  sourceLang,
  targetLang,
  selectedTone,
  customInstruction,
  staleReferenceSourceText,
  computeTranslatePersonalizationSignature,
  docPersonalizationSignature,
  text,
  doc,
}: UseTranslationSettingsParams): TranslationSettings {
  const currentModelId = selectedModel || activeProvider?.default_model || "";

  const textPersonalizationSignature = useMemo(
    () =>
      computeTranslatePersonalizationSignature({
        sourceLang,
        targetLang,
        sourceText: staleReferenceSourceText,
        tone: normalizeTonePreset(selectedTone),
      }),
    [
      computeTranslatePersonalizationSignature,
      sourceLang,
      targetLang,
      staleReferenceSourceText,
      selectedTone,
    ],
  );

  const currentTranslationSettings = useMemo<TranslationSettingsSnapshot>(
    () => ({
      providerId: activeProvider?.id ?? "",
      modelId: currentModelId || undefined,
      modelName: selectedModelDisplayName,
      sourceLang,
      targetLang,
      tone: normalizeTonePreset(selectedTone),
      customInstruction,
      personalizationSignature: textPersonalizationSignature,
    }),
    [
      activeProvider?.id,
      currentModelId,
      selectedModelDisplayName,
      sourceLang,
      targetLang,
      selectedTone,
      customInstruction,
      textPersonalizationSignature,
    ],
  );

  const currentDocTranslationSettings = useMemo<TranslationSettingsSnapshot>(
    () => ({
      ...currentTranslationSettings,
      personalizationSignature: docPersonalizationSignature,
    }),
    [currentTranslationSettings, docPersonalizationSignature],
  );

  const textStaleSettings = useMemo(
    () =>
      text.shown && !text.busy
        ? getStaleTranslationSettings(text.applied, currentTranslationSettings)
        : [],
    [text.shown, text.busy, text.applied, currentTranslationSettings],
  );

  const docStaleSettings = useMemo(
    () =>
      doc.shown && !doc.busy
        ? getStaleTranslationSettings(doc.applied, currentDocTranslationSettings)
        : [],
    [doc.shown, doc.busy, doc.applied, currentDocTranslationSettings],
  );

  return { currentTranslationSettings, textStaleSettings, docStaleSettings };
}
