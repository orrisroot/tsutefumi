/** Shared UI formatting and form-state helpers for personalization components. */

import type {
  LanguageOption,
  PreferenceRuleCategory,
  PreferenceRuleRecord,
  RuleApplyTarget,
} from "../types";

export interface PersonalizationCategoryLabels {
  categoryStyle: string;
  categoryTone: string;
  categoryTerminology: string;
  categoryQa: string;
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
  origin: PreferenceRuleRecord["origin"],
  labels: { originManual: string; originQaExtract: string; originImport: string },
): string {
  if (origin === "qa_extract" || origin === "qa_auto" || origin === "selection") {
    return labels.originQaExtract;
  }
  if (origin === "import") {
    return labels.originImport;
  }
  return labels.originManual;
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

export function getSpecificLanguages(languages: readonly LanguageOption[]): LanguageOption[] {
  return languages.filter((lang) => lang.code !== "auto");
}
