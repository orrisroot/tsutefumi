/**
 * Personalization records as stored: normalizing what is read or imported, the keys that find
 * duplicates, and the sort orders lists are shown in. Pure functions; no storage access.
 */

import {
  DEFAULT_PROFILE_ID,
  MAX_GLOSSARY_NOTE_CHARS,
  MAX_GLOSSARY_TERM_CHARS,
  MAX_PROFILE_DESC_CHARS,
  MAX_PROFILE_NAME_CHARS,
  MAX_RECORD_ID_CHARS,
  MAX_RULE_SNIPPET_CHARS,
  MAX_USER_PREFERENCE_RULE_CHARS,
  VALID_PREFERENCE_CATEGORIES,
  VALID_RULE_ORIGINS,
} from "../../shared/constants.ts";
import {
  buildRuleScopeKey,
  normalizeDedupeText,
  normalizeGlossaryTermKey,
  normalizeRuleAppliesTo,
  normalizeRuleScope,
  sanitizeIsoTimestamp,
  sanitizeSingleLineText,
} from "../../shared/personalization.ts";
import type {
  GlossaryEntryRecord,
  PreferenceRuleCategory,
  PreferenceRuleRecord,
  RuleOrigin,
  RuleProfileRecord,
  RuleProvenance,
  RuleScope,
  RuleSyncMetadata,
} from "../types";
import { generateClientId } from "./tsutefumiDb";

export interface RuleListFilter {
  profileIds?: readonly string[];
  enabledOnly?: boolean;
}

/**
 * The provenance without what came from one of `historyIds`, or the same object when nothing
 * refers to them. Provenance left with nothing to say becomes null.
 */
export function withoutHistoryProvenance(
  provenance: RuleProvenance | null | undefined,
  historyIds: ReadonlySet<string>,
): RuleProvenance | null | undefined {
  if (!provenance?.history_id || !historyIds.has(provenance.history_id)) return provenance;
  const { history_id: _historyId, qa_message_ids: _qaIds, snippet: _snippet, ...rest } = provenance;
  return Object.keys(rest).length > 0 ? rest : null;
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

export function normalizeProfile(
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

export function normalizePreferenceRule(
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

export function normalizeGlossaryEntry(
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

export function makePreferenceRuleDedupeKey(rule: {
  profile_id: string;
  rule: string;
  scope: RuleScope;
}): string {
  return `${rule.profile_id}::${buildRuleScopeKey(rule.scope)}::${normalizeDedupeText(rule.rule)}`;
}

export function makeGlossaryDedupeKey(entry: {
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

export function compareRulesDesc(
  a: { priority: number; updated_at: string; created_at: string; id: string },
  b: { priority: number; updated_at: string; created_at: string; id: string },
): number {
  if (a.priority !== b.priority) return b.priority - a.priority;
  if (a.updated_at !== b.updated_at) return a.updated_at < b.updated_at ? 1 : -1;
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

export function compareProfilesAsc(a: RuleProfileRecord, b: RuleProfileRecord): number {
  if (a.is_default !== b.is_default) return a.is_default ? -1 : 1;
  if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
  return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0;
}

export function cloneRecord<T>(record: T): T {
  return structuredClone(record);
}

export function filterRuleList<T extends { profile_id: string; enabled: boolean }>(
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

/** Whether a profile refuses edits. The default profile always takes them, whatever it says. */
export function isProfileReadOnly(
  profile: Pick<RuleProfileRecord, "id" | "read_only"> | undefined,
): boolean {
  return Boolean(profile?.read_only) && profile?.id !== DEFAULT_PROFILE_ID;
}

/** Ids of the stored profiles that refuse edits. */
export function readOnlyProfileIds(
  profiles: readonly Pick<RuleProfileRecord, "id" | "read_only">[],
): Set<string> {
  return new Set(profiles.filter(isProfileReadOnly).map((p) => p.id));
}

export function makeDefaultProfileRecord(timestamp: string): RuleProfileRecord {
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

export function mergeScope(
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
