/**
 * Shape checks on the structured results of the extraction and consolidation streams, before
 * the UI renders them. The server already validates both; these keep a malformed response
 * (a server bug, or a proxy rewriting the body) from breaking the panel that shows it: an item
 * missing what it needs is dropped, and its scope and targets are normalized again.
 */

import {
  MAX_EXTRACT_REASON_CHARS,
  MAX_GLOSSARY_NOTE_CHARS,
  MAX_GLOSSARY_TERM_CHARS,
  MAX_RECORD_ID_CHARS,
  MAX_USER_PREFERENCE_RULE_CHARS,
  VALID_PREFERENCE_CATEGORIES,
} from "../../shared/constants.ts";
import {
  normalizeRuleAppliesTo,
  normalizeRuleScope,
  sanitizeSingleLineText,
} from "../../shared/personalization.ts";
import type {
  ConsolidatedRuleGroup,
  ConsolidatePreferencesStreamResult,
  ExtractedRuleCandidate,
  ExtractPreferencesStreamResult,
  PreferenceRuleCategory,
  RuleScope,
} from "../types";

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asCategory(value: unknown): PreferenceRuleCategory {
  return typeof value === "string" && VALID_PREFERENCE_CATEGORIES.has(value)
    ? (value as PreferenceRuleCategory)
    : "style";
}

function asScope(value: unknown): RuleScope {
  return normalizeRuleScope(asRecord(value) as Partial<RuleScope> | null);
}

/** The fields every stream result carries besides its payload. */
function guardResultBase(result: UnknownRecord | null) {
  return {
    provider_id: asText(result?.provider_id),
    provider_name: asText(result?.provider_name),
    model_name: asText(result?.model_name),
    reasoning_text: asText(result?.reasoning_text),
  };
}

function guardCandidate(raw: unknown): ExtractedRuleCandidate | null {
  const item = asRecord(raw);
  if (!item) return null;
  const reason = sanitizeSingleLineText(item.reason, MAX_EXTRACT_REASON_CHARS);
  const scope = asScope(item.scope);

  if (item.kind === "glossary") {
    const sourceTerm = sanitizeSingleLineText(item.source_term, MAX_GLOSSARY_TERM_CHARS);
    const doNotTranslate = item.do_not_translate === true;
    const targetTerm = doNotTranslate
      ? ""
      : sanitizeSingleLineText(item.target_term, MAX_GLOSSARY_TERM_CHARS);
    if (!sourceTerm || (!doNotTranslate && !targetTerm)) return null;
    return {
      kind: "glossary",
      source_term: sourceTerm,
      target_term: targetTerm,
      do_not_translate: doNotTranslate,
      note: sanitizeSingleLineText(item.note, MAX_GLOSSARY_NOTE_CHARS),
      scope,
      reason,
    };
  }

  if (item.kind !== "preference") return null;
  const rule = sanitizeSingleLineText(item.rule, MAX_USER_PREFERENCE_RULE_CHARS);
  if (!rule) return null;
  const category = asCategory(item.category);
  return {
    kind: "preference",
    category,
    rule,
    applies_to: normalizeRuleAppliesTo(item.applies_to, category),
    scope,
    reason,
  };
}

function guardGroup(raw: unknown): ConsolidatedRuleGroup | null {
  const item = asRecord(raw);
  if (!item || !Array.isArray(item.source_rule_ids)) return null;
  const sourceRuleIds = Array.from(
    new Set(
      item.source_rule_ids
        .map((id) => sanitizeSingleLineText(id, MAX_RECORD_ID_CHARS))
        .filter(Boolean),
    ),
  );
  const mergedRule = sanitizeSingleLineText(item.merged_rule, MAX_USER_PREFERENCE_RULE_CHARS);
  if (sourceRuleIds.length < 2 || !mergedRule) return null;
  const category = asCategory(item.category);
  return {
    source_rule_ids: sourceRuleIds,
    merged_rule: mergedRule,
    category,
    applies_to: normalizeRuleAppliesTo(item.applies_to, category),
    scope: asScope(item.scope),
    reason: sanitizeSingleLineText(item.reason, MAX_EXTRACT_REASON_CHARS),
  };
}

function guardList<T>(value: unknown, guardItem: (raw: unknown) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  return value.map(guardItem).filter((item): item is T => item !== null);
}

export function guardExtractResult(raw: unknown): ExtractPreferencesStreamResult {
  const result = asRecord(raw);
  return { ...guardResultBase(result), candidates: guardList(result?.candidates, guardCandidate) };
}

export function guardConsolidateResult(raw: unknown): ConsolidatePreferencesStreamResult {
  const result = asRecord(raw);
  return { ...guardResultBase(result), groups: guardList(result?.groups, guardGroup) };
}
