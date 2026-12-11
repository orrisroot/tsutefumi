import { Lock, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MAX_PROFILE_DESC_CHARS, MAX_PROFILE_NAME_CHARS } from "../../../shared/constants.ts";
import type { ProfileActions } from "../../hooks/usePersonalization";
import { interpolate, useI18n } from "../../i18n";
import type { GlossaryEntryRecord, PreferenceRuleRecord, RuleProfileRecord } from "../../types";
import type { StatusNotice } from "../../utils/personalizationUi";

interface ProfileFormState {
  id?: string;
  name: string;
  description: string;
}

export interface ProfilesTabProps {
  profiles: readonly RuleProfileRecord[];
  activeProfileIds: readonly string[];
  rules: readonly PreferenceRuleRecord[];
  glossaryEntries: readonly GlossaryEntryRecord[];
  privateMode: boolean;
  actions: ProfileActions;
  onStatusNotice: (notice: StatusNotice) => void;
}

export function ProfilesTab({
  profiles,
  activeProfileIds,
  rules,
  glossaryEntries,
  privateMode,
  actions,
  onStatusNotice,
}: ProfilesTabProps) {
  const {
    add: onAddProfile,
    update: onUpdateProfile,
    remove: onDeleteProfile,
    toggleActive: onToggleActiveProfile,
  } = actions;
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const { messages } = useI18n();
  const p = messages.personalization;

  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<ProfileFormState>({ name: "", description: "" });
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (formOpen && !privateMode) {
      nameInputRef.current?.focus();
    }
  }, [formOpen, privateMode]);

  const openAddForm = () => {
    if (privateMode) return;
    setForm({ name: "", description: "" });
    setFormError(null);
    setFormOpen(true);
  };

  const openEditForm = (profile: RuleProfileRecord) => {
    if (privateMode || profile.read_only) return;
    setForm({
      id: profile.id,
      name: profile.is_default && profile.name === "Default" ? p.defaultProfileName : profile.name,
      description: profile.description,
    });
    setFormError(null);
    setFormOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (privateMode || submitting || !form.name.trim()) return;

    setSubmitting(true);
    setFormError(null);
    try {
      const payload = {
        name: form.name.trim(),
        description: form.description.trim(),
      };
      if (form.id) {
        await onUpdateProfile({ id: form.id, ...payload });
      } else {
        await onAddProfile(payload);
      }
      setFormOpen(false);
      setForm({ name: "", description: "" });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : p.saveErrorFallback);
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDelete = async (id: string) => {
    if (privateMode) return;
    try {
      await onDeleteProfile(id);
      if (formOpen && form.id === id) {
        setFormOpen(false);
      }
    } catch (err) {
      onStatusNotice({
        kind: "error",
        text: err instanceof Error ? err.message : p.saveErrorFallback,
      });
    } finally {
      setConfirmDeleteId(null);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-500 dark:text-slate-400">{p.profilesDescription}</p>
        {!privateMode && !formOpen && (
          <button
            type="button"
            onClick={openAddForm}
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow-2xs transition-colors hover:bg-emerald-700 dark:bg-emerald-500 dark:hover:bg-emerald-600"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{p.profileAddButton}</span>
          </button>
        )}
      </div>

      {formOpen && !privateMode && (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="space-y-2.5 rounded-xl border border-emerald-200/90 bg-emerald-50/40 p-3.5 dark:border-emerald-800/70 dark:bg-emerald-950/20"
        >
          <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
            {form.id ? p.profileEditTitle : p.profileNewTitle}
          </h3>
          <div className="space-y-2">
            <label className="block space-y-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
              <span>{p.profileNameLabel}</span>
              <input
                ref={nameInputRef}
                type="text"
                required
                maxLength={MAX_PROFILE_NAME_CHARS}
                value={form.name}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    name: e.target.value.slice(0, MAX_PROFILE_NAME_CHARS),
                  }))
                }
                placeholder={p.profileNamePlaceholder}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-400 focus:outline-none sm:text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="block space-y-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
              <span>{p.profileDescLabel}</span>
              <input
                type="text"
                maxLength={MAX_PROFILE_DESC_CHARS}
                value={form.description}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    description: e.target.value.slice(0, MAX_PROFILE_DESC_CHARS),
                  }))
                }
                placeholder={p.profileDescPlaceholder}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-400 focus:outline-none sm:text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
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
              disabled={!form.name.trim() || submitting}
              className="rounded-lg bg-emerald-600 px-3.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-45 dark:bg-emerald-500 dark:hover:bg-emerald-600"
            >
              {p.saveButton}
            </button>
          </div>
        </form>
      )}

      <ul className="space-y-2">
        {profiles.map((profile) => {
          const isActive = activeProfileIds.includes(profile.id);
          const isLastActive = isActive && activeProfileIds.length <= 1;
          const ruleCount = rules.filter((r) => r.profile_id === profile.id).length;
          const glossaryCount = glossaryEntries.filter((g) => g.profile_id === profile.id).length;
          const displayName =
            profile.is_default && profile.name === "Default" ? p.defaultProfileName : profile.name;

          return (
            <li
              key={profile.id}
              className={`rounded-xl border px-3 py-2.5 transition-colors ${
                isActive
                  ? "border-emerald-200/90 bg-white dark:border-emerald-800/70 dark:bg-slate-900"
                  : "border-slate-200/70 bg-slate-50/70 dark:border-slate-800/60 dark:bg-slate-950/40"
              }`}
            >
              <div className="flex items-start gap-2.5">
                <button
                  type="button"
                  role="switch"
                  aria-checked={isActive}
                  aria-label={interpolate(p.profileToggleActiveAria, { name: displayName })}
                  disabled={privateMode || isLastActive}
                  onClick={() => void onToggleActiveProfile(profile.id)}
                  className={`mt-0.5 relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    isActive ? "bg-emerald-500" : "bg-slate-300 dark:bg-slate-600"
                  }`}
                >
                  <span
                    className={`inline-block h-3 w-3 rounded-full bg-white shadow-2xs transition-transform ${
                      isActive ? "translate-x-3.5" : "translate-x-0.5"
                    }`}
                  />
                </button>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {displayName}
                    </span>
                    {profile.is_default && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {p.profileDefaultBadge}
                      </span>
                    )}
                    {profile.ownership === "team" && (
                      <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                        {p.profileTeamBadge}
                      </span>
                    )}
                    {profile.read_only && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                        <Lock className="h-2.5 w-2.5" />
                        <span>{p.profileReadOnlyBadge}</span>
                      </span>
                    )}
                  </div>
                  {profile.description && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {profile.description}
                    </p>
                  )}
                  <p className="text-[10px] text-slate-400 dark:text-slate-500">
                    {interpolate(p.profileCountsSummary, {
                      rules: ruleCount,
                      glossary: glossaryCount,
                    })}
                  </p>
                </div>

                {!privateMode && !profile.read_only && (
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEditForm(profile)}
                      aria-label={p.editAria}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    {!profile.is_default && (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(profile.id)}
                        aria-label={p.deleteAria}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50 dark:hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>

              {confirmDeleteId === profile.id && !privateMode && !profile.is_default && (
                <div
                  role="alert"
                  className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300"
                >
                  <span>{interpolate(p.profileConfirmDeleteMessage, { name: displayName })}</span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleConfirmDelete(profile.id)}
                      className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
                    >
                      {p.profileConfirmDeleteButton}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-rose-800 dark:bg-slate-900 dark:text-slate-200"
                    >
                      {p.cancelButton}
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
