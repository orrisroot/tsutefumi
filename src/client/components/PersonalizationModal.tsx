import {
  AlertCircle,
  BookOpen,
  Check,
  Download,
  EyeOff,
  FolderCog,
  SlidersHorizontal,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { DEFAULT_PROFILE_ID, MAX_PERSONALIZATION_IMPORT_BYTES } from "../../shared/constants.ts";
import type {
  BackupActions,
  ConsolidationController,
  GlossaryActions,
  PreferenceRuleActions,
  ProfileActions,
} from "../hooks/usePersonalization";
import { interpolate, useI18n } from "../i18n";
import type {
  GlossaryEntryRecord,
  LanguageOption,
  PreferenceRuleRecord,
  RuleProfileRecord,
  TonePreset,
} from "../types";
import type { StatusNotice } from "../utils/personalizationUi";
import { type GlossaryEntryPrefill, GlossaryTab } from "./personalization/GlossaryTab";
import {
  type PreferenceRulePrefill,
  PreferenceRulesTab,
} from "./personalization/PreferenceRulesTab";
import { ProfilesTab } from "./personalization/ProfilesTab";

export type PersonalizationModalTab = "rules" | "glossary" | "profiles";

/** Which tab the modal opens on, and whether that tab's add form opens pre-filled. */
export interface PersonalizationModalInitialView {
  tab: PersonalizationModalTab;
  openAddForm: boolean;
  rulePrefill: PreferenceRulePrefill | null;
  glossaryPrefill: GlossaryEntryPrefill | null;
}

export interface PersonalizationModalData {
  profiles: readonly RuleProfileRecord[];
  activeProfileIds: readonly string[];
  rules: readonly PreferenceRuleRecord[];
  glossaryEntries: readonly GlossaryEntryRecord[];
}

export interface PersonalizationModalStatus {
  personalizationEnabled: boolean;
  autoSuggestEnabled: boolean;
  privateMode: boolean;
  usingMemoryFallback: boolean;
  hasProvider: boolean;
}

export interface PersonalizationModalDisplayOptions {
  languages: readonly LanguageOption[];
  tones: readonly TonePreset[];
  defaultTargetLang: string;
}

export interface PersonalizationModalActions {
  toggleEnabled: () => void;
  toggleAutoSuggest: (enabled: boolean) => Promise<void>;
  profiles: ProfileActions;
  rules: PreferenceRuleActions;
  glossary: GlossaryActions;
  backup: BackupActions;
}

export interface PersonalizationModalProps {
  data: PersonalizationModalData;
  status: PersonalizationModalStatus;
  display: PersonalizationModalDisplayOptions;
  initialView?: Partial<PersonalizationModalInitialView>;
  actions: PersonalizationModalActions;
  consolidation: ConsolidationController;
  onClose: () => void;
}

const DEFAULT_FALLBACK_PROFILE: RuleProfileRecord = {
  id: DEFAULT_PROFILE_ID,
  schema_version: 1,
  name: "Default",
  description: "",
  is_default: true,
  ownership: "personal",
  read_only: false,
  enabled: true,
  sort_order: 0,
  created_at: "",
  updated_at: "",
};

export function PersonalizationModal({
  data,
  status,
  display,
  initialView,
  actions,
  consolidation,
  onClose,
}: PersonalizationModalProps) {
  const { profiles: rawProfiles, activeProfileIds, rules, glossaryEntries } = data;
  const {
    personalizationEnabled,
    autoSuggestEnabled,
    privateMode,
    usingMemoryFallback,
    hasProvider,
  } = status;
  const { languages, tones, defaultTargetLang } = display;
  const initialTab = initialView?.tab ?? "rules";
  const initialOpenAddForm = initialView?.openAddForm ?? false;
  const initialRulePrefill = initialView?.rulePrefill ?? null;
  const initialGlossaryPrefill = initialView?.glossaryPrefill ?? null;

  const titleId = useId();
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const { messages } = useI18n();
  const p = messages.personalization;

  const profiles = useMemo(
    () => (rawProfiles && rawProfiles.length > 0 ? rawProfiles : [DEFAULT_FALLBACK_PROFILE]),
    [rawProfiles],
  );

  const [activeTab, setActiveTab] = useState<PersonalizationModalTab>(initialTab);
  const [selectedProfileFilter, setSelectedProfileFilter] = useState<string>("active");
  const [rulePrefillState, setRulePrefillState] = useState<PreferenceRulePrefill | null>(
    initialRulePrefill,
  );
  const [openAddFormForTab, setOpenAddFormForTab] = useState<PersonalizationModalTab | null>(
    initialOpenAddForm ? initialTab : null,
  );

  const [importMode, setImportMode] = useState<"merge" | "replace">("merge");
  const [pendingReplaceImport, setPendingReplaceImport] = useState<{
    filename: string;
    text: string;
  } | null>(null);
  const [statusNotice, setStatusNotice] = useState<StatusNotice | null>(null);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    const prevFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    document.body.style.overflow = "hidden";
    if (!initialOpenAddForm && !initialRulePrefill && !initialGlossaryPrefill) {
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
  }, [onClose, initialOpenAddForm, initialRulePrefill, initialGlossaryPrefill]);

  // Reset profile filter safely if a previously selected custom profile was deleted
  useEffect(() => {
    if (
      selectedProfileFilter !== "active" &&
      selectedProfileFilter !== "all" &&
      !profiles.some((prof) => prof.id === selectedProfileFilter)
    ) {
      setSelectedProfileFilter("active");
    }
  }, [profiles, selectedProfileFilter]);

  const defaultWritableProfileId = useMemo(() => {
    const writableMap = new Map(profiles.map((prof) => [prof.id, !prof.read_only]));
    for (const id of activeProfileIds) {
      if (writableMap.get(id) !== false) return id;
    }
    return DEFAULT_PROFILE_ID;
  }, [profiles, activeProfileIds]);

  const activeRuleCount = useMemo(
    () => rules.filter((r) => r.enabled && activeProfileIds.includes(r.profile_id)).length,
    [rules, activeProfileIds],
  );
  const activeGlossaryCount = useMemo(
    () =>
      glossaryEntries.filter((g) => g.enabled && activeProfileIds.includes(g.profile_id)).length,
    [glossaryEntries, activeProfileIds],
  );

  const handleExport = async () => {
    try {
      await actions.backup.exportJson();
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
      const result = await actions.backup.importJson(rawText, mode);
      setPendingReplaceImport(null);
      setStatusNotice({
        kind: "ok",
        text:
          result.glossaryEntriesImported > 0
            ? interpolate(p.importDoneWithGlossary, {
                rules: result.preferenceRulesImported,
                glossary: result.glossaryEntriesImported,
                skipped: result.skipped,
              })
            : interpolate(p.importDone, {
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

    if (file.size > MAX_PERSONALIZATION_IMPORT_BYTES) {
      setStatusNotice({ kind: "error", text: p.importTooLarge });
      return;
    }

    try {
      const text = await file.text();
      if (importMode === "replace" && (rules.length > 0 || glossaryEntries.length > 0)) {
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

  const handleSwitchToRuleFromSelection = (excerpt: string) => {
    setRulePrefillState({
      rule: interpolate(p.selectionRuleTemplate, { excerpt }),
      category: "style",
      sourceLang: initialGlossaryPrefill?.sourceLang ?? null,
      targetLang: initialGlossaryPrefill?.targetLang ?? defaultTargetLang,
      origin: "selection",
      provenance: initialGlossaryPrefill?.provenance ?? { snippet: excerpt },
    });
    setOpenAddFormForTab("rules");
    setActiveTab("rules");
  };

  const handleToggleAutoSuggest = async () => {
    if (privateMode) return;
    try {
      await actions.toggleAutoSuggest(!autoSuggestEnabled);
    } catch (err) {
      setStatusNotice({
        kind: "error",
        text: err instanceof Error ? err.message : p.saveErrorFallback,
      });
    }
  };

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
        className="relative z-10 flex h-dvh max-h-dvh w-full flex-col overflow-hidden bg-white sm:h-auto sm:max-h-[88dvh] sm:max-w-3xl sm:rounded-2xl sm:border sm:border-slate-200/80 sm:shadow-2xl dark:bg-slate-900 sm:dark:border-slate-800"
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

          {/* Master toggle + Opt-in Auto-suggest + Export/Import bar */}
          <div className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/60 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/40">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  role="switch"
                  aria-checked={effectivelyActive}
                  disabled={privateMode}
                  onClick={actions.toggleEnabled}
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
                    : interpolate(p.activeItemsSummary, {
                        rules: activeRuleCount,
                        glossary: activeGlossaryCount,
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

            {/* Opt-in Auto-suggest & active profile quick chips */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-2 dark:border-slate-800">
              <button
                type="button"
                role="switch"
                aria-checked={autoSuggestEnabled && !privateMode}
                disabled={privateMode}
                onClick={() => void handleToggleAutoSuggest()}
                className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 transition-colors hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50 dark:text-slate-300 dark:hover:text-slate-100"
              >
                <span
                  aria-hidden="true"
                  className={`relative inline-flex h-3.5 w-6 shrink-0 items-center rounded-full transition-colors ${
                    autoSuggestEnabled && !privateMode
                      ? "bg-teal-500"
                      : "bg-slate-300 dark:bg-slate-600"
                  }`}
                >
                  <span
                    className={`inline-block h-2.5 w-2.5 rounded-full bg-white shadow-2xs transition-transform ${
                      autoSuggestEnabled && !privateMode ? "translate-x-3" : "translate-x-0.5"
                    }`}
                  />
                </span>
                <Sparkles className="h-3 w-3 text-teal-600 dark:text-teal-400" />
                <span>{p.autoSuggestToggleLabel}</span>
              </button>

              {profiles.length > 1 && (
                <div className="flex flex-wrap items-center gap-1 text-[11px]">
                  <span className="text-slate-400 dark:text-slate-500">
                    {p.activeProfilesLabel}:
                  </span>
                  {profiles.map((prof) => {
                    const active = activeProfileIds.includes(prof.id);
                    const lastActive = active && activeProfileIds.length <= 1;
                    const name =
                      prof.is_default && prof.name === "Default" ? p.defaultProfileName : prof.name;
                    return (
                      <button
                        key={prof.id}
                        type="button"
                        aria-pressed={active}
                        disabled={privateMode || lastActive}
                        onClick={() => void actions.profiles.toggleActive(prof.id)}
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                          active
                            ? "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200"
                            : "border-slate-200 bg-white text-slate-500 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400"
                        }`}
                      >
                        {name}
                      </button>
                    );
                  })}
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

          {/* Tab Navigation + Optional Profile Filter */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 pb-2 dark:border-slate-800">
            <div role="tablist" aria-label={p.modalTabsAria} className="flex items-center gap-1">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "rules"}
                onClick={() => setActiveTab("rules")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  activeTab === "rules"
                    ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200"
                    : "text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>{p.tabRules}</span>
                <span className="rounded-full bg-slate-200/70 px-1.5 py-0.25 text-[10px] tabular-nums dark:bg-slate-800">
                  {rules.length}
                </span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "glossary"}
                onClick={() => setActiveTab("glossary")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  activeTab === "glossary"
                    ? "bg-teal-50 text-teal-800 dark:bg-teal-950/60 dark:text-teal-200"
                    : "text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" />
                <span>{p.tabGlossary}</span>
                <span className="rounded-full bg-slate-200/70 px-1.5 py-0.25 text-[10px] tabular-nums dark:bg-slate-800">
                  {glossaryEntries.length}
                </span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "profiles"}
                onClick={() => setActiveTab("profiles")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  activeTab === "profiles"
                    ? "bg-indigo-50 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200"
                    : "text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                }`}
              >
                <FolderCog className="h-3.5 w-3.5" />
                <span>{p.tabProfiles}</span>
                <span className="rounded-full bg-slate-200/70 px-1.5 py-0.25 text-[10px] tabular-nums dark:bg-slate-800">
                  {profiles.length}
                </span>
              </button>
            </div>

            {profiles.length > 1 && activeTab !== "profiles" && (
              <select
                value={selectedProfileFilter}
                aria-label={p.profileFilterAria}
                onChange={(e) => setSelectedProfileFilter(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-700 focus:border-emerald-400 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <option value="active">{p.profileFilterActive}</option>
                <option value="all">{p.profileFilterAll}</option>
                {profiles.map((prof) => (
                  <option key={prof.id} value={prof.id}>
                    {prof.is_default && prof.name === "Default" ? p.defaultProfileName : prof.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Active Tab Panel */}
          {activeTab === "rules" && (
            <PreferenceRulesTab
              rules={rules}
              profiles={profiles}
              activeProfileIds={activeProfileIds}
              selectedProfileFilter={selectedProfileFilter}
              defaultWritableProfileId={defaultWritableProfileId}
              privateMode={privateMode}
              hasProvider={hasProvider}
              languages={languages}
              tones={tones}
              defaultTargetLang={defaultTargetLang}
              initialOpenAddForm={openAddFormForTab === "rules"}
              initialPrefill={rulePrefillState}
              actions={actions.rules}
              consolidation={consolidation}
              onStatusNotice={setStatusNotice}
            />
          )}

          {activeTab === "glossary" && (
            <GlossaryTab
              entries={glossaryEntries}
              profiles={profiles}
              activeProfileIds={activeProfileIds}
              selectedProfileFilter={selectedProfileFilter}
              defaultWritableProfileId={defaultWritableProfileId}
              privateMode={privateMode}
              languages={languages}
              tones={tones}
              defaultTargetLang={defaultTargetLang}
              initialOpenAddForm={openAddFormForTab === "glossary"}
              initialPrefill={initialGlossaryPrefill}
              actions={actions.glossary}
              onSwitchToRuleFromSelection={handleSwitchToRuleFromSelection}
              onStatusNotice={setStatusNotice}
            />
          )}

          {activeTab === "profiles" && (
            <ProfilesTab
              profiles={profiles}
              activeProfileIds={activeProfileIds}
              rules={rules}
              glossaryEntries={glossaryEntries}
              privateMode={privateMode}
              actions={actions.profiles}
              onStatusNotice={setStatusNotice}
            />
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-200/80 px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 bg-white px-4 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            {p.closeButton}
          </button>
        </div>
      </div>
    </div>
  );
}
