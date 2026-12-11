// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtractedPreferenceCandidate, QAMessage, TranslationHistoryRecord } from "../types";
import type { SaveExtractedCandidatesResult } from "./usePreferenceExtraction";
import { type UseQaPersonalizationParams, useQaPersonalization } from "./useQaPersonalization";

type Personalization = UseQaPersonalizationParams["personalization"];

function makeHistory(id: string): TranslationHistoryRecord {
  return {
    id,
    provider_id: "p1",
    provider_name: "Provider",
    model_name: "Model",
    source_lang: "en",
    target_lang: "ja",
    source_text: "Hello",
    translated_text: "こんにちは",
    reasoning_text: "",
    tone: "standard",
    custom_instruction: "",
    is_favorite: false,
    qa_messages: [],
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  };
}

function makeMessage(id: string, role: QAMessage["role"], content: string): QAMessage {
  return { id, role, content, reasoning_text: "", model_name: "", created_at: "" };
}

/** An exchange whose question states a lasting preference, so auto-suggest may offer it. */
const PREFERENCE_QA: QAMessage[] = [
  makeMessage("q1", "user", "I prefer a formal tone in every reply"),
  makeMessage("a1", "assistant", "Understood"),
];

const candidate: ExtractedPreferenceCandidate = {
  kind: "preference",
  category: "style",
  rule: "Keep it formal",
  applies_to: ["translate"],
  scope: { source_lang: null, target_lang: "ja", tones: [] },
  reason: "",
};

function saved(totalSaved: number): SaveExtractedCandidatesResult {
  return { rulesSaved: totalSaved, glossarySaved: 0, totalSaved };
}

function makePersonalization(overrides: Partial<Personalization> = {}): Personalization {
  return {
    profiles: [],
    activeProfileIds: ["default"],
    autoSuggestEnabled: false,
    dismissedSuggestions: [],
    setAutoSuggestEnabled: vi.fn(async () => {}),
    dismissAutoSuggestKey: vi.fn(async () => {}),
    isExtracting: false,
    extractReasoning: "",
    extractCandidates: [],
    extractError: null,
    extractCompleted: false,
    runExtraction: vi.fn(async () => {}),
    stopExtraction: vi.fn(),
    clearExtraction: vi.fn(),
    saveExtractedCandidates: vi.fn(async () => saved(1)),
    ...overrides,
  };
}

function renderQaPersonalization(overrides: Partial<UseQaPersonalizationParams> = {}) {
  const initialProps: UseQaPersonalizationParams = {
    personalization: makePersonalization(),
    privateMode: false,
    isPrivate: false,
    currentHistory: makeHistory("h1"),
    qaMessages: [],
    isQaStreaming: false,
    languages: [],
    tones: [],
    onOpenManage: vi.fn(),
    ...overrides,
  };
  const rendered = renderHook((props: UseQaPersonalizationParams) => useQaPersonalization(props), {
    initialProps,
  });
  return { ...rendered, initialProps };
}

// Vitest exposes no globals, so Testing Library cannot register its own cleanup
afterEach(cleanup);

describe("useQaPersonalization", () => {
  it("tells how many rules were saved from the shown record", async () => {
    const personalization = makePersonalization({
      saveExtractedCandidates: vi.fn(async () => saved(2)),
    });
    const { result } = renderQaPersonalization({ personalization });

    await act(() => result.current.panelProps.onSaveExtracted([candidate], "work"));

    expect(personalization.saveExtractedCandidates).toHaveBeenCalledWith([candidate], {
      historyId: "h1",
      profileId: "work",
    });
    expect(result.current.panelProps.savedNoticeCount).toBe(2);
  });

  it("shows no notice when nothing was saved", async () => {
    const personalization = makePersonalization({
      saveExtractedCandidates: vi.fn(async () => saved(0)),
    });
    const { result } = renderQaPersonalization({ personalization });

    await act(() => result.current.panelProps.onSaveExtracted([candidate]));

    expect(result.current.panelProps.savedNoticeCount).toBe(0);
  });

  it("drops the notice once another record is shown, for good", async () => {
    const { result, rerender, initialProps } = renderQaPersonalization();
    await act(() => result.current.panelProps.onSaveExtracted([candidate]));

    rerender({ ...initialProps, currentHistory: makeHistory("h2") });
    expect(result.current.panelProps.savedNoticeCount).toBe(0);

    rerender(initialProps);
    expect(result.current.panelProps.savedNoticeCount).toBe(0);
  });

  it("hides the notice while the record is private", async () => {
    const { result, rerender, initialProps } = renderQaPersonalization();
    await act(() => result.current.panelProps.onSaveExtracted([candidate]));

    rerender({ ...initialProps, isPrivate: true });

    expect(result.current.panelProps.savedNoticeCount).toBe(0);
  });

  it("extracts from the shown record's Q&A on request, dropping an earlier notice", async () => {
    const personalization = makePersonalization();
    const history = makeHistory("h1");
    const { result } = renderQaPersonalization({
      personalization,
      currentHistory: history,
      qaMessages: PREFERENCE_QA,
    });
    await act(() => result.current.panelProps.onSaveExtracted([candidate]));

    act(() => result.current.panelProps.onExtract());

    expect(personalization.runExtraction).toHaveBeenCalledWith(history, PREFERENCE_QA, {
      origin: "qa_extract",
    });
    expect(result.current.panelProps.savedNoticeCount).toBe(0);
  });

  it("clears the candidates and the notice together", async () => {
    const personalization = makePersonalization();
    const { result } = renderQaPersonalization({ personalization });
    await act(() => result.current.panelProps.onSaveExtracted([candidate]));

    act(() => result.current.clear());

    expect(personalization.clearExtraction).toHaveBeenCalledTimes(1);
    expect(result.current.panelProps.savedNoticeCount).toBe(0);
  });

  it("offers a stated preference when auto-suggest is on, and extracts it when accepted", () => {
    const personalization = makePersonalization({ autoSuggestEnabled: true });
    const { result } = renderQaPersonalization({ personalization, qaMessages: PREFERENCE_QA });
    expect(result.current.panelProps.showAutoSuggestBanner).toBe(true);

    act(() => result.current.panelProps.onAcceptAutoSuggest?.());

    expect(personalization.dismissAutoSuggestKey).toHaveBeenCalledTimes(1);
    expect(personalization.runExtraction).toHaveBeenCalledWith(expect.anything(), PREFERENCE_QA, {
      origin: "qa_auto",
    });
  });

  it("offers nothing while candidates or a saved notice are already showing", async () => {
    const withCandidates = renderQaPersonalization({
      personalization: makePersonalization({ autoSuggestEnabled: true, extractCompleted: true }),
      qaMessages: PREFERENCE_QA,
    });
    expect(withCandidates.result.current.panelProps.showAutoSuggestBanner).toBe(false);

    const { result } = renderQaPersonalization({
      personalization: makePersonalization({ autoSuggestEnabled: true }),
      qaMessages: PREFERENCE_QA,
    });
    await act(() => result.current.panelProps.onSaveExtracted([candidate]));
    expect(result.current.panelProps.showAutoSuggestBanner).toBe(false);
  });
});
