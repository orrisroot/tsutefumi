import { ArrowRight, Download, Pencil, Plus, Search, Sparkles, Trash2, Upload } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
  DEFAULT_PROFILE_ID,
  MAX_GLOSSARY_NOTE_CHARS,
  MAX_GLOSSARY_TERM_CHARS,
  MAX_PERSONALIZATION_IMPORT_BYTES,
} from "../../../shared/constants.ts";
import type { GlossaryActions } from "../../hooks/usePersonalization";
import { interpolate, useI18n } from "../../i18n";
import type {
  GlossaryEntryRecord,
  LanguageOption,
  RuleOrigin,
  RuleProfileRecord,
  RuleProvenance,
  TonePreset,
} from "../../types";
import {
  formatRuleScopeBadge,
  getPreferenceOriginLabel,
  getSpecificLanguages,
  type StatusNotice,
} from "../../utils/personalizationUi";

interface GlossaryFormState {
  id?: string;
  profile_id: string;
  source_term: string;
  target_term: string;
  do_not_translate: boolean;
  case_sensitive: boolean;
  note: string;
  source_lang: string;
  target_lang: string;
  tones: string[];
  origin?: RuleOrigin;
  provenance?: RuleProvenance | null;
}

export interface GlossaryEntryPrefill {
  sourceTerm?: string;
  targetTerm?: string;
  doNotTranslate?: boolean;
  sourceLang?: string | null;
  targetLang?: string | null;
  origin?: RuleOrigin;
  provenance?: RuleProvenance | null;
}

export interface GlossaryTabProps {
  entries: readonly GlossaryEntryRecord[];
  profiles: readonly RuleProfileRecord[];
  activeProfileIds: readonly string[];
  selectedProfileFilter: string;
  defaultWritableProfileId: string;
  privateMode: boolean;
  languages: readonly LanguageOption[];
  tones: readonly TonePreset[];
  defaultTargetLang: string;
  initialOpenAddForm?: boolean;
  initialPrefill?: GlossaryEntryPrefill | null;
  actions: GlossaryActions;
  onSwitchToRuleFromSelection?: (excerpt: string) => void;
  onStatusNotice: (notice: StatusNotice) => void;
}

function makeEmptyGlossaryForm(
  defaultTargetLang: string,
  profileId: string,
  prefill?: GlossaryEntryPrefill | null,
): GlossaryFormState {
  return {
    profile_id: profileId,
    source_term: prefill?.sourceTerm ?? "",
    target_term: prefill?.doNotTranslate ? "" : (prefill?.targetTerm ?? ""),
    do_not_translate: Boolean(prefill?.doNotTranslate),
    case_sensitive: false,
    note: "",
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

export function GlossaryTab({
  entries,
  profiles,
  activeProfileIds,
  selectedProfileFilter,
  defaultWritableProfileId,
  privateMode,
  languages,
  tones,
  defaultTargetLang,
  initialOpenAddForm = false,
  initialPrefill = null,
  actions,
  onSwitchToRuleFromSelection,
  onStatusNotice,
}: GlossaryTabProps) {
  const {
    add: onAddEntry,
    update: onUpdateEntry,
    toggle: onToggleEntry,
    remove: onDeleteEntry,
    clear: onClearEntries,
    exportCsv: onExportCsv,
    importCsv: onImportCsv,
  } = actions;
  const entryIdPrefix = useId();
  const sourceInputRef = useRef<HTMLInputElement | null>(null);
  const csvFileInputRef = useRef<HTMLInputElement | null>(null);
  const { messages } = useI18n();
  const p = messages.personalization;

  const [searchQuery, setSearchQuery] = useState("");
  const [formOpen, setFormOpen] = useState(
    (initialOpenAddForm || Boolean(initialPrefill)) && !privateMode,
  );
  const [form, setForm] = useState<GlossaryFormState>(() =>
    makeEmptyGlossaryForm(defaultTargetLang, defaultWritableProfileId, initialPrefill),
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);

  useEffect(() => {
    if (formOpen && !privateMode) {
      sourceInputRef.current?.focus();
    }
  }, [formOpen, privateMode]);

  const specificLanguages = getSpecificLanguages(languages);
  const writableProfiles = profiles.filter((prof) => !prof.read_only);
  const profileById = new Map(profiles.map((prof) => [prof.id, prof]));

  const visibleByProfile =
    selectedProfileFilter === "active"
      ? entries.filter((e) => activeProfileIds.includes(e.profile_id))
      : selectedProfileFilter === "all"
        ? entries
        : entries.filter((e) => e.profile_id === selectedProfileFilter);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredEntries = normalizedQuery
    ? visibleByProfile.filter(
        (entry) =>
          entry.source_term.toLowerCase().includes(normalizedQuery) ||
          entry.target_term.toLowerCase().includes(normalizedQuery) ||
          entry.note.toLowerCase().includes(normalizedQuery),
      )
    : visibleByProfile;

  const targetWriteProfileId =
    selectedProfileFilter !== "active" &&
    selectedProfileFilter !== "all" &&
    !profileById.get(selectedProfileFilter)?.read_only
      ? selectedProfileFilter
      : defaultWritableProfileId;

  const openAddForm = () => {
    if (privateMode) return;
    setForm(makeEmptyGlossaryForm(defaultTargetLang, targetWriteProfileId));
    setFormError(null);
    setFormOpen(true);
  };

  const openEditForm = (entry: GlossaryEntryRecord) => {
    if (privateMode || profileById.get(entry.profile_id)?.read_only) return;
    setForm({
      id: entry.id,
      profile_id: entry.profile_id,
      source_term: entry.source_term,
      target_term: entry.target_term,
      do_not_translate: entry.do_not_translate,
      case_sensitive: entry.case_sensitive,
      note: entry.note,
      source_lang: entry.scope.source_lang ?? "",
      target_lang: entry.scope.target_lang ?? "",
      tones: [...entry.scope.tones],
      origin: entry.origin,
      provenance: entry.provenance,
    });
    setFormError(null);
    setFormOpen(true);
  };

  const canSubmit =
    Boolean(form.source_term.trim()) && (form.do_not_translate || Boolean(form.target_term.trim()));

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (privateMode || submitting || !canSubmit) return;

    setSubmitting(true);
    setFormError(null);
    try {
      const payload = {
        profile_id: form.profile_id || DEFAULT_PROFILE_ID,
        source_term: form.source_term.trim(),
        target_term: form.do_not_translate ? "" : form.target_term.trim(),
        do_not_translate: form.do_not_translate,
        case_sensitive: form.case_sensitive,
        note: form.note.trim(),
        scope: {
          source_lang: form.source_lang || null,
          target_lang: form.target_lang || null,
          tones: form.tones,
        },
      };
      if (form.id) {
        await onUpdateEntry({ id: form.id, ...payload });
      } else {
        await onAddEntry({
          ...payload,
          origin: form.origin ?? "manual",
          ...(form.provenance ? { provenance: form.provenance } : {}),
        });
      }
      setFormOpen(false);
      setForm(makeEmptyGlossaryForm(defaultTargetLang, targetWriteProfileId));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : p.saveErrorFallback);
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleEntry = async (id: string, nextEnabled: boolean) => {
    if (privateMode) return;
    try {
      await onToggleEntry(id, nextEnabled);
    } catch (err) {
      onStatusNotice({
        kind: "error",
        text: err instanceof Error ? err.message : p.saveErrorFallback,
      });
    }
  };

  const handleDeleteEntry = async (id: string) => {
    if (privateMode) return;
    try {
      await onDeleteEntry(id);
      if (formOpen && form.id === id) {
        setFormOpen(false);
        setForm(makeEmptyGlossaryForm(defaultTargetLang, targetWriteProfileId));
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
      await onClearEntries(clearProfileIds);
      setFormOpen(false);
      setForm(makeEmptyGlossaryForm(defaultTargetLang, targetWriteProfileId));
    } catch (err) {
      onStatusNotice({
        kind: "error",
        text: err instanceof Error ? err.message : p.saveErrorFallback,
      });
    } finally {
      setConfirmingClear(false);
    }
  };

  const handleExportCsv = async () => {
    try {
      const exportProfileIds =
        selectedProfileFilter === "all"
          ? undefined
          : selectedProfileFilter === "active"
            ? activeProfileIds
            : [selectedProfileFilter];
      await onExportCsv(exportProfileIds);
      onStatusNotice({ kind: "ok", text: p.glossaryCsvExportDone });
    } catch (err) {
      onStatusNotice({
        kind: "error",
        text: err instanceof Error ? err.message : p.exportErrorFallback,
      });
    }
  };

  const handleImportCsvFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || privateMode) return;

    if (file.size > MAX_PERSONALIZATION_IMPORT_BYTES) {
      onStatusNotice({ kind: "error", text: p.importTooLarge });
      return;
    }

    try {
      const text = await file.text();
      const result = await onImportCsv(text, {
        profileId: targetWriteProfileId,
        targetLang: defaultTargetLang && defaultTargetLang !== "auto" ? defaultTargetLang : null,
      });
      const doneText = interpolate(p.glossaryCsvImportDone, {
        imported: result.imported,
        skipped: result.skipped,
      });
      onStatusNotice(
        result.invalidLanguage > 0
          ? {
              kind: "error",
              text: `${doneText} ${interpolate(p.glossaryCsvImportInvalidLanguage, {
                count: result.invalidLanguage,
              })}`,
            }
          : { kind: "ok", text: doneText },
      );
    } catch (err) {
      onStatusNotice({
        kind: "error",
        text: err instanceof Error ? err.message : p.importErrorFallback,
      });
    }
  };

  const selectionExcerpt = initialPrefill?.sourceTerm || initialPrefill?.targetTerm || "";

  return (
    <div className="space-y-3">
      {/* Search + CSV + Add bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={p.glossarySearchPlaceholder}
            aria-label={p.glossarySearchPlaceholder}
            className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pr-2.5 pl-8 text-base text-slate-800 placeholder:text-slate-400 focus:border-emerald-400 focus:outline-none sm:text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {visibleByProfile.length > 0 && (
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <Download className="h-3 w-3" />
              <span>{p.glossaryExportCsv}</span>
            </button>
          )}

          {!privateMode && (
            <>
              <button
                type="button"
                onClick={() => csvFileInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <Upload className="h-3 w-3" />
                <span>{p.glossaryImportCsv}</span>
              </button>
              <input
                ref={csvFileInputRef}
                type="file"
                accept=".csv,.tsv,text/csv,text/tab-separated-values,text/plain"
                onChange={(e) => void handleImportCsvFile(e)}
                className="hidden"
              />

              {!formOpen && (
                <button
                  type="button"
                  onClick={openAddForm}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow-2xs transition-colors hover:bg-emerald-700 dark:bg-emerald-500 dark:hover:bg-emerald-600"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{p.glossaryAddButton}</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Add / Edit Glossary Form */}
      {formOpen && !privateMode && (
        <form
          onSubmit={(e) => void handleSubmitForm(e)}
          className="space-y-3 rounded-xl border border-teal-200/90 bg-teal-50/40 p-3.5 dark:border-teal-800/70 dark:bg-teal-950/20"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
              {form.id ? p.glossaryEditTitle : p.glossaryNewTitle}
            </h3>
            {!form.id &&
              form.origin === "selection" &&
              selectionExcerpt &&
              onSwitchToRuleFromSelection && (
                <button
                  type="button"
                  onClick={() => onSwitchToRuleFromSelection(selectionExcerpt)}
                  className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-white px-2 py-0.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
                >
                  <Sparkles className="h-3 w-3" />
                  <span>{p.selectionSwitchToRule}</span>
                </button>
              )}
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <label className="space-y-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
              <span>{p.glossarySourceTermLabel}</span>
              <input
                ref={sourceInputRef}
                type="text"
                required
                maxLength={MAX_GLOSSARY_TERM_CHARS}
                value={form.source_term}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    source_term: e.target.value.slice(0, MAX_GLOSSARY_TERM_CHARS),
                  }))
                }
                placeholder={p.glossarySourceTermPlaceholder}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-400 focus:outline-none sm:text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>

            <label className="space-y-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
              <span>{p.glossaryTargetTermLabel}</span>
              <input
                type="text"
                required={!form.do_not_translate}
                disabled={form.do_not_translate}
                maxLength={MAX_GLOSSARY_TERM_CHARS}
                value={form.do_not_translate ? "" : form.target_term}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    target_term: e.target.value.slice(0, MAX_GLOSSARY_TERM_CHARS),
                  }))
                }
                placeholder={
                  form.do_not_translate
                    ? p.glossaryDntTargetPlaceholder
                    : p.glossaryTargetTermPlaceholder
                }
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-400 focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400 sm:text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:disabled:bg-slate-800/60"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={form.do_not_translate}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    do_not_translate: e.target.checked,
                  }))
                }
                className="h-3.5 w-3.5 rounded border-slate-300 accent-emerald-600"
              />
              <span>{p.glossaryDoNotTranslateLabel}</span>
            </label>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={form.case_sensitive}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    case_sensitive: e.target.checked,
                  }))
                }
                className="h-3.5 w-3.5 rounded border-slate-300 accent-emerald-600"
              />
              <span>{p.glossaryCaseSensitiveLabel}</span>
            </label>
          </div>

          <label className="block space-y-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
            <span>{p.glossaryNoteLabel}</span>
            <input
              type="text"
              maxLength={MAX_GLOSSARY_NOTE_CHARS}
              value={form.note}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  note: e.target.value.slice(0, MAX_GLOSSARY_NOTE_CHARS),
                }))
              }
              placeholder={p.glossaryNotePlaceholder}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-400 focus:outline-none sm:text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </label>

          <div
            className={`grid grid-cols-1 gap-2.5 ${
              writableProfiles.length > 1 ? "sm:grid-cols-3" : "sm:grid-cols-2"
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
              disabled={!canSubmit || submitting}
              className="rounded-lg bg-emerald-600 px-3.5 py-1 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-45 dark:bg-emerald-500 dark:hover:bg-emerald-600"
            >
              {p.saveButton}
            </button>
          </div>
        </form>
      )}

      {/* Glossary Entries List */}
      {filteredEntries.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 px-4 py-8 text-center dark:border-slate-800 dark:bg-slate-950/30">
          <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            {visibleByProfile.length === 0 ? p.glossaryEmptyTitle : p.glossaryEmptySearch}
          </p>
          {visibleByProfile.length === 0 && (
            <p className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">
              {p.glossaryEmptyHint}
            </p>
          )}
        </div>
      ) : (
        <ul className="space-y-2">
          {filteredEntries.map((entry) => {
            const termLabelId = `${entryIdPrefix}-${entry.id}`;
            const profile = profileById.get(entry.profile_id);
            const isReadOnly = Boolean(profile?.read_only);
            return (
              <li
                key={entry.id}
                className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 transition-colors ${
                  entry.enabled
                    ? "border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900"
                    : "border-slate-200/60 bg-slate-50/70 opacity-65 dark:border-slate-800/60 dark:bg-slate-950/40"
                }`}
              >
                <button
                  type="button"
                  role="switch"
                  aria-checked={entry.enabled}
                  aria-label={p.glossaryToggleAria}
                  aria-describedby={termLabelId}
                  disabled={privateMode || isReadOnly}
                  onClick={() => void handleToggleEntry(entry.id, !entry.enabled)}
                  className={`mt-0.5 relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    entry.enabled ? "bg-emerald-500" : "bg-slate-300 dark:bg-slate-600"
                  }`}
                >
                  <span
                    className={`inline-block h-3 w-3 rounded-full bg-white shadow-2xs transition-transform ${
                      entry.enabled ? "translate-x-3.5" : "translate-x-0.5"
                    }`}
                  />
                </button>

                <div className="min-w-0 flex-1 space-y-1">
                  <div
                    id={termLabelId}
                    className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-slate-800 dark:text-slate-100"
                  >
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-900 dark:bg-slate-800 dark:text-slate-50">
                      {entry.source_term}
                    </span>
                    <ArrowRight className="h-3 w-3 shrink-0 text-slate-400" />
                    {entry.do_not_translate ? (
                      <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
                        {p.glossaryDntBadge}
                      </span>
                    ) : (
                      <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
                        {entry.target_term}
                      </span>
                    )}
                  </div>

                  {entry.note && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">{entry.note}</p>
                  )}

                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    {profiles.length > 1 && profile && (
                      <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                        {profile.is_default ? p.defaultProfileName : profile.name}
                      </span>
                    )}
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {formatRuleScopeBadge(entry.scope, specificLanguages, p)}
                    </span>
                    {entry.case_sensitive && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {p.glossaryCaseSensitiveBadge}
                      </span>
                    )}
                    {entry.scope.tones.map((toneId) => {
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
                    <span className="text-slate-400 dark:text-slate-500">
                      {getPreferenceOriginLabel(entry.origin, p)}
                    </span>
                  </div>
                </div>

                {!privateMode && !isReadOnly && (
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEditForm(entry)}
                      aria-label={p.editAria}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteEntry(entry.id)}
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

      {/* Clear all glossary entries control */}
      {!privateMode && visibleByProfile.length > 0 && (
        <div className="flex items-center justify-end pt-1">
          {confirmingClear ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-rose-600 dark:text-rose-400">
                {p.glossaryConfirmClearMessage}
              </span>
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
              <span>{p.glossaryClearAllButton}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
