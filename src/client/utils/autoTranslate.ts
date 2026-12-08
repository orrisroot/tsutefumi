import { STORAGE_KEYS } from "./preferences";
import { safeGetStorageItem, safeSetStorageItem } from "./safeStorage";

export const AUTO_TRANSLATE_DEBOUNCE_MS = 700;
export const STORAGE_AUTO_TRANSLATE_KEY = STORAGE_KEYS.autoTranslate;

export interface AutoTranslateSignatureInput {
  sourceLang: string;
  targetLang: string;
  sourceText: string;
}

export interface AutoTranslateEligibilityInput extends AutoTranslateSignatureInput {
  enabled: boolean;
  isComposing: boolean;
  hasProvider: boolean;
  lastCompletedSignature: string;
}

/**
 * Build a deterministic signature representing the active source text and language
 * pair so auto-translate does not re-trigger for already translated or loaded
 * history records (or while editing custom tone instructions).
 */
export function buildAutoTranslateSignature({
  sourceLang,
  targetLang,
  sourceText,
}: AutoTranslateSignatureInput): string {
  const trimmedSource = sourceText.trim();
  if (!trimmedSource) return "";
  return JSON.stringify([sourceLang, targetLang, trimmedSource]);
}

/**
 * Determine whether a debounced auto-translation should be scheduled.
 */
export function shouldScheduleAutoTranslate(input: AutoTranslateEligibilityInput): boolean {
  if (!input.enabled || input.isComposing || !input.hasProvider) {
    return false;
  }
  const signature = buildAutoTranslateSignature(input);
  if (!signature) {
    return false;
  }
  return signature !== input.lastCompletedSignature;
}

export function loadAutoTranslatePreference(): boolean {
  return safeGetStorageItem(STORAGE_AUTO_TRANSLATE_KEY) === "true";
}

export function saveAutoTranslatePreference(enabled: boolean): void {
  safeSetStorageItem(STORAGE_AUTO_TRANSLATE_KEY, enabled ? "true" : "false");
}
