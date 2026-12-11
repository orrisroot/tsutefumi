import {
  AlertCircle,
  ArrowRight,
  BookmarkPlus,
  BookOpen,
  Check,
  Loader2,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import { type Ref, useEffect, useState } from "react";
import {
  DEFAULT_PROFILE_ID,
  MAX_GLOSSARY_NOTE_CHARS,
  MAX_GLOSSARY_TERM_CHARS,
  MAX_USER_PREFERENCE_RULE_CHARS,
  PREFERENCE_RULE_CATEGORIES,
} from "../../shared/constants.ts";
import { interpolate, useI18n } from "../i18n";
import type {
  ExtractedGlossaryCandidate,
  ExtractedPreferenceCandidate,
  ExtractedRuleCandidate,
  LanguageOption,
  PreferenceRuleCategory,
  RuleApplyTarget,
  RuleProfileRecord,
  TonePreset,
} from "../types";
import {
  getPreferenceCategoryLabel,
  getSpecificLanguages,
  resolveAppliesToForCategoryChange,
  toggleRuleApplyTarget,
} from "../utils/personalizationUi";
import { ThinkingDisclosure } from "./ThinkingDisclosure";

type EditablePreferenceDraft = ExtractedPreferenceCandidate & {
  _key: string;
  selected: boolean;
};

type EditableGlossaryDraft = ExtractedGlossaryCandidate & {
  _key: string;
  selected: boolean;
};

type EditableCandidate = EditablePreferenceDraft | EditableGlossaryDraft;

export interface PreferenceExtractPanelProps {
  isExtracting: boolean;
  reasoning: string;
  candidates: readonly ExtractedRuleCandidate[];
  error: string | null;
  completed: boolean;
  profiles?: readonly RuleProfileRecord[];
  activeProfileIds?: readonly string[];
  languages: readonly LanguageOption[];
  tones: readonly TonePreset[];
  privateMode: boolean;
  onStop: () => void;
  onRetry: () => void;
  onClose: () => void;
  onSaveSelected: (selected: ExtractedRuleCandidate[], profileId?: string) => Promise<number>;
  onOpenManualAdd: () => void;
  ref?: Ref<HTMLElement>;
}

function toEditableDrafts(candidates: readonly ExtractedRuleCandidate[]): EditableCandidate[] {
  return candidates.map((cand, idx) => {
    if (cand.kind === "glossary") {
      return {
        ...cand,
        scope: {
          source_lang: cand.scope.source_lang,
          target_lang: cand.scope.target_lang,
          tones: [...cand.scope.tones],
        },
        _key: `${idx}-glossary-${cand.source_term.slice(0, 24)}`,
        selected: true,
      };
    }
    return {
      ...cand,
      applies_to: [...cand.applies_to],
      scope: {
        source_lang: cand.scope.source_lang,
        target_lang: cand.scope.target_lang,
        tones: [...cand.scope.tones],
      },
      _key: `${idx}-${cand.category}-${cand.rule.slice(0, 24)}`,
      selected: true,
    };
  });
}

function isDraftSubmittable(draft: EditableCandidate): boolean {
  if (!draft.selected) return false;
  if (draft.kind === "glossary") {
    return (
      draft.source_term.trim().length > 0 &&
      (draft.do_not_translate || draft.target_term.trim().length > 0)
    );
  }
  return draft.rule.trim().length > 0;
}

export function PreferenceExtractPanel({
  isExtracting,
  reasoning,
  candidates,
  error,
  completed,
  profiles = [],
  activeProfileIds = [DEFAULT_PROFILE_ID],
  languages,
  tones,
  privateMode,
  onStop,
  onRetry,
  onClose,
  onSaveSelected,
  onOpenManualAdd,
  ref,
}: PreferenceExtractPanelProps) {
  const { messages } = useI18n();
  const p = messages.personalization;

  const writableProfiles = profiles.filter((prof) => !prof.read_only);
  const defaultProfileId =
    activeProfileIds.find((id) => writableProfiles.some((prof) => prof.id === id)) ??
    writableProfiles[0]?.id ??
    DEFAULT_PROFILE_ID;

  const [drafts, setDrafts] = useState<EditableCandidate[]>(() => toEditableDrafts(candidates));
  const [targetProfileId, setTargetProfileId] = useState<string>(defaultProfileId);
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);

  useEffect(() => {
    setDrafts(toEditableDrafts(candidates));
    setSaveFeedback(null);
  }, [candidates]);

  useEffect(() => {
    if (
      writableProfiles.length > 0 &&
      !writableProfiles.some((prof) => prof.id === targetProfileId)
    ) {
      setTargetProfileId(defaultProfileId);
    }
  }, [writableProfiles, targetProfileId, defaultProfileId]);

  const specificLanguages = getSpecificLanguages(languages);

  const updateDraft = (index: number, updater: (prev: EditableCandidate) => EditableCandidate) => {
    setSaveFeedback(null);
    setDrafts((prev) => prev.map((item, i) => (i === index ? updater(item) : item)));
  };

  const toggleApplyTarget = (index: number, target: RuleApplyTarget) => {
    updateDraft(index, (item) => {
      if (item.kind !== "preference") return item;
      return {
        ...item,
        applies_to: toggleRuleApplyTarget(item.applies_to, target),
      };
    });
  };

  const removeToneFromDraft = (index: number, toneId: string) => {
    updateDraft(index, (item) => ({
      ...item,
      scope: {
        ...item.scope,
        tones: item.scope.tones.filter((t) => t !== toneId),
      },
    }));
  };

  const selectedDrafts = drafts.filter(isDraftSubmittable);

  const handleSave = async () => {
    if (privateMode || saving || selectedDrafts.length === 0) return;
    setSaving(true);
    setSaveFeedback(null);
    try {
      const cleaned: ExtractedRuleCandidate[] = selectedDrafts.map((item) => {
        if (item.kind === "glossary") {
          const { _key: _ignored, selected: _sel, ...cand } = item;
          return {
            ...cand,
            source_term: cand.source_term.trim().slice(0, MAX_GLOSSARY_TERM_CHARS),
            target_term: cand.do_not_translate
              ? ""
              : cand.target_term.trim().slice(0, MAX_GLOSSARY_TERM_CHARS),
            note: cand.note.trim().slice(0, MAX_GLOSSARY_NOTE_CHARS),
          };
        }
        const { _key: _ignored, selected: _sel, ...cand } = item;
        return {
          ...cand,
          rule: cand.rule.trim().slice(0, MAX_USER_PREFERENCE_RULE_CHARS),
        };
      });

      const savedCount = await onSaveSelected(cleaned, targetProfileId);
      if (savedCount === 0) {
        setSaveFeedback(p.extractNoNewRulesSaved);
      }
    } catch (err) {
      setSaveFeedback(err instanceof Error ? err.message : p.saveErrorFallback);
    } finally {
      setSaving(false);
    }
  };

  if (!isExtracting && !error && !completed) {
    return null;
  }

  return (
    <section
      ref={ref}
      aria-label={p.extractPanelTitle}
      className="scroll-mt-16 rounded-xl border border-teal-200/85 bg-teal-50/45 p-3 dark:border-teal-800/70 dark:bg-teal-950/25"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-teal-100 text-teal-700 dark:bg-teal-900/70 dark:text-teal-300">
            <Sparkles className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              {p.extractPanelTitle}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {p.extractPanelSubtitle}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isExtracting ? (
            <button
              type="button"
              onClick={onStop}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-rose-700"
            >
              <Square className="h-3 w-3 fill-current" />
              <span>{p.extractStop}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              aria-label={p.extractCloseAria}
              className="inline-flex h-6 w-6 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Loading / Reasoning */}
      {isExtracting && (
        <div className="mt-2.5 space-y-2">
          {reasoning && <ThinkingDisclosure reasoning={reasoning} isThinking compact />}
          <div className="flex items-center gap-2 text-xs text-teal-800 dark:text-teal-200">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-600 dark:text-teal-400" />
            <span>{p.extractingStatus}</span>
          </div>
        </div>
      )}

      {/* Error */}
      {!isExtracting && error && (
        <div
          role="alert"
          className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </span>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-rose-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-rose-700 transition-colors hover:bg-rose-100/70 dark:border-rose-800 dark:bg-rose-950 dark:text-rose-200"
          >
            <RotateCcw className="h-3 w-3" />
            <span>{p.extractRetry}</span>
          </button>
        </div>
      )}

      {/* Completed with no candidates */}
      {!isExtracting && !error && completed && drafts.length === 0 && (
        <div className="mt-2.5 space-y-2">
          {reasoning && <ThinkingDisclosure reasoning={reasoning} compact />}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-white/80 px-3 py-2.5 dark:border-slate-700/80 dark:bg-slate-900/70">
            <div className="min-w-0 space-y-0.5">
              <p className="text-xs font-medium text-slate-700 dark:text-slate-200">
                {p.extractEmptyTitle}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">{p.extractEmptyHint}</p>
            </div>
            {!privateMode && (
              <button
                type="button"
                onClick={onOpenManualAdd}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-teal-300 bg-teal-50 px-2.5 py-1 text-xs font-medium text-teal-800 transition-colors hover:bg-teal-100 dark:border-teal-700 dark:bg-teal-950/60 dark:text-teal-200 dark:hover:bg-teal-900/60"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{p.extractAddManual}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Completed with editable candidate list (preference rules + glossary entries) */}
      {!isExtracting && !error && completed && drafts.length > 0 && (
        <div className="mt-2.5 space-y-2.5">
          {reasoning && <ThinkingDisclosure reasoning={reasoning} compact />}

          <div className="space-y-2">
            {drafts.map((item, idx) => (
              <div
                key={item._key}
                className={`rounded-lg border p-2.5 transition-colors ${
                  item.selected
                    ? "border-teal-300/90 bg-white dark:border-teal-700/80 dark:bg-slate-900/90"
                    : "border-slate-200/70 bg-white/50 opacity-65 dark:border-slate-800 dark:bg-slate-900/40"
                }`}
              >
                <div className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={item.selected}
                    aria-label={p.extractSelectCandidateAria}
                    onChange={(e) =>
                      updateDraft(idx, (prev) => ({ ...prev, selected: e.target.checked }))
                    }
                    className="mt-1.5 h-3.5 w-3.5 shrink-0 rounded border-slate-300 accent-emerald-600"
                  />

                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex items-center gap-1.5">
                      {item.kind === "glossary" ? (
                        <span className="inline-flex items-center gap-1 rounded bg-teal-50 px-1.5 py-0.5 text-[10px] font-semibold text-teal-700 dark:bg-teal-950/60 dark:text-teal-300">
                          <BookOpen className="h-2.5 w-2.5" />
                          <span>{p.extractKindGlossary}</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                          <SlidersHorizontal className="h-2.5 w-2.5" />
                          <span>{p.extractKindPreference}</span>
                        </span>
                      )}
                    </div>

                    {item.kind === "glossary" ? (
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <input
                            type="text"
                            value={item.source_term}
                            maxLength={MAX_GLOSSARY_TERM_CHARS}
                            aria-label={p.glossarySourceTermLabel}
                            placeholder={p.glossarySourceTermPlaceholder}
                            onChange={(e) =>
                              updateDraft(idx, (prev) =>
                                prev.kind === "glossary"
                                  ? {
                                      ...prev,
                                      source_term: e.target.value.slice(0, MAX_GLOSSARY_TERM_CHARS),
                                    }
                                  : prev,
                              )
                            }
                            className="min-w-[120px] flex-1 rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1 text-base text-slate-900 focus:border-emerald-400 focus:bg-white focus:outline-none sm:text-xs dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-100"
                          />
                          <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          <input
                            type="text"
                            disabled={item.do_not_translate}
                            value={item.do_not_translate ? "" : item.target_term}
                            maxLength={MAX_GLOSSARY_TERM_CHARS}
                            aria-label={p.glossaryTargetTermLabel}
                            placeholder={
                              item.do_not_translate
                                ? p.glossaryDntTargetPlaceholder
                                : p.glossaryTargetTermPlaceholder
                            }
                            onChange={(e) =>
                              updateDraft(idx, (prev) =>
                                prev.kind === "glossary"
                                  ? {
                                      ...prev,
                                      target_term: e.target.value.slice(0, MAX_GLOSSARY_TERM_CHARS),
                                    }
                                  : prev,
                              )
                            }
                            className="min-w-[120px] flex-1 rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1 text-base text-slate-900 focus:border-emerald-400 focus:bg-white focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400 sm:text-xs dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-100 dark:disabled:bg-slate-800/40"
                          />
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          <label className="inline-flex cursor-pointer items-center gap-1 text-slate-600 dark:text-slate-300">
                            <input
                              type="checkbox"
                              checked={item.do_not_translate}
                              onChange={(e) =>
                                updateDraft(idx, (prev) =>
                                  prev.kind === "glossary"
                                    ? { ...prev, do_not_translate: e.target.checked }
                                    : prev,
                                )
                              }
                              className="h-3 w-3 rounded border-slate-300 accent-emerald-600"
                            />
                            <span>{p.glossaryDoNotTranslateLabel}</span>
                          </label>

                          <input
                            type="text"
                            value={item.note}
                            maxLength={MAX_GLOSSARY_NOTE_CHARS}
                            aria-label={p.glossaryNoteLabel}
                            placeholder={p.glossaryNotePlaceholder}
                            onChange={(e) =>
                              updateDraft(idx, (prev) =>
                                prev.kind === "glossary"
                                  ? {
                                      ...prev,
                                      note: e.target.value.slice(0, MAX_GLOSSARY_NOTE_CHARS),
                                    }
                                  : prev,
                              )
                            }
                            className="min-w-[140px] flex-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-700 focus:border-emerald-400 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                          />
                        </div>
                      </div>
                    ) : (
                      <input
                        type="text"
                        value={item.rule}
                        maxLength={MAX_USER_PREFERENCE_RULE_CHARS}
                        onChange={(e) =>
                          updateDraft(idx, (prev) =>
                            prev.kind === "preference"
                              ? {
                                  ...prev,
                                  rule: e.target.value.slice(0, MAX_USER_PREFERENCE_RULE_CHARS),
                                }
                              : prev,
                          )
                        }
                        aria-label={p.ruleInputLabel}
                        className="w-full rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-base text-slate-900 focus:border-emerald-400 focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:outline-none sm:text-xs dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-100 dark:focus:bg-slate-900"
                      />
                    )}

                    {/* Compact controls row */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      {item.kind === "preference" && (
                        <select
                          value={item.category}
                          aria-label={p.categoryLabel}
                          onChange={(e) =>
                            updateDraft(idx, (prev) => {
                              if (prev.kind !== "preference") return prev;
                              const nextCat = e.target.value as PreferenceRuleCategory;
                              return {
                                ...prev,
                                category: nextCat,
                                applies_to: resolveAppliesToForCategoryChange(
                                  prev.category,
                                  nextCat,
                                  prev.applies_to,
                                ),
                              };
                            })
                          }
                          className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-700 focus:border-emerald-400 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                        >
                          {PREFERENCE_RULE_CATEGORIES.map((cat) => (
                            <option key={cat} value={cat}>
                              {getPreferenceCategoryLabel(cat, p)}
                            </option>
                          ))}
                        </select>
                      )}

                      <select
                        value={item.scope.source_lang ?? ""}
                        aria-label={p.scopeSourceLabel}
                        onChange={(e) =>
                          updateDraft(idx, (prev) => ({
                            ...prev,
                            scope: {
                              ...prev.scope,
                              source_lang: e.target.value || null,
                            },
                          }))
                        }
                        className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-700 focus:border-emerald-400 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        <option value="">{p.scopeAnyLang}</option>
                        {specificLanguages.map((lang) => (
                          <option key={lang.code} value={lang.code}>
                            {lang.label}
                          </option>
                        ))}
                      </select>

                      <span aria-hidden="true" className="text-slate-400">
                        →
                      </span>

                      <select
                        value={item.scope.target_lang ?? ""}
                        aria-label={p.scopeTargetLabel}
                        onChange={(e) =>
                          updateDraft(idx, (prev) => ({
                            ...prev,
                            scope: {
                              ...prev.scope,
                              target_lang: e.target.value || null,
                            },
                          }))
                        }
                        className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-700 focus:border-emerald-400 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        <option value="">{p.scopeAnyLang}</option>
                        {specificLanguages.map((lang) => (
                          <option key={lang.code} value={lang.code}>
                            {lang.label}
                          </option>
                        ))}
                      </select>

                      {item.scope.tones.map((toneId) => {
                        const toneLabel = tones.find((t) => t.id === toneId)?.label ?? toneId;
                        return (
                          <button
                            key={toneId}
                            type="button"
                            onClick={() => removeToneFromDraft(idx, toneId)}
                            aria-label={interpolate(p.removeToneAria, { tone: toneLabel })}
                            className="inline-flex items-center gap-0.5 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-rose-50 hover:text-rose-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-rose-950/50 dark:hover:text-rose-300"
                          >
                            <span>{toneLabel}</span>
                            <X className="h-2.5 w-2.5" />
                          </button>
                        );
                      })}

                      {item.kind === "preference" && (
                        <div className="ml-auto flex items-center gap-1">
                          <button
                            type="button"
                            aria-pressed={item.applies_to.includes("translate")}
                            onClick={() => toggleApplyTarget(idx, "translate")}
                            className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                              item.applies_to.includes("translate")
                                ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                : "border-slate-200 bg-white text-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-500"
                            }`}
                          >
                            {p.applyTranslate}
                          </button>
                          <button
                            type="button"
                            aria-pressed={item.applies_to.includes("qa")}
                            onClick={() => toggleApplyTarget(idx, "qa")}
                            className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                              item.applies_to.includes("qa")
                                ? "border-teal-300 bg-teal-50 text-teal-700 dark:border-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
                                : "border-slate-200 bg-white text-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-500"
                            }`}
                          >
                            {p.applyQa}
                          </button>
                        </div>
                      )}
                    </div>

                    {item.reason && (
                      <p className="text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                        <span className="font-medium text-slate-600 dark:text-slate-300">
                          {p.extractReasonLabel}{" "}
                        </span>
                        {item.reason}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {saveFeedback && (
            <div
              role="alert"
              className="flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{saveFeedback}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            {writableProfiles.length > 1 ? (
              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                <span>{p.extractTargetProfileLabel}:</span>
                <select
                  value={targetProfileId}
                  onChange={(e) => setTargetProfileId(e.target.value)}
                  className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-700 focus:border-emerald-400 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  {writableProfiles.map((prof) => (
                    <option key={prof.id} value={prof.id}>
                      {prof.is_default && prof.name === "Default"
                        ? p.defaultProfileName
                        : prof.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <span />
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
              >
                {p.cancelButton}
              </button>
              <button
                type="button"
                disabled={privateMode || saving || selectedDrafts.length === 0}
                onClick={() => void handleSave()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-2xs transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-emerald-500 dark:hover:bg-emerald-600"
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <BookmarkPlus className="h-3.5 w-3.5" />
                )}
                <span>{interpolate(p.extractSaveSelected, { count: selectedDrafts.length })}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/** Opt-in auto-suggestion prompt banner rendered in QAPanel when a preference cue is detected. */
export function AutoSuggestBanner({
  onAccept,
  onDismiss,
  onDisableAutoSuggest,
}: {
  onAccept: () => void;
  onDismiss: () => void;
  onDisableAutoSuggest: () => void;
}) {
  const { messages } = useI18n();
  const p = messages.personalization;

  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200/90 bg-teal-50/75 px-3 py-2 text-xs text-teal-900 dark:border-teal-800/70 dark:bg-teal-950/35 dark:text-teal-100"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
        <span>{p.autoSuggestBannerText}</span>
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={onAccept}
          className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-teal-700 dark:bg-teal-500 dark:hover:bg-teal-600"
        >
          <BookmarkPlus className="h-3 w-3" />
          <span>{p.autoSuggestExtractButton}</span>
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="rounded-lg border border-teal-200 bg-white/80 px-2 py-1 text-[11px] font-medium text-teal-800 hover:bg-white dark:border-teal-800 dark:bg-slate-900/70 dark:text-teal-200"
        >
          {p.autoSuggestDismissButton}
        </button>
        <button
          type="button"
          onClick={onDisableAutoSuggest}
          className="rounded px-1.5 py-1 text-[10px] text-teal-700/80 underline underline-offset-2 hover:text-teal-950 dark:text-teal-300/80 dark:hover:text-teal-100"
        >
          {p.autoSuggestTurnOffButton}
        </button>
      </div>
    </div>
  );
}

/** Compact confirmation toast rendered in QAPanel after saving extracted rules or glossary entries. */
export function ExtractSavedBanner({
  count,
  onOpenManage,
  onDismiss,
}: {
  count: number;
  onOpenManage: () => void;
  onDismiss: () => void;
}) {
  const { messages } = useI18n();
  const p = messages.personalization;

  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/80 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-200"
    >
      <span className="flex items-center gap-1.5 font-medium">
        <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
        <span>{interpolate(p.extractSavedNotice, { count })}</span>
      </span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onOpenManage}
          className="font-semibold underline underline-offset-2 hover:text-emerald-950 dark:hover:text-emerald-100"
        >
          {p.extractManageLink}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={p.dismissNoticeAria}
          className="rounded p-0.5 text-emerald-600/80 hover:bg-emerald-100 dark:text-emerald-300 dark:hover:bg-emerald-900/60"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
