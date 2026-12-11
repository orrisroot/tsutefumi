import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_PROFILE_ID,
  MAX_USER_PREFERENCE_RULE_CHARS,
  PREFERENCE_RULE_CATEGORIES,
} from "../../../shared/constants.ts";
import type { PreferenceRuleActions } from "../../hooks/usePersonalization";
import { interpolate, useI18n } from "../../i18n";
import type {
  LanguageOption,
  PreferenceRuleCategory,
  PreferenceRuleRecord,
  RuleApplyTarget,
  RuleOrigin,
  RuleProfileRecord,
  RuleProvenance,
  TonePreset,
} from "../../types";
import {
  getPreferenceCategoryLabel,
  resolveAppliesToForCategoryChange,
  toggleRuleApplyTarget,
} from "../../utils/personalizationUi";
import {
  buttonClass,
  chipClass,
  FIELD_LABEL_CLASS,
  FORM_PANEL_CLASS,
  fieldClass,
} from "../ui/styles";

/** What the rule form edits: a new rule when `id` is missing. */
export interface RuleFormState {
  id?: string;
  profile_id: string;
  rule: string;
  category: PreferenceRuleCategory;
  applies_to: RuleApplyTarget[];
  source_lang: string;
  target_lang: string;
  tones: string[];
  origin?: RuleOrigin;
  provenance?: RuleProvenance | null;
}

export interface PreferenceRulePrefill {
  rule?: string;
  category?: PreferenceRuleCategory;
  sourceLang?: string | null;
  targetLang?: string | null;
  origin?: RuleOrigin;
  provenance?: RuleProvenance | null;
}

/** A form for a new rule, with what a prefill says and otherwise the current target language. */
export function makeEmptyForm(
  defaultTargetLang: string,
  profileId: string,
  prefill?: PreferenceRulePrefill | null,
): RuleFormState {
  const category = prefill?.category ?? "style";
  return {
    profile_id: profileId,
    rule: prefill?.rule ?? "",
    category,
    applies_to: category === "qa" ? ["qa"] : ["translate", "qa"],
    source_lang: prefill?.sourceLang ?? "",
    target_lang:
      prefill?.targetLang !== undefined
        ? (prefill.targetLang ?? "")
        : defaultTargetLang && defaultTargetLang !== "auto"
          ? defaultTargetLang
          : "",
    tones: [],
    origin: prefill?.origin ?? "manual",
    provenance: prefill?.provenance ?? null,
  };
}

/** A form for editing a stored rule. */
export function ruleToForm(rule: PreferenceRuleRecord): RuleFormState {
  return {
    id: rule.id,
    profile_id: rule.profile_id,
    rule: rule.rule,
    category: rule.category,
    applies_to: [...rule.applies_to],
    source_lang: rule.scope.source_lang ?? "",
    target_lang: rule.scope.target_lang ?? "",
    tones: [...rule.scope.tones],
    origin: rule.origin,
    provenance: rule.provenance,
  };
}

export interface PreferenceRuleFormProps {
  initial: RuleFormState;
  /** Profiles a rule can be saved to; the profile field shows only when there is a choice. */
  writableProfiles: readonly RuleProfileRecord[];
  specificLanguages: readonly LanguageOption[];
  tones: readonly TonePreset[];
  onAdd: PreferenceRuleActions["add"];
  onUpdate: PreferenceRuleActions["update"];
  /** Saved or cancelled: the form is done. */
  onClose: () => void;
}

/** Adds a rule, or edits one when `initial` has an id. Takes focus when it opens. */
export function PreferenceRuleForm({
  initial,
  writableProfiles,
  specificLanguages,
  tones,
  onAdd: onAddRule,
  onUpdate: onUpdateRule,
  onClose,
}: PreferenceRuleFormProps) {
  const ruleInputRef = useRef<HTMLInputElement | null>(null);
  const { messages, formatNumber } = useI18n();
  const p = messages.personalization;
  const w = messages.workspace;

  const [form, setForm] = useState<RuleFormState>(initial);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    ruleInputRef.current?.focus();
  }, []);

  const toggleFormApplyTarget = (target: RuleApplyTarget) => {
    setForm((prev) => ({
      ...prev,
      applies_to: toggleRuleApplyTarget(prev.applies_to, target),
    }));
  };

  const toggleFormTone = (toneId: string) => {
    setForm((prev) => {
      const has = prev.tones.includes(toneId);
      return {
        ...prev,
        tones: has ? prev.tones.filter((t) => t !== toneId) : [...prev.tones, toneId],
      };
    });
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const trimmed = form.rule.trim();
    if (!trimmed) return;

    setSubmitting(true);
    setFormError(null);
    try {
      const payload = {
        profile_id: form.profile_id || DEFAULT_PROFILE_ID,
        rule: trimmed,
        category: form.category,
        applies_to: form.applies_to,
        scope: {
          source_lang: form.source_lang || null,
          target_lang: form.target_lang || null,
          tones: form.tones,
        },
      };
      if (form.id) {
        await onUpdateRule({ id: form.id, ...payload });
      } else {
        await onAddRule({
          ...payload,
          origin: form.origin ?? "manual",
          ...(form.provenance ? { provenance: form.provenance } : {}),
        });
      }
      onClose();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : p.saveErrorFallback);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={(e) => void handleSubmitForm(e)} className={FORM_PANEL_CLASS}>
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
          {form.id ? p.editRuleTitle : p.newRuleTitle}
        </h3>
        <span className="text-[11px] text-slate-400 tabular-nums">
          {interpolate(w.charCountRatio, {
            current: formatNumber(form.rule.length),
            max: formatNumber(MAX_USER_PREFERENCE_RULE_CHARS),
          })}
        </span>
      </div>

      <input
        ref={ruleInputRef}
        type="text"
        required
        maxLength={MAX_USER_PREFERENCE_RULE_CHARS}
        value={form.rule}
        onChange={(e) =>
          setForm((prev) => ({
            ...prev,
            rule: e.target.value.slice(0, MAX_USER_PREFERENCE_RULE_CHARS),
          }))
        }
        placeholder={p.ruleInputPlaceholder}
        aria-label={p.ruleInputLabel}
        className={`${fieldClass("md")} w-full`}
      />

      <div
        className={`grid grid-cols-1 gap-2.5 ${
          writableProfiles.length > 1 ? "sm:grid-cols-4" : "sm:grid-cols-3"
        }`}
      >
        {writableProfiles.length > 1 && (
          <label className={FIELD_LABEL_CLASS}>
            <span>{p.profileLabel}</span>
            <select
              value={form.profile_id}
              onChange={(e) => setForm((prev) => ({ ...prev, profile_id: e.target.value }))}
              className={`${fieldClass("md")} w-full`}
            >
              {writableProfiles.map((prof) => (
                <option key={prof.id} value={prof.id}>
                  {prof.is_default ? p.defaultProfileName : prof.name}
                </option>
              ))}
            </select>
          </label>
        )}

        <label className={FIELD_LABEL_CLASS}>
          <span>{p.categoryLabel}</span>
          <select
            value={form.category}
            onChange={(e) => {
              const nextCat = e.target.value as PreferenceRuleCategory;
              setForm((prev) => ({
                ...prev,
                category: nextCat,
                applies_to: resolveAppliesToForCategoryChange(
                  prev.category,
                  nextCat,
                  prev.applies_to,
                ),
              }));
            }}
            className={`${fieldClass("md")} w-full`}
          >
            {PREFERENCE_RULE_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {getPreferenceCategoryLabel(cat, p)}
              </option>
            ))}
          </select>
        </label>

        <label className={FIELD_LABEL_CLASS}>
          <span>{p.scopeSourceLabel}</span>
          <select
            value={form.source_lang}
            onChange={(e) => setForm((prev) => ({ ...prev, source_lang: e.target.value }))}
            className={`${fieldClass("md")} w-full`}
          >
            <option value="">{p.scopeAnyLang}</option>
            {specificLanguages.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.label}
              </option>
            ))}
          </select>
        </label>

        <label className={FIELD_LABEL_CLASS}>
          <span>{p.scopeTargetLabel}</span>
          <select
            value={form.target_lang}
            onChange={(e) => setForm((prev) => ({ ...prev, target_lang: e.target.value }))}
            className={`${fieldClass("md")} w-full`}
          >
            <option value="">{p.scopeAnyLang}</option>
            {specificLanguages.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="font-medium text-slate-600 dark:text-slate-300">
            {p.appliesToLabel}:
          </span>
          <button
            type="button"
            aria-pressed={form.applies_to.includes("translate")}
            onClick={() => toggleFormApplyTarget("translate")}
            className={chipClass(form.applies_to.includes("translate"))}
          >
            {p.applyTranslate}
          </button>
          <button
            type="button"
            aria-pressed={form.applies_to.includes("qa")}
            onClick={() => toggleFormApplyTarget("qa")}
            className={chipClass(form.applies_to.includes("qa"))}
          >
            {p.applyQa}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1 text-[11px]">
          <span className="font-medium text-slate-500 dark:text-slate-400">
            {p.scopeTonesLabel}:
          </span>
          {tones.map((tone) => {
            const selected = form.tones.includes(tone.id);
            return (
              <button
                key={tone.id}
                type="button"
                aria-pressed={selected}
                onClick={() => toggleFormTone(tone.id)}
                className={chipClass(selected)}
              >
                {tone.label}
              </button>
            );
          })}
        </div>
      </div>

      {formError && (
        <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">
          {formError}
        </p>
      )}

      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className={buttonClass("secondary", "md")}>
          {p.cancelButton}
        </button>
        <button
          type="submit"
          disabled={!form.rule.trim() || submitting}
          className={buttonClass("primary", "md")}
        >
          {p.saveButton}
        </button>
      </div>
    </form>
  );
}
