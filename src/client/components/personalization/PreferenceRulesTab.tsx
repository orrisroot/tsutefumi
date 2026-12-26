import { Loader2, Merge, Pencil, Plus, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { PREFERENCE_RULE_CATEGORIES } from "../../../shared/constants.ts";
import type { PreferenceRuleActions } from "../../hooks/usePersonalization";
import type { ConsolidationController } from "../../hooks/useRuleConsolidation";
import { useI18n } from "../../i18n";
import type {
  LanguageOption,
  PreferenceRuleCategory,
  PreferenceRuleRecord,
  RuleProfileRecord,
  TonePreset,
} from "../../types";
import {
  formatRuleScopeBadge,
  getPreferenceCategoryLabel,
  getPreferenceOriginLabel,
  getProfileName,
  getSpecificLanguages,
  type StatusNotice,
} from "../../utils/personalizationUi";
import { ConfirmDeleteBox } from "../ui/ConfirmDeleteBox";
import { Switch } from "../ui/Switch";
import { badgeClass, buttonClass, chipClass, iconButtonClass, listItemClass } from "../ui/styles";
import {
  makeEmptyForm,
  PreferenceRuleForm,
  type PreferenceRulePrefill,
  type RuleFormState,
  ruleToForm,
} from "./PreferenceRuleForm";
import { RuleConsolidationPanel } from "./RuleConsolidationPanel";

export interface PreferenceRulesTabProps {
  rules: readonly PreferenceRuleRecord[];
  profiles: readonly RuleProfileRecord[];
  activeProfileIds: readonly string[];
  selectedProfileFilter: string;
  defaultWritableProfileId: string;
  /** Nothing can be changed: personalization is read-only in Private Mode. */
  readOnly: boolean;
  hasProvider: boolean;
  languages: readonly LanguageOption[];
  tones: readonly TonePreset[];
  defaultTargetLang: string;
  initialOpenAddForm?: boolean;
  initialPrefill?: PreferenceRulePrefill | null;
  /** The form was saved or cancelled, so it must not open again with the tab. */
  onInitialFormDone?: () => void;
  actions: PreferenceRuleActions;
  consolidation: ConsolidationController;
  onStatusNotice: (notice: StatusNotice) => void;
}

export function PreferenceRulesTab({
  rules,
  profiles,
  activeProfileIds,
  selectedProfileFilter,
  defaultWritableProfileId,
  readOnly,
  hasProvider,
  languages,
  tones,
  defaultTargetLang,
  initialOpenAddForm = false,
  initialPrefill = null,
  onInitialFormDone,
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
  const { isRunning: isConsolidating, run: onRunConsolidation } = consolidation;
  const ruleIdPrefix = useId();
  const { messages } = useI18n();
  const p = messages.personalization;

  const [categoryFilter, setCategoryFilter] = useState<"all" | PreferenceRuleCategory>("all");
  // The rule being added or edited; `key` restarts the form each time it opens.
  const formKeyRef = useRef(0);
  const [editing, setEditing] = useState<{ key: number; initial: RuleFormState } | null>(() =>
    (initialOpenAddForm || initialPrefill) && !readOnly
      ? {
          key: 0,
          initial: makeEmptyForm(defaultTargetLang, defaultWritableProfileId, initialPrefill),
        }
      : null,
  );
  const openForm = (initial: RuleFormState) => {
    formKeyRef.current += 1;
    setEditing({ key: formKeyRef.current, initial });
  };
  const closeForm = () => {
    setEditing(null);
    onInitialFormDone?.();
  };
  const [confirmingClear, setConfirmingClear] = useState(false);
  /** The rule whose delete button was pressed: deleting it waits for a confirmation. */
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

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
  // "Clear all" asks about every saved rule, whatever the filters show; read-only profiles keep theirs
  const hasClearableRules = rules.some((r) => !profileById.get(r.profile_id)?.read_only);

  const openAddForm = () => openForm(makeEmptyForm(defaultTargetLang, consolidateTargetProfileId));

  const openEditForm = (rule: PreferenceRuleRecord) => {
    if (profileById.get(rule.profile_id)?.read_only) return;
    openForm(ruleToForm(rule));
  };

  const handleToggleRule = async (id: string, nextEnabled: boolean) => {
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
    setConfirmDeleteId(null);
    try {
      await onDeleteRule(id);
      if (editing?.initial.id === id) closeForm();
    } catch (err) {
      onStatusNotice({
        kind: "error",
        text: err instanceof Error ? err.message : p.saveErrorFallback,
      });
    }
  };

  const handleConfirmClearAll = async () => {
    try {
      await onClearRules();
      closeForm();
    } catch (err) {
      onStatusNotice({
        kind: "error",
        text: err instanceof Error ? err.message : p.saveErrorFallback,
      });
    } finally {
      setConfirmingClear(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* Category filter + action buttons */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            aria-pressed={categoryFilter === "all"}
            onClick={() => setCategoryFilter("all")}
            className={chipClass(categoryFilter === "all")}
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
                className={chipClass(categoryFilter === cat)}
              >
                {getPreferenceCategoryLabel(cat, p)}
                {count > 0 ? ` (${count})` : ""}
              </button>
            );
          })}
        </div>

        {!readOnly && (
          <div className="flex flex-wrap items-center gap-1.5">
            {hasProvider && consolidatableRuleCount >= 2 && (
              <button
                type="button"
                disabled={isConsolidating}
                onClick={() => onRunConsolidation(consolidateTargetProfileId)}
                title={p.consolidateButtonTitle}
                className={buttonClass("ai", "md")}
              >
                {isConsolidating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Merge className="h-3.5 w-3.5" />
                )}
                <span>{isConsolidating ? p.consolidatingLabel : p.consolidateButton}</span>
              </button>
            )}

            {!editing && (
              <button type="button" onClick={openAddForm} className={buttonClass("primary", "md")}>
                <Plus className="h-3.5 w-3.5" />
                <span>{p.addRuleButton}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {!readOnly && (
        <RuleConsolidationPanel
          consolidation={consolidation}
          targetProfileId={consolidateTargetProfileId}
          rulesById={rulesById}
          specificLanguages={specificLanguages}
          onStatusNotice={onStatusNotice}
        />
      )}

      {editing && !readOnly && (
        <PreferenceRuleForm
          key={editing.key}
          initial={editing.initial}
          writableProfiles={writableProfiles}
          specificLanguages={specificLanguages}
          tones={tones}
          onAdd={onAddRule}
          onUpdate={onUpdateRule}
          onClose={closeForm}
        />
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
            const editable = !readOnly && !profile?.read_only;
            return (
              <li key={rule.id} className={listItemClass(rule.enabled)}>
                <div className="flex items-start gap-2.5">
                  <Switch
                    checked={rule.enabled}
                    aria-label={p.toggleRuleAria}
                    aria-describedby={ruleTextId}
                    disabled={!editable}
                    onCheckedChange={() => void handleToggleRule(rule.id, !rule.enabled)}
                    className="mt-0.5"
                  />

                  <div className="min-w-0 flex-1 space-y-1.5">
                    <p
                      id={ruleTextId}
                      className="text-xs leading-relaxed font-medium text-slate-800 dark:text-slate-100"
                    >
                      {rule.rule}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                      {profiles.length > 1 && profile && (
                        <span className={badgeClass("indigo")}>{getProfileName(profile, p)}</span>
                      )}
                      <span className={badgeClass("emerald")}>
                        {getPreferenceCategoryLabel(rule.category, p)}
                      </span>
                      <span className={badgeClass("neutral")}>
                        {formatRuleScopeBadge(rule.scope, specificLanguages, p)}
                      </span>
                      {rule.scope.tones.map((toneId) => {
                        const label = tones.find((t) => t.id === toneId)?.label ?? toneId;
                        return (
                          <span key={toneId} className={badgeClass("amber")}>
                            {label}
                          </span>
                        );
                      })}
                      {rule.applies_to.map((target) => (
                        <span key={target} className={badgeClass("teal")}>
                          {target === "translate" ? p.applyTranslate : p.applyQa}
                        </span>
                      ))}
                      <span className="text-slate-400 dark:text-slate-500">
                        {getPreferenceOriginLabel(rule.origin, p)}
                      </span>
                    </div>
                  </div>

                  {editable && (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEditForm(rule)}
                        aria-label={p.editAria}
                        className={iconButtonClass("ghost", "sm")}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(rule.id)}
                        aria-label={p.deleteAria}
                        className={iconButtonClass("ghostDanger", "sm")}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                {confirmDeleteId === rule.id && editable && (
                  <ConfirmDeleteBox
                    className="mt-2.5"
                    message={p.ruleConfirmDeleteMessage}
                    confirmLabel={p.confirmDeleteButton}
                    cancelLabel={p.cancelButton}
                    onConfirm={() => void handleDeleteRule(rule.id)}
                    onCancel={() => setConfirmDeleteId(null)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}

      {/* Clear all rules control */}
      {!readOnly && hasClearableRules && (
        <div className="flex items-center justify-end pt-1">
          {confirmingClear ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-rose-600 dark:text-rose-400">{p.confirmClearMessage}</span>
              <button
                type="button"
                onClick={() => void handleConfirmClearAll()}
                className={buttonClass("danger", "sm")}
              >
                {p.confirmClearButton}
              </button>
              <button
                type="button"
                onClick={() => setConfirmingClear(false)}
                className={buttonClass("secondary", "sm")}
              >
                {p.cancelButton}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmingClear(true)}
              className={buttonClass("ghostDanger", "sm")}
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
