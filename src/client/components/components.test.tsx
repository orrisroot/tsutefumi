import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import type { HistorySummaryRecord, LanguageOption, TonePreset } from "../types";
import { parsePlainTextDocument } from "../utils/documents/plainTextDoc";
import { DisclaimerModal } from "./DisclaimerModal";
import { DocumentWorkspace } from "./DocumentWorkspace";
import { Dropdown } from "./Dropdown";
import { ErrorBoundary } from "./ErrorBoundary";
import { Footer } from "./Footer";
import { Header } from "./Header";
import { HistorySidebar } from "./HistorySidebar";
import { LazyMarkdownPreview } from "./LazyMarkdownPreview";
import { MarkdownPreview } from "./MarkdownPreview";
import { ModelPicker } from "./ModelPicker";
import { PersonalizationModal, type PersonalizationModalProps } from "./PersonalizationModal";
import { QAPanel } from "./QAPanel";

const SAMPLE_LANGUAGES: LanguageOption[] = [
  { code: "auto", label: "Auto Detect", native_label: "Auto" },
  { code: "ja", label: "Japanese", native_label: "日本語" },
  { code: "en", label: "English", native_label: "English" },
];

const SAMPLE_TONES: TonePreset[] = [
  { id: "standard", label: "Standard", description: "Default tone" },
  { id: "business", label: "Business", description: "Formal business tone" },
];

function renderWithI18n(node: React.ReactNode): string {
  return renderToStaticMarkup(<I18nProvider>{node}</I18nProvider>);
}

/** Inert PersonalizationModal props; tests override only the groups they exercise. */
function makePersonalizationModalProps(
  overrides: {
    data?: Partial<PersonalizationModalProps["data"]>;
    status?: Partial<PersonalizationModalProps["status"]>;
    initialView?: PersonalizationModalProps["initialView"];
  } = {},
): PersonalizationModalProps {
  return {
    data: {
      profiles: [],
      activeProfileIds: ["default"],
      rules: [],
      glossaryEntries: [],
      ...overrides.data,
    },
    status: {
      personalizationEnabled: true,
      autoSuggestEnabled: false,
      privateMode: false,
      usingMemoryFallback: false,
      hasProvider: false,
      ...overrides.status,
    },
    display: { languages: SAMPLE_LANGUAGES, tones: SAMPLE_TONES, defaultTargetLang: "ja" },
    initialView: overrides.initialView,
    actions: {
      toggleEnabled: () => {},
      toggleAutoSuggest: async () => {},
      profiles: {
        add: async () => null,
        update: async () => null,
        remove: async () => false,
        toggleActive: async () => {},
      },
      rules: {
        add: async () => null,
        update: async () => null,
        toggle: async () => {},
        remove: async () => {},
        clear: async () => {},
      },
      glossary: {
        add: async () => null,
        update: async () => null,
        toggle: async () => {},
        remove: async () => {},
        clear: async () => {},
        exportCsv: async () => {},
        importCsv: async () => ({ imported: 0, skipped: 0, invalidLanguage: 0 }),
      },
      backup: {
        exportJson: async () => {},
        importJson: async () => ({
          profilesImported: 0,
          preferenceRulesImported: 0,
          glossaryEntriesImported: 0,
          skipped: 0,
        }),
      },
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
    onClose: () => {},
  };
}

describe("React component rendering & security invariants", () => {
  it("sanitizes MarkdownPreview against raw HTML, external images, and javascript: links while allowing safe links and GFM tables", () => {
    const md = [
      "# Summary",
      "",
      "<script>alert('xss')</script>",
      "",
      '<img src="https://evil.example/pixel.gif" onerror="alert(1)" />',
      "",
      "![tracker](https://evil.example/leak?data=secret)",
      "",
      "[bad](javascript:alert(1))",
      "",
      "[safe](https://example.com/guide)",
      "",
      "| Col A | Col B |",
      "| ----- | ----- |",
      "| one   | two   |",
    ].join("\n");

    const html = renderToStaticMarkup(<MarkdownPreview content={md} />);

    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("evil.example/leak");
    expect(html).not.toContain('node="');
    expect(html).toContain('href="https://example.com/guide"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain("<span>bad</span>");
    expect(html).toContain("<table");
    expect(html).toContain("overflow-x-auto");
  });

  it("shows where MarkdownPreview links lead unless the link text already says so", () => {
    const html = renderToStaticMarkup(
      <MarkdownPreview
        content={[
          "[Official docs](https://phish.example/login)",
          "",
          "<https://example.com/guide>",
          "",
          "[Write to us](mailto:help@example.org)",
          "",
          "[Look-alike](https://exаmple.com/)",
        ].join("\n")}
      />,
    );
    expect(html).toContain('title="https://phish.example/login"');
    expect(html).toContain("Official docs</a><span");
    expect(html).toContain("(phish.example)");
    // An autolink already shows its destination
    expect(html).not.toContain("(example.com)");
    expect(html).toContain("(help@example.org)");
    // International look-alike host names are shown in punycode
    expect(html).toContain("(xn--exmple-4nf.com)");
  });

  it("renders children normally in ErrorBoundary and displays an accessible fallback on error state", () => {
    const okHtml = renderToStaticMarkup(
      <ErrorBoundary>
        <div>Healthy child</div>
      </ErrorBoundary>,
    );
    expect(okHtml).toContain("Healthy child");

    const nextState = ErrorBoundary.getDerivedStateFromError();
    expect(nextState).toEqual({ hasError: true });

    const onError = vi.fn();
    const boundary = new ErrorBoundary({
      children: <div>Child</div>,
      title: "Display Error",
      description: "Saved history is safe.",
      retryLabel: "Retry Now",
      reloadLabel: "Reload Page",
      onError,
    });
    boundary.state = nextState;
    boundary.componentDidCatch(new Error("boom"), { componentStack: "\n at Broken" });
    expect(onError).toHaveBeenCalledTimes(1);

    const fallbackHtml = renderToStaticMarkup(boundary.render());
    expect(fallbackHtml).toContain('role="alert"');
    expect(fallbackHtml).toContain("Display Error");
    expect(fallbackHtml).toContain("Saved history is safe.");
    expect(fallbackHtml).toContain("Retry Now");
    expect(fallbackHtml).toContain("Reload Page");
  });

  it("renders a custom ErrorBoundary fallback instead of the full-page panel", () => {
    const boundary = new ErrorBoundary({
      children: <div>Child</div>,
      fallback: <p>Inline fallback</p>,
    });
    boundary.state = { hasError: true };
    const html = renderToStaticMarkup(boundary.render());
    expect(html).toBe("<p>Inline fallback</p>");

    const silent = new ErrorBoundary({ children: <div>Child</div>, fallback: null });
    silent.state = { hasError: true };
    expect(silent.render()).toBeNull();
  });

  it("shows escaped plain text in LazyMarkdownPreview while the Markdown chunk loads", () => {
    const html = renderToStaticMarkup(
      <LazyMarkdownPreview content={'**bold** <img src="https://evil.example/x.png">'} />,
    );
    expect(html).toContain("**bold**");
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<strong>");
  });

  it("renders Private Mode state indicator in Header", () => {
    const baseProps = {
      providers: [],
      activeProvider: null,
      selectedModel: "",
      availableModels: [],
      loadingModels: false,
      sidebarOpen: true,
      darkMode: false,
      onToggleSidebar: () => {},
      onToggleDarkMode: () => {},
      onTogglePrivateMode: () => {},
      onSelectProvider: () => {},
      onSelectModel: () => {},
      onRefreshModels: () => {},
    };

    const normalHtml = renderWithI18n(<Header {...baseProps} privateMode={false} />);
    expect(normalHtml).toContain('aria-pressed="false"');

    const privateHtml = renderWithI18n(<Header {...baseProps} privateMode={true} />);
    expect(privateHtml).toContain('aria-pressed="true"');
    expect(privateHtml).toContain("Private");
  });

  it("renders the shared Dropdown trigger with menu semantics and selected label", () => {
    const html = renderToStaticMarkup(
      <Dropdown
        options={[
          { value: "text", label: "Text" },
          { value: "document", label: "Document" },
        ]}
        value="document"
        onChange={() => {}}
        ariaLabel="Input mode"
      />,
    );

    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-label="Input mode: Document"');
    expect(html).toContain("Document");
    expect(html).not.toContain('role="menu"');
  });

  it("renders the ModelPicker as one menu button naming the provider and model", () => {
    const provider = {
      id: "local-lm",
      name: "Local LM",
      description: "",
      default_model: "qwen3",
      models: [],
      discover_models: true,
      is_default: true,
    };
    const props = {
      providers: [provider],
      activeProvider: provider,
      selectedModel: "qwen3",
      availableModels: [{ id: "qwen3", name: "Qwen 3", owned_by: "" }],
      loadingModels: false,
      onSelectProvider: () => {},
      onSelectModel: () => {},
      onRefreshModels: () => {},
    };

    const html = renderWithI18n(<ModelPicker {...props} />);
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Local LM / Qwen 3");
    expect(html).toContain(">Qwen 3</span>");
    expect(html).not.toContain('role="menu"');

    // A model id that the provider no longer lists is still shown as selected
    const staleHtml = renderWithI18n(<ModelPicker {...props} selectedModel="old-model" />);
    expect(staleHtml).toContain("Local LM / old-model");

    // Nothing to choose from: the picker is not rendered at all
    expect(renderWithI18n(<ModelPicker {...props} providers={[]} activeProvider={null} />)).toBe(
      "",
    );
  });

  it("renders lightweight HistorySummaryRecord items, Private Mode banner, and memory-fallback notice in HistorySidebar", () => {
    const summary: HistorySummaryRecord = {
      id: "h-1",
      provider_id: "local-lm",
      provider_name: "Local LM",
      model_name: "Qwen 3",
      source_lang: "ja",
      target_lang: "en",
      source_preview: "お見積りの件についてご連絡いたしました。",
      translated_preview: "I am writing regarding the quotation.",
      tone: "business",
      is_favorite: true,
      qa_count: 4,
      created_at: "2026-12-08T00:00:00.000Z",
      updated_at: "2026-12-08T00:00:00.000Z",
    };

    const html = renderWithI18n(
      <HistorySidebar
        open={true}
        histories={[summary]}
        total={1}
        loading={false}
        selectedHistoryId="h-1"
        searchQuery=""
        onlyFavorites={false}
        privateMode={true}
        usingMemoryFallback={true}
        languages={SAMPLE_LANGUAGES}
        tones={SAMPLE_TONES}
        onClose={() => {}}
        onSearchChange={() => {}}
        onOnlyFavoritesChange={() => {}}
        onSelectHistory={() => {}}
        onNewTranslation={() => {}}
        onToggleFavorite={() => {}}
        onDeleteHistory={() => {}}
        onClearHistories={() => {}}
        onFetchFullHistories={async () => []}
      />,
    );

    expect(html).toContain("お見積りの件についてご連絡いたしました。");
    expect(html).toContain("I am writing regarding the quotation.");
    expect(html).toContain("Private Mode is active");
    expect(html).toContain("Browser storage is unavailable");
    expect(html).toContain(">4<");

    const closedHtml = renderWithI18n(
      <HistorySidebar
        open={false}
        histories={[summary]}
        total={1}
        loading={false}
        selectedHistoryId={null}
        searchQuery=""
        onlyFavorites={false}
        languages={SAMPLE_LANGUAGES}
        tones={SAMPLE_TONES}
        onClose={() => {}}
        onSearchChange={() => {}}
        onOnlyFavoritesChange={() => {}}
        onSelectHistory={() => {}}
        onNewTranslation={() => {}}
        onToggleFavorite={() => {}}
        onDeleteHistory={() => {}}
        onClearHistories={() => {}}
        onFetchFullHistories={async () => []}
      />,
    );
    expect(closedHtml).toBe("");
  });

  it("renders checkpoint resume banner in DocumentWorkspace when resumableChunks > 0", () => {
    const doc = parsePlainTextDocument(
      "Paragraph one.\n\nParagraph two.\n\nParagraph three.",
      "notes.txt",
      48,
      20,
    );
    const html = renderWithI18n(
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
        onResumeDocument={() => {}}
        onDiscardCheckpoint={() => {}}
        onStopDocumentTranslate={() => {}}
        onSendToTextWorkspace={() => {}}
      />,
    );

    expect(html).toContain("notes.txt");
    expect(html).toContain("Interrupted translation found");
    expect(html).toContain("Resume");
    expect(html).toContain("Discard");
  });

  it("renders Footer with site disclaimer on the left and software info on the right", () => {
    const html = renderWithI18n(<Footer onOpenDisclaimer={() => {}} />);
    expect(html).toContain("TsuteFumi");
    expect(html).toContain("Disclaimer");
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain("License");
    expect(html).toContain("GitHub");
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html.indexOf("Disclaimer")).toBeLessThan(html.indexOf("Powered by"));
  });

  it("renders DisclaimerModal with accessible dialog semantics and usage notices", () => {
    const html = renderWithI18n(<DisclaimerModal onClose={() => {}} />);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain("Disclaimer and Usage Notice");
    expect(html).toContain("without warranty of any kind");
    expect(html).toContain("1. Disclaimer of Warranties");
    expect(html).toContain("2. Limitation of Liability");
    expect(html).toContain("3. Input Data and Browser History");
    expect(html).toContain("4. User Responsibility and Service Changes");
  });

  it("renders Header personalization button badge and pauses it in Private Mode", () => {
    const baseProps = {
      providers: [],
      activeProvider: null,
      selectedModel: "",
      availableModels: [],
      loadingModels: false,
      sidebarOpen: true,
      darkMode: false,
      personalizationEnabled: true,
      personalizationActiveCount: 3,
      onToggleSidebar: () => {},
      onToggleDarkMode: () => {},
      onTogglePrivateMode: () => {},
      onOpenPersonalization: () => {},
      onSelectProvider: () => {},
      onSelectModel: () => {},
      onRefreshModels: () => {},
    };

    const normalHtml = renderWithI18n(<Header {...baseProps} privateMode={false} />);
    expect(normalHtml).toContain('aria-haspopup="dialog"');
    expect(normalHtml).toContain('aria-label="Manage personalization rules (3 active)"');
    expect(normalHtml).toContain(">3<");

    const privateHtml = renderWithI18n(<Header {...baseProps} privateMode={true} />);
    expect(privateHtml).toContain("Personalization is paused in Private Mode");
    expect(privateHtml).not.toContain(">3<");
  });

  it("renders PersonalizationModal with rules, master toggle, and Private Mode read-only guard", () => {
    const sampleRule = {
      id: "rule-1",
      schema_version: 1 as const,
      profile_id: "default",
      category: "style" as const,
      rule: "Avoid excessive loanwords in Japanese",
      applies_to: ["translate" as const, "qa" as const],
      scope: { source_lang: "en", target_lang: "ja", tones: [] },
      enabled: true,
      priority: 0,
      origin: "qa_extract" as const,
      provenance: { snippet: "Requested natural Japanese phrasing" },
      created_at: "2026-12-09T00:00:00.000Z",
      updated_at: "2026-12-09T00:00:00.000Z",
    };

    const normalHtml = renderWithI18n(
      <PersonalizationModal
        {...makePersonalizationModalProps({
          data: { rules: [sampleRule] },
          status: { privateMode: false },
        })}
      />,
    );
    expect(normalHtml).toContain('role="dialog"');
    expect(normalHtml).toContain("Avoid excessive loanwords in Japanese");
    expect(normalHtml).toContain("From Q&amp;A");
    expect(normalHtml).toContain("Add rule");

    const privateHtml = renderWithI18n(
      <PersonalizationModal
        {...makePersonalizationModalProps({
          data: { rules: [sampleRule] },
          status: { privateMode: true },
        })}
      />,
    );
    expect(privateHtml).toContain("Private Mode is active");
    expect(privateHtml).toContain("Paused in Private Mode");
    expect(privateHtml).not.toContain("Add rule");
  });

  it("renders inline preference extraction controls and candidates in QAPanel", () => {
    const html = renderWithI18n(
      <QAPanel
        historyId="hist-1"
        messages={[
          {
            id: "m1",
            role: "user",
            content: "Prefer concise bullet points.",
            reasoning_text: "",
            model_name: "qwen3",
            created_at: "2026-12-09T00:00:00.000Z",
          },
          {
            id: "m2",
            role: "assistant",
            content: "Here is a concise bullet breakdown.",
            reasoning_text: "",
            model_name: "qwen3",
            created_at: "2026-12-09T00:00:01.000Z",
          },
        ]}
        suggestions={[]}
        isStreaming={false}
        streamingAnswer=""
        streamingReasoning=""
        error={null}
        personalization={{
          isPrivate: false,
          isExtracting: false,
          extractReasoning: "",
          extractCandidates: [
            {
              kind: "preference",
              category: "qa",
              rule: "Use concise bullet points in Q&A answers",
              applies_to: ["qa"],
              scope: { source_lang: null, target_lang: null, tones: [] },
              reason: "User explicitly requested concise bullet points",
            },
          ],
          extractError: null,
          extractCompleted: true,
          savedNoticeCount: 0,
          languages: SAMPLE_LANGUAGES,
          tones: SAMPLE_TONES,
          onExtract: () => {},
          onStopExtract: () => {},
          onDismissExtract: () => {},
          onSaveExtracted: async () => 1,
          onDismissSavedNotice: () => {},
          onOpenManage: () => {},
        }}
        onSendQuestion={() => {}}
        onStopStreaming={() => {}}
        onClearQA={() => {}}
      />,
    );

    expect(html).toContain("Extract preferences");
    expect(html).toContain("Extracted Preference &amp; Glossary Candidates");
    expect(html).toContain("Use concise bullet points in Q&amp;A answers");
    expect(html).toContain('aria-label="Source language"');
    expect(html).toContain("Save selected (1)");

    // Mixed preference + glossary candidates + opt-in AutoSuggestBanner
    const mixedHtml = renderWithI18n(
      <QAPanel
        historyId="hist-2"
        messages={[
          {
            id: "m1",
            role: "user",
            content: "Keep TsuteFumi untranslated always.",
            reasoning_text: "",
            model_name: "qwen3",
            created_at: "2026-12-09T00:00:00.000Z",
          },
          {
            id: "m2",
            role: "assistant",
            content: "Sure, I will keep TsuteFumi as-is.",
            reasoning_text: "",
            model_name: "qwen3",
            created_at: "2026-12-09T00:00:01.000Z",
          },
        ]}
        suggestions={[]}
        isStreaming={false}
        streamingAnswer=""
        streamingReasoning=""
        error={null}
        personalization={{
          isPrivate: false,
          isExtracting: false,
          extractReasoning: "",
          extractCandidates: [
            {
              kind: "glossary",
              source_term: "TsuteFumi",
              target_term: "",
              do_not_translate: true,
              note: "Product name",
              scope: { source_lang: null, target_lang: "ja", tones: [] },
              reason: "Brand name",
            },
          ],
          extractError: null,
          extractCompleted: true,
          savedNoticeCount: 0,
          showAutoSuggestBanner: true,
          languages: SAMPLE_LANGUAGES,
          tones: SAMPLE_TONES,
          onExtract: () => {},
          onAcceptAutoSuggest: () => {},
          onDismissAutoSuggest: () => {},
          onDisableAutoSuggest: () => {},
          onStopExtract: () => {},
          onDismissExtract: () => {},
          onSaveExtracted: async () => 1,
          onDismissSavedNotice: () => {},
          onOpenManage: () => {},
        }}
        onSendQuestion={() => {}}
        onStopStreaming={() => {}}
        onClearQA={() => {}}
      />,
    );
    expect(mixedHtml).toContain("Glossary term");
    expect(mixedHtml).toContain("TsuteFumi");
    expect(mixedHtml).toContain("Extract candidates");

    // PersonalizationModal renders Glossary and Profiles tabs with CSV/profile controls
    const glossaryModalHtml = renderWithI18n(
      <PersonalizationModal
        {...makePersonalizationModalProps({
          data: {
            profiles: [
              {
                id: "default",
                schema_version: 1,
                name: "Default",
                description: "",
                is_default: true,
                ownership: "personal",
                read_only: false,
                enabled: true,
                sort_order: 0,
                created_at: "2026-12-09T00:00:00.000Z",
                updated_at: "2026-12-09T00:00:00.000Z",
              },
              {
                id: "tech",
                schema_version: 1,
                name: "Tech Docs",
                description: "Engineering glossaries",
                is_default: false,
                ownership: "personal",
                read_only: false,
                enabled: true,
                sort_order: 1,
                created_at: "2026-12-09T00:00:00.000Z",
                updated_at: "2026-12-09T00:00:00.000Z",
              },
            ],
            activeProfileIds: ["default", "tech"],
            glossaryEntries: [
              {
                id: "g1",
                schema_version: 1,
                profile_id: "tech",
                source_term: "Tenant",
                source_term_normalized: "tenant",
                target_term: "組織",
                do_not_translate: false,
                case_sensitive: false,
                note: "Enterprise account",
                scope: { source_lang: "en", target_lang: "ja", tones: [] },
                enabled: true,
                priority: 0,
                origin: "selection",
                provenance: null,
                created_at: "2026-12-09T00:00:00.000Z",
                updated_at: "2026-12-09T00:00:00.000Z",
              },
            ],
          },
          status: { autoSuggestEnabled: true, hasProvider: true },
          initialView: { tab: "glossary" },
        })}
      />,
    );
    expect(glossaryModalHtml).toContain("Glossary");
    expect(glossaryModalHtml).toContain("Profiles");
    expect(glossaryModalHtml).toContain("Tenant");
    expect(glossaryModalHtml).toContain("Import CSV/TSV");
    expect(glossaryModalHtml).toContain("Tech Docs");
    expect(glossaryModalHtml).toContain("From selection");

    // A record made in Private Mode stays private after the mode is switched off (App derives
    // isPrivate with isPrivateContext): preference extraction stays disabled
    const privateOriginHtml = renderWithI18n(
      <QAPanel
        historyId="private:temp-1"
        messages={[
          {
            id: "m1",
            role: "user",
            content: "Secret?",
            reasoning_text: "",
            model_name: "qwen3",
            created_at: "2026-12-09T00:00:00.000Z",
          },
          {
            id: "m2",
            role: "assistant",
            content: "Answer.",
            reasoning_text: "",
            model_name: "qwen3",
            created_at: "2026-12-09T00:00:01.000Z",
          },
        ]}
        suggestions={[]}
        isStreaming={false}
        streamingAnswer=""
        streamingReasoning=""
        error={null}
        personalization={{
          isPrivate: true,
          isExtracting: false,
          extractReasoning: "",
          extractCandidates: [],
          extractError: null,
          extractCompleted: false,
          savedNoticeCount: 0,
          languages: SAMPLE_LANGUAGES,
          tones: SAMPLE_TONES,
          onExtract: () => {},
          onStopExtract: () => {},
          onDismissExtract: () => {},
          onSaveExtracted: async () => 0,
          onDismissSavedNotice: () => {},
          onOpenManage: () => {},
        }}
        onSendQuestion={() => {}}
        onStopStreaming={() => {}}
        onClearQA={() => {}}
      />,
    );
    expect(privateOriginHtml).toContain(
      "Preference extraction and saving are disabled in Private Mode",
    );
  });
});
