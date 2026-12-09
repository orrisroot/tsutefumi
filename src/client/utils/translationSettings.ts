import { TONE_PRESETS } from "../../shared/constants.ts";

const PRESET_TONE_ID_SET = new Set(TONE_PRESETS.map((tone) => tone.id));

export type StaleSettingKey =
  | "model"
  | "sourceLang"
  | "targetLang"
  | "tone"
  | "customInstruction"
  | "personalization";

export interface TranslationSettingsSnapshot {
  providerId: string;
  /** Opaque model identifier when known (live runs); omitted for loaded history records. */
  modelId?: string;
  /** Human-readable model label (matches TranslationHistoryRecord.model_name). */
  modelName: string;
  sourceLang: string;
  targetLang: string;
  tone: string;
  customInstruction: string;
  /** Canonical signature of active personalization rules applied during the run. */
  personalizationSignature?: string;
}

/**
 * Normalize any tone value to one of the visible tone presets so the UI never
 * enters a hidden unselected state.
 */
export function normalizeTonePreset(tone?: string | null): string {
  return tone && PRESET_TONE_ID_SET.has(tone) ? tone : "standard";
}

function hasModelChanged(
  applied: TranslationSettingsSnapshot,
  current: TranslationSettingsSnapshot,
): boolean {
  const appliedProvider = applied.providerId.trim();
  const currentProvider = current.providerId.trim();
  if (!currentProvider) {
    return false;
  }
  if (appliedProvider && appliedProvider !== currentProvider) {
    return true;
  }

  const appliedModelId = applied.modelId?.trim() ?? "";
  const currentModelId = current.modelId?.trim() ?? "";
  if (appliedModelId && currentModelId) {
    return appliedModelId !== currentModelId;
  }

  const appliedModelName = applied.modelName.trim();
  const currentModelName = current.modelName.trim();
  if (appliedModelName && currentModelName) {
    return appliedModelName !== currentModelName;
  }

  return false;
}

/**
 * Compare the settings used to produce the currently displayed translation
 * against the active workspace controls and return the list of changed keys.
 */
export function getStaleTranslationSettings(
  applied: TranslationSettingsSnapshot | null,
  current: TranslationSettingsSnapshot,
): StaleSettingKey[] {
  if (!applied) return [];

  const stale: StaleSettingKey[] = [];

  if (hasModelChanged(applied, current)) {
    stale.push("model");
  }
  if (applied.sourceLang !== current.sourceLang) {
    stale.push("sourceLang");
  }
  if (applied.targetLang !== current.targetLang) {
    stale.push("targetLang");
  }
  if (normalizeTonePreset(applied.tone) !== normalizeTonePreset(current.tone)) {
    stale.push("tone");
  }
  if (applied.customInstruction.trim() !== current.customInstruction.trim()) {
    stale.push("customInstruction");
  }
  if (
    applied.personalizationSignature !== undefined &&
    current.personalizationSignature !== undefined &&
    applied.personalizationSignature !== current.personalizationSignature
  ) {
    stale.push("personalization");
  }

  return stale;
}

export interface StaleSettingLabels {
  model: string;
  sourceLang: string;
  targetLang: string;
  tone: string;
  customInstruction: string;
  personalization: string;
}

export function formatStaleSettingItems(
  keys: readonly StaleSettingKey[],
  labels: StaleSettingLabels,
  separator: string,
): string {
  return keys.map((key) => labels[key]).join(separator);
}
