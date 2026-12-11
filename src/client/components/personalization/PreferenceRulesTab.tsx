import {
  AlertCircle,
  Check,
  Loader2,
  Merge,
  Pencil,
  Plus,
  RotateCcw,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
  DEFAULT_PROFILE_ID,
  MAX_USER_PREFERENCE_RULE_CHARS,
  PREFERENCE_RULE_CATEGORIES,
} from "../../../shared/constants.ts";
import type {
  ConsolidationController,
  PreferenceRuleActions,
} from "../../hooks/usePersonalization";
import { interpolate, useI18n } from "../../i18n";
import type {
  ConsolidatedRuleGroup,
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
  formatRuleScopeBadge,
  getPreferenceCategoryLabel,
  getPreferenceOriginLabel,
  getSpecificLanguages,
  resolveAppliesToForCategoryChange,
  type StatusNotice,
  toggleRuleApplyTarget,
} from "../../utils/personalizationUi";
import { ThinkingDisclosure } from "../ThinkingDisclosure";

interface RuleFormState {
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

interface EditableConsolidationGroup extends ConsolidatedRuleGroup {
  _key: string;
  selected: boolean;
}

export interface PreferenceRulePrefill {
  rule?: string;
  category?: PreferenceRuleCategory;
  sourceLang?: string | null;
  targetLang?: string | null;
  origin?: RuleOrigin;
  provenance?: RuleProvenance | null;
}

export interface PreferenceRulesTabProps {
  rules: readonly PreferenceRuleRecord[];
  profiles: readonly RuleProfileRecord[];
  activeProfileIds: readonly string[];
  selectedProfileFilter: string;
  defaultWritableProfileId: string;
  privateMode: boolean;
  hasProvider: boolean;
  languages: readonly LanguageOption[];
  tones: readonly TonePreset[];
  defaultTargetLang: string;
  initialOpenAddForm?: boolean;
  initialPrefill?: PreferenceRulePrefill | null;
  actions: PreferenceRuleActions;
  consolidation: ConsolidationController;
  onStatusNotice: (notice: StatusNotice) => void;
}

function makeEmptyForm(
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

function toEditableGroups(groups: readonly ConsolidatedRuleGroup[]): EditableConsolidationGroup[] {
  return groups.map((group, idx) => ({
    ...group,
    source_rule_ids: [...group.source_rule_ids],
    applies_to: [...group.applies_to],
    scope: {
      source_lang: group.scope.source_lang,
      target_lang: group.scope.target_lang,
      tones: [...group.scope.tones],
    },
    _key: `${idx}-${group.source_rule_ids.join(",")}`,
    selected: true,
  }));
}

export function PreferenceRulesTab({
  rules,
  profiles,
  activeProfileIds,
  selectedProfileFilter,
  defaultWritableProfileId,
  privateMode,
  hasProvider,
  languages,
  tones,
  defaultTargetLang,
  initialOpenAddForm = false,
  initialPrefill = null,
  actions,
  consolidation,
  onStatusNotice,
}: PreferenceRulesTabProps) {
  const {
    add: onAddRule,
    update: onUpdateRule,
    toggle: onToggleRule,
    remove: onDeleteRule,
    clear: onClearRules,
  } = actions;
  const {
    isRunning: isConsolidating,
    reasoning: consolidateReasoning,
    groups: consolidateGroups,
    error: consolidateError,
    completed: consolidateCompleted,
    run: onRunConsolidation,
    stop: onStopConsolidation,
    clear: onClearConsolidation,
    apply: onApplyConsolidation,
  } = consolidation;
  const ruleIdPrefix = useId();
  const ruleInputRef = useRef<HTMLInputElement | null>(null);
  const { messages, formatNumber } = useI18n();
  const p = messages.personalization;
  const w = messages.workspace;

  const [categoryFilter, setCategoryFilter] = useState<"all" | PreferenceRuleCategory>("all");
  const [formOpen, setFormOpen] = useState(
    (initialOpenAddForm || Boolean(initialPrefill)) && !privateMode,
  );
  const [form, setForm] = useState<RuleFormState>(() =>
    makeEmptyForm(defaultTargetLang, defaultWritableProfileId, initialPrefill),
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);

  const [groupDrafts, setGroupDrafts] = useState<EditableConsolidationGroup[]>(() =>
    toEditableGroups(consolidateGroups),
  );
  const [applyingMerge, setApplyingMerge] = useState(false);

  useEffect(() => {
    setGroupDrafts(toEditableGroups(consolidateGroups));
  }, [consolidateGroups]);

  useEffect(() => {
    if (formOpen && !privateMode) {
      ruleInputRef.current?.focus();
    }
  }, [formOpen, privateMode]);

  const specificLanguages = getSpecificLanguages(languages);
  const writableProfiles = profiles.filter((prof) => !prof.read_only);
  const profileById = new Map(profiles.map((prof) => [prof.id, prof]));

  const visibleByProfile =
    selectedProfileFilter === "active"
      ? rules.filter((r) => activeProfileIds.includes(r.profile_id))
      : selectedProfileFilter === "all"
        ? rules
        : rules.filter((r) => r.profile_id === selectedProfileFilter);

  const filteredRules =
    categoryFilter === "all"
      ? visibleByProfile
      : visibleByProfile.filter((r) => r.category === categoryFilter);

  const consolidateTargetProfileId =
    selectedProfileFilter !== "active" &&
    selectedProfileFilter !== "all" &&
    !profileById.get(selectedProfileFilter)?.read_only
      ? selectedProfileFilter
      : defaultWritableProfileId;
  const consolidatableRuleCount = rules.filter(
    (r) => r.profile_id === consolidateTargetProfileId,
  ).length;
  const rulesById = new Map(rules.map((r) => [r.id, r]));

  const openAddForm = () => {
    if (privateMode) return;
    setForm(makeEmptyForm(defaultTargetLang, consolidateTargetProfileId));
    setFormError(null);
    setFormOpen(true);
  };

  const openEditForm = (rule: PreferenceRuleRecord) => {
    if (privateMode || profileById.get(rule.profile_id)?.read_only) return;
    setForm({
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
    });
    setFormError(null);
    setFormOpen(true);
  };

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
    if (privateMode || submitting) return;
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
      setFormOpen(false);
      setForm(makeEmptyForm(defaultTargetLang, consolidateTargetProfileId));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : p.saveErrorFallback);
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleRule = async (id: string, nextEnabled: boolean) => {
    if (privateMode) return;
    try {
      await onToggleRule(id, nextEnabled);
    } catch (err) {
      onStatusNotice({
        kind: "error",
        text: err instanceof Error ? err.message : p.saveErrorFallback,
      });
    }
  };

  const handleDeleteRule = async (id: string) => {
    if (privateMode) return;
    try {
      await onDeleteRule(id);
      if (formOpen && form.id === id) {
        setFormOpen(false);
        setForm(makeEmptyForm(defaultTargetLang, consolidateTargetProfileId));
      }
    } catch (err) {
      onStatusNotice({
        kind: "error",
        text: err instanceof Error ? err.message : p.saveErrorFallback,
      });
    }
  };

  const handleConfirmClearAll = async () => {
    if (privateMode) return;
    try {
      const clearProfileIds =
        selectedProfileFilter === "all"
          ? undefined
          : selectedProfileFilter === "active"
            ? activeProfileIds
            : [selectedProfileFilter];
      await onClearRules(clearProfileIds);
      setFormOpen(false);
      setForm(makeEmptyForm(defaultTargetLang, consolidateTargetProfileId));
    } catch (err) {
      onStatusNotice({
        kind: "error",
        text: err instanceof Error ? err.message : p.saveErrorFallback,
      });
    } finally {
      setConfirmingClear(false);
    }
  };

  const selectedGroups = groupDrafts.filter((g) => g.selected && g.merged_rule.trim().length > 0);

  const handleApplySelectedGroups = async () => {
    if (privateMode || applyingMerge || selectedGroups.length === 0) return;
    setApplyingMerge(true);
    try {
      const result = await onApplyConsolidation(
        selectedGroups.map((g) => ({
          source_rule_ids: g.source_rule_ids,
          merged_rule: g.merged_rule.trim().slice(0, MAX_USER_PREFERENCE_RULE_CHARS),
          category: g.category,
          reason: g.reason,
        })),
      );
      if (result.skippedGroups > 0) {
        onStatusNotice({
          kind: "error",
          text: interpolate(p.consolidateSkippedNotice, {
            skipped: result.skippedGroups,
            created: result.created.length,
          }),
        });
      } else if (result.created.length > 0) {
        onStatusNotice({
          kind: "ok",
          text: interpolate(p.consolidateAppliedNotice, {
            removed: result.removedIds.length,
            created: result.created.length,
          }),
        });
      }
    } catch (err) {
      onStatusNotice({
        kind: "error",
        text: err instanceof Error ? err.message : p.saveErrorFallback,
      });
    } finally {
      setApplyingMerge(false);
    }
  };

  const showConsolidationPanel =
    isConsolidating || Boolean(consolidateError) || consolidateCompleted;

  return (
    <div className="space-y-3">
      {/* Category filter + action buttons */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            aria-pressed={categoryFilter === "all"}
            onClick={() => setCategoryFilter("all")}
            className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
              categoryFilter === "all"
                ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            }`}
          >
            {p.categoryAll} ({visibleByProfile.length})
          </button>
          {PREFERENCE_RULE_CATEGORIES.map((cat) => {
            const count = visibleByProfile.filter((r) => r.category === cat).length;
            return (
              <button
                key={cat}
                type="button"
                aria-pressed={categoryFilter === cat}
                onClick={() => setCategoryFilter(cat)}
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                  categoryFilter === cat
                    ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                {getPreferenceCategoryLabel(cat, p)}
                {count > 0 ? ` (${count})` : ""}
              </button>
            );
          })}
        </div>

        {!privateMode && (
          <div className="flex flex-wrap items-center gap-1.5">
            {hasProvider && consolidatableRuleCount >= 2 && (
              <button
                type="button"
                disabled={isConsolidating}
                onClick={() => onRunConsolidation(consolidateTargetProfileId)}
                title={p.consolidateButtonTitle}
                className="inline-flex items-center gap-1 rounded-lg border border-teal-300 bg-teal-50/80 px-2.5 py-1.5 text-xs font-medium text-teal-800 transition-colors hover:bg-teal-100/80 disabled:cursor-not-allowed disabled:opacity-50 dark:border-teal-700 dark:bg-teal-950/50 dark:text-teal-200 dark:hover:bg-teal-900/60"
              >
                {isConsolidating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Merge className="h-3.5 w-3.5" />
                )}
                <span>{isConsolidating ? p.consolidatingLabel : p.consolidateButton}</span>
              </button>
            )}

            {!formOpen && (
              <button
                type="button"
                onClick={openAddForm}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow-2xs transition-colors hover:bg-emerald-700 dark:bg-emerald-500 dark:hover:bg-emerald-600"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{p.addRuleButton}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* AI Rule Consolidation Panel */}
      {showConsolidationPanel && !privateMode && (
        <section
          aria-label={p.consolidatePanelTitle}
          className="rounded-xl border border-teal-200/90 bg-teal-50/45 p-3 dark:border-teal-800/70 dark:bg-teal-950/25"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                {p.consolidatePanelTitle}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {p.consolidatePanelSubtitle}
              </p>
            </div>
            {isConsolidating ? (
              <button
                type="button"
                onClick={onStopConsolidation}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>{p.extractStop}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onClearConsolidation}
                aria-label={p.dismissNoticeAria}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-white/70 hover:text-slate-700 dark:hover:bg-slate-800"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {isConsolidating && (
            <div className="mt-2.5 space-y-2">
              {consolidateReasoning && (
                <ThinkingDisclosure reasoning={consolidateReasoning} isThinking compact />
              )}
              <div className="flex items-center gap-2 text-xs text-teal-800 dark:text-teal-200">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-600 dark:text-teal-400" />
                <span>{p.consolidatingStatus}</span>
              </div>
            </div>
          )}

          {!isConsolidating && consolidateError && (
            <div
              role="alert"
              className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>{consolidateError}</span>
              </span>
              <button
                type="button"
                onClick={() => onRunConsolidation(consolidateTargetProfileId)}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-rose-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-100/70 dark:border-rose-800 dark:bg-rose-950 dark:text-rose-200"
              >
                <RotateCcw className="h-3 w-3" />
                <span>{p.extractRetry}</span>
              </button>
            </div>
          )}

          {!isConsolidating &&
            !consolidateError &&
            consolidateCompleted &&
            groupDrafts.length === 0 && (
              <div className="mt-2.5 space-y-2">
                {consolidateReasoning && (
                  <ThinkingDisclosure reasoning={consolidateReasoning} compact />
                )}
                <p className="rounded-lg border border-slate-200/80 bg-white/80 px-3 py-2 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900/70 dark:text-slate-300">
                  {p.consolidateEmptyTitle}
                </p>
              </div>
            )}

          {!isConsolidating &&
            !consolidateError &&
            consolidateCompleted &&
            groupDrafts.length > 0 && (
              <div className="mt-2.5 space-y-2.5">
                {consolidateReasoning && (
                  <ThinkingDisclosure reasoning={consolidateReasoning} compact />
                )}
                <div className="space-y-2">
                  {groupDrafts.map((group, idx) => (
                    <div
                      key={group._key}
                      className={`rounded-lg border p-2.5 transition-colors ${
                        group.selected
                          ? "border-teal-300/90 bg-white dark:border-teal-700/80 dark:bg-slate-900/90"
                          : "border-slate-200/70 bg-white/50 opacity-65 dark:border-slate-800 dark:bg-slate-900/40"
                      }`}
                    >
                      <div className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          checked={group.selected}
                          aria-label={p.consolidateSelectGroupAria}
                          onChange={(e) =>
                            setGroupDrafts((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, selected: e.target.checked } : item,
                              ),
                            )
                          }
                          className="mt-1 h-3.5 w-3.5 shrink-0 rounded border-slate-300 accent-emerald-600"
                        />
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="space-y-1">
                            <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                              {interpolate(p.consolidateSourceRulesLabel, {
                                count: group.source_rule_ids.length,
                              })}
                            </span>
                            <ul className="space-y-0.5 pl-2">
                              {group.source_rule_ids.map((sourceId) => {
                                const orig = rulesById.get(sourceId);
                                return (
                                  <li
                                    key={sourceId}
                                    className="text-[11px] text-slate-500 line-through dark:text-slate-400"
                                  >
                                    {orig ? orig.rule : sourceId}
                                  </li>
                                );
                              })}
                            </ul>
                          </div>

                          <div className="space-y-1">
                            <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                              {p.consolidateMergedRuleLabel}
                            </span>
                            <input
                              type="text"
                              value={group.merged_rule}
                              maxLength={MAX_USER_PREFERENCE_RULE_CHARS}
                              aria-label={p.consolidateMergedRuleLabel}
                              onChange={(e) =>
                                setGroupDrafts((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? {
                                          ...item,
                                          merged_rule: e.target.value.slice(
                                            0,
                                            MAX_USER_PREFERENCE_RULE_CHARS,
                                          ),
                                        }
                                      : item,
                                  ),
                                )
                              }
                              className="w-full rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-base text-slate-900 focus:border-emerald-400 focus:bg-white focus:outline-none sm:text-xs dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-100"
                            />
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                            <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                              {getPreferenceCategoryLabel(group.category, p)}
                            </span>
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                              {formatRuleScopeBadge(group.scope, specificLanguages, p)}
                            </span>
                          </div>

                          {group.reason && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              {group.reason}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={onClearConsolidation}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                  >
                    {p.cancelButton}
                  </button>
                  <button
                    type="button"
                    disabled={applyingMerge || selectedGroups.length === 0}
                    onClick={() => void handleApplySelectedGroups()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-45 dark:bg-emerald-500 dark:hover:bg-emerald-600"
                  >
                    {applyingMerge ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Check className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {interpolate(p.consolidateApplySelected, { count: selectedGroups.length })}
                    </span>
                  </button>
                </div>
              </div>
            )}
        </section>
      )}

      {/* Add / Edit Rule Form */}
      {formOpen && !privateMode && (
        <form
          onSubmit={(e) => void handleSubmitForm(e)}
          className="space-y-3 rounded-xl border border-emerald-200/90 bg-emerald-50/40 p-3.5 dark:border-emerald-800/70 dark:bg-emerald-950/20"
        >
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
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/20 focus:outline-none sm:text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />

          <div
            className={`grid grid-cols-1 gap-2.5 ${
              writableProfiles.length > 1 ? "sm:grid-cols-4" : "sm:grid-cols-3"
            }`}
          >
            {writableProfiles.length > 1 && (
              <label className="space-y-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                <span>{p.profileLabel}</span>
                <select
                  value={form.profile_id}
                  onChange={(e) => setForm((prev) => ({ ...prev, profile_id: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-emerald-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  {writableProfiles.map((prof) => (
                    <option key={prof.id} value={prof.id}>
                      {prof.is_default ? p.defaultProfileName : prof.name}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label className="space-y-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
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
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-emerald-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                {PREFERENCE_RULE_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {getPreferenceCategoryLabel(cat, p)}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
              <span>{p.scopeSourceLabel}</span>
              <select
                value={form.source_lang}
                onChange={(e) => setForm((prev) => ({ ...prev, source_lang: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-emerald-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="">{p.scopeAnyLang}</option>
                {specificLanguages.map((lang) => (
                  <option key={lang.code} value={lang.code}>
                    {lang.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
              <span>{p.scopeTargetLabel}</span>
              <select
                value={form.target_lang}
                onChange={(e) => setForm((prev) => ({ ...prev, target_lang: e.target.value }))}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-emerald-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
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
                className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  form.applies_to.includes("translate")
                    ? "border-emerald-300 bg-emerald-100/80 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-200"
                    : "border-slate-200 bg-white text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400"
                }`}
              >
                {p.applyTranslate}
              </button>
              <button
                type="button"
                aria-pressed={form.applies_to.includes("qa")}
                onClick={() => toggleFormApplyTarget("qa")}
                className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  form.applies_to.includes("qa")
                    ? "border-teal-300 bg-teal-100/80 text-teal-800 dark:border-teal-700 dark:bg-teal-950/60 dark:text-teal-200"
                    : "border-slate-200 bg-white text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400"
                }`}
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
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                      selected
                        ? "border-emerald-300 bg-emerald-100/80 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-200"
                        : "border-slate-200 bg-white text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400"
                    }`}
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
            <button
              type="button"
              onClick={() => {
                setFormOpen(false);
                setFormError(null);
              }}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            >
              {p.cancelButton}
            </button>
            <button
              type="submit"
              disabled={!form.rule.trim() || submitting}
              className="rounded-lg bg-emerald-600 px-3.5 py-1 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-45 dark:bg-emerald-500 dark:hover:bg-emerald-600"
            >
              {p.saveButton}
            </button>
          </div>
        </form>
      )}

      {/* Rules List */}
      {filteredRules.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 px-4 py-8 text-center dark:border-slate-800 dark:bg-slate-950/30">
          <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            {visibleByProfile.length === 0 ? p.emptyTitle : p.emptyFilter}
          </p>
          {visibleByProfile.length === 0 && (
            <p className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">{p.emptyHint}</p>
          )}
        </div>
      ) : (
        <ul className="space-y-2">
          {filteredRules.map((rule) => {
            const ruleTextId = `${ruleIdPrefix}-${rule.id}`;
            const profile = profileById.get(rule.profile_id);
            const isReadOnly = Boolean(profile?.read_only);
            return (
              <li
                key={rule.id}
                className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 transition-colors ${
                  rule.enabled
                    ? "border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900"
                    : "border-slate-200/60 bg-slate-50/70 opacity-65 dark:border-slate-800/60 dark:bg-slate-950/40"
                }`}
              >
                <button
                  type="button"
                  role="switch"
                  aria-checked={rule.enabled}
                  aria-label={p.toggleRuleAria}
                  aria-describedby={ruleTextId}
                  disabled={privateMode || isReadOnly}
                  onClick={() => void handleToggleRule(rule.id, !rule.enabled)}
                  className={`mt-0.5 relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    rule.enabled ? "bg-emerald-500" : "bg-slate-300 dark:bg-slate-600"
                  }`}
                >
                  <span
                    className={`inline-block h-3 w-3 rounded-full bg-white shadow-2xs transition-transform ${
                      rule.enabled ? "translate-x-3.5" : "translate-x-0.5"
                    }`}
                  />
                </button>

                <div className="min-w-0 flex-1 space-y-1.5">
                  <p
                    id={ruleTextId}
                    className="text-xs leading-relaxed font-medium text-slate-800 dark:text-slate-100"
                  >
                    {rule.rule}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    {profiles.length > 1 && profile && (
                      <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                        {profile.is_default ? p.defaultProfileName : profile.name}
                      </span>
                    )}
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                      {getPreferenceCategoryLabel(rule.category, p)}
                    </span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {formatRuleScopeBadge(rule.scope, specificLanguages, p)}
                    </span>
                    {rule.scope.tones.map((toneId) => {
                      const label = tones.find((t) => t.id === toneId)?.label ?? toneId;
                      return (
                        <span
                          key={toneId}
                          className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
                        >
                          {label}
                        </span>
                      );
                    })}
                    {rule.applies_to.map((target) => (
                      <span
                        key={target}
                        className="rounded bg-teal-50 px-1.5 py-0.5 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300"
                      >
                        {target === "translate" ? p.applyTranslate : p.applyQa}
                      </span>
                    ))}
                    <span className="text-slate-400 dark:text-slate-500">
                      {getPreferenceOriginLabel(rule.origin, p)}
                    </span>
                  </div>
                </div>

                {!privateMode && !isReadOnly && (
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEditForm(rule)}
                      aria-label={p.editAria}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteRule(rule.id)}
                      aria-label={p.deleteAria}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50 dark:hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {/* Clear all rules control */}
      {!privateMode && visibleByProfile.length > 0 && (
        <div className="flex items-center justify-end pt-1">
          {confirmingClear ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-rose-600 dark:text-rose-400">{p.confirmClearMessage}</span>
              <button
                type="button"
                onClick={() => void handleConfirmClearAll()}
                className="rounded-lg bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-700"
              >
                {p.confirmClearButton}
              </button>
              <button
                type="button"
                onClick={() => setConfirmingClear(false)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              >
                {p.cancelButton}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmingClear(true)}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{p.clearAllButton}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
