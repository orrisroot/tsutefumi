// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { I18nProvider } from "../i18n";
import type { LLMProvider } from "../types";
import { STORAGE_KEYS } from "../utils/preferences";
import {
  type UseDocumentTranslationParams,
  useDocumentTranslation,
} from "./useDocumentTranslation";

const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider>{children}</I18nProvider>;

const PROVIDER: LLMProvider = {
  id: "p1",
  name: "Provider",
  description: "",
  default_model: "m1",
  models: [],
  discover_models: false,
  is_default: true,
};

/** A plain-text document long enough to be translated in several chunks. */
function makeFile(): File {
  const text = Array.from(
    { length: 6 },
    (_, i) => `Paragraph ${i + 1}. ${"Lorem ipsum dolor sit amet. ".repeat(60)}`,
  ).join("\n\n");
  return new File([text], "notes.txt", { type: "text/plain" });
}

/** Translates each chunk, failing every request after the first `failAfter`. */
function mockTranslate(options: { failAfter: number }) {
  let calls = 0;
  return vi.spyOn(api, "streamTranslate").mockImplementation(async (payload, onEvent) => {
    calls += 1;
    if (calls > options.failAfter) {
      onEvent({ type: "error", message: "upstream failed" });
      return;
    }
    onEvent({
      type: "done",
      result: {
        provider_id: "p1",
        provider_name: "Provider",
        model_name: "Model",
        reasoning_text: "",
        translated_text: `T[${payload.source_text.slice(0, 12)}]`,
      },
    });
  });
}

const SETTINGS: UseDocumentTranslationParams = {
  activeProvider: PROVIDER,
  selectedModel: "m1",
  selectedModelDisplayName: "Model",
  sourceLang: "en",
  targetLang: "ja",
  selectedTone: "standard",
  customInstruction: "",
};

async function renderWithDocument() {
  const rendered = renderHook(
    (props: UseDocumentTranslationParams) => useDocumentTranslation(props),
    { initialProps: SETTINGS, wrapper },
  );
  await act(() => rendered.result.current.selectDocumentFile(makeFile()));
  expect(rendered.result.current.parsedDoc?.chunks.length).toBeGreaterThan(2);
  return rendered;
}

/** Renders the hook with a document whose first two chunks were translated before a failure. */
async function renderWithSavedProgress() {
  const rendered = await renderWithDocument();
  const translate = mockTranslate({ failAfter: 2 });
  await act(() => rendered.result.current.translateDocument());
  expect(rendered.result.current.resumableChunks).toBe(2);
  translate.mockRestore();
  return rendered;
}

beforeEach(() => {
  localStorage.setItem(STORAGE_KEYS.locale, "en");
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useDocumentTranslation starting over", () => {
  it("translates at once when no progress is saved", async () => {
    const { result } = await renderWithDocument();
    const translate = mockTranslate({ failAfter: Number.POSITIVE_INFINITY });

    act(() => result.current.startDocumentTranslation());

    expect(result.current.restartPending).toBe(false);
    await waitFor(() => expect(result.current.docOutput).not.toBeNull());
    expect(translate).toHaveBeenCalled();
  });

  it("waits for a confirmation before discarding saved progress", async () => {
    const { result } = await renderWithSavedProgress();
    const translate = mockTranslate({ failAfter: Number.POSITIVE_INFINITY });

    act(() => result.current.startDocumentTranslation());
    expect(result.current.restartPending).toBe(true);
    expect(translate).not.toHaveBeenCalled();
    expect(result.current.resumableChunks).toBe(2);

    act(() => result.current.confirmRestart());
    expect(result.current.restartPending).toBe(false);
    await waitFor(() => expect(result.current.docOutput).not.toBeNull());
    // Started from the first chunk, not resumed
    expect(translate.mock.calls.length).toBe(result.current.parsedDoc?.chunks.length);
    expect(result.current.resumableChunks).toBe(0);
  });

  it("keeps the progress when the user cancels", async () => {
    const { result } = await renderWithSavedProgress();
    const translate = mockTranslate({ failAfter: Number.POSITIVE_INFINITY });

    act(() => result.current.startDocumentTranslation());
    act(() => result.current.cancelRestart());

    expect(result.current.restartPending).toBe(false);
    expect(result.current.resumableChunks).toBe(2);
    expect(translate).not.toHaveBeenCalled();
  });

  it("drops the question once the progress is discarded another way", async () => {
    const { result } = await renderWithSavedProgress();

    act(() => result.current.startDocumentTranslation());
    act(() => result.current.discardCheckpoint());

    expect(result.current.restartPending).toBe(false);
    expect(result.current.resumableChunks).toBe(0);
  });

  it("does not ask again when the progress comes back into view", async () => {
    const { result, rerender } = await renderWithSavedProgress();
    act(() => result.current.startDocumentTranslation());

    // Other settings have no saved progress; going back to these brings it back
    rerender({ ...SETTINGS, selectedTone: "casual" });
    expect(result.current.resumableChunks).toBe(0);
    rerender(SETTINGS);

    expect(result.current.resumableChunks).toBe(2);
    expect(result.current.restartPending).toBe(false);
  });
});

describe("useDocumentTranslation in Private Mode", () => {
  it("keeps the output private after the mode is switched off", async () => {
    const { result, rerender } = await renderWithDocument();
    mockTranslate({ failAfter: Number.POSITIVE_INFINITY });

    rerender({ ...SETTINGS, privateMode: true });
    await act(() => result.current.translateDocument());
    rerender(SETTINGS);
    expect(result.current.docOutput).not.toBeNull();
    expect(result.current.docOutputIsPrivate).toBe(true);

    await act(() => result.current.translateDocument());
    expect(result.current.docOutputIsPrivate).toBe(false);
  });
});
