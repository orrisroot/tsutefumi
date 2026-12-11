import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_SOURCE_TEXT_CHARS, MAX_TRANSLATED_TEXT_CHARS } from "../../shared/constants.ts";
import { api } from "../api/client";
import { useI18n } from "../i18n";
import { isPrivateContext } from "../storage/historyStore";
import {
  type CreateGlossaryEntryInput,
  type CreatePreferenceRuleInput,
  personalizationStore,
} from "../storage/personalizationStore";
import type {
  ExtractedRuleCandidate,
  ExtractPreferencesStreamResult,
  GlossaryEntryRecord,
  LLMProvider,
  PreferenceRuleRecord,
  QAMessage,
  TranslationHistoryRecord,
} from "../types";
import {
  selectExistingGlossaryForExtraction,
  selectExistingPreferencesForExtraction,
} from "../utils/personalizationPrompt";
import { useLlmStreamTask } from "./useLlmStreamTask";
import { buildValidPastMessages } from "./useQaChat";

/** How an extraction was started: by the user, or from an auto-suggest banner. */
export type ExtractionOrigin = "qa_extract" | "qa_auto";

export interface SaveExtractedCandidatesResult {
  rulesSaved: number;
  glossarySaved: number;
  totalSaved: number;
}

const NOTHING_SAVED: SaveExtractedCandidatesResult = {
  rulesSaved: 0,
  glossarySaved: 0,
  totalSaved: 0,
};
const NO_CANDIDATES: ExtractedRuleCandidate[] = [];

/** The rules and glossary entries to store for the candidates the user picked. */
export function buildExtractedInputs(
  candidates: readonly ExtractedRuleCandidate[],
  options: { profileId: string; historyId: string | null; origin: ExtractionOrigin },
): { rules: CreatePreferenceRuleInput[]; glossary: CreateGlossaryEntryInput[] } {
  const { profileId, historyId, origin } = options;
  const rules: CreatePreferenceRuleInput[] = [];
  const glossary: CreateGlossaryEntryInput[] = [];

  for (const cand of candidates) {
    const provenance = {
      ...(historyId ? { history_id: historyId } : {}),
      ...(cand.reason ? { snippet: cand.reason } : {}),
    };
    if (cand.kind === "glossary") {
      glossary.push({
        profile_id: profileId,
        source_term: cand.source_term,
        target_term: cand.target_term,
        do_not_translate: cand.do_not_translate,
        case_sensitive: false,
        note: cand.note,
        scope: cand.scope,
        enabled: true,
        origin,
        provenance,
      });
    } else {
      rules.push({
        profile_id: profileId,
        category: cand.category,
        rule: cand.rule,
        applies_to: cand.applies_to,
        scope: cand.scope,
        enabled: true,
        origin,
        provenance,
      });
    }
  }
  return { rules, glossary };
}

export interface UsePreferenceExtractionParams {
  privateMode: boolean;
  currentHistoryId: string | null;
  activeProvider: LLMProvider | null;
  selectedModel: string;
  preferenceRules: readonly PreferenceRuleRecord[];
  glossaryEntries: readonly GlossaryEntryRecord[];
  activeProfileIds: readonly string[];
  resolveWritableProfileId: (requested?: string) => string;
  reloadRules: () => Promise<void>;
}

/**
 * Rules and glossary entries proposed from a record's Q&A, for the user to review and keep. The
 * proposals belong to that record: they go when another record is shown or Private Mode starts.
 */
export function usePreferenceExtraction({
  privateMode,
  currentHistoryId,
  activeProvider,
  selectedModel,
  preferenceRules,
  glossaryEntries,
  activeProfileIds,
  resolveWritableProfileId,
  reloadRules,
}: UsePreferenceExtractionParams) {
  const { locale, messages } = useI18n();
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const task = useLlmStreamTask<ExtractPreferencesStreamResult>();
  const { isRunning, run: runTask, clear: clearTask } = task;
  const [source, setSource] = useState<{ historyId: string; origin: ExtractionOrigin } | null>(
    null,
  );

  const clearExtraction = useCallback(() => {
    clearTask();
    setSource(null);
  }, [clearTask]);

  useEffect(() => {
    if (source && currentHistoryId !== source.historyId) {
      clearExtraction();
    }
  }, [currentHistoryId, source, clearExtraction]);

  useEffect(() => {
    if (privateMode) {
      clearExtraction();
    }
  }, [privateMode, clearExtraction]);

  const runExtraction = useCallback(
    async (
      targetHistory: TranslationHistoryRecord | null,
      qaMessages: readonly QAMessage[],
      options?: { origin?: ExtractionOrigin },
    ) => {
      if (!targetHistory || isPrivateContext(privateMode, targetHistory.id) || isRunning) {
        return;
      }
      const pairs = buildValidPastMessages(qaMessages);
      if (pairs.length < 2) return;

      setSource({ historyId: targetHistory.id, origin: options?.origin ?? "qa_extract" });
      const existingPreferences = selectExistingPreferencesForExtraction(
        preferenceRules,
        activeProfileIds,
      );
      const existingGlossary = selectExistingGlossaryForExtraction(
        glossaryEntries,
        activeProfileIds,
        targetHistory.source_text,
      );

      await runTask(
        (onEvent, signal) =>
          api.streamExtractPreferences(
            {
              source_text: targetHistory.source_text.slice(0, MAX_SOURCE_TEXT_CHARS),
              translated_text: targetHistory.translated_text.slice(0, MAX_TRANSLATED_TEXT_CHARS),
              source_lang: targetHistory.source_lang,
              target_lang: targetHistory.target_lang,
              tone: targetHistory.tone,
              custom_instruction: targetHistory.custom_instruction,
              qa_messages: pairs,
              existing_preferences: existingPreferences,
              existing_glossary: existingGlossary,
              include_glossary: true,
              provider_id: activeProvider?.id || targetHistory.provider_id || null,
              model: selectedModel || activeProvider?.default_model || "",
              ui_lang: locale,
            },
            onEvent,
            signal,
          ),
        messagesRef.current.personalization.extractErrorFallback,
      );
    },
    [
      privateMode,
      isRunning,
      preferenceRules,
      glossaryEntries,
      activeProfileIds,
      activeProvider,
      selectedModel,
      locale,
      runTask,
    ],
  );

  // Stores the candidates the user picked, as rules and glossary entries
  const saveExtractedCandidates = useCallback(
    async (
      candidates: readonly ExtractedRuleCandidate[],
      options?: {
        historyId?: string | null;
        profileId?: string;
        origin?: ExtractionOrigin;
      },
    ): Promise<SaveExtractedCandidatesResult> => {
      const historyId = options?.historyId ?? null;
      // Nothing is learned from a record kept out of storage
      if (isPrivateContext(privateMode, historyId) || candidates.length === 0) {
        return NOTHING_SAVED;
      }

      const inputs = buildExtractedInputs(candidates, {
        profileId: resolveWritableProfileId(options?.profileId),
        historyId,
        origin: options?.origin ?? source?.origin ?? "qa_extract",
      });

      // Rules and glossary entries live in separate transactions; always reload so the UI
      // reflects whichever half was persisted even if the other one fails.
      let savedRules: PreferenceRuleRecord[];
      let savedGlossary: GlossaryEntryRecord[];
      try {
        [savedRules, savedGlossary] = await Promise.all([
          inputs.rules.length > 0
            ? personalizationStore.addPreferenceRules(inputs.rules)
            : Promise.resolve([]),
          inputs.glossary.length > 0
            ? personalizationStore.addGlossaryEntries(inputs.glossary)
            : Promise.resolve([]),
        ]);
      } finally {
        await reloadRules();
      }

      const totalSaved = savedRules.length + savedGlossary.length;
      if (totalSaved > 0) {
        clearExtraction();
      }
      return {
        rulesSaved: savedRules.length,
        glossarySaved: savedGlossary.length,
        totalSaved,
      };
    },
    [privateMode, resolveWritableProfileId, source, reloadRules, clearExtraction],
  );

  return {
    isExtracting: isRunning,
    extractReasoning: task.reasoning,
    extractCandidates: task.result?.candidates ?? NO_CANDIDATES,
    extractError: task.error,
    extractCompleted: task.result !== null,
    runExtraction,
    stopExtraction: clearExtraction,
    clearExtraction,
    saveExtractedCandidates,
  };
}
