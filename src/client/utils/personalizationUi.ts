/** Shared UI formatting and form-state helpers for personalization components. */

import { interpolate } from "../i18n";
import type {
  LanguageOption,
  PreferenceRuleCategory,
  RuleApplyTarget,
  RuleOrigin,
  RuleProfileRecord,
  RuleScope,
} from "../types";

/** Transient success/error banner shown inside the personalization modal. */
export interface StatusNotice {
  kind: "ok" | "error";
  text: string;
}

export interface PersonalizationCategoryLabels {
  categoryStyle: string;
  categoryTone: string;
  categoryTerminology: string;
  categoryQa: string;
}

export interface PersonalizationOriginLabels {
  originManual: string;
  originQaExtract: string;
  originQaAuto?: string;
  originSelection?: string;
  originMerged?: string;
  originImport: string;
}

export interface PersonalizationScopeLabels {
  scopePair: string;
  scopeToTarget: string;
  scopeFromSource: string;
  scopeAnyLang: string;
}

export function getPreferenceCategoryLabel(
  category: PreferenceRuleCategory,
  labels: PersonalizationCategoryLabels,
): string {
  switch (category) {
    case "style":
      return labels.categoryStyle;
    case "tone":
      return labels.categoryTone;
    case "terminology":
      return labels.categoryTerminology;
    case "qa":
      return labels.categoryQa;
  }
}

export function getPreferenceOriginLabel(
  origin: RuleOrigin,
  labels: PersonalizationOriginLabels,
): string {
  switch (origin) {
    case "qa_extract":
      return labels.originQaExtract;
    case "qa_auto":
      return labels.originQaAuto ?? labels.originQaExtract;
    case "selection":
      return labels.originSelection ?? labels.originQaExtract;
    case "merged":
      return labels.originMerged ?? labels.originManual;
    case "import":
      return labels.originImport;
    default:
      return labels.originManual;
  }
}

export function formatRuleScopeBadge(
  scope: RuleScope,
  specificLanguages: readonly LanguageOption[],
  labels: PersonalizationScopeLabels,
): string {
  const formatLangLabel = (code: string): string =>
    specificLanguages.find((l) => l.code === code)?.label ?? code;
  const { source_lang, target_lang } = scope;
  if (source_lang && target_lang) {
    return interpolate(labels.scopePair, {
      source: formatLangLabel(source_lang),
      target: formatLangLabel(target_lang),
    });
  }
  if (target_lang) {
    return interpolate(labels.scopeToTarget, { target: formatLangLabel(target_lang) });
  }
  if (source_lang) {
    return interpolate(labels.scopeFromSource, { source: formatLangLabel(source_lang) });
  }
  return labels.scopeAnyLang;
}

export function toggleRuleApplyTarget(
  current: readonly RuleApplyTarget[],
  target: RuleApplyTarget,
): RuleApplyTarget[] {
  const has = current.includes(target);
  const next = has ? current.filter((t) => t !== target) : [...current, target];
  return next.length > 0 ? next : [target];
}

/**
 * Keep applies_to intuitive when switching categories between Q&A-only and translation categories.
 */
export function resolveAppliesToForCategoryChange(
  prevCategory: PreferenceRuleCategory,
  nextCategory: PreferenceRuleCategory,
  currentAppliesTo: readonly RuleApplyTarget[],
): RuleApplyTarget[] {
  if (nextCategory === "qa") {
    return ["qa"];
  }
  if (prevCategory === "qa" && currentAppliesTo.length === 1 && currentAppliesTo[0] === "qa") {
    return ["translate", "qa"];
  }
  return [...currentAppliesTo];
}

/** A profile's name; the default profile's is translated until the user renames it. */
export function getProfileName(
  profile: Pick<RuleProfileRecord, "is_default" | "name">,
  labels: { defaultProfileName: string },
): string {
  return profile.is_default && profile.name === "Default"
    ? labels.defaultProfileName
    : profile.name;
}

export function getSpecificLanguages(languages: readonly LanguageOption[]): LanguageOption[] {
  return languages.filter((lang) => lang.code !== "auto");
}
