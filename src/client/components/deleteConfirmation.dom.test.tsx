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
  QAMessage,
  RuleProfileRecord,
  TonePreset,
} from "../types";
import { parsePlainTextDocument } from "../utils/documents/plainTextDoc";
import { STORAGE_KEYS } from "../utils/preferences";
import { DocumentWorkspace } from "./DocumentWorkspace";
import { HistorySidebar } from "./HistorySidebar";
import { GlossaryTab, type GlossaryTabProps } from "./personalization/GlossaryTab";
import {
  PreferenceRulesTab,
  type PreferenceRulesTabProps,
} from "./personalization/PreferenceRulesTab";
import { ProfilesTab, type ProfilesTabProps } from "./personalization/ProfilesTab";
import { QAPanel } from "./QAPanel";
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

    // The buttons name the profile, not a rule
    expect(screen.getByRole("button", { name: 'Edit profile "Work"' })).toBeTruthy();
    expect(screen.queryByRole("button", { name: p.editAria })).toBeNull();
    expect(screen.queryByRole("button", { name: p.deleteAria })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: 'Delete profile "Work"' }));
    expect(remove).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: p.profileConfirmDeleteButton }));
    });
    expect(remove).toHaveBeenCalledWith("work");
  });
});

describe("clearing saved work asks first", () => {
  const QA: QAMessage[] = [
    {
      id: "q1",
      role: "user",
      content: "Why this word?",
      reasoning_text: "",
      model_name: "",
      created_at: NOW,
    },
    {
      id: "a1",
      role: "assistant",
      content: "Because…",
      reasoning_text: "",
      model_name: "M",
      created_at: NOW,
    },
  ];

  function renderQaPanel(props: {
    historyId: string;
    isStreaming?: boolean;
    onClearQA: () => void;
  }) {
    return (
      <I18nProvider>
        <QAPanel
          historyId={props.historyId}
          messages={QA}
          suggestions={[]}
          isStreaming={props.isStreaming ?? false}
          streamingAnswer=""
          streamingReasoning=""
          error={null}
          onSendQuestion={() => {}}
          onStopStreaming={() => {}}
          onClearQA={props.onClearQA}
        />
      </I18nProvider>
    );
  }

  it("before the Q&A of a translation is cleared", () => {
    const onClearQA = vi.fn();
    render(renderQaPanel({ historyId: "h1", onClearQA }));

    fireEvent.click(screen.getByTitle(en.qa.clearHistoryTitle));
    expect(onClearQA).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain(
      "Delete the Q&A for this translation (1 exchange)?",
    );

    fireEvent.click(screen.getByRole("button", { name: en.qa.clearConfirmButton }));
    expect(onClearQA).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("and the question does not carry over to another record or a new answer", () => {
    const onClearQA = vi.fn();
    const { rerender } = render(renderQaPanel({ historyId: "h1", onClearQA }));

    fireEvent.click(screen.getByTitle(en.qa.clearHistoryTitle));
    rerender(renderQaPanel({ historyId: "h2", onClearQA }));
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.click(screen.getByTitle(en.qa.clearHistoryTitle));
    rerender(renderQaPanel({ historyId: "h2", isStreaming: true, onClearQA }));
    rerender(renderQaPanel({ historyId: "h2", onClearQA }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onClearQA).not.toHaveBeenCalled();
  });

  it("before a document's saved progress is discarded", () => {
    const doc = parsePlainTextDocument(
      "Paragraph one.\n\nParagraph two.\n\nParagraph three.",
      "notes.txt",
      48,
      20,
    );
    const onDiscardCheckpoint = vi.fn();
    const workspace = (resumableChunks: number) => (
      <I18nProvider>
        <DocumentWorkspace
          doc={doc}
          isParsing={false}
          parseError={null}
          isTranslating={false}
          progress={null}
          output={null}
          resumableChunks={resumableChunks}
          staleSettings={[]}
          translateError={null}
          onSelectFile={() => {}}
          onClearDocument={() => {}}
          onTranslateDocument={() => {}}
          onResumeDocument={() => {}}
          onDiscardCheckpoint={onDiscardCheckpoint}
          onStopDocumentTranslate={() => {}}
          onSendToTextWorkspace={() => {}}
        />
      </I18nProvider>
    );
    const { rerender } = render(workspace(2));
    const discard = () => screen.getByRole("button", { name: en.document.discardCheckpointButton });

    fireEvent.click(discard());
    expect(onDiscardCheckpoint).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain(
      `Discard the saved progress (2 / ${doc.stats.chunkCount} chunks)?`,
    );

    // The question lapses with the banner and is not asked again when the banner returns
    rerender(workspace(0));
    rerender(workspace(2));
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.click(discard());
    fireEvent.click(
      screen.getByRole("button", { name: en.document.discardCheckpointConfirmButton }),
    );
    expect(onDiscardCheckpoint).toHaveBeenCalledTimes(1);
  });

  it("before starting a document over would discard its saved progress", () => {
    const doc = parsePlainTextDocument(
      "Paragraph one.\n\nParagraph two.\n\nParagraph three.",
      "notes.txt",
      48,
      20,
    );
    const onConfirmRestart = vi.fn();
    const onCancelRestart = vi.fn();
    const workspace = (restartPending: boolean) => (
      <I18nProvider>
        <DocumentWorkspace
          doc={doc}
          isParsing={false}
          parseError={null}
          isTranslating={false}
          progress={null}
          output={null}
          resumableChunks={2}
          staleSettings={[]}
          translateError={null}
          onSelectFile={() => {}}
          onClearDocument={() => {}}
          onTranslateDocument={() => {}}
          restartPending={restartPending}
          onConfirmRestart={onConfirmRestart}
          onCancelRestart={onCancelRestart}
          onResumeDocument={() => {}}
          onDiscardCheckpoint={() => {}}
          onStopDocumentTranslate={() => {}}
          onSendToTextWorkspace={() => {}}
        />
      </I18nProvider>
    );
    const { rerender } = render(workspace(true));

    expect(screen.getByRole("alert").textContent).toContain(
      `Discard the saved progress (2 / ${doc.stats.chunkCount} chunks) and translate from the start?`,
    );
    fireEvent.click(screen.getByRole("button", { name: en.document.restartConfirmButton }));
    expect(onConfirmRestart).toHaveBeenCalledTimes(1);

    // Asking to discard instead replaces the question
    fireEvent.click(screen.getByRole("button", { name: en.document.discardCheckpointButton }));
    expect(onCancelRestart).toHaveBeenCalledTimes(1);
    rerender(workspace(false));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toContain("Discard the saved progress (2 /");
    expect(screen.getByRole("alert").textContent).not.toContain("translate from the start");
  });
});

describe("clearing everything deletes what the question names", () => {
  const OTHER: RuleProfileRecord = { ...PROFILE, id: "other", name: "Other", is_default: false };
  const LOCKED: RuleProfileRecord = {
    ...PROFILE,
    id: "locked",
    name: "Locked",
    is_default: false,
    read_only: true,
  };

  function rulesTabProps(
    rules: PreferenceRuleRecord[],
    clear: () => Promise<void>,
  ): PreferenceRulesTabProps {
    return {
      rules,
      profiles: [PROFILE, OTHER, LOCKED],
      activeProfileIds: ["default"],
      selectedProfileFilter: "active",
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
        remove: async () => {},
        clear,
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
  }

  it("clears the rules of every profile, not only the ones shown", async () => {
    const clear = vi.fn(async () => {});
    // The view shows active profiles only, and the one saved rule is in an inactive profile
    const rules = [{ ...RULE, id: "r2", profile_id: "other" }];
    renderInEnglish(<PreferenceRulesTab {...rulesTabProps(rules, clear)} />);

    fireEvent.click(screen.getByRole("button", { name: p.clearAllButton }));
    expect(clear).not.toHaveBeenCalled();
    expect(screen.getByText(p.confirmClearMessage)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: p.confirmClearButton }));
    });
    expect(clear).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledWith();
  });

  it("offers no rule clearing when only read-only profiles hold rules", () => {
    const rules = [{ ...RULE, id: "r3", profile_id: "locked" }];
    renderInEnglish(<PreferenceRulesTab {...rulesTabProps(rules, async () => {})} />);
    expect(screen.queryByRole("button", { name: p.clearAllButton })).toBeNull();
  });

  it("clears the glossary terms in view, search included, and keeps read-only ones", async () => {
    const clear = vi.fn(async (_ids: readonly string[]) => {});
    const props: GlossaryTabProps = {
      entries: [
        ENTRY,
        { ...ENTRY, id: "g2", source_term: "tenant", source_term_normalized: "tenant" },
        {
          ...ENTRY,
          id: "g3",
          profile_id: "locked",
          source_term: "invoice number",
          source_term_normalized: "invoice number",
        },
        {
          ...ENTRY,
          id: "g4",
          profile_id: "other",
          source_term: "invoice date",
          source_term_normalized: "invoice date",
        },
      ],
      profiles: [PROFILE, OTHER, LOCKED],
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
        remove: async () => {},
        clear,
        exportCsv: async () => {},
        importCsv: async () => ({ imported: 0, skipped: 0, invalidLanguage: 0 }),
      },
      onStatusNotice: () => {},
    };
    renderInEnglish(<GlossaryTab {...props} />);

    fireEvent.change(screen.getByPlaceholderText(p.glossarySearchPlaceholder), {
      target: { value: "invoice" },
    });
    fireEvent.click(screen.getByRole("button", { name: p.glossaryClearAllButton }));
    expect(screen.getByText(p.glossaryConfirmClearMessage)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: p.confirmClearButton }));
    });
    // "tenant" is filtered out by the search, and "invoice number" is in a read-only profile
    expect(clear).toHaveBeenCalledWith(["g1", "g4"]);
  });
});
