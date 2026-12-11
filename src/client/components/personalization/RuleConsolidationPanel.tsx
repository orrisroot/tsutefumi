import { AlertCircle, Check, Loader2, RotateCcw, Square, X } from "lucide-react";
import { useEffect, useState } from "react";
import { MAX_USER_PREFERENCE_RULE_CHARS } from "../../../shared/constants.ts";
import type { ConsolidationController } from "../../hooks/useRuleConsolidation";
import { interpolate, useI18n } from "../../i18n";
import type { ConsolidatedRuleGroup, LanguageOption, PreferenceRuleRecord } from "../../types";
import {
  formatRuleScopeBadge,
  getPreferenceCategoryLabel,
  type StatusNotice,
} from "../../utils/personalizationUi";
import { ThinkingDisclosure } from "../ThinkingDisclosure";
import {
  AI_PANEL_CLASS,
  badgeClass,
  buttonClass,
  CHECKBOX_CLASS,
  DANGER_BOX_CLASS,
  fieldClass,
  iconButtonClass,
  listItemClass,
} from "../ui/styles";

interface EditableConsolidationGroup extends ConsolidatedRuleGroup {
  _key: string;
  selected: boolean;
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

export interface RuleConsolidationPanelProps {
  consolidation: ConsolidationController;
  /** The profile a retry analyses again. */
  targetProfileId: string;
  rulesById: ReadonlyMap<string, PreferenceRuleRecord>;
  specificLanguages: readonly LanguageOption[];
  onStatusNotice: (notice: StatusNotice) => void;
}

/**
 * An AI rule consolidation in progress, its error, or its proposed merges: each can be
 * deselected or reworded before the chosen ones are applied. Renders nothing otherwise.
 */
export function RuleConsolidationPanel({
  consolidation,
  targetProfileId: consolidateTargetProfileId,
  rulesById,
  specificLanguages,
  onStatusNotice,
}: RuleConsolidationPanelProps) {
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
  const { messages } = useI18n();
  const p = messages.personalization;

  const [groupDrafts, setGroupDrafts] = useState<EditableConsolidationGroup[]>(() =>
    toEditableGroups(consolidateGroups),
  );
  const [applyingMerge, setApplyingMerge] = useState(false);

  useEffect(() => {
    setGroupDrafts(toEditableGroups(consolidateGroups));
  }, [consolidateGroups]);

  const selectedGroups = groupDrafts.filter((g) => g.selected && g.merged_rule.trim().length > 0);

  const handleApplySelectedGroups = async () => {
    if (applyingMerge || selectedGroups.length === 0) return;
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

  if (!isConsolidating && !consolidateError && !consolidateCompleted) return null;

  return (
    <section aria-label={p.consolidatePanelTitle} className={AI_PANEL_CLASS}>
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
            className={buttonClass("danger", "sm")}
          >
            <Square className="h-3 w-3 fill-current" />
            <span>{p.extractStop}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onClearConsolidation}
            aria-label={p.dismissNoticeAria}
            className={iconButtonClass("ghost", "sm")}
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
        <div role="alert" className={`${DANGER_BOX_CLASS} mt-2.5`}>
          <span className="flex min-w-0 items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{consolidateError}</span>
          </span>
          <button
            type="button"
            onClick={() => onRunConsolidation(consolidateTargetProfileId)}
            className={buttonClass("secondary", "sm")}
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

      {!isConsolidating && !consolidateError && consolidateCompleted && groupDrafts.length > 0 && (
        <div className="mt-2.5 space-y-2.5">
          {consolidateReasoning && <ThinkingDisclosure reasoning={consolidateReasoning} compact />}
          <div className="space-y-2">
            {groupDrafts.map((group, idx) => (
              <div key={group._key} className={listItemClass(group.selected)}>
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
                    className={`${CHECKBOX_CLASS} mt-1`}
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
                        className={`${fieldClass("md")} w-full`}
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                      <span className={badgeClass("emerald")}>
                        {getPreferenceCategoryLabel(group.category, p)}
                      </span>
                      <span className={badgeClass("neutral")}>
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
              className={buttonClass("secondary", "md")}
            >
              {p.cancelButton}
            </button>
            <button
              type="button"
              disabled={applyingMerge || selectedGroups.length === 0}
              onClick={() => void handleApplySelectedGroups()}
              className={buttonClass("primary", "md")}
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
  );
}
