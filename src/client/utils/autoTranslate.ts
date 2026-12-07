export const AUTO_TRANSLATE_DEBOUNCE_MS = 700;
export const STORAGE_AUTO_TRANSLATE_KEY = "tsutefumi_auto_translate";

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
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(STORAGE_AUTO_TRANSLATE_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveAutoTranslatePreference(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(STORAGE_AUTO_TRANSLATE_KEY, enabled ? "true" : "false");
  } catch {
    // Ignore storage errors in restricted contexts
  }
}
