import {
  AlertCircle,
  Check,
  Download,
  EyeOff,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
  MAX_PERSONALIZATION_IMPORT_BYTES,
  MAX_USER_PREFERENCE_RULE_CHARS,
  PREFERENCE_RULE_CATEGORIES,
} from "../../shared/constants.ts";
import { interpolate, useI18n } from "../i18n";
import type {
  CreatePreferenceRuleInput,
  ImportBundleResult,
  UpsertPreferenceRuleInput,
} from "../storage/personalizationStore";
import type {
  LanguageOption,
  PreferenceRuleCategory,
  PreferenceRuleRecord,
  RuleApplyTarget,
  TonePreset,
} from "../types";
import {
  getPreferenceCategoryLabel,
  getPreferenceOriginLabel,
  getSpecificLanguages,
  resolveAppliesToForCategoryChange,
  toggleRuleApplyTarget,
} from "../utils/personalizationUi";

export interface PersonalizationModalProps {
  rules: readonly PreferenceRuleRecord[];
  personalizationEnabled: boolean;
  privateMode: boolean;
  usingMemoryFallback: boolean;
  languages: readonly LanguageOption[];
  tones: readonly TonePreset[];
  defaultTargetLang: string;
  initialOpenAddForm?: boolean;
  onToggleEnabled: () => void;
  onAddRule: (input: CreatePreferenceRuleInput) => Promise<unknown>;
  onUpdateRule: (input: UpsertPreferenceRuleInput) => Promise<unknown>;
  onToggleRule: (id: string, enabled: boolean) => Promise<void>;
  onDeleteRule: (id: string) => Promise<void>;
  onClearRules: () => Promise<void>;
  onExportJson: () => Promise<void>;
  onImportJson: (rawText: string, mode: "merge" | "replace") => Promise<ImportBundleResult>;
  onClose: () => void;
}

interface RuleFormState {
  id?: string;
  rule: string;
  category: PreferenceRuleCategory;
  applies_to: RuleApplyTarget[];
  source_lang: string;
  target_lang: string;
  tones: string[];
}

function makeEmptyForm(defaultTargetLang: string): RuleFormState {
  return {
    rule: "",
    category: "style",
    applies_to: ["translate", "qa"],
    source_lang: "",
    target_lang: defaultTargetLang && defaultTargetLang !== "auto" ? defaultTargetLang : "",
    tones: [],
  };
}

export function PersonalizationModal({
  rules,
  personalizationEnabled,
  privateMode,
  usingMemoryFallback,
  languages,
  tones,
  defaultTargetLang,
  initialOpenAddForm = false,
  onToggleEnabled,
  onAddRule,
  onUpdateRule,
  onToggleRule,
  onDeleteRule,
  onClearRules,
  onExportJson,
  onImportJson,
  onClose,
}: PersonalizationModalProps) {
  const titleId = useId();
  const ruleIdPrefix = useId();
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const ruleInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const { messages, formatNumber } = useI18n();
  const p = messages.personalization;
  const w = messages.workspace;

  const [categoryFilter, setCategoryFilter] = useState<"all" | PreferenceRuleCategory>("all");
  const [formOpen, setFormOpen] = useState(initialOpenAddForm && !privateMode);
  const [form, setForm] = useState<RuleFormState>(() => makeEmptyForm(defaultTargetLang));
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [confirmingClear, setConfirmingClear] = useState(false);
  const [importMode, setImportMode] = useState<"merge" | "replace">("merge");
  const [pendingReplaceImport, setPendingReplaceImport] = useState<{
    filename: string;
    text: string;
  } | null>(null);
  const [statusNotice, setStatusNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    const prevFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    document.body.style.overflow = "hidden";
    if (initialOpenAddForm && !privateMode && ruleInputRef.current) {
      ruleInputRef.current.focus();
    } else {
      closeButtonRef.current?.focus();
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
      prevFocused?.focus();
    };
  }, [onClose, initialOpenAddForm, privateMode]);

  const specificLanguages = getSpecificLanguages(languages);

  const formatLangLabel = (code: string): string =>
    specificLanguages.find((l) => l.code === code)?.label ?? code;

  const formatScopeBadge = (rule: PreferenceRuleRecord): string => {
    const { source_lang, target_lang } = rule.scope;
    if (source_lang && target_lang) {
      return interpolate(p.scopePair, {
        source: formatLangLabel(source_lang),
        target: formatLangLabel(target_lang),
      });
    }
    if (target_lang) {
      return interpolate(p.scopeToTarget, { target: formatLangLabel(target_lang) });
    }
    if (source_lang) {
      return interpolate(p.scopeFromSource, { source: formatLangLabel(source_lang) });
    }
    return p.scopeAnyLang;
  };

  const openAddForm = () => {
    if (privateMode) return;
    setForm(makeEmptyForm(defaultTargetLang));
    setFormError(null);
    setFormOpen(true);
  };

  const openEditForm = (rule: PreferenceRuleRecord) => {
    if (privateMode) return;
    setForm({
      id: rule.id,
      rule: rule.rule,
      category: rule.category,
      applies_to: [...rule.applies_to],
      source_lang: rule.scope.source_lang ?? "",
      target_lang: rule.scope.target_lang ?? "",
      tones: [...rule.scope.tones],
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
        await onAddRule({ ...payload, origin: "manual" });
      }
      setFormOpen(false);
      setForm(makeEmptyForm(defaultTargetLang));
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
      setStatusNotice({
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
        setForm(makeEmptyForm(defaultTargetLang));
      }
    } catch (err) {
      setStatusNotice({
        kind: "error",
        text: err instanceof Error ? err.message : p.saveErrorFallback,
      });
    }
  };

  const handleConfirmClearAll = async () => {
    if (privateMode) return;
    try {
      await onClearRules();
      setFormOpen(false);
      setForm(makeEmptyForm(defaultTargetLang));
    } catch (err) {
      setStatusNotice({
        kind: "error",
        text: err instanceof Error ? err.message : p.saveErrorFallback,
      });
    } finally {
      setConfirmingClear(false);
    }
  };

  const handleExport = async () => {
    try {
      await onExportJson();
      setStatusNotice({ kind: "ok", text: p.exportDone });
    } catch (err) {
      setStatusNotice({
        kind: "error",
        text: err instanceof Error ? err.message : p.exportErrorFallback,
      });
    }
  };

  const executeImport = async (rawText: string, mode: "merge" | "replace") => {
    try {
      const result = await onImportJson(rawText, mode);
      setPendingReplaceImport(null);
      setStatusNotice({
        kind: "ok",
        text: interpolate(p.importDone, {
          rules: result.preferenceRulesImported,
          skipped: result.skipped,
        }),
      });
    } catch (err) {
      setPendingReplaceImport(null);
      setStatusNotice({
        kind: "error",
        text: err instanceof Error ? err.message : p.importErrorFallback,
      });
    }
  };

  const handleImportFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || privateMode) return;

    // Guard file size BEFORE reading into memory to prevent client OOM on oversized files.
    if (file.size > MAX_PERSONALIZATION_IMPORT_BYTES) {
      setStatusNotice({ kind: "error", text: p.importTooLarge });
      return;
    }

    try {
      const text = await file.text();
      if (importMode === "replace" && rules.length > 0) {
        setPendingReplaceImport({ filename: file.name, text });
        return;
      }
      await executeImport(text, importMode);
    } catch (err) {
      setStatusNotice({
        kind: "error",
        text: err instanceof Error ? err.message : p.importErrorFallback,
      });
    }
  };

  const enabledCount = rules.filter((r) => r.enabled).length;
  const filteredRules =
    categoryFilter === "all" ? rules : rules.filter((r) => r.category === categoryFilter);
  const effectivelyActive = personalizationEnabled && !privateMode;

  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-center sm:items-center sm:p-4">
      <button
        type="button"
        aria-label={p.closeAria}
        onClick={onClose}
        className="fixed inset-0 bg-slate-950/55 backdrop-blur-xs"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative z-10 flex h-dvh max-h-dvh w-full flex-col overflow-hidden bg-white sm:h-auto sm:max-h-[88dvh] sm:max-w-2xl sm:rounded-2xl sm:border sm:border-slate-200/80 sm:shadow-2xl dark:bg-slate-900 sm:dark:border-slate-800"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200/80 px-5 py-3.5 dark:border-slate-800">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400">
              <SlidersHorizontal className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 id={titleId} className="text-sm font-bold text-slate-900 dark:text-slate-50">
                {p.modalTitle}
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{p.modalSubtitle}</p>
            </div>
          </div>

          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label={p.closeAria}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-3.5 overflow-y-auto overscroll-contain px-5 py-4">
          {/* Private Mode Banner */}
          {privateMode && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-200/90 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200">
              <EyeOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{p.privateModeBanner}</span>
            </div>
          )}

          {/* Memory Fallback Notice */}
          {usingMemoryFallback && (
            <div className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{p.memoryFallbackNotice}</span>
            </div>
          )}

          {/* Master toggle + Export/Import bar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-200/80 bg-slate-50/60 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/40">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                role="switch"
                aria-checked={effectivelyActive}
                disabled={privateMode}
                onClick={onToggleEnabled}
                className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                  effectivelyActive
                    ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-200"
                    : "border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                    effectivelyActive ? "bg-emerald-500" : "bg-slate-300 dark:bg-slate-600"
                  }`}
                >
                  <span
                    className={`inline-block h-3 w-3 rounded-full bg-white shadow-2xs transition-transform ${
                      effectivelyActive ? "translate-x-3.5" : "translate-x-0.5"
                    }`}
                  />
                </span>
                <span>{p.masterToggleLabel}</span>
              </button>

              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {privateMode
                  ? p.masterTogglePrivatePaused
                  : interpolate(p.activeCountSummary, {
                      enabled: enabledCount,
                      total: rules.length,
                    })}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleExport()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <Download className="h-3 w-3" />
                <span>{p.exportButton}</span>
              </button>

              {!privateMode && (
                <div className="inline-flex items-center overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
                  <select
                    value={importMode}
                    aria-label={p.importModeAria}
                    onChange={(e) => {
                      setPendingReplaceImport(null);
                      setImportMode(e.target.value as "merge" | "replace");
                    }}
                    className="border-r border-slate-200 bg-transparent px-1.5 py-1 text-[11px] text-slate-600 focus:outline-none dark:border-slate-700 dark:text-slate-300"
                  >
                    <option value="merge">{p.importModeMerge}</option>
                    <option value="replace">{p.importModeReplace}</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    <Upload className="h-3 w-3" />
                    <span>{p.importButton}</span>
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/json,.json"
                    onChange={(e) => void handleImportFileChange(e)}
                    className="hidden"
                  />
                </div>
              )}
            </div>
          </div>

          {/* Two-step confirmation for destructive Replace import */}
          {pendingReplaceImport && !privateMode && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/90 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-700/80 dark:bg-amber-950/50 dark:text-amber-100"
            >
              <span className="min-w-0 flex-1">
                {interpolate(p.importReplaceConfirmMessage, {
                  filename: pendingReplaceImport.filename,
                })}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void executeImport(pendingReplaceImport.text, "replace")}
                  className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
                >
                  {p.importReplaceConfirmButton}
                </button>
                <button
                  type="button"
                  onClick={() => setPendingReplaceImport(null)}
                  className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-amber-800 dark:bg-slate-900 dark:text-slate-200"
                >
                  {p.cancelButton}
                </button>
              </div>
            </div>
          )}

          {statusNotice && (
            <div
              role={statusNotice.kind === "error" ? "alert" : "status"}
              className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                statusNotice.kind === "ok"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-200"
                  : "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300"
              }`}
            >
              <span className="flex items-center gap-1.5">
                {statusNotice.kind === "ok" ? (
                  <Check className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>{statusNotice.text}</span>
              </span>
              <button
                type="button"
                aria-label={p.dismissNoticeAria}
                onClick={() => setStatusNotice(null)}
                className="rounded p-0.5 opacity-70 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Section header + Add button */}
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
                {p.categoryAll} ({rules.length})
              </button>
              {PREFERENCE_RULE_CATEGORIES.map((cat) => {
                const count = rules.filter((r) => r.category === cat).length;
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

            {!privateMode && !formOpen && (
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

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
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
                {rules.length === 0 ? p.emptyTitle : p.emptyFilter}
              </p>
              {rules.length === 0 && (
                <p className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">{p.emptyHint}</p>
              )}
            </div>
          ) : (
            <ul className="space-y-2">
              {filteredRules.map((rule) => {
                const ruleTextId = `${ruleIdPrefix}-${rule.id}`;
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
                      disabled={privateMode}
                      onClick={() => void handleToggleRule(rule.id, !rule.enabled)}
                      className={`mt-0.5 inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                        rule.enabled ? "bg-emerald-500" : "bg-slate-300 dark:bg-slate-700"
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
                        className="text-xs leading-relaxed text-slate-800 dark:text-slate-100"
                      >
                        {rule.rule}
                      </p>
                      <div className="flex flex-wrap items-center gap-1 text-[10px]">
                        <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                          {getPreferenceCategoryLabel(rule.category, p)}
                        </span>
                        <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {formatScopeBadge(rule)}
                        </span>
                        {rule.scope.tones.length > 0 && (
                          <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            {rule.scope.tones
                              .map((tId) => tones.find((t) => t.id === tId)?.label ?? tId)
                              .join(" / ")}
                          </span>
                        )}
                        {rule.applies_to.map((target) => (
                          <span
                            key={target}
                            className="rounded-md bg-teal-50 px-1.5 py-0.5 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300"
                          >
                            {target === "translate" ? p.applyTranslate : p.applyQa}
                          </span>
                        ))}
                        <span className="rounded-md bg-slate-100/80 px-1.5 py-0.5 text-slate-500 dark:bg-slate-800/80 dark:text-slate-400">
                          {getPreferenceOriginLabel(rule.origin, p)}
                        </span>
                      </div>
                      {rule.provenance?.snippet && (
                        <p className="text-[11px] text-slate-400 dark:text-slate-500">
                          {rule.provenance.snippet}
                        </p>
                      )}
                    </div>

                    {!privateMode && (
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => openEditForm(rule)}
                          aria-label={p.editAria}
                          aria-describedby={ruleTextId}
                          title={p.editAria}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteRule(rule.id)}
                          aria-label={p.deleteAria}
                          aria-describedby={ruleTextId}
                          title={p.deleteAria}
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
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-slate-800">
          <div>
            {!privateMode &&
              rules.length > 0 &&
              (confirmingClear ? (
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-rose-700 dark:text-rose-300">{p.confirmClearMessage}</span>
                  <button
                    type="button"
                    onClick={() => void handleConfirmClearAll()}
                    className="rounded-md bg-rose-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-rose-700"
                  >
                    {p.confirmClearButton}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingClear(false)}
                    className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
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
              ))}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 bg-white px-4 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            {p.closeButton}
          </button>
        </div>
      </div>
    </div>
  );
}
