import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_PROFILE_ID,
  MAX_PERSONALIZATION_IMPORT_BYTES,
  MAX_SOURCE_TEXT_CHARS,
  MAX_TRANSLATED_TEXT_CHARS,
} from "../../shared/constants.ts";
import { api } from "../api/client";
import { useI18n } from "../i18n";
import { isPrivateHistoryId } from "../storage/historyStore";
import {
  type CreatePreferenceRuleInput,
  type ImportBundleResult,
  personalizationStore,
  type UpsertPreferenceRuleInput,
} from "../storage/personalizationStore";
import type {
  ExtractedPreferenceCandidate,
  ExtractPreferencesStreamResult,
  LLMProvider,
  PreferenceRuleRecord,
  QAMessage,
  RuleProfileRecord,
  TranslationHistoryRecord,
} from "../types";
import { triggerBlobDownload } from "../utils/download";
import { selectExistingPreferencesForExtraction } from "../utils/personalizationPrompt";
import {
  loadPersonalizationEnabledPreference,
  STORAGE_KEYS,
  savePersonalizationEnabledPreference,
} from "../utils/preferences";
import { createRafBatcher } from "../utils/rafBatch";
import { buildValidPastMessages } from "./useQaChat";

export interface UsePersonalizationParams {
  activeProvider: LLMProvider | null;
  selectedModel: string;
  privateMode: boolean;
  currentHistoryId: string | null;
}

export function usePersonalization({
  activeProvider,
  selectedModel,
  privateMode,
  currentHistoryId,
}: UsePersonalizationParams) {
  const { locale, messages } = useI18n();
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const [profiles, setProfiles] = useState<RuleProfileRecord[]>([]);
  const [activeProfileIds, setActiveProfileIds] = useState<string[]>([DEFAULT_PROFILE_ID]);
  const [preferenceRules, setPreferenceRules] = useState<PreferenceRuleRecord[]>([]);
  const [loadingRules, setLoadingRules] = useState(true);
  const [usingMemoryFallback, setUsingMemoryFallback] = useState(false);
  const [personalizationEnabled, setPersonalizationEnabled] = useState<boolean>(() =>
    loadPersonalizationEnabledPreference(),
  );

  // Q&A extraction state (inline panel)
  const [isExtracting, setIsExtracting] = useState(false);
  const [extractReasoning, setExtractReasoning] = useState("");
  const [extractCandidates, setExtractCandidates] = useState<ExtractedPreferenceCandidate[]>([]);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [extractCompleted, setExtractCompleted] = useState(false);
  const [extractHistoryId, setExtractHistoryId] = useState<string | null>(null);

  const extractAbortRef = useRef<AbortController | null>(null);
  const reloadSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const reloadRules = useCallback(async () => {
    const seq = ++reloadSeqRef.current;
    try {
      const [loadedProfiles, activeIds, loadedRules] = await Promise.all([
        personalizationStore.listProfiles(),
        personalizationStore.getActiveProfileIds(),
        personalizationStore.listPreferenceRules(),
      ]);
      if (!mountedRef.current || seq !== reloadSeqRef.current) return;
      setProfiles(loadedProfiles);
      setActiveProfileIds(activeIds);
      setPreferenceRules(loadedRules);
      setUsingMemoryFallback(personalizationStore.isUsingMemoryFallback());
    } catch {
      // Keep current state safely on storage errors
    } finally {
      if (mountedRef.current && seq === reloadSeqRef.current) {
        setLoadingRules(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void reloadRules();
    const unsubStore = personalizationStore.subscribe(() => {
      void reloadRules();
    });

    const handleStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEYS.personalizationEnabled || event.key === null) {
        setPersonalizationEnabled(loadPersonalizationEnabledPreference());
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("storage", handleStorage);
    }

    return () => {
      mountedRef.current = false;
      unsubStore();
      if (typeof window !== "undefined") {
        window.removeEventListener("storage", handleStorage);
      }
    };
  }, [reloadRules]);

  useEffect(() => {
    if (!privateMode) {
      savePersonalizationEnabledPreference(personalizationEnabled);
    }
  }, [personalizationEnabled, privateMode]);

  useEffect(() => {
    return () => {
      extractAbortRef.current?.abort();
      extractAbortRef.current = null;
    };
  }, []);

  const clearExtraction = useCallback(() => {
    extractAbortRef.current?.abort();
    extractAbortRef.current = null;
    setIsExtracting(false);
    setExtractReasoning("");
    setExtractCandidates([]);
    setExtractError(null);
    setExtractCompleted(false);
    setExtractHistoryId(null);
  }, []);

  // Reset inline extraction card when switching translation history or enabling Private Mode
  useEffect(() => {
    if (extractHistoryId && currentHistoryId !== extractHistoryId) {
      clearExtraction();
    }
  }, [currentHistoryId, extractHistoryId, clearExtraction]);

  useEffect(() => {
    if (privateMode) {
      clearExtraction();
    }
  }, [privateMode, clearExtraction]);

  const stopExtraction = useCallback(() => {
    clearExtraction();
  }, [clearExtraction]);

  const togglePersonalizationEnabled = useCallback(() => {
    setPersonalizationEnabled((prev) => !prev);
  }, []);

  const addRule = useCallback(
    async (input: CreatePreferenceRuleInput): Promise<PreferenceRuleRecord | null> => {
      if (privateMode) return null;
      const saved = await personalizationStore.upsertPreferenceRule({
        ...input,
        profile_id: input.profile_id ?? activeProfileIds[0] ?? DEFAULT_PROFILE_ID,
      });
      await reloadRules();
      return saved;
    },
    [privateMode, activeProfileIds, reloadRules],
  );

  const updateRule = useCallback(
    async (input: UpsertPreferenceRuleInput): Promise<PreferenceRuleRecord | null> => {
      if (privateMode) return null;
      const saved = await personalizationStore.upsertPreferenceRule(input);
      await reloadRules();
      return saved;
    },
    [privateMode, reloadRules],
  );

  const toggleRule = useCallback(
    async (id: string, enabled: boolean): Promise<void> => {
      if (privateMode) return;
      await personalizationStore.togglePreferenceRule(id, enabled);
      await reloadRules();
    },
    [privateMode, reloadRules],
  );

  const deleteRule = useCallback(
    async (id: string): Promise<void> => {
      if (privateMode) return;
      await personalizationStore.deletePreferenceRule(id);
      await reloadRules();
    },
    [privateMode, reloadRules],
  );

  const clearRules = useCallback(async (): Promise<void> => {
    if (privateMode) return;
    await personalizationStore.clearPreferenceRules({ profileIds: activeProfileIds });
    await reloadRules();
  }, [privateMode, activeProfileIds, reloadRules]);

  const saveExtractedCandidates = useCallback(
    async (
      candidates: readonly ExtractedPreferenceCandidate[],
      historyId?: string | null,
    ): Promise<PreferenceRuleRecord[]> => {
      if (privateMode || isPrivateHistoryId(historyId) || candidates.length === 0) return [];
      const profileId = activeProfileIds[0] ?? DEFAULT_PROFILE_ID;
      const safeHistoryId = historyId && !isPrivateHistoryId(historyId) ? historyId : null;
      const created = await personalizationStore.addPreferenceRules(
        candidates.map((cand) => ({
          profile_id: profileId,
          category: cand.category,
          rule: cand.rule,
          applies_to: cand.applies_to,
          scope: cand.scope,
          enabled: true,
          origin: "qa_extract",
          provenance: {
            ...(safeHistoryId ? { history_id: safeHistoryId } : {}),
            ...(cand.reason ? { snippet: cand.reason } : {}),
          },
        })),
      );
      await reloadRules();
      if (created.length > 0) {
        clearExtraction();
      }
      return created;
    },
    [privateMode, activeProfileIds, reloadRules, clearExtraction],
  );

  const exportBundle = useCallback(async (): Promise<void> => {
    const bundle = await personalizationStore.exportBundle();
    const dateStamp = new Date().toISOString().slice(0, 10);
    triggerBlobDownload({
      data: `${JSON.stringify(bundle, null, 2)}\n`,
      mimeType: "application/json;charset=utf-8",
      filename: `tsutefumi-personalization-${dateStamp}.json`,
    });
  }, []);

  const importBundleFromText = useCallback(
    async (rawText: string, mode: "merge" | "replace" = "merge"): Promise<ImportBundleResult> => {
      if (privateMode) {
        throw new Error(messagesRef.current.personalization.privateModeReadOnly);
      }
      if (rawText.length > MAX_PERSONALIZATION_IMPORT_BYTES) {
        throw new Error(messagesRef.current.personalization.importTooLarge);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        throw new Error(messagesRef.current.personalization.importInvalidJson);
      }
      const result = await personalizationStore.importBundle(parsed, { mode });
      await reloadRules();
      return result;
    },
    [privateMode, reloadRules],
  );

  const runExtraction = useCallback(
    async (targetHistory: TranslationHistoryRecord | null, qaMessages: readonly QAMessage[]) => {
      if (!targetHistory || privateMode || isPrivateHistoryId(targetHistory.id) || isExtracting) {
        return;
      }
      const pairs = buildValidPastMessages(qaMessages);
      if (pairs.length < 2) return;

      extractAbortRef.current?.abort();
      const controller = new AbortController();
      extractAbortRef.current = controller;

      setIsExtracting(true);
      setExtractReasoning("");
      setExtractCandidates([]);
      setExtractError(null);
      setExtractCompleted(false);
      setExtractHistoryId(targetHistory.id);

      let reasoningBuffer = "";
      const reasoningBatcher = createRafBatcher<string>((next) => {
        if (!controller.signal.aborted) {
          setExtractReasoning(next);
        }
      });

      let completedResult: ExtractPreferencesStreamResult | null = null;
      let receivedErrorEvent = false;
      const existingPreferences = selectExistingPreferencesForExtraction(
        preferenceRules,
        activeProfileIds,
      );

      try {
        await api.streamExtractPreferences(
          {
            source_text: targetHistory.source_text.slice(0, MAX_SOURCE_TEXT_CHARS),
            translated_text: targetHistory.translated_text.slice(0, MAX_TRANSLATED_TEXT_CHARS),
            source_lang: targetHistory.source_lang,
            target_lang: targetHistory.target_lang,
            tone: targetHistory.tone,
            custom_instruction: targetHistory.custom_instruction,
            qa_messages: pairs,
            existing_preferences: existingPreferences,
            include_glossary: false,
            provider_id: activeProvider?.id || targetHistory.provider_id || null,
            model: selectedModel || activeProvider?.default_model || "",
            ui_lang: locale,
          },
          (event) => {
            if (controller.signal.aborted) return;
            switch (event.type) {
              case "reasoning":
                reasoningBuffer += event.delta;
                reasoningBatcher.schedule(reasoningBuffer);
                break;
              case "promote_to_reasoning":
                reasoningBuffer = event.delta
                  ? `${reasoningBuffer}${event.delta}`
                  : reasoningBuffer;
                reasoningBatcher.schedule(reasoningBuffer);
                break;
              case "done":
                reasoningBatcher.cancel();
                completedResult = event.result;
                break;
              case "error":
                reasoningBatcher.cancel();
                receivedErrorEvent = true;
                setExtractError(event.message);
                break;
            }
          },
          controller.signal,
        );

        if (completedResult && !controller.signal.aborted) {
          const result: ExtractPreferencesStreamResult = completedResult;
          const prefCandidates = result.candidates.filter(
            (item): item is ExtractedPreferenceCandidate => item.kind === "preference",
          );
          setExtractReasoning(result.reasoning_text);
          setExtractCandidates(prefCandidates);
          setExtractCompleted(true);
        } else if (!receivedErrorEvent && !controller.signal.aborted) {
          // Handle truncated/EOF stream closing cleanly without a `done` or `error` event.
          setExtractError(messagesRef.current.personalization.extractErrorFallback);
        }
      } catch (err) {
        if (
          !controller.signal.aborted &&
          !(err instanceof DOMException && err.name === "AbortError")
        ) {
          setExtractError(
            err instanceof Error
              ? err.message
              : messagesRef.current.personalization.extractErrorFallback,
          );
        }
      } finally {
        reasoningBatcher.cancel();
        if (extractAbortRef.current === controller) {
          extractAbortRef.current = null;
          setIsExtracting(false);
        }
      }
    },
    [
      privateMode,
      isExtracting,
      preferenceRules,
      activeProfileIds,
      activeProvider,
      selectedModel,
      locale,
    ],
  );

  return {
    profiles,
    activeProfileIds,
    preferenceRules,
    loadingRules,
    usingMemoryFallback,
    personalizationEnabled,
    togglePersonalizationEnabled,
    reloadRules,
    addRule,
    updateRule,
    toggleRule,
    deleteRule,
    clearRules,
    saveExtractedCandidates,
    exportBundle,
    importBundleFromText,
    isExtracting,
    extractReasoning,
    extractCandidates,
    extractError,
    extractCompleted,
    extractHistoryId,
    runExtraction,
    stopExtraction,
    clearExtraction,
  };
}
