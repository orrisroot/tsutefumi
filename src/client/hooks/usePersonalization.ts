import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_PROFILE_ID,
  MAX_CONSOLIDATE_INPUT_RULES,
  MAX_CONSOLIDATE_TOTAL_CHARS,
  MAX_PERSONALIZATION_IMPORT_BYTES,
  MAX_SOURCE_TEXT_CHARS,
  MAX_TRANSLATED_TEXT_CHARS,
} from "../../shared/constants.ts";
import { api } from "../api/client";
import { useI18n } from "../i18n";
import { isPrivateHistoryId } from "../storage/historyStore";
import {
  type ApplyConsolidationGroupInput,
  type ConsolidatePreferenceRulesResult,
  type CreateGlossaryEntryInput,
  type CreatePreferenceRuleInput,
  type ImportBundleResult,
  personalizationStore,
  type UpsertGlossaryEntryInput,
  type UpsertPreferenceRuleInput,
  type UpsertProfileInput,
} from "../storage/personalizationStore";
import type {
  AutoSuggestConfig,
  ConsolidatedRuleGroup,
  ConsolidatePreferencesStreamResult,
  ConsolidateRuleInput,
  ExtractedRuleCandidate,
  ExtractPreferencesStreamResult,
  GlossaryEntryRecord,
  LLMProvider,
  PreferenceRuleRecord,
  QAMessage,
  RuleProfileRecord,
  TranslationHistoryRecord,
} from "../types";
import { triggerBlobDownload } from "../utils/download";
import { formatGlossaryAsCsv, parseGlossaryCsv } from "../utils/glossaryCsv";
import {
  selectExistingGlossaryForExtraction,
  selectExistingPreferencesForExtraction,
} from "../utils/personalizationPrompt";
import {
  loadPersonalizationEnabledPreference,
  STORAGE_KEYS,
  savePersonalizationEnabledPreference,
} from "../utils/preferences";
import {
  AUTO_SUGGEST_CONFIG_META_KEY,
  appendDismissedSuggestion,
  DISMISSED_SUGGESTIONS_META_KEY,
  normalizeDismissedSuggestions,
} from "../utils/qaAutoSuggest";
import { createRafBatcher } from "../utils/rafBatch";
import { buildValidPastMessages } from "./useQaChat";

export interface UsePersonalizationParams {
  activeProvider: LLMProvider | null;
  selectedModel: string;
  privateMode: boolean;
  currentHistoryId: string | null;
}

export interface SaveExtractedCandidatesResult {
  rulesSaved: number;
  glossarySaved: number;
  totalSaved: number;
}

export interface ImportGlossaryCsvOptions {
  profileId?: string;
  sourceLang?: string | null;
  targetLang?: string | null;
}

/** Profile management operations (no-ops in Private Mode). */
export interface ProfileActions {
  add: (input: UpsertProfileInput) => Promise<RuleProfileRecord | null>;
  update: (input: UpsertProfileInput) => Promise<RuleProfileRecord | null>;
  remove: (id: string) => Promise<boolean>;
  toggleActive: (id: string) => Promise<void>;
}

/** Preference rule CRUD operations (no-ops in Private Mode). */
export interface PreferenceRuleActions {
  add: (input: CreatePreferenceRuleInput) => Promise<PreferenceRuleRecord | null>;
  update: (input: UpsertPreferenceRuleInput) => Promise<PreferenceRuleRecord | null>;
  toggle: (id: string, enabled: boolean) => Promise<void>;
  remove: (id: string) => Promise<void>;
  clear: (profileIds?: readonly string[]) => Promise<void>;
}

/** Glossary CRUD and CSV import/export operations (writes are no-ops in Private Mode). */
export interface GlossaryActions {
  add: (input: CreateGlossaryEntryInput) => Promise<GlossaryEntryRecord | null>;
  update: (input: UpsertGlossaryEntryInput) => Promise<GlossaryEntryRecord | null>;
  toggle: (id: string, enabled: boolean) => Promise<void>;
  remove: (id: string) => Promise<void>;
  clear: (profileIds?: readonly string[]) => Promise<void>;
  exportCsv: (profileIds?: readonly string[]) => Promise<void>;
  importCsv: (
    rawText: string,
    options?: ImportGlossaryCsvOptions,
  ) => Promise<ImportGlossaryCsvResult>;
}

/** Full JSON backup export / import. */
export interface BackupActions {
  exportJson: () => Promise<void>;
  importJson: (rawText: string, mode: "merge" | "replace") => Promise<ImportBundleResult>;
}

/** State and operations of the AI rule consolidation flow. */
export interface ConsolidationController {
  isRunning: boolean;
  reasoning: string;
  groups: readonly ConsolidatedRuleGroup[];
  error: string | null;
  completed: boolean;
  run: (profileId?: string) => void;
  stop: () => void;
  clear: () => void;
  apply: (
    groups: readonly ApplyConsolidationGroupInput[],
  ) => Promise<ConsolidatePreferenceRulesResult>;
}

export interface ImportGlossaryCsvResult {
  imported: number;
  skipped: number;
  /** Subset of `skipped`: rows with an unsupported language code. */
  invalidLanguage: number;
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
  const [glossaryEntries, setGlossaryEntries] = useState<GlossaryEntryRecord[]>([]);
  const [autoSuggestEnabled, setAutoSuggestEnabledState] = useState(false);
  const [dismissedSuggestions, setDismissedSuggestions] = useState<string[]>([]);
  const [loadingRules, setLoadingRules] = useState(true);
  const [usingMemoryFallback, setUsingMemoryFallback] = useState(false);
  const [personalizationEnabled, setPersonalizationEnabled] = useState<boolean>(() =>
    loadPersonalizationEnabledPreference(),
  );

  // Q&A extraction state (inline panel — handles both preferences & glossary candidates)
  const [isExtracting, setIsExtracting] = useState(false);
  const [extractReasoning, setExtractReasoning] = useState("");
  const [extractCandidates, setExtractCandidates] = useState<ExtractedRuleCandidate[]>([]);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [extractCompleted, setExtractCompleted] = useState(false);
  const [extractHistoryId, setExtractHistoryId] = useState<string | null>(null);
  const [extractOrigin, setExtractOrigin] = useState<"qa_extract" | "qa_auto">("qa_extract");

  // AI rule consolidation state (in PersonalizationModal Rules tab)
  const [isConsolidating, setIsConsolidating] = useState(false);
  const [consolidateReasoning, setConsolidateReasoning] = useState("");
  const [consolidateGroups, setConsolidateGroups] = useState<ConsolidatedRuleGroup[]>([]);
  const [consolidateError, setConsolidateError] = useState<string | null>(null);
  const [consolidateCompleted, setConsolidateCompleted] = useState(false);

  const extractAbortRef = useRef<AbortController | null>(null);
  const consolidateAbortRef = useRef<AbortController | null>(null);
  // `updated_at` of each rule sent for analysis, so applying a stale proposal is refused.
  const consolidateSnapshotRef = useRef<ReadonlyMap<string, string>>(new Map());
  const reloadSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const reloadRules = useCallback(async () => {
    const seq = ++reloadSeqRef.current;
    try {
      const [loadedProfiles, activeIds, loadedRules, loadedGlossary, autoConfig, rawDismissed] =
        await Promise.all([
          personalizationStore.listProfiles(),
          personalizationStore.getActiveProfileIds(),
          personalizationStore.listPreferenceRules(),
          personalizationStore.listGlossaryEntries(),
          personalizationStore.getMeta<AutoSuggestConfig>(AUTO_SUGGEST_CONFIG_META_KEY),
          personalizationStore.getMeta<unknown>(DISMISSED_SUGGESTIONS_META_KEY),
        ]);
      if (!mountedRef.current || seq !== reloadSeqRef.current) return;
      setProfiles(loadedProfiles);
      setActiveProfileIds(activeIds);
      setPreferenceRules(loadedRules);
      setGlossaryEntries(loadedGlossary);
      setAutoSuggestEnabledState(Boolean(autoConfig?.enabled));
      setDismissedSuggestions(normalizeDismissedSuggestions(rawDismissed));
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
      consolidateAbortRef.current?.abort();
      consolidateAbortRef.current = null;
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
    setExtractOrigin("qa_extract");
  }, []);

  const clearConsolidation = useCallback(() => {
    consolidateAbortRef.current?.abort();
    consolidateAbortRef.current = null;
    setIsConsolidating(false);
    setConsolidateReasoning("");
    setConsolidateGroups([]);
    setConsolidateError(null);
    setConsolidateCompleted(false);
    consolidateSnapshotRef.current = new Map();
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
      clearConsolidation();
    }
  }, [privateMode, clearExtraction, clearConsolidation]);

  const stopExtraction = useCallback(() => {
    clearExtraction();
  }, [clearExtraction]);

  const stopConsolidation = useCallback(() => {
    clearConsolidation();
  }, [clearConsolidation]);

  const resolveWritableProfileId = useCallback(
    (requested?: string): string => {
      const writableById = new Map(profiles.map((p) => [p.id, !p.read_only]));
      if (requested && writableById.get(requested) !== false) {
        return requested;
      }
      for (const id of activeProfileIds) {
        if (writableById.get(id) !== false) {
          return id;
        }
      }
      return DEFAULT_PROFILE_ID;
    },
    [profiles, activeProfileIds],
  );

  const togglePersonalizationEnabled = useCallback(() => {
    setPersonalizationEnabled((prev) => !prev);
  }, []);

  // Profile management
  const addProfile = useCallback(
    async (input: UpsertProfileInput): Promise<RuleProfileRecord | null> => {
      if (privateMode) return null;
      const saved = await personalizationStore.upsertProfile({
        ...input,
        sort_order: input.sort_order ?? profiles.length,
      });
      if (!activeProfileIds.includes(saved.id)) {
        await personalizationStore.setActiveProfileIds([...activeProfileIds, saved.id]);
      }
      await reloadRules();
      return saved;
    },
    [privateMode, profiles.length, activeProfileIds, reloadRules],
  );

  const updateProfile = useCallback(
    async (input: UpsertProfileInput): Promise<RuleProfileRecord | null> => {
      if (privateMode) return null;
      const saved = await personalizationStore.upsertProfile(input);
      await reloadRules();
      return saved;
    },
    [privateMode, reloadRules],
  );

  const deleteProfile = useCallback(
    async (id: string): Promise<boolean> => {
      if (privateMode) return false;
      const deleted = await personalizationStore.deleteProfile(id);
      if (deleted) {
        clearConsolidation();
        await reloadRules();
      }
      return deleted;
    },
    [privateMode, clearConsolidation, reloadRules],
  );

  const toggleActiveProfile = useCallback(
    async (profileId: string): Promise<void> => {
      if (privateMode) return;
      const isCurrentlyActive = activeProfileIds.includes(profileId);
      if (isCurrentlyActive && activeProfileIds.length <= 1) {
        // Keep at least one profile active so personalization remains predictable.
        return;
      }
      const nextIds = isCurrentlyActive
        ? activeProfileIds.filter((id) => id !== profileId)
        : [...activeProfileIds, profileId];
      await personalizationStore.setActiveProfileIds(nextIds);
      await reloadRules();
    },
    [privateMode, activeProfileIds, reloadRules],
  );

  // Preference rules CRUD
  const addRule = useCallback(
    async (input: CreatePreferenceRuleInput): Promise<PreferenceRuleRecord | null> => {
      if (privateMode) return null;
      const saved = await personalizationStore.upsertPreferenceRule({
        ...input,
        profile_id: resolveWritableProfileId(input.profile_id),
      });
      await reloadRules();
      return saved;
    },
    [privateMode, resolveWritableProfileId, reloadRules],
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

  const clearRules = useCallback(
    async (profileIds?: readonly string[]): Promise<void> => {
      if (privateMode) return;
      await personalizationStore.clearPreferenceRules({
        profileIds: profileIds && profileIds.length > 0 ? profileIds : activeProfileIds,
      });
      clearConsolidation();
      await reloadRules();
    },
    [privateMode, activeProfileIds, clearConsolidation, reloadRules],
  );

  // Glossary CRUD & CSV import/export
  const addGlossaryEntry = useCallback(
    async (input: CreateGlossaryEntryInput): Promise<GlossaryEntryRecord | null> => {
      if (privateMode) return null;
      const saved = await personalizationStore.upsertGlossaryEntry({
        ...input,
        profile_id: resolveWritableProfileId(input.profile_id),
      });
      await reloadRules();
      return saved;
    },
    [privateMode, resolveWritableProfileId, reloadRules],
  );

  const updateGlossaryEntry = useCallback(
    async (input: UpsertGlossaryEntryInput): Promise<GlossaryEntryRecord | null> => {
      if (privateMode) return null;
      const saved = await personalizationStore.upsertGlossaryEntry(input);
      await reloadRules();
      return saved;
    },
    [privateMode, reloadRules],
  );

  const toggleGlossaryEntry = useCallback(
    async (id: string, enabled: boolean): Promise<void> => {
      if (privateMode) return;
      await personalizationStore.toggleGlossaryEntry(id, enabled);
      await reloadRules();
    },
    [privateMode, reloadRules],
  );

  const deleteGlossaryEntry = useCallback(
    async (id: string): Promise<void> => {
      if (privateMode) return;
      await personalizationStore.deleteGlossaryEntry(id);
      await reloadRules();
    },
    [privateMode, reloadRules],
  );

  const clearGlossaryEntries = useCallback(
    async (profileIds?: readonly string[]): Promise<void> => {
      if (privateMode) return;
      await personalizationStore.clearGlossaryEntries({
        profileIds: profileIds && profileIds.length > 0 ? profileIds : activeProfileIds,
      });
      await reloadRules();
    },
    [privateMode, activeProfileIds, reloadRules],
  );

  const exportGlossaryCsv = useCallback(async (profileIds?: readonly string[]): Promise<void> => {
    const list = await personalizationStore.listGlossaryEntries(
      profileIds && profileIds.length > 0 ? { profileIds } : undefined,
    );
    const csv = formatGlossaryAsCsv(list);
    const dateStamp = new Date().toISOString().slice(0, 10);
    triggerBlobDownload({
      data: csv,
      mimeType: "text/csv;charset=utf-8",
      filename: `tsutefumi-glossary-${dateStamp}.csv`,
    });
  }, []);

  const importGlossaryCsvFromText = useCallback(
    async (
      rawText: string,
      options?: ImportGlossaryCsvOptions,
    ): Promise<ImportGlossaryCsvResult> => {
      if (privateMode) {
        throw new Error(messagesRef.current.personalization.privateModeReadOnly);
      }
      if (rawText.length > MAX_PERSONALIZATION_IMPORT_BYTES) {
        throw new Error(messagesRef.current.personalization.importTooLarge);
      }
      const targetProfileId = resolveWritableProfileId(options?.profileId);
      const parsed = parseGlossaryCsv(rawText, {
        profileId: targetProfileId,
        sourceLang: options?.sourceLang ?? null,
        targetLang: options?.targetLang ?? null,
      });
      const added = await personalizationStore.addGlossaryEntries(parsed.entries);
      await reloadRules();
      const dedupedOrCapped = parsed.entries.length - added.length;
      return {
        imported: added.length,
        skipped: parsed.skipped + dedupedOrCapped,
        invalidLanguage: parsed.invalidLanguage,
      };
    },
    [privateMode, resolveWritableProfileId, reloadRules],
  );

  // Opt-in auto-suggest config & dismissals
  const setAutoSuggestEnabled = useCallback(
    async (enabled: boolean): Promise<void> => {
      if (privateMode) return;
      const next: AutoSuggestConfig = { enabled };
      await personalizationStore.setMeta(AUTO_SUGGEST_CONFIG_META_KEY, next);
      await reloadRules();
    },
    [privateMode, reloadRules],
  );

  const dismissAutoSuggestKey = useCallback(
    async (key: string): Promise<void> => {
      if (privateMode || !key.trim()) return;
      const next = appendDismissedSuggestion(dismissedSuggestions, key);
      setDismissedSuggestions(next);
      await personalizationStore.setMeta(DISMISSED_SUGGESTIONS_META_KEY, next);
    },
    [privateMode, dismissedSuggestions],
  );

  // Save unified extracted candidates (both preferences and glossary entries)
  const saveExtractedCandidates = useCallback(
    async (
      candidates: readonly ExtractedRuleCandidate[],
      options?: {
        historyId?: string | null;
        profileId?: string;
        origin?: "qa_extract" | "qa_auto";
      },
    ): Promise<SaveExtractedCandidatesResult> => {
      const historyId = options?.historyId ?? null;
      if (privateMode || isPrivateHistoryId(historyId) || candidates.length === 0) {
        return { rulesSaved: 0, glossarySaved: 0, totalSaved: 0 };
      }

      const profileId = resolveWritableProfileId(options?.profileId);
      const safeHistoryId = historyId && !isPrivateHistoryId(historyId) ? historyId : null;
      const resolvedOrigin = options?.origin ?? extractOrigin;

      const prefInputs: CreatePreferenceRuleInput[] = [];
      const glossaryInputs: CreateGlossaryEntryInput[] = [];

      for (const cand of candidates) {
        const provenance = {
          ...(safeHistoryId ? { history_id: safeHistoryId } : {}),
          ...(cand.reason ? { snippet: cand.reason } : {}),
        };
        if (cand.kind === "glossary") {
          glossaryInputs.push({
            profile_id: profileId,
            source_term: cand.source_term,
            target_term: cand.target_term,
            do_not_translate: cand.do_not_translate,
            case_sensitive: false,
            note: cand.note,
            scope: cand.scope,
            enabled: true,
            origin: resolvedOrigin,
            provenance,
          });
        } else {
          prefInputs.push({
            profile_id: profileId,
            category: cand.category,
            rule: cand.rule,
            applies_to: cand.applies_to,
            scope: cand.scope,
            enabled: true,
            origin: resolvedOrigin,
            provenance,
          });
        }
      }

      // Rules and glossary entries live in separate transactions; always reload so the UI
      // reflects whichever half was persisted even if the other one fails.
      let savedRules: PreferenceRuleRecord[];
      let savedGlossary: GlossaryEntryRecord[];
      try {
        [savedRules, savedGlossary] = await Promise.all([
          prefInputs.length > 0
            ? personalizationStore.addPreferenceRules(prefInputs)
            : Promise.resolve([]),
          glossaryInputs.length > 0
            ? personalizationStore.addGlossaryEntries(glossaryInputs)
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
    [privateMode, resolveWritableProfileId, extractOrigin, reloadRules, clearExtraction],
  );

  // Full JSON bundle export / import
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
      clearConsolidation();
      await reloadRules();
      return result;
    },
    [privateMode, clearConsolidation, reloadRules],
  );

  // Q&A extraction stream (now includes glossary candidates too)
  const runExtraction = useCallback(
    async (
      targetHistory: TranslationHistoryRecord | null,
      qaMessages: readonly QAMessage[],
      options?: { origin?: "qa_extract" | "qa_auto" },
    ) => {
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
      setExtractOrigin(options?.origin ?? "qa_extract");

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
      const existingGlossary = selectExistingGlossaryForExtraction(
        glossaryEntries,
        activeProfileIds,
        targetHistory.source_text,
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
            existing_glossary: existingGlossary,
            include_glossary: true,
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
          setExtractReasoning(result.reasoning_text);
          setExtractCandidates(result.candidates);
          setExtractCompleted(true);
        } else if (!receivedErrorEvent && !controller.signal.aborted) {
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
      glossaryEntries,
      activeProfileIds,
      activeProvider,
      selectedModel,
      locale,
    ],
  );

  // AI rule consolidation stream (within a single writable profile)
  const runConsolidation = useCallback(
    async (profileId?: string) => {
      if (privateMode || isConsolidating || !activeProvider) return;
      const targetProfileId = resolveWritableProfileId(profileId);
      // Disabled rules are intentionally inactive; merging them would revive their guidance.
      const profileRules = preferenceRules.filter(
        (r) => r.profile_id === targetProfileId && r.enabled,
      );
      if (profileRules.length < 2) return;

      const packedRules: ConsolidateRuleInput[] = [];
      const snapshot = new Map<string, string>();
      let totalChars = 0;
      for (const item of profileRules) {
        if (packedRules.length >= MAX_CONSOLIDATE_INPUT_RULES) break;
        if (totalChars + item.rule.length > MAX_CONSOLIDATE_TOTAL_CHARS) continue;
        packedRules.push({
          id: item.id,
          category: item.category,
          rule: item.rule,
          applies_to: item.applies_to,
          scope: item.scope,
        });
        snapshot.set(item.id, item.updated_at);
        totalChars += item.rule.length;
      }
      if (packedRules.length < 2) return;
      consolidateSnapshotRef.current = snapshot;

      consolidateAbortRef.current?.abort();
      const controller = new AbortController();
      consolidateAbortRef.current = controller;

      setIsConsolidating(true);
      setConsolidateReasoning("");
      setConsolidateGroups([]);
      setConsolidateError(null);
      setConsolidateCompleted(false);

      let reasoningBuffer = "";
      const reasoningBatcher = createRafBatcher<string>((next) => {
        if (!controller.signal.aborted) {
          setConsolidateReasoning(next);
        }
      });

      let completedResult: ConsolidatePreferencesStreamResult | null = null;
      let receivedErrorEvent = false;

      try {
        await api.streamConsolidatePreferences(
          {
            rules: packedRules,
            provider_id: activeProvider.id,
            model: selectedModel || activeProvider.default_model || "",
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
                setConsolidateError(event.message);
                break;
            }
          },
          controller.signal,
        );

        if (completedResult && !controller.signal.aborted) {
          const result: ConsolidatePreferencesStreamResult = completedResult;
          setConsolidateReasoning(result.reasoning_text);
          setConsolidateGroups(result.groups);
          setConsolidateCompleted(true);
        } else if (!receivedErrorEvent && !controller.signal.aborted) {
          setConsolidateError(messagesRef.current.personalization.consolidateErrorFallback);
        }
      } catch (err) {
        if (
          !controller.signal.aborted &&
          !(err instanceof DOMException && err.name === "AbortError")
        ) {
          setConsolidateError(
            err instanceof Error
              ? err.message
              : messagesRef.current.personalization.consolidateErrorFallback,
          );
        }
      } finally {
        reasoningBatcher.cancel();
        if (consolidateAbortRef.current === controller) {
          consolidateAbortRef.current = null;
          setIsConsolidating(false);
        }
      }
    },
    [
      privateMode,
      isConsolidating,
      activeProvider,
      resolveWritableProfileId,
      preferenceRules,
      selectedModel,
      locale,
    ],
  );

  const applyConsolidationGroups = useCallback(
    async (
      groups: readonly ApplyConsolidationGroupInput[],
    ): Promise<ConsolidatePreferenceRulesResult> => {
      if (privateMode || groups.length === 0) {
        return { created: [], removedIds: [], skippedGroups: 0 };
      }
      const snapshot = consolidateSnapshotRef.current;
      const res = await personalizationStore.consolidatePreferenceRules(
        groups.map((group) => ({
          ...group,
          expected_updated_at: Object.fromEntries(
            group.source_rule_ids.map((id) => [id, snapshot.get(id) ?? ""]),
          ),
        })),
      );
      await reloadRules();
      if (res.created.length > 0) {
        clearConsolidation();
      }
      return res;
    },
    [privateMode, reloadRules, clearConsolidation],
  );

  const profileActions = useMemo<ProfileActions>(
    () => ({
      add: addProfile,
      update: updateProfile,
      remove: deleteProfile,
      toggleActive: toggleActiveProfile,
    }),
    [addProfile, updateProfile, deleteProfile, toggleActiveProfile],
  );

  const ruleActions = useMemo<PreferenceRuleActions>(
    () => ({
      add: addRule,
      update: updateRule,
      toggle: toggleRule,
      remove: deleteRule,
      clear: clearRules,
    }),
    [addRule, updateRule, toggleRule, deleteRule, clearRules],
  );

  const glossaryActions = useMemo<GlossaryActions>(
    () => ({
      add: addGlossaryEntry,
      update: updateGlossaryEntry,
      toggle: toggleGlossaryEntry,
      remove: deleteGlossaryEntry,
      clear: clearGlossaryEntries,
      exportCsv: exportGlossaryCsv,
      importCsv: importGlossaryCsvFromText,
    }),
    [
      addGlossaryEntry,
      updateGlossaryEntry,
      toggleGlossaryEntry,
      deleteGlossaryEntry,
      clearGlossaryEntries,
      exportGlossaryCsv,
      importGlossaryCsvFromText,
    ],
  );

  const backupActions = useMemo<BackupActions>(
    () => ({ exportJson: exportBundle, importJson: importBundleFromText }),
    [exportBundle, importBundleFromText],
  );

  const consolidation = useMemo<ConsolidationController>(
    () => ({
      isRunning: isConsolidating,
      reasoning: consolidateReasoning,
      groups: consolidateGroups,
      error: consolidateError,
      completed: consolidateCompleted,
      run: runConsolidation,
      stop: stopConsolidation,
      clear: clearConsolidation,
      apply: applyConsolidationGroups,
    }),
    [
      isConsolidating,
      consolidateReasoning,
      consolidateGroups,
      consolidateError,
      consolidateCompleted,
      runConsolidation,
      stopConsolidation,
      clearConsolidation,
      applyConsolidationGroups,
    ],
  );

  return {
    profiles,
    activeProfileIds,
    preferenceRules,
    glossaryEntries,
    autoSuggestEnabled,
    dismissedSuggestions,
    loadingRules,
    usingMemoryFallback,
    personalizationEnabled,
    togglePersonalizationEnabled,
    reloadRules,
    profileActions,
    ruleActions,
    glossaryActions,
    backupActions,
    consolidation,
    setAutoSuggestEnabled,
    dismissAutoSuggestKey,
    saveExtractedCandidates,
    isExtracting,
    extractReasoning,
    extractCandidates,
    extractError,
    extractCompleted,
    extractHistoryId,
    extractOrigin,
    runExtraction,
    stopExtraction,
    clearExtraction,
  };
}
