/**
 * Scope filtering, prompt budget packing, and deterministic signature utilities
 * for applying stored personalization rules to translation and Q&A requests.
 */

import {
  MAX_EXISTING_PREFERENCES_FOR_EXTRACT,
  MAX_EXISTING_PREFERENCES_TOTAL_CHARS,
  MAX_USER_PREFERENCE_RULE_CHARS,
  MAX_USER_PREFERENCE_RULES,
  MAX_USER_PREFERENCE_TOTAL_CHARS,
} from "../../shared/constants.ts";
import type { PreferenceRuleRecord, PromptPreferenceRule, RuleApplyTarget } from "../types";
import { inferLanguageCodeFromText } from "./languageDetect";
import { normalizeTonePreset } from "./translationSettings";

export interface SelectApplicablePreferencesParams {
  rules: readonly PreferenceRuleRecord[];
  activeProfileIds?: readonly string[];
  target: RuleApplyTarget;
  sourceLang: string;
  targetLang: string;
  sourceText?: string;
  tone?: string;
  enabled: boolean;
  privateMode?: boolean;
}

function compareRulePriority(a: PreferenceRuleRecord, b: PreferenceRuleRecord): number {
  if (a.priority !== b.priority) return b.priority - a.priority;
  if (a.updated_at !== b.updated_at) return a.updated_at < b.updated_at ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

export function selectApplicablePreferenceRules({
  rules,
  activeProfileIds,
  target,
  sourceLang,
  targetLang,
  sourceText = "",
  tone,
  enabled,
  privateMode = false,
}: SelectApplicablePreferencesParams): PromptPreferenceRule[] {
  if (!enabled || privateMode || rules.length === 0) {
    return [];
  }

  const profileSet =
    activeProfileIds && activeProfileIds.length > 0 ? new Set(activeProfileIds) : null;
  const normalizedTone = tone ? normalizeTonePreset(tone) : null;

  // Lazily resolve auto-detected source language only when a rule actually scopes on source_lang.
  let cachedSourceLang: string | null | undefined;
  const getEffectiveSourceLang = (): string | null => {
    if (cachedSourceLang !== undefined) return cachedSourceLang;
    if (sourceLang && sourceLang !== "auto") {
      cachedSourceLang = sourceLang;
      return cachedSourceLang;
    }
    const inferred = sourceText.trim() ? inferLanguageCodeFromText(sourceText) : null;
    // Ignore ambiguous auto-detection that collapses to the target language itself.
    cachedSourceLang = inferred && inferred !== targetLang ? inferred : null;
    return cachedSourceLang;
  };

  const matched = rules.filter((rule) => {
    if (!rule.enabled) return false;
    if (!rule.rule.trim()) return false;
    if (profileSet && !profileSet.has(rule.profile_id)) return false;
    if (!rule.applies_to.includes(target)) return false;

    if (rule.scope.target_lang !== null && rule.scope.target_lang !== targetLang) {
      return false;
    }

    if (rule.scope.source_lang !== null) {
      const effectiveSource = getEffectiveSourceLang();
      if (!effectiveSource || rule.scope.source_lang !== effectiveSource) {
        return false;
      }
    }

    if (rule.scope.tones.length > 0) {
      if (!normalizedTone || !rule.scope.tones.includes(normalizedTone)) {
        return false;
      }
    }

    return true;
  });

  matched.sort(compareRulePriority);

  const selected: PromptPreferenceRule[] = [];
  let totalChars = 0;

  for (const item of matched) {
    if (selected.length >= MAX_USER_PREFERENCE_RULES) break;
    const trimmed = item.rule.trim().slice(0, MAX_USER_PREFERENCE_RULE_CHARS);
    if (!trimmed) continue;
    if (totalChars + trimmed.length > MAX_USER_PREFERENCE_TOTAL_CHARS) {
      continue;
    }
    selected.push({
      category: item.category,
      rule: trimmed,
    });
    totalChars += trimmed.length;
  }

  return selected;
}

/**
 * Pack existing stored preferences for deduplication hints during Q&A extraction.
 */
export function selectExistingPreferencesForExtraction(
  rules: readonly PreferenceRuleRecord[],
  activeProfileIds?: readonly string[],
): PromptPreferenceRule[] {
  const profileSet =
    activeProfileIds && activeProfileIds.length > 0 ? new Set(activeProfileIds) : null;

  const filtered = rules
    .filter((rule) => Boolean(rule.rule.trim()) && (!profileSet || profileSet.has(rule.profile_id)))
    .sort(compareRulePriority);

  const packed: PromptPreferenceRule[] = [];
  let totalChars = 0;
  for (const item of filtered) {
    if (packed.length >= MAX_EXISTING_PREFERENCES_FOR_EXTRACT) break;
    const trimmed = item.rule.trim().slice(0, MAX_USER_PREFERENCE_RULE_CHARS);
    if (!trimmed) continue;
    if (totalChars + trimmed.length > MAX_EXISTING_PREFERENCES_TOTAL_CHARS) {
      continue;
    }
    packed.push({ category: item.category, rule: trimmed });
    totalChars += trimmed.length;
  }
  return packed;
}

/**
 * Deterministic signature representing the exact set of active prompt rules
 * so stale-settings detection and document checkpoints stay synchronized.
 */
export function buildPersonalizationSignature(rules: readonly PromptPreferenceRule[]): string {
  if (rules.length === 0) return "";
  return rules.map((r) => `${r.category}\u001f${r.rule.trim()}`).join("\u001e");
}
