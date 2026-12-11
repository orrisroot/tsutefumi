/** Applying approved rule merges inside the store's transaction. */

import {
  DEFAULT_PROFILE_ID,
  MAX_RECORD_ID_CHARS,
  MAX_RULE_SNIPPET_CHARS,
  MAX_USER_PREFERENCE_RULE_CHARS,
  VALID_PREFERENCE_CATEGORIES,
} from "../../shared/constants.ts";
import {
  areRuleScopesMergeable,
  deriveMergedRuleScope,
  sanitizeSingleLineText,
} from "../../shared/personalization.ts";
import type { PreferenceRuleCategory, PreferenceRuleRecord } from "../types";
import { cloneRecord, normalizePreferenceRule } from "./personalizationRecords";
import type { StoreTables } from "./personalizationTables";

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

/**
 * Replace each group's source rules with one merged rule. Groups whose rules changed since the
 * analysis, conflict, or are not writable are skipped; a rule is never claimed by two groups.
 */
export async function consolidateRulesInTables(
  t: Pick<StoreTables, "profiles" | "rules">,
  groups: readonly ApplyConsolidationGroupInput[],
  { timestamp, nextId }: { timestamp: string; nextId: () => string },
): Promise<ConsolidatePreferenceRulesResult> {
  const [allProfilesRaw, allRulesRaw] = await Promise.all([t.profiles.getAll(), t.rules.getAll()]);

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
    const mergedCategory: PreferenceRuleCategory = VALID_PREFERENCE_CATEGORIES.has(group.category)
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
}
