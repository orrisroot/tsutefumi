import { Lock, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MAX_PROFILE_DESC_CHARS, MAX_PROFILE_NAME_CHARS } from "../../../shared/constants.ts";
import type { ProfileActions } from "../../hooks/usePersonalization";
import { interpolate, useI18n } from "../../i18n";
import type { GlossaryEntryRecord, PreferenceRuleRecord, RuleProfileRecord } from "../../types";
import type { StatusNotice } from "../../utils/personalizationUi";
import { Switch } from "../ui/Switch";
import {
  badgeClass,
  buttonClass,
  DANGER_BOX_CLASS,
  FIELD_LABEL_CLASS,
  FORM_PANEL_CLASS,
  fieldClass,
  iconButtonClass,
  listItemClass,
} from "../ui/styles";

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
          <button type="button" onClick={openAddForm} className={buttonClass("primary", "md")}>
            <Plus className="h-3.5 w-3.5" />
            <span>{p.profileAddButton}</span>
          </button>
        )}
      </div>

      {formOpen && !privateMode && (
        <form onSubmit={(e) => void handleSubmit(e)} className={FORM_PANEL_CLASS}>
          <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
            {form.id ? p.profileEditTitle : p.profileNewTitle}
          </h3>
          <div className="space-y-2">
            <label className={FIELD_LABEL_CLASS}>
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
                className={`${fieldClass("md")} w-full`}
              />
            </label>
            <label className={FIELD_LABEL_CLASS}>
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
                className={`${fieldClass("md")} w-full`}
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
              className={buttonClass("secondary", "md")}
            >
              {p.cancelButton}
            </button>
            <button
              type="submit"
              disabled={!form.name.trim() || submitting}
              className={buttonClass("primary", "md")}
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
            <li key={profile.id} className={listItemClass(isActive)}>
              <div className="flex items-start gap-2.5">
                <Switch
                  checked={isActive}
                  aria-label={interpolate(p.profileToggleActiveAria, { name: displayName })}
                  disabled={privateMode || isLastActive}
                  onCheckedChange={() => void onToggleActiveProfile(profile.id)}
                  className="mt-0.5"
                />

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="min-w-0 text-xs font-semibold wrap-anywhere text-slate-900 dark:text-slate-100">
                      {displayName}
                    </span>
                    {profile.is_default && (
                      <span className={badgeClass("neutral")}>{p.profileDefaultBadge}</span>
                    )}
                    {profile.ownership === "team" && (
                      <span className={badgeClass("indigo")}>{p.profileTeamBadge}</span>
                    )}
                    {profile.read_only && (
                      <span className={badgeClass("amber")}>
                        <Lock className="h-2.5 w-2.5" />
                        <span>{p.profileReadOnlyBadge}</span>
                      </span>
                    )}
                  </div>
                  {profile.description && (
                    <p className="text-[11px] wrap-anywhere text-slate-500 dark:text-slate-400">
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

                {/* A read-only profile cannot be edited, but it can still be removed: otherwise one
                    that arrived in an imported backup could never be taken out again. */}
                {!privateMode && (!profile.read_only || !profile.is_default) && (
                  <div className="flex shrink-0 items-center gap-1">
                    {!profile.read_only && (
                      <button
                        type="button"
                        onClick={() => openEditForm(profile)}
                        aria-label={p.editAria}
                        className={iconButtonClass("ghost", "sm")}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {!profile.is_default && (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(profile.id)}
                        aria-label={p.deleteAria}
                        className={iconButtonClass("ghostDanger", "sm")}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>

              {confirmDeleteId === profile.id && !privateMode && !profile.is_default && (
                <div role="alert" className={`${DANGER_BOX_CLASS} mt-2.5`}>
                  <span>{interpolate(p.profileConfirmDeleteMessage, { name: displayName })}</span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleConfirmDelete(profile.id)}
                      className={buttonClass("danger", "sm")}
                    >
                      {p.profileConfirmDeleteButton}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className={buttonClass("secondary", "sm")}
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
