// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { createWorkspaceState } from "../state/workspaceState";
import { historyStore } from "../storage/historyStore";
import type { DocumentTranslationOutput, ParsedDocument } from "../utils/documents";
import { type UseWorkspaceActionsParams, useWorkspaceActions } from "./useWorkspaceActions";

const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider>{children}</I18nProvider>;

function params(overrides: Partial<UseWorkspaceActionsParams>): UseWorkspaceActionsParams {
  return {
    workspace: createWorkspaceState({
      mode: "document",
      sourceLang: "en",
      targetLang: "ja",
      tone: "standard",
      customInstruction: "",
    }),
    dispatch: vi.fn(),
    privateMode: false,
    providers: [],
    activeProvider: null,
    currentTranslationSettings: {
      providerId: "p1",
      modelName: "Model",
      sourceLang: "en",
      targetLang: "ja",
      tone: "standard",
      customInstruction: "",
    },
    isTranslating: false,
    setTranslateError: vi.fn(),
    executeTranslation: vi.fn(async () => {}),
    abortTranslation: vi.fn(),
    markAutoTranslated: vi.fn(),
    resetBackTranslation: vi.fn(),
    parsedDoc: { sourcePreview: "Hello" } as ParsedDocument,
    docOutput: { previewText: "こんにちは" } as DocumentTranslationOutput,
    docAppliedSettings: null,
    docOutputIsPrivate: false,
    isTranslatingDoc: false,
    startDocumentTranslation: vi.fn(),
    setQaError: vi.fn(),
    resetQaState: vi.fn(),
    sendQuestion: vi.fn(async () => {}),
    qaPanelRef: { current: null },
    setHistories: vi.fn(),
    onlyFavorites: false,
    loadHistories: vi.fn(async () => {}),
    setSidebarOpen: vi.fn(),
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("sending a document to the text workspace", () => {
  it.each([
    { docOutputIsPrivate: false, action: "historyRecorded", stored: 1 },
    { docOutputIsPrivate: true, action: "historyKeptInMemory", stored: 0 },
  ])("private output: $docOutputIsPrivate → $action", async (expected) => {
    const store = vi.spyOn(historyStore, "upsertTranslation");
    const props = params({ docOutputIsPrivate: expected.docOutputIsPrivate });
    const { result } = renderHook(() => useWorkspaceActions(props), { wrapper });

    await act(() => result.current.handleSendDocumentToTextWorkspace());

    expect(store).toHaveBeenCalledTimes(expected.stored);
    expect(props.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: expected.action }));
  });
});
