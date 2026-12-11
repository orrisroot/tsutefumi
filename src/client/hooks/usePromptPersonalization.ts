import { useCallback, useMemo } from "react";
import type {
  GlossaryEntryRecord,
  PreferenceRuleRecord,
  PromptGlossaryEntry,
  PromptPreferenceRule,
  TranslationHistoryRecord,
} from "../types";
import {
  buildPersonalizationSignature,
  selectApplicablePreferenceRules,
  selectMatchingGlossaryTerms,
} from "../utils/personalizationPrompt";

/** What a translation is of, which decides the rules and glossary terms that apply to it. */
export interface TranslationScope {
  sourceLang: string;
  targetLang: string;
  sourceText: string;
  tone: string;
}

const EMPTY_PROMPT_PREFERENCES: PromptPreferenceRule[] = [];
const EMPTY_PROMPT_GLOSSARY: PromptGlossaryEntry[] = [];

/** Rules and glossary entries switched on in the active profiles: the count the header shows. */
export function countEnabledItems(
  rules: readonly PreferenceRuleRecord[],
  glossary: readonly GlossaryEntryRecord[],
  activeProfileIds: readonly string[],
): number {
  const activeSet = new Set(activeProfileIds);
  const count = (items: readonly { enabled: boolean; profile_id: string }[]) =>
    items.filter((item) => item.enabled && activeSet.has(item.profile_id)).length;
  return count(rules) + count(glossary);
}

export interface UsePromptPersonalizationParams {
  preferenceRules: readonly PreferenceRuleRecord[];
  glossaryEntries: readonly GlossaryEntryRecord[];
  activeProfileIds: readonly string[];
  /** Personalization is switched on and Private Mode is off. */
  active: boolean;
  /** The rules are still loading, so a signature computed now would not be the real one. */
  loadingRules: boolean;
  /** The record the Q&A is about. */
  currentHistory: TranslationHistoryRecord | null;
}

/**
 * The rules and glossary terms that go into requests: chosen per translation, and for the Q&A
 * from the record it is about. The signatures tell when a shown result was made with rules that
 * have changed since.
 */
export function usePromptPersonalization({
  preferenceRules,
  glossaryEntries,
  activeProfileIds,
  active,
  loadingRules,
  currentHistory,
}: UsePromptPersonalizationParams) {
  const resolveTranslatePreferences = useCallback(
    (params: TranslationScope) =>
      selectApplicablePreferenceRules({
        rules: preferenceRules,
        activeProfileIds,
        target: "translate",
        sourceLang: params.sourceLang,
        targetLang: params.targetLang,
        sourceText: params.sourceText,
        tone: params.tone,
        enabled: active,
      }),
    [preferenceRules, activeProfileIds, active],
  );

  const resolveTranslateGlossary = useCallback(
    (params: TranslationScope) =>
      selectMatchingGlossaryTerms({
        entries: glossaryEntries,
        activeProfileIds,
        sourceLang: params.sourceLang,
        targetLang: params.targetLang,
        sourceText: params.sourceText,
        tone: params.tone,
        enabled: active,
      }),
    [glossaryEntries, activeProfileIds, active],
  );

  const computeTranslatePersonalizationSignature = useCallback(
    (params: TranslationScope) =>
      buildPersonalizationSignature(
        resolveTranslatePreferences(params),
        resolveTranslateGlossary(params),
      ),
    [resolveTranslatePreferences, resolveTranslateGlossary],
  );

  const computeHistoryPersonalizationSignature = useCallback(
    (params: TranslationScope) =>
      loadingRules ? undefined : computeTranslatePersonalizationSignature(params),
    [loadingRules, computeTranslatePersonalizationSignature],
  );

  // Derive Q&A preferences & glossary strictly from currentHistory so typing in sourceText never
  // invalidates QAPanel's React.memo boundary.
  const activeQaPreferences = useMemo(() => {
    if (!currentHistory) return EMPTY_PROMPT_PREFERENCES;
    return selectApplicablePreferenceRules({
      rules: preferenceRules,
      activeProfileIds,
      target: "qa",
      sourceLang: currentHistory.source_lang,
      targetLang: currentHistory.target_lang,
      sourceText: currentHistory.source_text,
      tone: currentHistory.tone,
      enabled: active,
    });
  }, [currentHistory, preferenceRules, activeProfileIds, active]);

  const activeQaGlossary = useMemo(() => {
    if (!currentHistory) return EMPTY_PROMPT_GLOSSARY;
    return selectMatchingGlossaryTerms({
      entries: glossaryEntries,
      activeProfileIds,
      sourceLang: currentHistory.source_lang,
      targetLang: currentHistory.target_lang,
      sourceText: currentHistory.source_text,
      tone: currentHistory.tone,
      enabled: active,
    });
  }, [currentHistory, glossaryEntries, activeProfileIds, active]);

  const enabledPersonalizationItemCount = useMemo(
    () => countEnabledItems(preferenceRules, glossaryEntries, activeProfileIds),
    [preferenceRules, glossaryEntries, activeProfileIds],
  );

  return {
    resolveTranslatePreferences,
    resolveTranslateGlossary,
    computeTranslatePersonalizationSignature,
    computeHistoryPersonalizationSignature,
    activeQaPreferences,
    activeQaGlossary,
    enabledPersonalizationItemCount,
  };
}
