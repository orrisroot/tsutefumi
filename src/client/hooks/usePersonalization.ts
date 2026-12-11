import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_PROFILE_ID, MAX_PERSONALIZATION_IMPORT_BYTES } from "../../shared/constants.ts";
import { useI18n } from "../i18n";
import type { ImportBundleResult } from "../storage/personalizationImport";
import {
  type CreateGlossaryEntryInput,
  type CreatePreferenceRuleInput,
  personalizationStore,
  type UpsertGlossaryEntryInput,
  type UpsertPreferenceRuleInput,
  type UpsertProfileInput,
} from "../storage/personalizationStore";
import type {
  AutoSuggestConfig,
  GlossaryEntryRecord,
  LLMProvider,
  PreferenceRuleRecord,
  RuleProfileRecord,
} from "../types";
import { triggerBlobDownload } from "../utils/download";
import { formatGlossaryAsCsv, parseGlossaryCsv } from "../utils/glossaryCsv";
import { isPersonalizationActive } from "../utils/personalizationPrompt";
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
import { usePreferenceExtraction } from "./usePreferenceExtraction";
import { useRuleConsolidation } from "./useRuleConsolidation";

export interface UsePersonalizationParams {
  activeProvider: LLMProvider | null;
  selectedModel: string;
  privateMode: boolean;
  currentHistoryId: string | null;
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

export interface ImportGlossaryCsvResult {
  imported: number;
  skipped: number;
  /** Subset of `skipped`: rows with an unsupported language code. */
  invalidLanguage: number;
}

// Private Mode makes personalization read-only: the hook hands out these in place of the actions
// that write, so the actions themselves do not check the mode.
const writeNothing = async (): Promise<void> => {};
const READ_ONLY_PROFILE_ACTIONS: ProfileActions = {
  add: async () => null,
  update: async () => null,
  remove: async () => false,
  toggleActive: writeNothing,
};
const READ_ONLY_RULE_ACTIONS: PreferenceRuleActions = {
  add: async () => null,
  update: async () => null,
  toggle: writeNothing,
  remove: writeNothing,
  clear: writeNothing,
};
// Exporting only reads, so it stays available
const READ_ONLY_GLOSSARY_WRITES: Omit<GlossaryActions, "exportCsv" | "importCsv"> = {
  add: async () => null,
  update: async () => null,
  toggle: writeNothing,
  remove: writeNothing,
  clear: writeNothing,
};

export function usePersonalization({
  activeProvider,
  selectedModel,
  privateMode,
  currentHistoryId,
}: UsePersonalizationParams) {
  const { messages } = useI18n();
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

  const extraction = usePreferenceExtraction({
    privateMode,
    currentHistoryId,
    activeProvider,
    selectedModel,
    preferenceRules,
    glossaryEntries,
    activeProfileIds,
    resolveWritableProfileId,
    reloadRules,
  });
  const consolidation = useRuleConsolidation({
    privateMode,
    activeProvider,
    selectedModel,
    preferenceRules,
    resolveWritableProfileId,
    reloadRules,
  });
  const { clear: clearConsolidation } = consolidation;

  const togglePersonalizationEnabled = useCallback(() => {
    setPersonalizationEnabled((prev) => !prev);
  }, []);

  // Profile management
  const addProfile = useCallback(
    async (input: UpsertProfileInput): Promise<RuleProfileRecord | null> => {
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
    [profiles.length, activeProfileIds, reloadRules],
  );

  const updateProfile = useCallback(
    async (input: UpsertProfileInput): Promise<RuleProfileRecord | null> => {
      const saved = await personalizationStore.upsertProfile(input);
      await reloadRules();
      return saved;
    },
    [reloadRules],
  );

  const deleteProfile = useCallback(
    async (id: string): Promise<boolean> => {
      const deleted = await personalizationStore.deleteProfile(id);
      if (deleted) {
        clearConsolidation();
        await reloadRules();
      }
      return deleted;
    },
    [clearConsolidation, reloadRules],
  );

  const toggleActiveProfile = useCallback(
    async (profileId: string): Promise<void> => {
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
    [activeProfileIds, reloadRules],
  );

  // Preference rules CRUD
  const addRule = useCallback(
    async (input: CreatePreferenceRuleInput): Promise<PreferenceRuleRecord | null> => {
      const saved = await personalizationStore.upsertPreferenceRule({
        ...input,
        profile_id: resolveWritableProfileId(input.profile_id),
      });
      await reloadRules();
      return saved;
    },
    [resolveWritableProfileId, reloadRules],
  );

  const updateRule = useCallback(
    async (input: UpsertPreferenceRuleInput): Promise<PreferenceRuleRecord | null> => {
      const saved = await personalizationStore.upsertPreferenceRule(input);
      await reloadRules();
      return saved;
    },
    [reloadRules],
  );

  const toggleRule = useCallback(
    async (id: string, enabled: boolean): Promise<void> => {
      await personalizationStore.togglePreferenceRule(id, enabled);
      await reloadRules();
    },
    [reloadRules],
  );

  const deleteRule = useCallback(
    async (id: string): Promise<void> => {
      await personalizationStore.deletePreferenceRule(id);
      await reloadRules();
    },
    [reloadRules],
  );

  const clearRules = useCallback(
    async (profileIds?: readonly string[]): Promise<void> => {
      await personalizationStore.clearPreferenceRules({
        profileIds: profileIds && profileIds.length > 0 ? profileIds : activeProfileIds,
      });
      clearConsolidation();
      await reloadRules();
    },
    [activeProfileIds, clearConsolidation, reloadRules],
  );

  // Glossary CRUD & CSV import/export
  const addGlossaryEntry = useCallback(
    async (input: CreateGlossaryEntryInput): Promise<GlossaryEntryRecord | null> => {
      const saved = await personalizationStore.upsertGlossaryEntry({
        ...input,
        profile_id: resolveWritableProfileId(input.profile_id),
      });
      await reloadRules();
      return saved;
    },
    [resolveWritableProfileId, reloadRules],
  );

  const updateGlossaryEntry = useCallback(
    async (input: UpsertGlossaryEntryInput): Promise<GlossaryEntryRecord | null> => {
      const saved = await personalizationStore.upsertGlossaryEntry(input);
      await reloadRules();
      return saved;
    },
    [reloadRules],
  );

  const toggleGlossaryEntry = useCallback(
    async (id: string, enabled: boolean): Promise<void> => {
      await personalizationStore.toggleGlossaryEntry(id, enabled);
      await reloadRules();
    },
    [reloadRules],
  );

  const deleteGlossaryEntry = useCallback(
    async (id: string): Promise<void> => {
      await personalizationStore.deleteGlossaryEntry(id);
      await reloadRules();
    },
    [reloadRules],
  );

  const clearGlossaryEntries = useCallback(
    async (profileIds?: readonly string[]): Promise<void> => {
      await personalizationStore.clearGlossaryEntries({
        profileIds: profileIds && profileIds.length > 0 ? profileIds : activeProfileIds,
      });
      await reloadRules();
    },
    [activeProfileIds, reloadRules],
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
    [resolveWritableProfileId, reloadRules],
  );

  // Opt-in auto-suggest config & dismissals
  const setAutoSuggestEnabled = useCallback(
    async (enabled: boolean): Promise<void> => {
      const next: AutoSuggestConfig = { enabled };
      await personalizationStore.setMeta(AUTO_SUGGEST_CONFIG_META_KEY, next);
      await reloadRules();
    },
    [reloadRules],
  );

  const dismissAutoSuggestKey = useCallback(
    async (key: string): Promise<void> => {
      if (!key.trim()) return;
      const next = appendDismissedSuggestion(dismissedSuggestions, key);
      setDismissedSuggestions(next);
      await personalizationStore.setMeta(DISMISSED_SUGGESTIONS_META_KEY, next);
    },
    [dismissedSuggestions],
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
    [clearConsolidation, reloadRules],
  );

  // Imports report why nothing was imported, in the user's language
  const refuseImport = useCallback(async (): Promise<never> => {
    throw new Error(messagesRef.current.personalization.privateModeReadOnly);
  }, []);

  const profileActions = useMemo<ProfileActions>(
    () =>
      privateMode
        ? READ_ONLY_PROFILE_ACTIONS
        : {
            add: addProfile,
            update: updateProfile,
            remove: deleteProfile,
            toggleActive: toggleActiveProfile,
          },
    [privateMode, addProfile, updateProfile, deleteProfile, toggleActiveProfile],
  );

  const ruleActions = useMemo<PreferenceRuleActions>(
    () =>
      privateMode
        ? READ_ONLY_RULE_ACTIONS
        : {
            add: addRule,
            update: updateRule,
            toggle: toggleRule,
            remove: deleteRule,
            clear: clearRules,
          },
    [privateMode, addRule, updateRule, toggleRule, deleteRule, clearRules],
  );

  const glossaryActions = useMemo<GlossaryActions>(
    () =>
      privateMode
        ? {
            ...READ_ONLY_GLOSSARY_WRITES,
            exportCsv: exportGlossaryCsv,
            importCsv: refuseImport,
          }
        : {
            add: addGlossaryEntry,
            update: updateGlossaryEntry,
            toggle: toggleGlossaryEntry,
            remove: deleteGlossaryEntry,
            clear: clearGlossaryEntries,
            exportCsv: exportGlossaryCsv,
            importCsv: importGlossaryCsvFromText,
          },
    [
      privateMode,
      addGlossaryEntry,
      updateGlossaryEntry,
      toggleGlossaryEntry,
      deleteGlossaryEntry,
      clearGlossaryEntries,
      exportGlossaryCsv,
      importGlossaryCsvFromText,
      refuseImport,
    ],
  );

  const backupActions = useMemo<BackupActions>(
    () => ({
      exportJson: exportBundle,
      importJson: privateMode ? refuseImport : importBundleFromText,
    }),
    [privateMode, exportBundle, importBundleFromText, refuseImport],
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
    /** Whether personalization shapes requests: switched on, and Private Mode off. */
    personalizationActive: isPersonalizationActive(personalizationEnabled, privateMode),
    togglePersonalizationEnabled,
    profileActions,
    ruleActions,
    glossaryActions,
    backupActions,
    consolidation,
    setAutoSuggestEnabled: privateMode ? writeNothing : setAutoSuggestEnabled,
    dismissAutoSuggestKey: privateMode ? writeNothing : dismissAutoSuggestKey,
    ...extraction,
  };
}
