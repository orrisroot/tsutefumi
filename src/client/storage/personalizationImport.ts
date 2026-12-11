/** Reading a personalization backup and merging it into the store's tables. */

import {
  DEFAULT_PROFILE_ID,
  MAX_PERSONALIZATION_IMPORT_RAW_ITEMS,
  MAX_RECORD_ID_CHARS,
  MAX_STORED_GLOSSARY_ENTRIES,
  MAX_STORED_PREFERENCE_RULES,
  MAX_STORED_PROFILES,
  PERSONALIZATION_BUNDLE_FORMAT,
  PERSONALIZATION_SCHEMA_VERSION,
} from "../../shared/constants.ts";
import { sanitizeSingleLineText } from "../../shared/personalization.ts";
import type { GlossaryEntryRecord, PreferenceRuleRecord, RuleProfileRecord } from "../types";
import {
  makeDefaultProfileRecord,
  makeGlossaryDedupeKey,
  makePreferenceRuleDedupeKey,
  normalizeGlossaryEntry,
  normalizePreferenceRule,
  normalizeProfile,
} from "./personalizationRecords";
import { ACTIVE_PROFILES_META_KEY, type StoreTables } from "./personalizationTables";

export interface ImportBundleResult {
  profilesImported: number;
  preferenceRulesImported: number;
  glossaryEntriesImported: number;
  skipped: number;
}

/** A backup's records, normalized and checked, before they meet what is stored. */
export interface ParsedImportBundle {
  profiles: RuleProfileRecord[];
  rules: PreferenceRuleRecord[];
  glossary: GlossaryEntryRecord[];
  /** Entries dropped as malformed, duplicated, or over the profile limit. */
  skipped: number;
}

/**
 * Check a backup file's format and version, then normalize its records. Throws when the file is
 * not a backup this version can read or holds more entries than any real backup would.
 */
export function parseImportBundle(
  raw: unknown,
  timestamp: string,
  nextId: () => string,
): ParsedImportBundle {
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
    incomingProfiles.push(normalizeProfile({ ...rec, id: rawId }, timestamp, { stripSync: true }));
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

  return {
    profiles: incomingProfiles,
    rules: incomingRules,
    glossary: incomingGlossary,
    skipped,
  };
}

export interface ImportIntoTablesOptions {
  /** "merge" keeps what is stored; "replace" clears it first. */
  mode: "merge" | "replace";
  timestamp: string;
  nextId: () => string;
}

/**
 * Write a parsed backup into the tables inside the store's transaction. A merge never adds to a
 * read-only profile, skips rules and terms already stored, and gives imported records new ids.
 */
export async function importIntoTables(
  t: StoreTables,
  incoming: ParsedImportBundle,
  { mode, timestamp, nextId }: ImportIntoTablesOptions,
): Promise<ImportBundleResult> {
  const { profiles: incomingProfiles, rules: incomingRules, glossary: incomingGlossary } = incoming;
  let skipped = incoming.skipped;

  const [existingProfilesRaw, existingRulesRaw, existingGlossaryRaw, activeMeta] =
    await Promise.all([
      t.profiles.getAll(),
      t.rules.getAll(),
      t.glossary.getAll(),
      t.meta.get(ACTIVE_PROFILES_META_KEY),
    ]);

  const existingProfiles = existingProfilesRaw.map((p) => normalizeProfile(p, timestamp));
  const existingRules = existingRulesRaw.map((r) => normalizePreferenceRule(r, timestamp));
  const existingGlossary = existingGlossaryRaw.map((g) => normalizeGlossaryEntry(g, timestamp));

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
    const safeProfileId = knownProfileIds.has(rec.profile_id) ? rec.profile_id : DEFAULT_PROFILE_ID;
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
    const safeProfileId = knownProfileIds.has(rec.profile_id) ? rec.profile_id : DEFAULT_PROFILE_ID;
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
    const safeGlossaryId = mode === "merge" || usedGlossaryIds.has(rec.id) ? nextId() : rec.id;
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
}
