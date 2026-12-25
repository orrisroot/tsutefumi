// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { I18nProvider } from "../i18n";
import type { LLMProvider } from "../types";
import { useBackTranslation } from "./useBackTranslation";

vi.mock("../api/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api/client")>();
  return { ...original, api: { ...original.api, streamTranslate: vi.fn() } };
});

const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider>{children}</I18nProvider>;

const provider: LLMProvider = {
  id: "local",
  name: "Local",
  description: "",
  default_model: "m",
  models: [{ id: "m", name: "M", owned_by: "" }],
  discover_models: false,
  is_default: true,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useBackTranslation", () => {
  it("starts over when a panel closed halfway is opened again", async () => {
    vi.mocked(api.streamTranslate).mockImplementation(async (_payload, onEvent, signal) => {
      onEvent({ type: "content", delta: "途中まで" });
      await new Promise<void>((resolve) => {
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
    });
    const { result } = renderHook(
      () =>
        useBackTranslation({
          translatedText: "The whole translation.",
          sourceText: "翻訳全体。",
          sourceLang: "ja",
          targetLang: "en",
          activeProvider: provider,
          selectedModel: "m",
        }),
      { wrapper },
    );

    act(() => result.current.toggleBackTranslate());
    await vi.waitFor(() => expect(result.current.backTranslatedText).toBe("途中まで"));
    await act(async () => result.current.toggleBackTranslate());
    expect(result.current.backTranslateOpen).toBe(false);
    expect(result.current.isBackTranslating).toBe(false);

    act(() => result.current.toggleBackTranslate());
    await vi.waitFor(() => expect(api.streamTranslate).toHaveBeenCalledTimes(2));
  });
});
