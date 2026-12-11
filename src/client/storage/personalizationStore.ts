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
  MAX_GLOSSARY_NOTE_CHARS,
  MAX_GLOSSARY_TERM_CHARS,
  MAX_PERSONALIZATION_IMPORT_RAW_ITEMS,
  MAX_PROFILE_DESC_CHARS,
  MAX_PROFILE_NAME_CHARS,
  MAX_RECORD_ID_CHARS,
  MAX_RULE_SNIPPET_CHARS,
  MAX_STORED_GLOSSARY_ENTRIES,
  MAX_STORED_PREFERENCE_RULES,
  MAX_STORED_PROFILES,
  MAX_USER_PREFERENCE_RULE_CHARS,
  PERSONALIZATION_BUNDLE_FORMAT,
  PERSONALIZATION_SCHEMA_VERSION,
  VALID_PREFERENCE_CATEGORIES,
  VALID_RULE_ORIGINS,
} from "../../shared/constants.ts";
import {
  areRuleScopesMergeable,
  buildRuleScopeKey,
  deriveMergedRuleScope,
  normalizeDedupeText,
  normalizeGlossaryTermKey,
  normalizeRuleAppliesTo,
  normalizeRuleScope,
  sanitizeIsoTimestamp,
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
  RuleSyncMetadata,
} from "../types";
import {
  createTabSyncChannel,
  createTsutefumiDbOpener,
  defaultTsutefumiDb,
  generateClientId,
  requestToPromise,
  runIdbTransaction,
  TSUTEFUMI_STORES,
  type TsutefumiDbOpener,
} from "./tsutefumiDb";

export { normalizeGlossaryTermKey };

const SYNC_CHANNEL_NAME = "tsutefumi_personalization_sync";
const ACTIVE_PROFILES_META_KEY = "active_profile_ids";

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

export interface RuleListFilter {
  profileIds?: readonly string[];
  enabledOnly?: boolean;
}

/** Options for bulk-clearing profile-scoped records (preference rules or glossary entries). */
export interface ClearRecordsOptions {
  profileIds?: readonly string[];
  bypassReadOnly?: boolean;
}

/**
 * One merge group to apply. The merged rule's targets, scope, and enabled state are
 * always derived from the source rules inside the store transaction, never taken
 * from the caller (whose data originates from LLM output).
 */
export interface ApplyConsolidationGroupInput {
  source_rule_ids: readonly string[];
  merged_rule: string;
  category: PreferenceRuleCategory;
  reason?: string;
  /**
   * `updated_at` of each source rule at analysis time. When given, the group is skipped
   * if any source rule has been edited, toggled, or deleted since, so a stale merge never
   * overwrites newer user changes.
   */
  expected_updated_at?: Readonly<Record<string, string>>;
}

export interface ConsolidatePreferenceRulesResult {
  created: PreferenceRuleRecord[];
  removedIds: string[];
  /** Groups rejected because their source rules changed, conflict, or are not writable. */
  skippedGroups: number;
}

export interface ImportBundleResult {
  profilesImported: number;
  preferenceRulesImported: number;
  glossaryEntriesImported: number;
  skipped: number;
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

/**
 * The provenance without what came from one of `historyIds`, or the same object when nothing
 * refers to them. Provenance left with nothing to say becomes null.
 */
function withoutHistoryProvenance(
  provenance: RuleProvenance | null | undefined,
  historyIds: ReadonlySet<string>,
): RuleProvenance | null | undefined {
  if (!provenance?.history_id || !historyIds.has(provenance.history_id)) return provenance;
  const { history_id: _historyId, qa_message_ids: _qaIds, snippet: _snippet, ...rest } = provenance;
  return Object.keys(rest).length > 0 ? rest : null;
}

export interface CreatePersonalizationStoreOptions {
  dbName?: string;
  idbFactory?: IDBFactory | null;
  dbOpener?: TsutefumiDbOpener;
  now?: () => string;
  generateId?: () => string;
}

function normalizeProvenance(raw: unknown): RuleProvenance | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const provenance: RuleProvenance = {};
  if (typeof rec.history_id === "string" && rec.history_id.trim()) {
    const cleanId = sanitizeSingleLineText(rec.history_id, MAX_RECORD_ID_CHARS);
    if (cleanId) provenance.history_id = cleanId;
  }
  if (Array.isArray(rec.qa_message_ids)) {
    const ids = rec.qa_message_ids
      .filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
      .slice(0, 20)
      .map((x) => sanitizeSingleLineText(x, MAX_RECORD_ID_CHARS))
      .filter(Boolean);
    if (ids.length > 0) provenance.qa_message_ids = ids;
  }
  if (typeof rec.snippet === "string" && rec.snippet.trim()) {
    const snippet = sanitizeSingleLineText(rec.snippet, MAX_RULE_SNIPPET_CHARS);
    if (snippet) provenance.snippet = snippet;
  }
  if (Array.isArray(rec.merged_from_ids)) {
    const ids = rec.merged_from_ids
      .filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
      .slice(0, 50)
      .map((x) => sanitizeSingleLineText(x, MAX_RECORD_ID_CHARS))
      .filter(Boolean);
    if (ids.length > 0) provenance.merged_from_ids = ids;
  }
  return Object.keys(provenance).length > 0 ? provenance : null;
}

function normalizeSyncMetadata(raw: unknown): RuleSyncMetadata | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const sync: RuleSyncMetadata = {};
  if (typeof rec.remote_id === "string") {
    const id = sanitizeSingleLineText(rec.remote_id, MAX_RECORD_ID_CHARS);
    if (id) sync.remote_id = id;
  }
  if (typeof rec.etag === "string") {
    const etag = sanitizeSingleLineText(rec.etag, MAX_RECORD_ID_CHARS);
    if (etag) sync.etag = etag;
  }
  if (typeof rec.revision === "number" && Number.isFinite(rec.revision)) {
    sync.revision = Math.max(0, Math.floor(rec.revision));
  }
  if (typeof rec.synced_at === "string") {
    const ts = sanitizeSingleLineText(rec.synced_at, 64);
    if (ts && Number.isFinite(Date.parse(ts))) sync.synced_at = ts;
  }
  return Object.keys(sync).length > 0 ? sync : undefined;
}

function normalizePriority(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 0;
  return Math.max(-1000, Math.min(1000, Math.floor(raw)));
}

function normalizeOrigin(raw: unknown, fallback: RuleOrigin = "manual"): RuleOrigin {
  return typeof raw === "string" && VALID_RULE_ORIGINS.has(raw) ? (raw as RuleOrigin) : fallback;
}

function normalizeProfile(
  raw: Partial<RuleProfileRecord>,
  fallbackNow: string,
  options?: { stripSync?: boolean },
): RuleProfileRecord {
  const id = sanitizeSingleLineText(raw.id, MAX_RECORD_ID_CHARS) || DEFAULT_PROFILE_ID;
  // Strictly enforce that only the canonical DEFAULT_PROFILE_ID can be the default profile.
  const isDefault = id === DEFAULT_PROFILE_ID;
  const createdAt = sanitizeIsoTimestamp(raw.created_at, fallbackNow);
  const updatedAt = sanitizeIsoTimestamp(raw.updated_at, createdAt);
  const sync = options?.stripSync ? undefined : normalizeSyncMetadata(raw.sync);
  return {
    id,
    schema_version: 1,
    name:
      sanitizeSingleLineText(raw.name, MAX_PROFILE_NAME_CHARS) ||
      (isDefault ? "Default" : "Profile"),
    description: sanitizeSingleLineText(raw.description, MAX_PROFILE_DESC_CHARS),
    is_default: isDefault,
    ownership: isDefault ? "personal" : raw.ownership === "team" ? "team" : "personal",
    read_only: isDefault ? false : Boolean(raw.read_only),
    enabled: isDefault ? true : raw.enabled !== false,
    sort_order:
      typeof raw.sort_order === "number" && Number.isFinite(raw.sort_order)
        ? Math.floor(raw.sort_order)
        : 0,
    created_at: createdAt,
    updated_at: updatedAt,
    ...(sync ? { sync } : {}),
  };
}

function normalizePreferenceRule(
  raw: Partial<PreferenceRuleRecord>,
  fallbackNow: string,
  options?: { defaultOrigin?: RuleOrigin; stripSync?: boolean; fallbackId?: () => string },
): PreferenceRuleRecord {
  const category: PreferenceRuleCategory =
    typeof raw.category === "string" && VALID_PREFERENCE_CATEGORIES.has(raw.category)
      ? (raw.category as PreferenceRuleCategory)
      : "style";
  const createdAt = sanitizeIsoTimestamp(raw.created_at, fallbackNow);
  const updatedAt = sanitizeIsoTimestamp(raw.updated_at, createdAt);
  const sync = options?.stripSync ? undefined : normalizeSyncMetadata(raw.sync);
  return {
    id:
      sanitizeSingleLineText(raw.id, MAX_RECORD_ID_CHARS) ||
      (options?.fallbackId ?? generateClientId)(),
    schema_version: 1,
    profile_id: sanitizeSingleLineText(raw.profile_id, MAX_RECORD_ID_CHARS) || DEFAULT_PROFILE_ID,
    category,
    rule: sanitizeSingleLineText(raw.rule, MAX_USER_PREFERENCE_RULE_CHARS),
    applies_to: normalizeRuleAppliesTo(raw.applies_to, category),
    scope: normalizeRuleScope(raw.scope),
    enabled: raw.enabled !== false,
    priority: normalizePriority(raw.priority),
    origin: normalizeOrigin(raw.origin, options?.defaultOrigin ?? "manual"),
    provenance: normalizeProvenance(raw.provenance),
    created_at: createdAt,
    updated_at: updatedAt,
    ...(sync ? { sync } : {}),
  };
}

function normalizeGlossaryEntry(
  raw: Partial<GlossaryEntryRecord>,
  fallbackNow: string,
  options?: { defaultOrigin?: RuleOrigin; stripSync?: boolean; fallbackId?: () => string },
): GlossaryEntryRecord {
  const sourceTerm = sanitizeSingleLineText(raw.source_term, MAX_GLOSSARY_TERM_CHARS);
  const doNotTranslate = Boolean(raw.do_not_translate);
  const targetTerm = doNotTranslate
    ? ""
    : sanitizeSingleLineText(raw.target_term, MAX_GLOSSARY_TERM_CHARS);
  const createdAt = sanitizeIsoTimestamp(raw.created_at, fallbackNow);
  const updatedAt = sanitizeIsoTimestamp(raw.updated_at, createdAt);
  const sync = options?.stripSync ? undefined : normalizeSyncMetadata(raw.sync);
  return {
    id:
      sanitizeSingleLineText(raw.id, MAX_RECORD_ID_CHARS) ||
      (options?.fallbackId ?? generateClientId)(),
    schema_version: 1,
    profile_id: sanitizeSingleLineText(raw.profile_id, MAX_RECORD_ID_CHARS) || DEFAULT_PROFILE_ID,
    source_term: sourceTerm,
    source_term_normalized: normalizeGlossaryTermKey(sourceTerm),
    target_term: targetTerm,
    do_not_translate: doNotTranslate,
    case_sensitive: Boolean(raw.case_sensitive),
    note: sanitizeSingleLineText(raw.note, MAX_GLOSSARY_NOTE_CHARS),
    scope: normalizeRuleScope(raw.scope),
    enabled: raw.enabled !== false,
    priority: normalizePriority(raw.priority),
    origin: normalizeOrigin(raw.origin, options?.defaultOrigin ?? "manual"),
    provenance: normalizeProvenance(raw.provenance),
    created_at: createdAt,
    updated_at: updatedAt,
    ...(sync ? { sync } : {}),
  };
}

function makePreferenceRuleDedupeKey(rule: {
  profile_id: string;
  rule: string;
  scope: RuleScope;
}): string {
  return `${rule.profile_id}::${buildRuleScopeKey(rule.scope)}::${normalizeDedupeText(rule.rule)}`;
}

function makeGlossaryDedupeKey(entry: {
  profile_id: string;
  source_term_normalized: string;
  source_term: string;
  target_term: string;
  do_not_translate: boolean;
  case_sensitive: boolean;
  scope: RuleScope;
}): string {
  const srcKey = entry.case_sensitive ? entry.source_term : entry.source_term_normalized;
  const tgtKey = entry.do_not_translate ? "__DNT__" : normalizeGlossaryTermKey(entry.target_term);
  return `${entry.profile_id}::${buildRuleScopeKey(entry.scope)}::${entry.case_sensitive ? "cs" : "ci"}::${srcKey}::${tgtKey}`;
}

function compareRulesDesc(
  a: { priority: number; updated_at: string; created_at: string; id: string },
  b: { priority: number; updated_at: string; created_at: string; id: string },
): number {
  if (a.priority !== b.priority) return b.priority - a.priority;
  if (a.updated_at !== b.updated_at) return a.updated_at < b.updated_at ? 1 : -1;
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

function compareProfilesAsc(a: RuleProfileRecord, b: RuleProfileRecord): number {
  if (a.is_default !== b.is_default) return a.is_default ? -1 : 1;
  if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
  return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0;
}

function cloneRecord<T>(record: T): T {
  return structuredClone(record);
}

function filterRuleList<T extends { profile_id: string; enabled: boolean }>(
  items: T[],
  filter?: RuleListFilter,
): T[] {
  const profileSet =
    filter?.profileIds && filter.profileIds.length > 0 ? new Set(filter.profileIds) : null;
  const enabledOnly = Boolean(filter?.enabledOnly);
  return items.filter((item) => {
    if (profileSet && !profileSet.has(item.profile_id)) return false;
    if (enabledOnly && !item.enabled) return false;
    return true;
  });
}

function makeDefaultProfileRecord(timestamp: string): RuleProfileRecord {
  return {
    id: DEFAULT_PROFILE_ID,
    schema_version: 1,
    name: "Default",
    description: "",
    is_default: true,
    ownership: "personal",
    read_only: false,
    enabled: true,
    sort_order: 0,
    created_at: timestamp,
    updated_at: timestamp,
  };
}

function mergeScope(
  existing: RuleScope | undefined,
  incoming: Partial<RuleScope> | undefined,
): RuleScope {
  if (!incoming) {
    return existing ? normalizeRuleScope(existing) : normalizeRuleScope(null);
  }
  return normalizeRuleScope({
    source_lang:
      incoming.source_lang !== undefined ? incoming.source_lang : (existing?.source_lang ?? null),
    target_lang:
      incoming.target_lang !== undefined ? incoming.target_lang : (existing?.target_lang ?? null),
    tones: incoming.tones !== undefined ? incoming.tones : (existing?.tones ?? []),
  });
}

/** Thin store-table view unifying IndexedDB objectStores and in-memory Maps. */
/**
 * Resolve and validate the source rules of one merge group inside the store transaction.
 * Returns null when the group must be skipped: fewer than 2 rules, a missing or read-only
 * rule, rules spanning profiles or mixing enabled/disabled states, conflicting scopes, or
 * a rule that changed after the analysis snapshot (`expectedUpdatedAt`).
 */
function collectMergeableSourceRules(
  ids: readonly string[],
  ruleMap: ReadonlyMap<string, PreferenceRuleRecord>,
  readOnlyProfiles: ReadonlySet<string>,
  expectedUpdatedAt?: Readonly<Record<string, string>>,
): PreferenceRuleRecord[] | null {
  if (ids.length < 2) return null;
  const rules: PreferenceRuleRecord[] = [];
  for (const id of ids) {
    const found = ruleMap.get(id);
    if (!found || readOnlyProfiles.has(found.profile_id)) return null;
    if (
      expectedUpdatedAt &&
      (!Object.hasOwn(expectedUpdatedAt, id) || expectedUpdatedAt[id] !== found.updated_at)
    ) {
      return null;
    }
    rules.push(found);
  }
  const [first] = rules;
  if (!first) return null;
  // Never merge across profiles, and never revive disabled guidance inside an enabled rule.
  if (rules.some((r) => r.profile_id !== first.profile_id || r.enabled !== first.enabled)) {
    return null;
  }
  if (!areRuleScopesMergeable(rules.map((r) => r.scope))) return null;
  return rules;
}

interface TableAccess<T> {
  getAll(): Promise<T[]>;
  get(key: string): Promise<T | undefined>;
  count(): Promise<number>;
  put(value: T): void;
  delete(key: string): void;
  clear(existingKeys?: readonly string[]): void;
}

function wrapIdbStore<T>(store: IDBObjectStore): TableAccess<T> {
  return {
    getAll: () => requestToPromise<T[]>(store.getAll()),
    get: (key) => requestToPromise<T | undefined>(store.get(key)),
    count: () => requestToPromise<number>(store.count()),
    put: (value) => {
      store.put(value);
    },
    delete: (key) => {
      store.delete(key);
    },
    clear: (existingKeys) => {
      if (typeof store.clear === "function") {
        store.clear();
      } else if (existingKeys) {
        for (const k of existingKeys) store.delete(k);
      }
    },
  };
}

function wrapMemoryMap<T>(map: Map<string, T>, getKey: (v: T) => string): TableAccess<T> {
  return {
    getAll: async () => Array.from(map.values(), cloneRecord),
    get: async (key) => {
      const val = map.get(key);
      return val === undefined ? undefined : cloneRecord(val);
    },
    count: async () => map.size,
    put: (value) => {
      map.set(getKey(value), cloneRecord(value));
    },
    delete: (key) => {
      map.delete(key);
    },
    clear: () => {
      map.clear();
    },
  };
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

  const memProfiles = new Map<string, RuleProfileRecord>();
  const memRules = new Map<string, PreferenceRuleRecord>();
  const memGlossary = new Map<string, GlossaryEntryRecord>();
  const memMeta = new Map<string, PersonalizationMetaRecord>();

  const tabSync = createTabSyncChannel(`${SYNC_CHANNEL_NAME}:${dbOpener.dbName}`);

  interface StoreTables {
    profiles: TableAccess<RuleProfileRecord>;
    rules: TableAccess<PreferenceRuleRecord>;
    glossary: TableAccess<GlossaryEntryRecord>;
    meta: TableAccess<PersonalizationMetaRecord>;
  }

  const withTables = async <T>(
    storeKeys: readonly (keyof StoreTables)[],
    mode: IDBTransactionMode,
    fn: (tables: StoreTables) => Promise<T>,
  ): Promise<T> => {
    const db = await dbOpener.openDb();
    if (!db) {
      return fn({
        profiles: wrapMemoryMap(memProfiles, (p) => p.id),
        rules: wrapMemoryMap(memRules, (r) => r.id),
        glossary: wrapMemoryMap(memGlossary, (g) => g.id),
        meta: wrapMemoryMap(memMeta, (m) => m.key),
      });
    }

    const nameMap: Record<keyof StoreTables, string> = {
      profiles: TSUTEFUMI_STORES.ruleProfiles,
      rules: TSUTEFUMI_STORES.preferenceRules,
      glossary: TSUTEFUMI_STORES.glossaryEntries,
      meta: TSUTEFUMI_STORES.personalizationMeta,
    };
    const idbStoreNames = storeKeys.map((k) => nameMap[k]);

    return runIdbTransaction(db, idbStoreNames, mode, (tx) => {
      const getTable = <R>(key: keyof StoreTables): TableAccess<R> =>
        wrapIdbStore<R>(tx.objectStore(nameMap[key]));
      const proxy = {
        get profiles() {
          return getTable<RuleProfileRecord>("profiles");
        },
        get rules() {
          return getTable<PreferenceRuleRecord>("rules");
        },
        get glossary() {
          return getTable<GlossaryEntryRecord>("glossary");
        },
        get meta() {
          return getTable<PersonalizationMetaRecord>("meta");
        },
      };
      return fn(proxy);
    });
  };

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
    const profile = await profilesTable.get(profileId);
    if (profile?.read_only) {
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

    const deleted = await withTables(["profiles", tableKey], "readwrite", async (t) => {
      const table: TableAccess<{ id: string; profile_id: string }> = t[tableKey];
      const [allProfilesRaw, allItems] = await Promise.all([t.profiles.getAll(), table.getAll()]);
      const readOnlyProfiles = new Set(
        allProfilesRaw.filter((p) => p.read_only && p.id !== DEFAULT_PROFILE_ID).map((p) => p.id),
      );
      let count = 0;
      for (const item of allItems) {
        if (profileSet && !profileSet.has(item.profile_id)) continue;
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
        const readOnlyProfiles = new Set(
          allProfilesRaw.filter((p) => p.read_only && p.id !== DEFAULT_PROFILE_ID).map((p) => p.id),
        );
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
        const [allProfilesRaw, allRulesRaw] = await Promise.all([
          t.profiles.getAll(),
          t.rules.getAll(),
        ]);

        const readOnlyProfiles = new Set(
          allProfilesRaw.filter((p) => p.read_only && p.id !== DEFAULT_PROFILE_ID).map((p) => p.id),
        );
        const ruleMap = new Map<string, PreferenceRuleRecord>();
        for (const rawRule of allRulesRaw) {
          const norm = normalizePreferenceRule(rawRule, timestamp);
          ruleMap.set(norm.id, norm);
        }

        const claimedIds = new Set<string>();
        const created: PreferenceRuleRecord[] = [];
        const removedIds: string[] = [];
        let skippedGroups = 0;

        for (const group of groups) {
          const cleanMergedRule = sanitizeSingleLineText(
            group.merged_rule,
            MAX_USER_PREFERENCE_RULE_CHARS,
          );
          const uniqueSourceIds = Array.from(
            new Set(
              group.source_rule_ids
                .map((id) => sanitizeSingleLineText(id, MAX_RECORD_ID_CHARS))
                .filter((id) => Boolean(id) && !claimedIds.has(id)),
            ),
          );
          const sourceRules = cleanMergedRule
            ? collectMergeableSourceRules(
                uniqueSourceIds,
                ruleMap,
                readOnlyProfiles,
                group.expected_updated_at,
              )
            : null;
          const targetProfileId = sourceRules?.[0]?.profile_id;
          if (!sourceRules || !targetProfileId) {
            skippedGroups += 1;
            continue;
          }

          const maxPriority = sourceRules.reduce(
            (acc, item) => Math.max(acc, item.priority),
            sourceRules[0]?.priority ?? 0,
          );
          const mergedCategory: PreferenceRuleCategory = VALID_PREFERENCE_CATEGORIES.has(
            group.category,
          )
            ? group.category
            : (sourceRules[0]?.category ?? "style");
          const cleanReason = sanitizeSingleLineText(group.reason, MAX_RULE_SNIPPET_CHARS);

          const mergedRecord = normalizePreferenceRule(
            {
              id: nextId(),
              profile_id: targetProfileId,
              category: mergedCategory,
              rule: cleanMergedRule,
              applies_to: sourceRules.flatMap((r) => r.applies_to),
              scope: deriveMergedRuleScope(sourceRules.map((r) => r.scope)),
              enabled: sourceRules[0]?.enabled ?? true,
              priority: maxPriority,
              origin: "merged",
              provenance: {
                merged_from_ids: uniqueSourceIds,
                ...(cleanReason ? { snippet: cleanReason } : {}),
              },
              created_at: timestamp,
              updated_at: timestamp,
            },
            timestamp,
          );

          for (const id of uniqueSourceIds) {
            claimedIds.add(id);
            t.rules.delete(id);
            ruleMap.delete(id);
            removedIds.push(id);
          }
          t.rules.put(mergedRecord);
          ruleMap.set(mergedRecord.id, mergedRecord);
          created.push(cloneRecord(mergedRecord));
        }

        return { created, removedIds, skippedGroups };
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
        const readOnlyProfiles = new Set(
          allProfilesRaw.filter((p) => p.read_only && p.id !== DEFAULT_PROFILE_ID).map((p) => p.id),
        );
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
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error("Invalid personalization backup file.");
      }
      const bundle = raw as Record<string, unknown>;
      if (bundle.format !== PERSONALIZATION_BUNDLE_FORMAT) {
        throw new Error("Unsupported backup format.");
      }
      if (bundle.schema_version !== PERSONALIZATION_SCHEMA_VERSION) {
        throw new Error("Unsupported backup schema version.");
      }

      const mode = importOptions?.mode ?? "merge";
      const timestamp = now();

      const rawProfiles = Array.isArray(bundle.profiles) ? bundle.profiles : [];
      const rawRules = Array.isArray(bundle.preference_rules) ? bundle.preference_rules : [];
      const rawGlossary = Array.isArray(bundle.glossary_entries) ? bundle.glossary_entries : [];

      if (
        rawProfiles.length > MAX_PERSONALIZATION_IMPORT_RAW_ITEMS ||
        rawRules.length > MAX_PERSONALIZATION_IMPORT_RAW_ITEMS ||
        rawGlossary.length > MAX_PERSONALIZATION_IMPORT_RAW_ITEMS
      ) {
        throw new Error("Personalization backup contains too many entries.");
      }

      let skipped = 0;

      // Normalize & deduplicate incoming profiles outside the IDB transaction.
      const incomingProfiles: RuleProfileRecord[] = [];
      const seenIncomingProfileIds = new Set<string>();
      for (const item of rawProfiles) {
        if (incomingProfiles.length >= MAX_STORED_PROFILES) {
          skipped += 1;
          continue;
        }
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          skipped += 1;
          continue;
        }
        const rec = item as Partial<RuleProfileRecord>;
        const rawId = sanitizeSingleLineText(rec.id, MAX_RECORD_ID_CHARS);
        if (!rawId || seenIncomingProfileIds.has(rawId)) {
          skipped += 1;
          continue;
        }
        seenIncomingProfileIds.add(rawId);
        incomingProfiles.push(
          normalizeProfile({ ...rec, id: rawId }, timestamp, { stripSync: true }),
        );
      }

      // Fast-filter & normalize incoming rules outside the IDB transaction.
      const incomingRules: PreferenceRuleRecord[] = [];
      for (const item of rawRules) {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          skipped += 1;
          continue;
        }
        const rec = item as Partial<PreferenceRuleRecord>;
        if (typeof rec.rule !== "string" || !rec.rule.trim()) {
          skipped += 1;
          continue;
        }
        const normalized = normalizePreferenceRule(rec, timestamp, {
          defaultOrigin: "import",
          stripSync: true,
          fallbackId: nextId,
        });
        if (!normalized.rule) {
          skipped += 1;
          continue;
        }
        incomingRules.push(normalized);
      }

      const incomingGlossary: GlossaryEntryRecord[] = [];
      for (const item of rawGlossary) {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          skipped += 1;
          continue;
        }
        const rec = item as Partial<GlossaryEntryRecord>;
        if (typeof rec.source_term !== "string" || !rec.source_term.trim()) {
          skipped += 1;
          continue;
        }
        const normalized = normalizeGlossaryEntry(rec, timestamp, {
          defaultOrigin: "import",
          stripSync: true,
          fallbackId: nextId,
        });
        if (!normalized.source_term || (!normalized.do_not_translate && !normalized.target_term)) {
          skipped += 1;
          continue;
        }
        incomingGlossary.push(normalized);
      }

      const result = await withTables(
        ["profiles", "rules", "glossary", "meta"],
        "readwrite",
        async (t) => {
          const [existingProfilesRaw, existingRulesRaw, existingGlossaryRaw, activeMeta] =
            await Promise.all([
              t.profiles.getAll(),
              t.rules.getAll(),
              t.glossary.getAll(),
              t.meta.get(ACTIVE_PROFILES_META_KEY),
            ]);

          const existingProfiles = existingProfilesRaw.map((p) => normalizeProfile(p, timestamp));
          const existingRules = existingRulesRaw.map((r) => normalizePreferenceRule(r, timestamp));
          const existingGlossary = existingGlossaryRaw.map((g) =>
            normalizeGlossaryEntry(g, timestamp),
          );

          if (mode === "replace") {
            t.profiles.clear(existingProfilesRaw.map((p) => p.id));
            t.rules.clear(existingRulesRaw.map((r) => r.id));
            t.glossary.clear(existingGlossaryRaw.map((g) => g.id));
          }

          const knownProfileIds = new Set<string>([DEFAULT_PROFILE_ID]);
          const existingProfileMap = new Map<string, RuleProfileRecord>();
          // A merge must not add to a read-only profile already here, the same as any other edit.
          const lockedProfileIds = new Set<string>();
          if (mode === "merge") {
            for (const p of existingProfiles) {
              knownProfileIds.add(p.id);
              existingProfileMap.set(p.id, p);
              if (p.read_only && p.id !== DEFAULT_PROFILE_ID) lockedProfileIds.add(p.id);
            }
          }

          let profilesImported = 0;
          let hasDefault = existingProfileMap.has(DEFAULT_PROFILE_ID);

          for (const p of incomingProfiles) {
            if (p.id === DEFAULT_PROFILE_ID) {
              hasDefault = true;
              if (mode === "replace" || !existingProfileMap.has(DEFAULT_PROFILE_ID)) {
                t.profiles.put(p);
                profilesImported += 1;
              }
              continue;
            }
            if (mode === "merge" && existingProfileMap.has(p.id)) {
              continue;
            }
            if (knownProfileIds.size >= MAX_STORED_PROFILES) {
              skipped += 1;
              continue;
            }
            knownProfileIds.add(p.id);
            t.profiles.put(p);
            profilesImported += 1;
          }

          if (!hasDefault) {
            t.profiles.put(makeDefaultProfileRecord(timestamp));
          }

          // Reconcile active_profile_ids on replace mode so removed profiles never hide imported rules.
          if (mode === "replace") {
            const currentActive = Array.isArray(activeMeta?.value)
              ? activeMeta.value.filter(
                  (id): id is string => typeof id === "string" && knownProfileIds.has(id),
                )
              : [];
            t.meta.put({
              key: ACTIVE_PROFILES_META_KEY,
              value: currentActive.length > 0 ? currentActive : [DEFAULT_PROFILE_ID],
              updated_at: timestamp,
            });
          }

          const existingRuleKeys = new Set<string>();
          const usedRuleIds = new Set<string>();
          let ruleCount = 0;
          if (mode === "merge") {
            ruleCount = existingRules.length;
            for (const r of existingRules) {
              existingRuleKeys.add(makePreferenceRuleDedupeKey(r));
              usedRuleIds.add(r.id);
            }
          }

          let preferenceRulesImported = 0;
          for (const rec of incomingRules) {
            if (ruleCount >= MAX_STORED_PREFERENCE_RULES) {
              skipped += 1;
              continue;
            }
            const safeProfileId = knownProfileIds.has(rec.profile_id)
              ? rec.profile_id
              : DEFAULT_PROFILE_ID;
            if (lockedProfileIds.has(safeProfileId)) {
              skipped += 1;
              continue;
            }
            const dedupeKey = makePreferenceRuleDedupeKey({
              profile_id: safeProfileId,
              rule: rec.rule,
              scope: rec.scope,
            });
            if (existingRuleKeys.has(dedupeKey)) {
              skipped += 1;
              continue;
            }
            existingRuleKeys.add(dedupeKey);
            const safeId = mode === "merge" || usedRuleIds.has(rec.id) ? nextId() : rec.id;
            usedRuleIds.add(safeId);
            t.rules.put({
              ...rec,
              id: safeId,
              profile_id: safeProfileId,
            });
            ruleCount += 1;
            preferenceRulesImported += 1;
          }

          const existingGlossaryKeys = new Set<string>();
          const usedGlossaryIds = new Set<string>();
          let glossaryCount = 0;
          if (mode === "merge") {
            glossaryCount = existingGlossary.length;
            for (const g of existingGlossary) {
              existingGlossaryKeys.add(makeGlossaryDedupeKey(g));
              usedGlossaryIds.add(g.id);
            }
          }

          let glossaryEntriesImported = 0;
          for (const rec of incomingGlossary) {
            if (glossaryCount >= MAX_STORED_GLOSSARY_ENTRIES) {
              skipped += 1;
              continue;
            }
            const safeProfileId = knownProfileIds.has(rec.profile_id)
              ? rec.profile_id
              : DEFAULT_PROFILE_ID;
            if (lockedProfileIds.has(safeProfileId)) {
              skipped += 1;
              continue;
            }
            const candidate: GlossaryEntryRecord = {
              ...rec,
              profile_id: safeProfileId,
            };
            const dedupeKey = makeGlossaryDedupeKey(candidate);
            if (existingGlossaryKeys.has(dedupeKey)) {
              skipped += 1;
              continue;
            }
            existingGlossaryKeys.add(dedupeKey);
            const safeGlossaryId =
              mode === "merge" || usedGlossaryIds.has(rec.id) ? nextId() : rec.id;
            usedGlossaryIds.add(safeGlossaryId);
            t.glossary.put({
              ...candidate,
              id: safeGlossaryId,
            });
            glossaryCount += 1;
            glossaryEntriesImported += 1;
          }

          return {
            profilesImported,
            preferenceRulesImported,
            glossaryEntriesImported,
            skipped,
          };
        },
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
