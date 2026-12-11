// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { I18nProvider } from "../i18n";
import { personalizationStore } from "../storage/personalizationStore";
import type {
  ExtractedPreferenceCandidate,
  ExtractPreferencesStreamResult,
  PreferenceRuleRecord,
  QAMessage,
  TranslationHistoryRecord,
} from "../types";
import {
  type UsePreferenceExtractionParams,
  usePreferenceExtraction,
} from "./usePreferenceExtraction";

const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider>{children}</I18nProvider>;

const SCOPE = { source_lang: "en", target_lang: "ja", tones: [] };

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

const QA: QAMessage[] = [
  makeMessage("q1", "user", "Please keep it formal"),
  makeMessage("a1", "assistant", "Understood"),
];

const candidate: ExtractedPreferenceCandidate = {
  kind: "preference",
  category: "style",
  rule: "Keep it formal",
  applies_to: ["translate"],
  scope: SCOPE,
  reason: "Asked for formality",
};

/** Makes the extraction endpoint answer with the given candidates. */
function mockExtraction(candidates = [candidate]) {
  return vi.spyOn(api, "streamExtractPreferences").mockImplementation(async (_payload, onEvent) => {
    const result: ExtractPreferencesStreamResult = {
      provider_id: "p1",
      provider_name: "Provider",
      model_name: "Model",
      reasoning_text: "",
      candidates,
    };
    onEvent({ type: "done", result });
  });
}

function renderExtraction(overrides: Partial<UsePreferenceExtractionParams> = {}) {
  const initialProps: UsePreferenceExtractionParams = {
    privateMode: false,
    currentHistoryId: "h1",
    activeProvider: null,
    selectedModel: "",
    preferenceRules: [],
    glossaryEntries: [],
    activeProfileIds: ["default"],
    resolveWritableProfileId: (requested) => requested ?? "default",
    reloadRules: vi.fn(async () => {}),
    ...overrides,
  };
  const rendered = renderHook(
    (props: UsePreferenceExtractionParams) => usePreferenceExtraction(props),
    {
      initialProps,
      wrapper,
    },
  );
  return { ...rendered, initialProps };
}

afterEach(() => {
  vi.restoreAllMocks();
});

// Vitest exposes no globals, so Testing Library cannot register its own cleanup
afterEach(cleanup);

describe("usePreferenceExtraction", () => {
  it("proposes the candidates extracted from the record's Q&A", async () => {
    const extract = mockExtraction();
    const { result } = renderExtraction();

    await act(() => result.current.runExtraction(makeHistory("h1"), QA));

    expect(extract).toHaveBeenCalledTimes(1);
    expect(extract.mock.calls[0]?.[0]).toMatchObject({
      source_text: "Hello",
      provider_id: "p1",
      qa_messages: [
        { role: "user", content: "Please keep it formal" },
        { role: "assistant", content: "Understood" },
      ],
    });
    expect(result.current.extractCandidates).toEqual([candidate]);
    expect(result.current.extractCompleted).toBe(true);
  });

  it("drops the candidates once another record is shown", async () => {
    mockExtraction();
    const { result, rerender, initialProps } = renderExtraction();
    await act(() => result.current.runExtraction(makeHistory("h1"), QA));

    rerender({ ...initialProps, currentHistoryId: "h2" });

    expect(result.current.extractCandidates).toEqual([]);
    expect(result.current.extractCompleted).toBe(false);
  });

  it("drops the candidates when Private Mode starts", async () => {
    mockExtraction();
    const { result, rerender, initialProps } = renderExtraction();
    await act(() => result.current.runExtraction(makeHistory("h1"), QA));

    rerender({ ...initialProps, privateMode: true });

    expect(result.current.extractCandidates).toEqual([]);
    expect(result.current.extractCompleted).toBe(false);
  });

  it("sends nothing for a private record, in Private Mode, or without a full exchange", async () => {
    const extract = mockExtraction();
    const { result } = renderExtraction();
    await act(() => result.current.runExtraction(makeHistory("private:h1"), QA));
    await act(() => result.current.runExtraction(makeHistory("h1"), QA.slice(0, 1)));

    const inPrivateMode = renderExtraction({ privateMode: true });
    await act(() => inPrivateMode.result.current.runExtraction(makeHistory("h1"), QA));

    expect(extract).not.toHaveBeenCalled();
  });

  it("saves the picked candidates with the extraction's origin, then drops the proposal", async () => {
    mockExtraction();
    const addRules = vi
      .spyOn(personalizationStore, "addPreferenceRules")
      .mockResolvedValue([{ id: "r1" } as PreferenceRuleRecord]);
    const reloadRules = vi.fn(async () => {});
    const { result } = renderExtraction({ reloadRules });
    await act(() => result.current.runExtraction(makeHistory("h1"), QA, { origin: "qa_auto" }));

    let saved: Awaited<ReturnType<typeof result.current.saveExtractedCandidates>> | undefined;
    await act(async () => {
      saved = await result.current.saveExtractedCandidates([candidate], {
        historyId: "h1",
        profileId: "work",
      });
    });

    expect(saved).toEqual({ rulesSaved: 1, glossarySaved: 0, totalSaved: 1 });
    expect(addRules.mock.calls[0]?.[0]).toMatchObject([
      {
        profile_id: "work",
        rule: "Keep it formal",
        origin: "qa_auto",
        provenance: { history_id: "h1" },
      },
    ]);
    expect(reloadRules).toHaveBeenCalledTimes(1);
    expect(result.current.extractCompleted).toBe(false);
  });

  it("saves nothing from a private record", async () => {
    const addRules = vi.spyOn(personalizationStore, "addPreferenceRules");
    const { result } = renderExtraction();

    const saved = await result.current.saveExtractedCandidates([candidate], {
      historyId: "private:h1",
    });

    expect(saved.totalSaved).toBe(0);
    expect(addRules).not.toHaveBeenCalled();
  });

  it("reloads the rules even when saving fails", async () => {
    vi.spyOn(personalizationStore, "addPreferenceRules").mockRejectedValue(new Error("quota"));
    const reloadRules = vi.fn(async () => {});
    const { result } = renderExtraction({ reloadRules });

    await expect(
      result.current.saveExtractedCandidates([candidate], { historyId: "h1" }),
    ).rejects.toThrow("quota");
    expect(reloadRules).toHaveBeenCalledTimes(1);
  });
});
