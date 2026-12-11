/**
 * Robust parser and sanitizer for preference & glossary extraction outputs from
 * arbitrary OpenAI-compatible local and cloud LLMs.
 */

import {
  MAX_CONSOLIDATE_GROUPS,
  MAX_EXTRACT_CANDIDATES,
  MAX_EXTRACT_REASON_CHARS,
  MAX_GLOSSARY_NOTE_CHARS,
  MAX_GLOSSARY_TERM_CHARS,
  MAX_USER_PREFERENCE_RULE_CHARS,
  VALID_PREFERENCE_CATEGORIES,
} from "../../shared/constants.ts";
import {
  areRuleScopesMergeable,
  deriveMergedRuleScope,
  normalizeDedupeText,
  normalizeRuleAppliesTo,
  normalizeRuleScope,
  sanitizeSingleLineText,
} from "../../shared/personalization.ts";
import type {
  ConsolidatedRuleGroup,
  ConsolidateRuleInput,
  ExtractedGlossaryCandidate,
  ExtractedPreferenceCandidate,
  ExtractedRuleCandidate,
  PreferenceRuleCategory,
  PromptGlossaryEntry,
  PromptPreferenceRule,
} from "../../shared/types.ts";

export { normalizeDedupeText };

export interface ParseExtractedCandidatesOptions {
  includeGlossary: boolean;
  existingPreferences?: readonly PromptPreferenceRule[];
  existingGlossary?: readonly PromptGlossaryEntry[];
  defaultTargetLang?: string;
}

export type ParseExtractedCandidatesResult =
  | { ok: true; candidates: ExtractedRuleCandidate[] }
  | { ok: false; error: string };

const MAX_JSON_BLOCK_ATTEMPTS = 10;

/**
 * Linear-time fence stripper avoiding regex catastrophic backtracking on long outputs.
 */
function stripOuterCodeFence(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("```") || !trimmed.endsWith("```") || trimmed.length < 6) {
    return trimmed;
  }
  const afterOpen = trimmed.slice(3);
  const firstNewline = afterOpen.indexOf("\n");
  if (firstNewline === -1) {
    // Handle single-line fence like ```json {"candidates":[]}```
    const inner = trimmed.slice(3, -3).trim();
    if (inner.toLowerCase().startsWith("json")) {
      const rest = inner.slice(4);
      if (rest.length === 0 || /\s/.test(rest[0] ?? "")) {
        return rest.trim();
      }
    }
    return trimmed;
  }
  const header = afterOpen.slice(0, firstNewline).trim().toLowerCase();
  if (header !== "" && header !== "json") {
    return trimmed;
  }
  return trimmed.slice(3 + firstNewline + 1, -3).trim();
}

/**
 * Find the balanced JSON block starting at `startIndex` (which must point to '{' or '[').
 * Returns the end index (inclusive) or -1 if unbalanced.
 */
function findBalancedBlockEnd(text: string, startIndex: number): number {
  const openChar = text[startIndex];
  const closeChar = openChar === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIndex; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }

  return -1;
}

function parseJsonLoose(rawOutput: string): { ok: true; value: unknown } | { ok: false } {
  const stripped = stripOuterCodeFence(rawOutput);
  if (!stripped) return { ok: false };

  try {
    return { ok: true, value: JSON.parse(stripped) };
  } catch {
    // Continue to balanced JSON block scanning
  }

  let cursor = 0;
  let attempts = 0;
  while (cursor < stripped.length && attempts < MAX_JSON_BLOCK_ATTEMPTS) {
    let start = -1;
    for (let i = cursor; i < stripped.length; i++) {
      const ch = stripped[i];
      if (ch === "{" || ch === "[") {
        start = i;
        break;
      }
    }
    if (start === -1) break;

    attempts += 1;
    const end = findBalancedBlockEnd(stripped, start);
    if (end === -1) {
      cursor = start + 1;
      continue;
    }

    const slice = stripped.slice(start, end + 1);
    try {
      return { ok: true, value: JSON.parse(slice) };
    } catch {
      cursor = start + 1;
    }
  }

  return { ok: false };
}

export function parseExtractedRuleCandidates(
  rawOutput: string,
  options: ParseExtractedCandidatesOptions,
): ParseExtractedCandidatesResult {
  const parsed = parseJsonLoose(rawOutput);
  if (!parsed.ok) {
    return {
      ok: false,
      error:
        "The model returned an unexpected format while extracting preferences. Please retry or try another model.",
    };
  }

  let rawList: unknown[] | null = null;
  if (Array.isArray(parsed.value)) {
    rawList = parsed.value;
  } else if (parsed.value && typeof parsed.value === "object") {
    const obj = parsed.value as Record<string, unknown>;
    if (Array.isArray(obj.candidates)) {
      rawList = obj.candidates;
    } else if (Array.isArray(obj.preferences)) {
      rawList = obj.preferences;
    } else if (Array.isArray(obj.rules)) {
      rawList = obj.rules;
    }
  }

  if (!rawList) {
    return {
      ok: false,
      error:
        "The model returned an unexpected format while extracting preferences. Please retry or try another model.",
    };
  }

  const seenRules = new Set<string>();
  for (const existing of options.existingPreferences ?? []) {
    const norm = normalizeDedupeText(existing.rule);
    if (norm) seenRules.add(norm);
  }
  const seenGlossaryKeys = new Set<string>();
  for (const existing of options.existingGlossary ?? []) {
    const srcNorm = normalizeDedupeText(existing.source_term);
    if (!srcNorm) continue;
    const tgtNorm = existing.do_not_translate
      ? "__DNT__"
      : normalizeDedupeText(existing.target_term ?? "");
    seenGlossaryKeys.add(`${srcNorm}=>${tgtNorm}`);
  }

  const candidates: ExtractedRuleCandidate[] = [];

  for (const item of rawList) {
    if (candidates.length >= MAX_EXTRACT_CANDIDATES) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;

    const rawKind =
      rec.kind === undefined
        ? "preference"
        : typeof rec.kind === "string"
          ? rec.kind.trim().toLowerCase()
          : "";

    if (rawKind !== "preference" && rawKind !== "glossary") {
      continue;
    }

    if (rawKind === "glossary") {
      if (!options.includeGlossary) continue;
      const sourceTerm = sanitizeSingleLineText(rec.source_term, MAX_GLOSSARY_TERM_CHARS);
      if (!sourceTerm) continue;
      const doNotTranslate = rec.do_not_translate === true;
      const targetTerm = doNotTranslate
        ? ""
        : sanitizeSingleLineText(rec.target_term, MAX_GLOSSARY_TERM_CHARS);
      if (!doNotTranslate && !targetTerm) continue;

      const dedupeKey = `${normalizeDedupeText(sourceTerm)}=>${doNotTranslate ? "__DNT__" : normalizeDedupeText(targetTerm)}`;
      if (seenGlossaryKeys.has(dedupeKey)) continue;
      seenGlossaryKeys.add(dedupeKey);

      const candidate: ExtractedGlossaryCandidate = {
        kind: "glossary",
        source_term: sourceTerm,
        target_term: targetTerm,
        do_not_translate: doNotTranslate,
        note: sanitizeSingleLineText(rec.note, MAX_GLOSSARY_NOTE_CHARS),
        scope: normalizeRuleScope(rec.scope as Record<string, unknown>, options.defaultTargetLang),
        reason: sanitizeSingleLineText(rec.reason, MAX_EXTRACT_REASON_CHARS),
      };
      candidates.push(candidate);
      continue;
    }

    const rawCategory =
      typeof rec.category === "string" ? rec.category.trim().toLowerCase() : "style";
    const category: PreferenceRuleCategory = VALID_PREFERENCE_CATEGORIES.has(rawCategory)
      ? (rawCategory as PreferenceRuleCategory)
      : "style";

    const rule = sanitizeSingleLineText(
      rec.rule ?? rec.instruction,
      MAX_USER_PREFERENCE_RULE_CHARS,
    );
    if (!rule) continue;

    const dedupeKey = normalizeDedupeText(rule);
    if (!dedupeKey || seenRules.has(dedupeKey)) continue;
    seenRules.add(dedupeKey);

    const fallbackTargetLang = category === "qa" ? undefined : options.defaultTargetLang;
    const scope = normalizeRuleScope(rec.scope as Record<string, unknown>, fallbackTargetLang);
    if (category === "qa" && (!rec.scope || typeof rec.scope !== "object")) {
      scope.target_lang = null;
    }

    const candidate: ExtractedPreferenceCandidate = {
      kind: "preference",
      category,
      rule,
      applies_to: normalizeRuleAppliesTo(rec.applies_to, category),
      scope,
      reason: sanitizeSingleLineText(rec.reason, MAX_EXTRACT_REASON_CHARS),
    };
    candidates.push(candidate);
  }

  return { ok: true, candidates };
}

export type ParseConsolidatedGroupsResult =
  | { ok: true; groups: ConsolidatedRuleGroup[] }
  | { ok: false; error: string };

export function parseConsolidatedRuleGroups(
  rawOutput: string,
  inputRules: readonly ConsolidateRuleInput[],
): ParseConsolidatedGroupsResult {
  const parsed = parseJsonLoose(rawOutput);
  if (!parsed.ok) {
    return {
      ok: false,
      error:
        "The model returned an unexpected format while consolidating rules. Please retry or try another model.",
    };
  }

  let rawGroups: unknown[] | null = null;
  if (Array.isArray(parsed.value)) {
    rawGroups = parsed.value;
  } else if (parsed.value && typeof parsed.value === "object") {
    const obj = parsed.value as Record<string, unknown>;
    if (Array.isArray(obj.groups)) {
      rawGroups = obj.groups;
    } else if (Array.isArray(obj.merges)) {
      rawGroups = obj.merges;
    }
  }

  if (!rawGroups) {
    return {
      ok: false,
      error:
        "The model returned an unexpected format while consolidating rules. Please retry or try another model.",
    };
  }

  const inputById = new Map<string, ConsolidateRuleInput>();
  for (const rule of inputRules) {
    inputById.set(rule.id, rule);
  }

  const usedSourceIds = new Set<string>();
  const groups: ConsolidatedRuleGroup[] = [];

  for (const item of rawGroups) {
    if (groups.length >= MAX_CONSOLIDATE_GROUPS) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;

    const rawIds = Array.isArray(rec.source_rule_ids)
      ? rec.source_rule_ids
      : Array.isArray(rec.rule_ids)
        ? rec.rule_ids
        : null;
    if (!rawIds) continue;

    const validIds: string[] = [];
    const seenInGroup = new Set<string>();
    for (const rawId of rawIds) {
      if (typeof rawId !== "string") continue;
      const cleanId = rawId.trim();
      if (!cleanId || seenInGroup.has(cleanId) || usedSourceIds.has(cleanId)) continue;
      if (!inputById.has(cleanId)) continue;
      seenInGroup.add(cleanId);
      validIds.push(cleanId);
    }
    if (validIds.length < 2) continue;

    const sourceRules = validIds
      .map((id) => inputById.get(id))
      .filter((r): r is ConsolidateRuleInput => Boolean(r));
    if (sourceRules.length < 2) continue;

    const sourceScopes = sourceRules.map((r) => r.scope);
    if (!areRuleScopesMergeable(sourceScopes)) {
      continue;
    }

    const mergedRule = sanitizeSingleLineText(
      rec.merged_rule ?? rec.rule,
      MAX_USER_PREFERENCE_RULE_CHARS,
    );
    if (!mergedRule) continue;

    const rawCategory = typeof rec.category === "string" ? rec.category.trim().toLowerCase() : "";
    const category: PreferenceRuleCategory = VALID_PREFERENCE_CATEGORIES.has(rawCategory)
      ? (rawCategory as PreferenceRuleCategory)
      : (sourceRules[0]?.category ?? "style");

    // Targets and scope come from the source rules, never from model output, so a
    // merge can neither drop a target a source rule had nor retarget its languages/tones.
    const appliesTo = normalizeRuleAppliesTo(
      sourceRules.flatMap((r) => r.applies_to),
      category,
    );
    const scope = deriveMergedRuleScope(sourceScopes);
    const reason = sanitizeSingleLineText(rec.reason, MAX_EXTRACT_REASON_CHARS);

    for (const id of validIds) {
      usedSourceIds.add(id);
    }
    groups.push({
      source_rule_ids: validIds,
      merged_rule: mergedRule,
      category,
      applies_to: appliesTo,
      scope,
      reason,
    });
  }

  return { ok: true, groups };
}
