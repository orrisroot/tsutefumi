/**
 * Scope filtering, prompt budget packing, and deterministic signature utilities
 * for applying stored personalization rules to translation and Q&A requests.
 */

import {
  MAX_EXISTING_GLOSSARY_FOR_EXTRACT,
  MAX_EXISTING_GLOSSARY_TOTAL_CHARS,
  MAX_EXISTING_PREFERENCES_FOR_EXTRACT,
  MAX_EXISTING_PREFERENCES_TOTAL_CHARS,
  MAX_GLOSSARY_NOTE_CHARS,
  MAX_GLOSSARY_TERM_CHARS,
  MAX_GLOSSARY_TERMS_PER_REQUEST,
  MAX_GLOSSARY_TOTAL_CHARS,
  MAX_USER_PREFERENCE_RULE_CHARS,
  MAX_USER_PREFERENCE_RULES,
  MAX_USER_PREFERENCE_TOTAL_CHARS,
} from "../../shared/constants.ts";
import { normalizeGlossaryTermKey } from "../../shared/personalization.ts";
import type {
  GlossaryEntryRecord,
  PreferenceRuleRecord,
  PromptGlossaryEntry,
  PromptPreferenceRule,
  RuleApplyTarget,
} from "../types";
import { inferLanguageCodeFromText } from "./languageDetect";
import { normalizeTonePreset } from "./translationSettings";

/** Personalization shapes requests only while it is switched on and Private Mode is off. */
export function isPersonalizationActive(enabled: boolean, privateMode: boolean): boolean {
  return enabled && !privateMode;
}

export interface SelectApplicablePreferencesParams {
  rules: readonly PreferenceRuleRecord[];
  activeProfileIds?: readonly string[];
  target: RuleApplyTarget;
  sourceLang: string;
  targetLang: string;
  sourceText?: string;
  tone?: string;
  /** From `isPersonalizationActive`: nothing is selected while it is false. */
  enabled: boolean;
}

function compareRulePriority(a: PreferenceRuleRecord, b: PreferenceRuleRecord): number {
  if (a.priority !== b.priority) return b.priority - a.priority;
  if (a.updated_at !== b.updated_at) return a.updated_at < b.updated_at ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

export function selectApplicablePreferenceRules({
  rules,
  activeProfileIds,
  target,
  sourceLang,
  targetLang,
  sourceText = "",
  tone,
  enabled,
}: SelectApplicablePreferencesParams): PromptPreferenceRule[] {
  if (!enabled || rules.length === 0) {
    return [];
  }

  const profileSet =
    activeProfileIds && activeProfileIds.length > 0 ? new Set(activeProfileIds) : null;
  const normalizedTone = tone ? normalizeTonePreset(tone) : null;

  // Lazily resolve auto-detected source language only when a rule actually scopes on source_lang.
  let cachedSourceLang: string | null | undefined;
  const getEffectiveSourceLang = (): string | null => {
    if (cachedSourceLang !== undefined) return cachedSourceLang;
    if (sourceLang && sourceLang !== "auto") {
      cachedSourceLang = sourceLang;
      return cachedSourceLang;
    }
    const inferred = sourceText.trim() ? inferLanguageCodeFromText(sourceText) : null;
    // Ignore ambiguous auto-detection that collapses to the target language itself.
    cachedSourceLang = inferred && inferred !== targetLang ? inferred : null;
    return cachedSourceLang;
  };

  const matched = rules.filter((rule) => {
    if (!rule.enabled) return false;
    if (!rule.rule.trim()) return false;
    if (profileSet && !profileSet.has(rule.profile_id)) return false;
    if (!rule.applies_to.includes(target)) return false;

    if (rule.scope.target_lang !== null && rule.scope.target_lang !== targetLang) {
      return false;
    }

    if (rule.scope.source_lang !== null) {
      const effectiveSource = getEffectiveSourceLang();
      if (!effectiveSource || rule.scope.source_lang !== effectiveSource) {
        return false;
      }
    }

    if (rule.scope.tones.length > 0) {
      if (!normalizedTone || !rule.scope.tones.includes(normalizedTone)) {
        return false;
      }
    }

    return true;
  });

  matched.sort(compareRulePriority);

  const selected: PromptPreferenceRule[] = [];
  let totalChars = 0;

  for (const item of matched) {
    if (selected.length >= MAX_USER_PREFERENCE_RULES) break;
    const trimmed = item.rule.trim().slice(0, MAX_USER_PREFERENCE_RULE_CHARS);
    if (!trimmed) continue;
    if (totalChars + trimmed.length > MAX_USER_PREFERENCE_TOTAL_CHARS) {
      continue;
    }
    selected.push({
      category: item.category,
      rule: trimmed,
    });
    totalChars += trimmed.length;
  }

  return selected;
}

/**
 * Pack existing stored preferences for deduplication hints during Q&A extraction.
 */
export function selectExistingPreferencesForExtraction(
  rules: readonly PreferenceRuleRecord[],
  activeProfileIds?: readonly string[],
): PromptPreferenceRule[] {
  const profileSet =
    activeProfileIds && activeProfileIds.length > 0 ? new Set(activeProfileIds) : null;

  const filtered = rules
    .filter((rule) => Boolean(rule.rule.trim()) && (!profileSet || profileSet.has(rule.profile_id)))
    .sort(compareRulePriority);

  const packed: PromptPreferenceRule[] = [];
  let totalChars = 0;
  for (const item of filtered) {
    if (packed.length >= MAX_EXISTING_PREFERENCES_FOR_EXTRACT) break;
    const trimmed = item.rule.trim().slice(0, MAX_USER_PREFERENCE_RULE_CHARS);
    if (!trimmed) continue;
    if (totalChars + trimmed.length > MAX_EXISTING_PREFERENCES_TOTAL_CHARS) {
      continue;
    }
    packed.push({ category: item.category, rule: trimmed });
    totalChars += trimmed.length;
  }
  return packed;
}

/**
 * Deterministic signature representing the exact set of active prompt rules and
 * matched glossary terms so stale-settings detection and document checkpoints stay synchronized.
 */
export function buildPersonalizationSignature(
  rules: readonly PromptPreferenceRule[],
  glossaryTerms: readonly PromptGlossaryEntry[] = [],
): string {
  const rulePart =
    rules.length === 0
      ? ""
      : rules.map((r) => `${r.category}\u001f${r.rule.trim()}`).join("\u001e");
  if (glossaryTerms.length === 0) {
    return rulePart;
  }
  const glossaryPart = glossaryTerms
    .map(
      (g) =>
        `${g.source_term.trim()}\u001f${g.do_not_translate ? "1" : "0"}\u001f${(g.target_term ?? "").trim()}\u001f${(g.note ?? "").trim()}`,
    )
    .join("\u001e");
  return `${rulePart}\u001d${glossaryPart}`;
}

export interface SelectMatchingGlossaryParams {
  entries: readonly GlossaryEntryRecord[];
  activeProfileIds?: readonly string[];
  sourceLang: string;
  targetLang: string;
  sourceText: string;
  tone?: string;
  /** From `isPersonalizationActive`: nothing is selected while it is false. */
  enabled: boolean;
}

function isAsciiWordCharCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 // _
  );
}

/**
 * ReDoS-free substring matcher enforcing ASCII word boundaries when a glossary
 * term begins or ends with an ASCII alphanumeric/underscore character, while
 * allowing CJK and symbolic terms to match anywhere in NFKC-normalized text.
 */
export function containsGlossaryTerm(
  normalizedSource: string,
  lowerSource: string,
  rawTerm: string,
  caseSensitive: boolean,
): boolean {
  const normalizedTerm = rawTerm.normalize("NFKC").trim();
  if (!normalizedTerm) return false;

  const haystack = caseSensitive ? normalizedSource : lowerSource;
  const needle = caseSensitive ? normalizedTerm : normalizedTerm.toLowerCase();
  if (needle.length > haystack.length) return false;

  const needStartBoundary = isAsciiWordCharCode(needle.charCodeAt(0));
  const needEndBoundary = isAsciiWordCharCode(needle.charCodeAt(needle.length - 1));

  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) return false;

    const startOk =
      !needStartBoundary || idx === 0 || !isAsciiWordCharCode(haystack.charCodeAt(idx - 1));
    const endIdx = idx + needle.length;
    const endOk =
      !needEndBoundary ||
      endIdx >= haystack.length ||
      !isAsciiWordCharCode(haystack.charCodeAt(endIdx));

    if (startOk && endOk) {
      return true;
    }
    pos = idx + 1;
  }
  return false;
}

/** Collect the maximal ASCII word runs ([0-9A-Za-z_]+) of a string. */
function collectAsciiWordRuns(text: string): string[] {
  const runs: string[] = [];
  let start = -1;
  for (let i = 0; i <= text.length; i++) {
    const isWord = i < text.length && isAsciiWordCharCode(text.charCodeAt(i));
    if (isWord) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      runs.push(text.slice(start, i));
      start = -1;
    }
  }
  return runs;
}

/**
 * Precomputed view of a source text for matching many glossary terms against it.
 * Word sets are built lazily, once per case mode.
 */
export interface GlossaryTextIndex {
  readonly normalized: string;
  readonly lower: string;
  wordsFor(caseSensitive: boolean): ReadonlySet<string>;
}

export function buildGlossaryTextIndex(sourceText: string): GlossaryTextIndex {
  const normalized = sourceText.normalize("NFKC");
  const lower = normalized.toLowerCase();
  let words: Set<string> | null = null;
  let lowerWords: Set<string> | null = null;
  return {
    normalized,
    lower,
    wordsFor(caseSensitive) {
      if (caseSensitive) {
        words ??= new Set(collectAsciiWordRuns(normalized));
        return words;
      }
      lowerWords ??= new Set(collectAsciiWordRuns(lower));
      return lowerWords;
    },
  };
}

/**
 * Same result as containsGlossaryTerm, but uses the index to avoid scanning the text.
 * Because ASCII word boundaries are enforced, every ASCII word run inside a matching term
 * is also a maximal word run of the text, so a missing run rules the term out with a set
 * lookup, and a term that is a single word run is settled without any scan.
 */
export function indexContainsGlossaryTerm(
  index: GlossaryTextIndex,
  rawTerm: string,
  caseSensitive: boolean,
): boolean {
  const normalizedTerm = rawTerm.normalize("NFKC").trim();
  if (!normalizedTerm) return false;
  const needle = caseSensitive ? normalizedTerm : normalizedTerm.toLowerCase();
  const runs = collectAsciiWordRuns(needle);
  if (runs.length > 0) {
    const words = index.wordsFor(caseSensitive);
    if (!runs.every((run) => words.has(run))) return false;
    if (runs.length === 1 && runs[0] === needle) return true;
  }
  return containsGlossaryTerm(index.normalized, index.lower, rawTerm, caseSensitive);
}

function compareGlossaryPriority(a: GlossaryEntryRecord, b: GlossaryEntryRecord): number {
  if (a.priority !== b.priority) return b.priority - a.priority;
  if (a.source_term.length !== b.source_term.length) {
    return b.source_term.length - a.source_term.length;
  }
  if (a.updated_at !== b.updated_at) return a.updated_at < b.updated_at ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * Match enabled glossary entries in active profiles against the current source text,
 * enforcing language/tone scopes, priority ordering, deduplication, and server budgets.
 */
export function selectMatchingGlossaryTerms({
  entries,
  activeProfileIds,
  sourceLang,
  targetLang,
  sourceText,
  tone,
  enabled,
}: SelectMatchingGlossaryParams): PromptGlossaryEntry[] {
  if (!enabled || entries.length === 0 || !sourceText.trim()) {
    return [];
  }

  const profileSet =
    activeProfileIds && activeProfileIds.length > 0 ? new Set(activeProfileIds) : null;
  const normalizedTone = tone ? normalizeTonePreset(tone) : null;

  let cachedSourceLang: string | null | undefined;
  const getEffectiveSourceLang = (): string | null => {
    if (cachedSourceLang !== undefined) return cachedSourceLang;
    if (sourceLang && sourceLang !== "auto") {
      cachedSourceLang = sourceLang;
      return cachedSourceLang;
    }
    const inferred = inferLanguageCodeFromText(sourceText);
    cachedSourceLang = inferred && inferred !== targetLang ? inferred : null;
    return cachedSourceLang;
  };

  // Cheap scope checks first; text containment is tested lazily in priority order below.
  const eligible = entries.filter((entry) => {
    if (!entry.enabled) return false;
    if (!entry.source_term.trim()) return false;
    if (!entry.do_not_translate && !entry.target_term.trim()) return false;
    if (profileSet && !profileSet.has(entry.profile_id)) return false;

    if (entry.scope.target_lang !== null && entry.scope.target_lang !== targetLang) {
      return false;
    }

    if (entry.scope.source_lang !== null) {
      const effectiveSource = getEffectiveSourceLang();
      if (!effectiveSource || entry.scope.source_lang !== effectiveSource) {
        return false;
      }
    }

    if (entry.scope.tones.length > 0) {
      if (!normalizedTone || !entry.scope.tones.includes(normalizedTone)) {
        return false;
      }
    }
    return true;
  });
  if (eligible.length === 0) return [];

  eligible.sort(compareGlossaryPriority);
  const index = buildGlossaryTextIndex(sourceText);

  const selected: PromptGlossaryEntry[] = [];
  const seenTerms = new Set<string>();
  let totalChars = 0;

  for (const item of eligible) {
    if (selected.length >= MAX_GLOSSARY_TERMS_PER_REQUEST) break;
    const sourceTerm = item.source_term.trim().slice(0, MAX_GLOSSARY_TERM_CHARS);
    const targetTerm = item.do_not_translate
      ? ""
      : item.target_term.trim().slice(0, MAX_GLOSSARY_TERM_CHARS);
    if (!sourceTerm || (!item.do_not_translate && !targetTerm)) continue;

    // Higher-priority entry wins when two active profiles define the same source term.
    const termKey = item.case_sensitive
      ? `cs::${sourceTerm.normalize("NFKC")}`
      : `ci::${normalizeGlossaryTermKey(sourceTerm)}`;
    if (seenTerms.has(termKey)) continue;

    const note = item.note.trim().slice(0, MAX_GLOSSARY_NOTE_CHARS);
    const entryChars = sourceTerm.length + targetTerm.length + note.length;
    if (totalChars + entryChars > MAX_GLOSSARY_TOTAL_CHARS) {
      continue;
    }
    if (!indexContainsGlossaryTerm(index, item.source_term, item.case_sensitive)) {
      continue;
    }

    seenTerms.add(termKey);
    selected.push({
      source_term: sourceTerm,
      ...(targetTerm ? { target_term: targetTerm } : {}),
      ...(item.do_not_translate ? { do_not_translate: true } : {}),
      ...(note ? { note } : {}),
    });
    totalChars += entryChars;
  }

  return selected;
}

/**
 * Pack existing glossary entries for deduplication hints during Q&A extraction,
 * prioritizing terms that appear in the current source text first.
 */
export function selectExistingGlossaryForExtraction(
  entries: readonly GlossaryEntryRecord[],
  activeProfileIds?: readonly string[],
  sourceText = "",
): PromptGlossaryEntry[] {
  const profileSet =
    activeProfileIds && activeProfileIds.length > 0 ? new Set(activeProfileIds) : null;

  const filtered = entries.filter(
    (entry) =>
      Boolean(entry.source_term.trim()) &&
      (entry.do_not_translate || Boolean(entry.target_term.trim())) &&
      (!profileSet || profileSet.has(entry.profile_id)),
  );
  // Match each entry once (not inside the comparator, which would rescan the text per comparison).
  const index = sourceText.trim() ? buildGlossaryTextIndex(sourceText) : null;
  const inSource = new Map<GlossaryEntryRecord, boolean>(
    index
      ? filtered.map((entry) => [
          entry,
          indexContainsGlossaryTerm(index, entry.source_term, entry.case_sensitive),
        ])
      : [],
  );
  const candidates = filtered.sort((a, b) => {
    const aMatch = inSource.get(a) ?? false;
    const bMatch = inSource.get(b) ?? false;
    if (aMatch !== bMatch) return aMatch ? -1 : 1;
    return compareGlossaryPriority(a, b);
  });

  const packed: PromptGlossaryEntry[] = [];
  let totalChars = 0;

  for (const item of candidates) {
    if (packed.length >= MAX_EXISTING_GLOSSARY_FOR_EXTRACT) break;
    const sourceTerm = item.source_term.trim().slice(0, MAX_GLOSSARY_TERM_CHARS);
    const targetTerm = item.do_not_translate
      ? ""
      : item.target_term.trim().slice(0, MAX_GLOSSARY_TERM_CHARS);
    const note = item.note.trim().slice(0, MAX_GLOSSARY_NOTE_CHARS);
    const entryChars = sourceTerm.length + targetTerm.length + note.length;
    if (totalChars + entryChars > MAX_EXISTING_GLOSSARY_TOTAL_CHARS) continue;

    packed.push({
      source_term: sourceTerm,
      ...(targetTerm ? { target_term: targetTerm } : {}),
      ...(item.do_not_translate ? { do_not_translate: true } : {}),
      ...(note ? { note } : {}),
    });
    totalChars += entryChars;
  }

  return packed;
}
