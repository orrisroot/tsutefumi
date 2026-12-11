// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider, LOCALE_MESSAGES } from "../i18n";
import type {
  GlossaryEntryRecord,
  HistorySummaryRecord,
  LanguageOption,
  PreferenceRuleRecord,
  RuleProfileRecord,
  TonePreset,
} from "../types";
import { STORAGE_KEYS } from "../utils/preferences";
import { HistorySidebar } from "./HistorySidebar";
import { GlossaryTab, type GlossaryTabProps } from "./personalization/GlossaryTab";
import {
  PreferenceRulesTab,
  type PreferenceRulesTabProps,
} from "./personalization/PreferenceRulesTab";
import { ProfilesTab, type ProfilesTabProps } from "./personalization/ProfilesTab";
import { ConfirmDeleteBox } from "./ui/ConfirmDeleteBox";

const en = LOCALE_MESSAGES.en;
const p = en.personalization;

const LANGUAGES: LanguageOption[] = [
  { code: "auto", label: "Auto Detect", native_label: "Auto" },
  { code: "ja", label: "Japanese", native_label: "日本語" },
  { code: "en", label: "English", native_label: "English" },
];
const TONES: TonePreset[] = [{ id: "standard", label: "Standard", description: "Default tone" }];
const SCOPE = { source_lang: null, target_lang: "ja", tones: [] };
const NOW = "2026-12-01T00:00:00.000Z";

const PROFILE: RuleProfileRecord = {
  id: "default",
  schema_version: 1,
  name: "Default",
  description: "",
  is_default: true,
  ownership: "personal",
  read_only: false,
  enabled: true,
  sort_order: 0,
  created_at: NOW,
  updated_at: NOW,
};

const RULE: PreferenceRuleRecord = {
  id: "r1",
  schema_version: 1,
  profile_id: "default",
  category: "style",
  rule: "Prefer short sentences",
  applies_to: ["translate"],
  scope: SCOPE,
  enabled: true,
  priority: 0,
  origin: "manual",
  provenance: null,
  created_at: NOW,
  updated_at: NOW,
};

const ENTRY: GlossaryEntryRecord = {
  id: "g1",
  schema_version: 1,
  profile_id: "default",
  source_term: "invoice",
  source_term_normalized: "invoice",
  target_term: "請求書",
  do_not_translate: false,
  case_sensitive: false,
  note: "",
  scope: SCOPE,
  enabled: true,
  priority: 0,
  origin: "manual",
  provenance: null,
  created_at: NOW,
  updated_at: NOW,
};

const HISTORY: HistorySummaryRecord = {
  id: "h1",
  provider_id: "p1",
  provider_name: "Provider",
  model_name: "Model",
  source_lang: "en",
  target_lang: "ja",
  source_preview: "Hello",
  translated_preview: "こんにちは",
  tone: "standard",
  is_favorite: false,
  qa_count: 0,
  created_at: NOW,
  updated_at: NOW,
};

function renderInEnglish(node: ReactNode) {
  return render(<I18nProvider>{node}</I18nProvider>);
}

beforeEach(() => {
  localStorage.setItem(STORAGE_KEYS.locale, "en");
});

// Vitest exposes no globals, so Testing Library cannot register its own cleanup
afterEach(cleanup);

describe("ConfirmDeleteBox", () => {
  function renderBox(onConfirm = vi.fn(), onCancel = vi.fn()) {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const view = render(
      <ConfirmDeleteBox
        message="Delete it?"
        confirmLabel="Delete"
        cancelLabel="Cancel"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    return { ...view, opener, onConfirm, onCancel };
  }

  it("asks with focus on Cancel, so a stray Enter keeps the item", () => {
    renderBox();
    expect(screen.getByRole("alert").textContent).toContain("Delete it?");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
  });

  it("deletes only once confirmed", () => {
    const { onConfirm, onCancel } = renderBox();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("cancels on Escape without letting a dialog close, and returns focus to the opener", () => {
    const { opener, onConfirm, onCancel } = renderBox();
    const notPrevented = fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), {
      key: "Escape",
    });

    expect(notPrevented).toBe(false);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});

describe("deleting one item asks first", () => {
  it("in the history sidebar", () => {
    const onDeleteHistory = vi.fn();
    renderInEnglish(
      <HistorySidebar
        open={true}
        histories={[HISTORY]}
        total={1}
        loading={false}
        selectedHistoryId={null}
        searchQuery=""
        onlyFavorites={false}
        languages={LANGUAGES}
        tones={TONES}
        onClose={() => {}}
        onSearchChange={() => {}}
        onOnlyFavoritesChange={() => {}}
        onSelectHistory={() => {}}
        onNewTranslation={() => {}}
        onToggleFavorite={() => {}}
        onDeleteHistory={onDeleteHistory}
        onClearHistories={() => {}}
        onFetchFullHistories={async () => []}
      />,
    );

    fireEvent.click(screen.getByTitle(en.history.deleteTitle));
    expect(onDeleteHistory).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain(en.history.confirmDeleteItemMessage);

    fireEvent.click(screen.getByRole("button", { name: en.history.cancel }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onDeleteHistory).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTitle(en.history.deleteTitle));
    fireEvent.click(screen.getByRole("button", { name: en.history.confirmDelete }));
    expect(onDeleteHistory).toHaveBeenCalledWith("h1");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("in the rules tab", async () => {
    const remove = vi.fn(async () => {});
    const props: PreferenceRulesTabProps = {
      rules: [RULE],
      profiles: [PROFILE],
      activeProfileIds: ["default"],
      selectedProfileFilter: "all",
      defaultWritableProfileId: "default",
      readOnly: false,
      hasProvider: false,
      languages: LANGUAGES,
      tones: TONES,
      defaultTargetLang: "ja",
      actions: {
        add: async () => null,
        update: async () => null,
        toggle: async () => {},
        remove,
        clear: async () => {},
      },
      consolidation: {
        isRunning: false,
        reasoning: "",
        groups: [],
        error: null,
        completed: false,
        run: () => {},
        stop: () => {},
        clear: () => {},
        apply: async () => ({ created: [], removedIds: [], skippedGroups: 0 }),
      },
      onStatusNotice: () => {},
    };
    renderInEnglish(<PreferenceRulesTab {...props} />);

    fireEvent.click(screen.getByRole("button", { name: p.deleteAria }));
    expect(remove).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain(p.ruleConfirmDeleteMessage);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: p.confirmDeleteButton }));
    });
    expect(remove).toHaveBeenCalledWith("r1");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("in the glossary tab, naming the term", async () => {
    const remove = vi.fn(async () => {});
    const props: GlossaryTabProps = {
      entries: [ENTRY],
      profiles: [PROFILE],
      activeProfileIds: ["default"],
      selectedProfileFilter: "all",
      defaultWritableProfileId: "default",
      readOnly: false,
      languages: LANGUAGES,
      tones: TONES,
      defaultTargetLang: "ja",
      actions: {
        add: async () => null,
        update: async () => null,
        toggle: async () => {},
        remove,
        clear: async () => {},
        exportCsv: async () => {},
        importCsv: async () => ({ imported: 0, skipped: 0, invalidLanguage: 0 }),
      },
      onStatusNotice: () => {},
    };
    renderInEnglish(<GlossaryTab {...props} />);

    fireEvent.click(screen.getByRole("button", { name: p.glossaryDeleteAria }));
    expect(remove).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain('Delete the term "invoice"?');

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: p.confirmDeleteButton }));
    });
    expect(remove).toHaveBeenCalledWith("g1");
  });

  it("in the profiles tab", async () => {
    const remove = vi.fn(async () => true);
    const work: RuleProfileRecord = { ...PROFILE, id: "work", name: "Work", is_default: false };
    const props: ProfilesTabProps = {
      profiles: [PROFILE, work],
      activeProfileIds: ["default"],
      rules: [],
      glossaryEntries: [],
      readOnly: false,
      actions: {
        add: async () => null,
        update: async () => null,
        remove,
        toggleActive: async () => {},
      },
      onStatusNotice: () => {},
    };
    renderInEnglish(<ProfilesTab {...props} />);

    fireEvent.click(screen.getByRole("button", { name: p.deleteAria }));
    expect(remove).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: p.profileConfirmDeleteButton }));
    });
    expect(remove).toHaveBeenCalledWith("work");
  });
});
