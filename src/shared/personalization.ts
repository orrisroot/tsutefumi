/**
 * Shared normalization, sanitization, scope, and deduplication utilities used by
 * both the client personalization store and the server preference extractor.
 */

import { VALID_RULE_APPLY_TARGETS, VALID_TARGET_LANGS, VALID_TONES } from "./constants.ts";
import type { PreferenceRuleCategory, RuleApplyTarget, RuleScope } from "./types.ts";

/**
 * Matches ASCII/C1 control chars (\p{Cc}), Unicode line/paragraph separators,
 * Bidi control/isolate characters, and invisible Unicode Tag characters (U+E0000–U+E007F).
 */
export const DISALLOWED_INVISIBLE_CHARS_RE =
  /[\p{Cc}\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}]+/gu;

const TRAILING_PUNCT_RE = /[\s。、.,!！?？;；:：]+$/gu;

export function hasDisallowedInvisibleChars(value: string): boolean {
  DISALLOWED_INVISIBLE_CHARS_RE.lastIndex = 0;
  return DISALLOWED_INVISIBLE_CHARS_RE.test(value);
}

export function sanitizeSingleLineText(raw: unknown, maxChars: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.replace(DISALLOWED_INVISIBLE_CHARS_RE, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  return cleaned.length > maxChars ? cleaned.slice(0, maxChars).trimEnd() : cleaned;
}

export function normalizeDedupeText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(DISALLOWED_INVISIBLE_CHARS_RE, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(TRAILING_PUNCT_RE, "");
}

export function normalizeGlossaryTermKey(term: string): string {
  return term
    .normalize("NFKC")
    .replace(DISALLOWED_INVISIBLE_CHARS_RE, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function normalizeRuleScope(
  raw?: Partial<RuleScope> | null,
  fallbackTargetLang?: string,
): RuleScope {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      source_lang: null,
      target_lang:
        fallbackTargetLang && VALID_TARGET_LANGS.has(fallbackTargetLang)
          ? fallbackTargetLang
          : null,
      tones: [],
    };
  }

  const rawSource = typeof raw.source_lang === "string" ? raw.source_lang.trim() : "";
  const rawTarget = typeof raw.target_lang === "string" ? raw.target_lang.trim() : "";

  const source_lang = rawSource && VALID_TARGET_LANGS.has(rawSource) ? rawSource : null;
  let target_lang: string | null = null;
  if (raw.target_lang === null) {
    target_lang = null;
  } else if (rawTarget && VALID_TARGET_LANGS.has(rawTarget)) {
    target_lang = rawTarget;
  } else if (
    raw.target_lang === undefined &&
    fallbackTargetLang &&
    VALID_TARGET_LANGS.has(fallbackTargetLang)
  ) {
    target_lang = fallbackTargetLang;
  }

  const tones: string[] = [];
  if (Array.isArray(raw.tones)) {
    const seen = new Set<string>();
    for (const item of raw.tones) {
      if (typeof item === "string" && VALID_TONES.has(item) && !seen.has(item)) {
        seen.add(item);
        tones.push(item);
      }
    }
  }

  return { source_lang, target_lang, tones };
}

export function normalizeRuleAppliesTo(
  raw: unknown,
  category: PreferenceRuleCategory,
): RuleApplyTarget[] {
  const result: RuleApplyTarget[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (
        typeof item === "string" &&
        VALID_RULE_APPLY_TARGETS.has(item) &&
        !result.includes(item as RuleApplyTarget)
      ) {
        result.push(item as RuleApplyTarget);
      }
    }
  }
  if (result.length > 0) return result;
  return category === "qa" ? ["qa"] : ["translate", "qa"];
}

function canonicalToneKey(tones: readonly string[]): string {
  return Array.from(new Set(tones)).sort().join(",");
}

/**
 * Whether rules with these scopes can be merged into one rule without contradicting
 * each other: on every axis (source language, target language, tone set) all restricted
 * scopes must agree. Wildcards (null language / empty tone list) are compatible with
 * any restriction.
 */
export function areRuleScopesMergeable(scopes: readonly RuleScope[]): boolean {
  let sourceLang: string | null = null;
  let targetLang: string | null = null;
  let toneKey: string | null = null;
  for (const scope of scopes) {
    if (scope.source_lang !== null) {
      if (sourceLang !== null && sourceLang !== scope.source_lang) return false;
      sourceLang = scope.source_lang;
    }
    if (scope.target_lang !== null) {
      if (targetLang !== null && targetLang !== scope.target_lang) return false;
      targetLang = scope.target_lang;
    }
    if (scope.tones.length > 0) {
      const key = canonicalToneKey(scope.tones);
      if (toneKey !== null && toneKey !== key) return false;
      toneKey = key;
    }
  }
  return true;
}

/**
 * Deterministically derive the scope of a merged rule from its source rule scopes.
 * The shared restriction on each axis wins over wildcards. Callers must check
 * areRuleScopesMergeable() first; the result is never taken from LLM output so a
 * merge cannot silently retarget where rules apply.
 */
export function deriveMergedRuleScope(scopes: readonly RuleScope[]): RuleScope {
  const restrictedTones = scopes.find((s) => s.tones.length > 0)?.tones ?? [];
  return {
    source_lang: scopes.find((s) => s.source_lang !== null)?.source_lang ?? null,
    target_lang: scopes.find((s) => s.target_lang !== null)?.target_lang ?? null,
    tones: restrictedTones.length > 0 ? canonicalToneKey(restrictedTones).split(",") : [],
  };
}

/** Canonical scope string used in deduplication keys so scope-distinct rules do not collide. */
export function buildRuleScopeKey(scope: RuleScope): string {
  const src = scope.source_lang ?? "*";
  const tgt = scope.target_lang ?? "*";
  const tones = scope.tones.length > 0 ? [...scope.tones].sort().join(",") : "*";
  return `${src}>${tgt}|${tones}`;
}

export function sanitizeIsoTimestamp(raw: unknown, fallbackNow: string): string {
  if (typeof raw !== "string") return fallbackNow;
  const cleaned = sanitizeSingleLineText(raw, 64);
  if (!cleaned) return fallbackNow;
  const parsedMs = Date.parse(cleaned);
  return Number.isFinite(parsedMs) ? cleaned : fallbackNow;
}
