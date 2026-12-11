/**
 * IndexedDB-backed personalization & glossary store (with memory fallback and BroadcastChannel sync).
 *
 * Uses `tsutefumi_db` v2 stores:
 * - `rule_profiles`
 * - `preference_rules`
 * - `glossary_entries` (Phase 2 ready from Day 1)
 * - `personalization_meta`
 */

import {
  DEFAULT_PROFILE_ID,
  MAX_GLOSSARY_TERM_CHARS,
  MAX_PROFILE_NAME_CHARS,
  MAX_RECORD_ID_CHARS,
  MAX_STORED_GLOSSARY_ENTRIES,
  MAX_STORED_PREFERENCE_RULES,
  MAX_STORED_PROFILES,
  MAX_USER_PREFERENCE_RULE_CHARS,
  PERSONALIZATION_BUNDLE_FORMAT,
  PERSONALIZATION_SCHEMA_VERSION,
  VALID_PREFERENCE_CATEGORIES,
} from "../../shared/constants.ts";
import {
  normalizeGlossaryTermKey,
  normalizeRuleScope,
  sanitizeSingleLineText,
} from "../../shared/personalization.ts";
import type {
  GlossaryEntryRecord,
  PersonalizationExportBundle,
  PersonalizationMetaRecord,
  PreferenceRuleCategory,
  PreferenceRuleRecord,
  RuleApplyTarget,
  RuleOrigin,
  RuleProfileOwnership,
  RuleProfileRecord,
  RuleProvenance,
  RuleScope,
} from "../types";
import {
  type ApplyConsolidationGroupInput,
  type ConsolidatePreferenceRulesResult,
  consolidateRulesInTables,
} from "./personalizationConsolidation";
import {
  type ImportBundleResult,
  importIntoTables,
  parseImportBundle,
} from "./personalizationImport";
import {
  cloneRecord,
  compareProfilesAsc,
  compareRulesDesc,
  filterRuleList,
  isProfileReadOnly,
  makeDefaultProfileRecord,
  makeGlossaryDedupeKey,
  makePreferenceRuleDedupeKey,
  mergeScope,
  normalizeGlossaryEntry,
  normalizePreferenceRule,
  normalizeProfile,
  type RuleListFilter,
  readOnlyProfileIds,
  withoutHistoryProvenance,
} from "./personalizationRecords";
import {
  ACTIVE_PROFILES_META_KEY,
  createTableRunner,
  type TableAccess,
} from "./personalizationTables";
import {
  createTabSyncChannel,
  createTsutefumiDbOpener,
  defaultTsutefumiDb,
  generateClientId,
  type TsutefumiDbOpener,
} from "./tsutefumiDb";

export { normalizeGlossaryTermKey };

const SYNC_CHANNEL_NAME = "tsutefumi_personalization_sync";

export interface UpsertProfileInput {
  id?: string;
  name: string;
  description?: string;
  ownership?: RuleProfileOwnership;
  read_only?: boolean;
  enabled?: boolean;
  sort_order?: number;
}

export interface CreatePreferenceRuleInput {
  id?: string;
  profile_id?: string;
  category: PreferenceRuleCategory;
  rule: string;
  applies_to?: RuleApplyTarget[];
  scope?: Partial<RuleScope>;
  enabled?: boolean;
  priority?: number;
  origin?: RuleOrigin;
  provenance?: RuleProvenance | null;
}

export interface UpsertPreferenceRuleInput extends CreatePreferenceRuleInput {
  id?: string;
  bypassReadOnly?: boolean;
}

export interface CreateGlossaryEntryInput {
  id?: string;
  profile_id?: string;
  source_term: string;
  target_term?: string;
  do_not_translate?: boolean;
  case_sensitive?: boolean;
  note?: string;
  scope?: Partial<RuleScope>;
  enabled?: boolean;
  priority?: number;
  origin?: RuleOrigin;
  provenance?: RuleProvenance | null;
}

export interface UpsertGlossaryEntryInput extends CreateGlossaryEntryInput {
  id?: string;
  bypassReadOnly?: boolean;
}

/** Options for bulk-clearing profile-scoped records (preference rules or glossary entries). */
export interface ClearRecordsOptions {
  profileIds?: readonly string[];
  /** Only these records; an empty list deletes nothing. */
  ids?: readonly string[];
  bypassReadOnly?: boolean;
}

export interface PersonalizationStore {
  isUsingMemoryFallback(): boolean;

  ensureDefaultProfile(): Promise<RuleProfileRecord>;
  listProfiles(): Promise<RuleProfileRecord[]>;
  upsertProfile(input: UpsertProfileInput): Promise<RuleProfileRecord>;
  deleteProfile(id: string): Promise<boolean>;

  listPreferenceRules(filter?: RuleListFilter): Promise<PreferenceRuleRecord[]>;
  upsertPreferenceRule(input: UpsertPreferenceRuleInput): Promise<PreferenceRuleRecord>;
  addPreferenceRules(
    inputs: readonly CreatePreferenceRuleInput[],
    options?: { bypassReadOnly?: boolean },
  ): Promise<PreferenceRuleRecord[]>;
  togglePreferenceRule(id: string, enabled: boolean): Promise<PreferenceRuleRecord | null>;
  deletePreferenceRule(id: string): Promise<void>;
  clearPreferenceRules(
    profileIdOrOptions?: string | ClearRecordsOptions,
  ): Promise<{ deleted: number }>;
  consolidatePreferenceRules(
    groups: readonly ApplyConsolidationGroupInput[],
  ): Promise<ConsolidatePreferenceRulesResult>;

  listGlossaryEntries(filter?: RuleListFilter): Promise<GlossaryEntryRecord[]>;
  upsertGlossaryEntry(input: UpsertGlossaryEntryInput): Promise<GlossaryEntryRecord>;
  addGlossaryEntries(
    inputs: readonly CreateGlossaryEntryInput[],
    options?: { bypassReadOnly?: boolean },
  ): Promise<GlossaryEntryRecord[]>;
  toggleGlossaryEntry(id: string, enabled: boolean): Promise<GlossaryEntryRecord | null>;
  deleteGlossaryEntry(id: string): Promise<void>;
  clearGlossaryEntries(
    profileIdOrOptions?: string | ClearRecordsOptions,
  ): Promise<{ deleted: number }>;

  getMeta<T = unknown>(key: string): Promise<T | null>;
  setMeta(key: string, value: unknown): Promise<void>;
  getActiveProfileIds(): Promise<string[]>;
  setActiveProfileIds(profileIds: readonly string[]): Promise<string[]>;

  /**
   * Removes what rules and glossary entries remember about deleted translation histories (the
   * history id, its Q&A message ids and the text excerpt taken from it). The entries themselves
   * stay. Returns how many entries changed.
   */
  forgetHistories(historyIds: readonly string[]): Promise<number>;

  exportBundle(): Promise<PersonalizationExportBundle>;
  importBundle(raw: unknown, options?: { mode?: "merge" | "replace" }): Promise<ImportBundleResult>;

  subscribe(listener: () => void): () => void;
}

export interface CreatePersonalizationStoreOptions {
  dbName?: string;
  idbFactory?: IDBFactory | null;
  dbOpener?: TsutefumiDbOpener;
  now?: () => string;
  generateId?: () => string;
}

export function createPersonalizationStore(
  options?: CreatePersonalizationStoreOptions,
): PersonalizationStore {
  const now = options?.now ?? (() => new Date().toISOString());
  const nextId = options?.generateId ?? generateClientId;

  const dbOpener: TsutefumiDbOpener =
    options?.dbOpener ??
    (options && ("dbName" in options || "idbFactory" in options)
      ? createTsutefumiDbOpener({
          dbName: options.dbName,
          ...("idbFactory" in options ? { idbFactory: options.idbFactory } : {}),
        })
      : defaultTsutefumiDb);

  const tabSync = createTabSyncChannel(`${SYNC_CHANNEL_NAME}:${dbOpener.dbName}`);

  const withTables = createTableRunner(dbOpener);

  const ensureDefaultInTx = async (
    profilesTable: TableAccess<RuleProfileRecord>,
    timestamp: string,
  ): Promise<RuleProfileRecord> => {
    const existing = await profilesTable.get(DEFAULT_PROFILE_ID);
    if (existing) {
      return normalizeProfile(existing, timestamp);
    }
    const created = makeDefaultProfileRecord(timestamp);
    profilesTable.put(created);
    return cloneRecord(created);
  };

  const assertProfileWritable = async (
    profilesTable: TableAccess<RuleProfileRecord>,
    profileId: string,
    bypassReadOnly?: boolean,
  ): Promise<void> => {
    if (bypassReadOnly || profileId === DEFAULT_PROFILE_ID) return;
    if (isProfileReadOnly(await profilesTable.get(profileId))) {
      throw new Error("Cannot modify rules in a read-only profile.");
    }
  };

  const clearProfileScopedRecords = async (
    tableKey: "rules" | "glossary",
    profileIdOrOptions?: string | ClearRecordsOptions,
  ): Promise<{ deleted: number }> => {
    const opts: ClearRecordsOptions =
      typeof profileIdOrOptions === "string"
        ? { profileIds: [profileIdOrOptions] }
        : (profileIdOrOptions ?? {});
    const profileSet =
      opts.profileIds && opts.profileIds.length > 0 ? new Set(opts.profileIds) : null;
    const idSet = opts.ids ? new Set(opts.ids) : null;
    // An empty id list must not fall through to "every record"
    if (idSet && idSet.size === 0) return { deleted: 0 };

    const deleted = await withTables(["profiles", tableKey], "readwrite", async (t) => {
      const table: TableAccess<{ id: string; profile_id: string }> = t[tableKey];
      const [allProfilesRaw, allItems] = await Promise.all([t.profiles.getAll(), table.getAll()]);
      const readOnlyProfiles = readOnlyProfileIds(allProfilesRaw);
      let count = 0;
      for (const item of allItems) {
        if (profileSet && !profileSet.has(item.profile_id)) continue;
        if (idSet && !idSet.has(item.id)) continue;
        if (!opts.bypassReadOnly && readOnlyProfiles.has(item.profile_id)) continue;
        table.delete(item.id);
        count += 1;
      }
      return count;
    });

    if (deleted > 0) tabSync.notify();
    return { deleted };
  };

  const ensureDefaultProfile = async (): Promise<RuleProfileRecord> => {
    const timestamp = now();
    return withTables(["profiles"], "readwrite", (t) => ensureDefaultInTx(t.profiles, timestamp));
  };

  const listProfiles = async (): Promise<RuleProfileRecord[]> => {
    const timestamp = now();
    // Strictly read-only: synthesizes default profile in memory if absent so Private Mode never writes.
    const raw = await withTables(["profiles"], "readonly", (t) => t.profiles.getAll());
    const normalized = raw.map((item) => normalizeProfile(item, timestamp));
    if (!normalized.some((p) => p.id === DEFAULT_PROFILE_ID)) {
      normalized.push(makeDefaultProfileRecord(timestamp));
    }
    return normalized.sort(compareProfilesAsc);
  };

  const getActiveProfileIds = async (): Promise<string[]> => {
    const timestamp = now();
    const { stored, profiles } = await withTables(["profiles", "meta"], "readonly", async (t) => {
      const [metaRec, rawProfiles] = await Promise.all([
        t.meta.get(ACTIVE_PROFILES_META_KEY),
        t.profiles.getAll(),
      ]);
      return {
        stored: metaRec?.value,
        profiles: rawProfiles.map((p) => normalizeProfile(p, timestamp)),
      };
    });

    const enabledProfileIds = new Set<string>([DEFAULT_PROFILE_ID]);
    for (const p of profiles) {
      if (p.enabled) enabledProfileIds.add(p.id);
    }

    if (Array.isArray(stored)) {
      const valid = stored
        .filter((id): id is string => typeof id === "string" && Boolean(id.trim()))
        .map((id) => sanitizeSingleLineText(id, MAX_RECORD_ID_CHARS))
        .filter((id) => Boolean(id) && enabledProfileIds.has(id));
      if (valid.length > 0) {
        return Array.from(new Set(valid));
      }
    }
    return [DEFAULT_PROFILE_ID];
  };

  return {
    isUsingMemoryFallback(): boolean {
      return dbOpener.isUsingMemoryFallback();
    },

    ensureDefaultProfile,
    listProfiles,

    async upsertProfile(input: UpsertProfileInput): Promise<RuleProfileRecord> {
      const name = sanitizeSingleLineText(input.name, MAX_PROFILE_NAME_CHARS);
      if (!name) {
        throw new Error("Profile name cannot be empty.");
      }
      const timestamp = now();
      const targetId = sanitizeSingleLineText(input.id, MAX_RECORD_ID_CHARS) || nextId();

      const record = await withTables(["profiles"], "readwrite", async (t) => {
        const existing = await t.profiles.get(targetId);
        if (!existing) {
          const count = await t.profiles.count();
          if (count >= MAX_STORED_PROFILES) {
            throw new Error(`Cannot store more than ${MAX_STORED_PROFILES} profiles.`);
          }
        }
        const prev = existing ? normalizeProfile(existing, timestamp) : undefined;
        const next = normalizeProfile(
          {
            id: targetId,
            name,
            description:
              input.description !== undefined ? input.description : (prev?.description ?? ""),
            ownership: input.ownership ?? prev?.ownership ?? "personal",
            read_only: input.read_only ?? prev?.read_only ?? false,
            enabled: input.enabled ?? prev?.enabled ?? true,
            sort_order: input.sort_order ?? prev?.sort_order ?? 0,
            created_at: prev?.created_at ?? timestamp,
            updated_at: timestamp,
            sync: prev?.sync,
          },
          timestamp,
        );
        t.profiles.put(next);
        return cloneRecord(next);
      });

      tabSync.notify();
      return record;
    },

    async deleteProfile(id: string): Promise<boolean> {
      const targetId = sanitizeSingleLineText(id, MAX_RECORD_ID_CHARS);
      if (!targetId || targetId === DEFAULT_PROFILE_ID) {
        return false;
      }

      const timestamp = now();
      const deleted = await withTables(
        ["profiles", "rules", "glossary", "meta"],
        "readwrite",
        async (t) => {
          const existing = await t.profiles.get(targetId);
          if (!existing || existing.id === DEFAULT_PROFILE_ID) {
            return false;
          }

          t.profiles.delete(targetId);
          const [allRules, allGlossary, activeMeta] = await Promise.all([
            t.rules.getAll(),
            t.glossary.getAll(),
            t.meta.get(ACTIVE_PROFILES_META_KEY),
          ]);

          for (const rule of allRules) {
            if (rule.profile_id === targetId) t.rules.delete(rule.id);
          }
          for (const entry of allGlossary) {
            if (entry.profile_id === targetId) t.glossary.delete(entry.id);
          }
          if (activeMeta && Array.isArray(activeMeta.value)) {
            const filtered = activeMeta.value.filter(
              (v): v is string => typeof v === "string" && v !== targetId,
            );
            t.meta.put({
              key: ACTIVE_PROFILES_META_KEY,
              value: filtered.length > 0 ? filtered : [DEFAULT_PROFILE_ID],
              updated_at: timestamp,
            });
          }
          return true;
        },
      );

      if (deleted) tabSync.notify();
      return deleted;
    },

    async listPreferenceRules(filter?: RuleListFilter): Promise<PreferenceRuleRecord[]> {
      const timestamp = now();
      const raw = await withTables(["rules"], "readonly", (t) => t.rules.getAll());
      const normalized = raw
        .map((item) => normalizePreferenceRule(item, timestamp))
        .filter((item) => Boolean(item.rule));
      return filterRuleList(normalized, filter).sort(compareRulesDesc);
    },

    async upsertPreferenceRule(input: UpsertPreferenceRuleInput): Promise<PreferenceRuleRecord> {
      const cleanRule = sanitizeSingleLineText(input.rule, MAX_USER_PREFERENCE_RULE_CHARS);
      if (!cleanRule) {
        throw new Error("Preference rule text cannot be empty.");
      }

      const timestamp = now();
      const targetId = sanitizeSingleLineText(input.id, MAX_RECORD_ID_CHARS) || nextId();
      const cleanProfileId = sanitizeSingleLineText(input.profile_id, MAX_RECORD_ID_CHARS);

      const saved = await withTables(["profiles", "rules"], "readwrite", async (t) => {
        await ensureDefaultInTx(t.profiles, timestamp);
        const existingRaw = await t.rules.get(targetId);
        const existing = existingRaw ? normalizePreferenceRule(existingRaw, timestamp) : undefined;
        const resolvedProfileId = cleanProfileId || existing?.profile_id || DEFAULT_PROFILE_ID;
        await assertProfileWritable(t.profiles, resolvedProfileId, input.bypassReadOnly);
        if (existing && existing.profile_id !== resolvedProfileId) {
          await assertProfileWritable(t.profiles, existing.profile_id, input.bypassReadOnly);
        }

        if (!existing) {
          const count = await t.rules.count();
          if (count >= MAX_STORED_PREFERENCE_RULES) {
            throw new Error(
              `Cannot store more than ${MAX_STORED_PREFERENCE_RULES} preference rules.`,
            );
          }
        }

        const category = VALID_PREFERENCE_CATEGORIES.has(input.category)
          ? input.category
          : (existing?.category ?? "style");

        const record = normalizePreferenceRule(
          {
            id: targetId,
            profile_id: resolvedProfileId,
            category,
            rule: cleanRule,
            applies_to: input.applies_to ?? existing?.applies_to,
            scope: mergeScope(existing?.scope, input.scope),
            enabled: input.enabled ?? existing?.enabled ?? true,
            priority: input.priority ?? existing?.priority ?? 0,
            origin: input.origin ?? existing?.origin ?? "manual",
            provenance:
              input.provenance !== undefined ? input.provenance : (existing?.provenance ?? null),
            created_at: existing?.created_at ?? timestamp,
            updated_at: timestamp,
            sync: existing?.sync,
          },
          timestamp,
        );
        t.rules.put(record);
        return cloneRecord(record);
      });

      tabSync.notify();
      return saved;
    },

    async addPreferenceRules(
      inputs: readonly CreatePreferenceRuleInput[],
      addOptions?: { bypassReadOnly?: boolean },
    ): Promise<PreferenceRuleRecord[]> {
      if (inputs.length === 0) return [];
      const timestamp = now();

      const created = await withTables(["profiles", "rules"], "readwrite", async (t) => {
        await ensureDefaultInTx(t.profiles, timestamp);
        const [allProfilesRaw, existingRaw] = await Promise.all([
          t.profiles.getAll(),
          t.rules.getAll(),
        ]);
        const readOnlyProfiles = readOnlyProfileIds(allProfilesRaw);
        const existingList = existingRaw.map((r) => normalizePreferenceRule(r, timestamp));
        const seenKeys = new Set(existingList.map(makePreferenceRuleDedupeKey));

        let count = existingList.length;
        const added: PreferenceRuleRecord[] = [];

        for (const input of inputs) {
          if (count >= MAX_STORED_PREFERENCE_RULES) break;
          const cleanRule = sanitizeSingleLineText(input.rule, MAX_USER_PREFERENCE_RULE_CHARS);
          if (!cleanRule) continue;
          const profileId =
            sanitizeSingleLineText(input.profile_id, MAX_RECORD_ID_CHARS) || DEFAULT_PROFILE_ID;
          if (!addOptions?.bypassReadOnly && readOnlyProfiles.has(profileId)) continue;

          const scope = normalizeRuleScope(input.scope);
          const key = makePreferenceRuleDedupeKey({
            profile_id: profileId,
            rule: cleanRule,
            scope,
          });
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);

          const record = normalizePreferenceRule(
            {
              id: sanitizeSingleLineText(input.id, MAX_RECORD_ID_CHARS) || nextId(),
              profile_id: profileId,
              category: input.category,
              rule: cleanRule,
              applies_to: input.applies_to,
              scope,
              enabled: input.enabled ?? true,
              priority: input.priority ?? 0,
              origin: input.origin ?? "manual",
              provenance: input.provenance ?? null,
              created_at: timestamp,
              updated_at: timestamp,
            },
            timestamp,
          );
          t.rules.put(record);
          added.push(cloneRecord(record));
          count += 1;
        }
        return added;
      });

      if (created.length > 0) tabSync.notify();
      return created;
    },

    async togglePreferenceRule(id: string, enabled: boolean): Promise<PreferenceRuleRecord | null> {
      const timestamp = now();
      const updated = await withTables(["profiles", "rules"], "readwrite", async (t) => {
        const existingRaw = await t.rules.get(id);
        if (!existingRaw) return null;
        const existing = normalizePreferenceRule(existingRaw, timestamp);
        await assertProfileWritable(t.profiles, existing.profile_id);
        const next: PreferenceRuleRecord = { ...existing, enabled, updated_at: timestamp };
        t.rules.put(next);
        return cloneRecord(next);
      });
      if (updated) tabSync.notify();
      return updated;
    },

    async deletePreferenceRule(id: string): Promise<void> {
      const timestamp = now();
      const removed = await withTables(["profiles", "rules"], "readwrite", async (t) => {
        const existingRaw = await t.rules.get(id);
        if (!existingRaw) return false;
        const existing = normalizePreferenceRule(existingRaw, timestamp);
        await assertProfileWritable(t.profiles, existing.profile_id);
        t.rules.delete(id);
        return true;
      });
      if (removed) tabSync.notify();
    },

    async clearPreferenceRules(
      profileIdOrOptions?: string | ClearRecordsOptions,
    ): Promise<{ deleted: number }> {
      return clearProfileScopedRecords("rules", profileIdOrOptions);
    },

    async consolidatePreferenceRules(
      groups: readonly ApplyConsolidationGroupInput[],
    ): Promise<ConsolidatePreferenceRulesResult> {
      if (groups.length === 0) return { created: [], removedIds: [], skippedGroups: 0 };
      const timestamp = now();

      const result = await withTables(["profiles", "rules"], "readwrite", async (t) => {
        await ensureDefaultInTx(t.profiles, timestamp);
        return consolidateRulesInTables(t, groups, { timestamp, nextId });
      });

      if (result.created.length > 0) tabSync.notify();
      return result;
    },

    async listGlossaryEntries(filter?: RuleListFilter): Promise<GlossaryEntryRecord[]> {
      const timestamp = now();
      const raw = await withTables(["glossary"], "readonly", (t) => t.glossary.getAll());
      const normalized = raw
        .map((item) => normalizeGlossaryEntry(item, timestamp))
        .filter((item) => Boolean(item.source_term));
      return filterRuleList(normalized, filter).sort(compareRulesDesc);
    },

    async upsertGlossaryEntry(input: UpsertGlossaryEntryInput): Promise<GlossaryEntryRecord> {
      const sourceTerm = sanitizeSingleLineText(input.source_term, MAX_GLOSSARY_TERM_CHARS);
      if (!sourceTerm) {
        throw new Error("Glossary source term cannot be empty.");
      }
      const doNotTranslate = Boolean(input.do_not_translate);
      const targetTerm = doNotTranslate
        ? ""
        : sanitizeSingleLineText(input.target_term, MAX_GLOSSARY_TERM_CHARS);
      if (!doNotTranslate && !targetTerm) {
        throw new Error("Glossary target term is required unless do_not_translate is true.");
      }

      const timestamp = now();
      const targetId = sanitizeSingleLineText(input.id, MAX_RECORD_ID_CHARS) || nextId();
      const cleanProfileId = sanitizeSingleLineText(input.profile_id, MAX_RECORD_ID_CHARS);

      const saved = await withTables(["profiles", "glossary"], "readwrite", async (t) => {
        await ensureDefaultInTx(t.profiles, timestamp);
        const existingRaw = await t.glossary.get(targetId);
        const existing = existingRaw ? normalizeGlossaryEntry(existingRaw, timestamp) : undefined;
        const resolvedProfileId = cleanProfileId || existing?.profile_id || DEFAULT_PROFILE_ID;
        await assertProfileWritable(t.profiles, resolvedProfileId, input.bypassReadOnly);
        if (existing && existing.profile_id !== resolvedProfileId) {
          await assertProfileWritable(t.profiles, existing.profile_id, input.bypassReadOnly);
        }

        if (!existing) {
          const count = await t.glossary.count();
          if (count >= MAX_STORED_GLOSSARY_ENTRIES) {
            throw new Error(
              `Cannot store more than ${MAX_STORED_GLOSSARY_ENTRIES} glossary entries.`,
            );
          }
        }

        const record = normalizeGlossaryEntry(
          {
            id: targetId,
            profile_id: resolvedProfileId,
            source_term: sourceTerm,
            target_term: targetTerm,
            do_not_translate: doNotTranslate,
            case_sensitive: input.case_sensitive ?? existing?.case_sensitive ?? false,
            note: input.note !== undefined ? input.note : (existing?.note ?? ""),
            scope: mergeScope(existing?.scope, input.scope),
            enabled: input.enabled ?? existing?.enabled ?? true,
            priority: input.priority ?? existing?.priority ?? 0,
            origin: input.origin ?? existing?.origin ?? "manual",
            provenance:
              input.provenance !== undefined ? input.provenance : (existing?.provenance ?? null),
            created_at: existing?.created_at ?? timestamp,
            updated_at: timestamp,
            sync: existing?.sync,
          },
          timestamp,
        );
        t.glossary.put(record);
        return cloneRecord(record);
      });

      tabSync.notify();
      return saved;
    },

    async addGlossaryEntries(
      inputs: readonly CreateGlossaryEntryInput[],
      addOptions?: { bypassReadOnly?: boolean },
    ): Promise<GlossaryEntryRecord[]> {
      if (inputs.length === 0) return [];
      const timestamp = now();

      const created = await withTables(["profiles", "glossary"], "readwrite", async (t) => {
        await ensureDefaultInTx(t.profiles, timestamp);
        const [allProfilesRaw, existingRaw] = await Promise.all([
          t.profiles.getAll(),
          t.glossary.getAll(),
        ]);
        const readOnlyProfiles = readOnlyProfileIds(allProfilesRaw);
        const existingList = existingRaw.map((e) => normalizeGlossaryEntry(e, timestamp));
        const seen = new Set(existingList.map(makeGlossaryDedupeKey));

        let count = existingList.length;
        const added: GlossaryEntryRecord[] = [];
        for (const input of inputs) {
          if (count >= MAX_STORED_GLOSSARY_ENTRIES) break;
          const profileId =
            sanitizeSingleLineText(input.profile_id, MAX_RECORD_ID_CHARS) || DEFAULT_PROFILE_ID;
          if (!addOptions?.bypassReadOnly && readOnlyProfiles.has(profileId)) continue;

          const record = normalizeGlossaryEntry(
            {
              id: sanitizeSingleLineText(input.id, MAX_RECORD_ID_CHARS) || nextId(),
              profile_id: profileId,
              source_term: input.source_term,
              target_term: input.target_term ?? "",
              do_not_translate: Boolean(input.do_not_translate),
              case_sensitive: Boolean(input.case_sensitive),
              note: input.note ?? "",
              scope: normalizeRuleScope(input.scope),
              enabled: input.enabled ?? true,
              priority: input.priority ?? 0,
              origin: input.origin ?? "manual",
              provenance: input.provenance ?? null,
              created_at: timestamp,
              updated_at: timestamp,
            },
            timestamp,
          );
          if (!record.source_term || (!record.do_not_translate && !record.target_term)) continue;
          const key = makeGlossaryDedupeKey(record);
          if (seen.has(key)) continue;
          seen.add(key);
          t.glossary.put(record);
          added.push(cloneRecord(record));
          count += 1;
        }
        return added;
      });

      if (created.length > 0) tabSync.notify();
      return created;
    },

    async toggleGlossaryEntry(id: string, enabled: boolean): Promise<GlossaryEntryRecord | null> {
      const timestamp = now();
      const updated = await withTables(["profiles", "glossary"], "readwrite", async (t) => {
        const existingRaw = await t.glossary.get(id);
        if (!existingRaw) return null;
        const existing = normalizeGlossaryEntry(existingRaw, timestamp);
        await assertProfileWritable(t.profiles, existing.profile_id);
        const next: GlossaryEntryRecord = { ...existing, enabled, updated_at: timestamp };
        t.glossary.put(next);
        return cloneRecord(next);
      });
      if (updated) tabSync.notify();
      return updated;
    },

    async deleteGlossaryEntry(id: string): Promise<void> {
      const timestamp = now();
      const removed = await withTables(["profiles", "glossary"], "readwrite", async (t) => {
        const existingRaw = await t.glossary.get(id);
        if (!existingRaw) return false;
        const existing = normalizeGlossaryEntry(existingRaw, timestamp);
        await assertProfileWritable(t.profiles, existing.profile_id);
        t.glossary.delete(id);
        return true;
      });
      if (removed) tabSync.notify();
    },

    async clearGlossaryEntries(
      profileIdOrOptions?: string | ClearRecordsOptions,
    ): Promise<{ deleted: number }> {
      return clearProfileScopedRecords("glossary", profileIdOrOptions);
    },

    async getMeta<T = unknown>(key: string): Promise<T | null> {
      const cleanKey = sanitizeSingleLineText(key, MAX_RECORD_ID_CHARS);
      if (!cleanKey) return null;
      const existing = await withTables(["meta"], "readonly", (t) => t.meta.get(cleanKey));
      return existing ? (cloneRecord(existing.value) as T) : null;
    },

    async setMeta(key: string, value: unknown): Promise<void> {
      const cleanKey = sanitizeSingleLineText(key, MAX_RECORD_ID_CHARS);
      if (!cleanKey) return;
      const record: PersonalizationMetaRecord = {
        key: cleanKey,
        value: cloneRecord(value),
        updated_at: now(),
      };
      await withTables(["meta"], "readwrite", async (t) => {
        t.meta.put(record);
      });
      tabSync.notify();
    },

    getActiveProfileIds,

    async setActiveProfileIds(profileIds: readonly string[]): Promise<string[]> {
      const cleaned = Array.from(
        new Set(
          profileIds.map((id) => sanitizeSingleLineText(id, MAX_RECORD_ID_CHARS)).filter(Boolean),
        ),
      );
      const next = cleaned.length > 0 ? cleaned : [DEFAULT_PROFILE_ID];
      await this.setMeta(ACTIVE_PROFILES_META_KEY, next);
      return next;
    },

    async forgetHistories(historyIds: readonly string[]): Promise<number> {
      const targets = new Set(historyIds.filter((id) => typeof id === "string" && id));
      if (targets.size === 0) return 0;

      // updated_at is left alone: this is cleanup, not an edit, and it must not reorder entries.
      // Read-only profiles are included: the excerpt is the user's own text either way.
      const changed = await withTables(["rules", "glossary"], "readwrite", async (t) => {
        const [rules, glossary] = await Promise.all([t.rules.getAll(), t.glossary.getAll()]);
        let count = 0;
        for (const rule of rules) {
          const provenance = withoutHistoryProvenance(rule.provenance, targets);
          if (provenance === rule.provenance) continue;
          t.rules.put({ ...rule, provenance: provenance ?? null });
          count += 1;
        }
        for (const entry of glossary) {
          const provenance = withoutHistoryProvenance(entry.provenance, targets);
          if (provenance === entry.provenance) continue;
          t.glossary.put({ ...entry, provenance: provenance ?? null });
          count += 1;
        }
        return count;
      });

      if (changed > 0) tabSync.notify();
      return changed;
    },

    async exportBundle(): Promise<PersonalizationExportBundle> {
      const [profiles, preference_rules, glossary_entries] = await Promise.all([
        listProfiles(),
        this.listPreferenceRules(),
        this.listGlossaryEntries(),
      ]);
      return {
        format: PERSONALIZATION_BUNDLE_FORMAT,
        schema_version: PERSONALIZATION_SCHEMA_VERSION,
        exported_at: now(),
        profiles,
        preference_rules,
        glossary_entries,
      };
    },

    async importBundle(
      raw: unknown,
      importOptions?: { mode?: "merge" | "replace" },
    ): Promise<ImportBundleResult> {
      const timestamp = now();
      const incoming = parseImportBundle(raw, timestamp, nextId);
      const result = await withTables(["profiles", "rules", "glossary", "meta"], "readwrite", (t) =>
        importIntoTables(t, incoming, { mode: importOptions?.mode ?? "merge", timestamp, nextId }),
      );
      tabSync.notify();
      return result;
    },

    subscribe(listener: () => void): () => void {
      return tabSync.subscribe(listener);
    },
  };
}

export const personalizationStore = createPersonalizationStore();
