// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { I18nProvider } from "../i18n";
import type { WorkspaceAction, WorkspaceState } from "../state/workspaceState";
import type {
  ImageTranscribeStreamEvent,
  ImageTranscribeStreamRequest,
  LLMProvider,
} from "../types";
import { useTextTranslation } from "./useTextTranslation";

const resizeImageToDataUrl = vi.fn();

vi.mock("../utils/image", async (importOriginal) => {
  const original = await importOriginal<typeof import("../utils/image")>();
  return {
    ...original,
    resizeImageToDataUrl: (...args: unknown[]) => resizeImageToDataUrl(...args),
  };
});

vi.mock("../api/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api/client")>();
  return {
    ...original,
    api: { ...original.api, streamImageTranscribe: vi.fn() },
  };
});

const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider>{children}</I18nProvider>;

const provider: LLMProvider = {
  id: "vision-local",
  name: "Vision Local",
  description: "",
  default_model: "m_default",
  models: [{ id: "m_default", name: "Vision", owned_by: "", input: ["text", "image"] }],
  discover_models: false,
  is_default: true,
};

function makeWorkspace(sourceText: string): WorkspaceState {
  return {
    mode: "text",
    sourceLang: "auto",
    targetLang: "ja",
    sourceText,
    translatedText: "",
    reasoningText: "",
    tone: "standard",
    customInstruction: "",
    currentHistory: null,
    appliedSettings: null,
  };
}

type Emit = (event: ImageTranscribeStreamEvent) => void;

/** A stream that stays open until the test ends it (or the request is aborted). */
function heldStream() {
  let emit: Emit = () => {};
  let finish: () => void = () => {};
  // `api.streamImageTranscribe(payload, onEvent, signal)` is the mocked call shape
  const request = vi.fn(
    (
      _payload: ImageTranscribeStreamRequest,
      onEvent: Emit,
      signal?: AbortSignal,
      _idleTimeoutMs?: number,
    ) => {
      emit = onEvent;
      return new Promise<void>((resolve) => {
        finish = resolve;
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
    },
  );
  return {
    request,
    /** Sends the done event and ends the stream. */
    complete(text: string) {
      emit({
        type: "done",
        result: {
          provider_id: "vision-local",
          provider_name: "Vision Local",
          model_name: "Vision",
          transcribed_text: text,
          reasoning_text: "",
        },
      });
      finish();
    },
    /** Sends an error event and ends the stream. */
    fail(message: string) {
      emit({ type: "error", message, code: "empty_response" });
      finish();
    },
  };
}

function renderTranslation(sourceText: string) {
  const dispatch = vi.fn<(action: WorkspaceAction) => void>();
  const hook = renderHook(
    () =>
      useTextTranslation({
        workspace: makeWorkspace(sourceText),
        dispatch,
        activeProvider: provider,
        selectedModel: "m_default",
        privateMode: true,
        onResetBackTranslation: () => {},
        onResetQaState: () => {},
        onRefreshHistories: () => {},
      }),
    { wrapper },
  );
  const sourceTextChanges = () =>
    dispatch.mock.calls
      .map(([action]) => action)
      .filter(
        (action): action is Extract<WorkspaceAction, { type: "sourceTextChanged" }> =>
          action.type === "sourceTextChanged",
      )
      .map((action) => action.text);
  return { hook, dispatch, sourceTextChanges };
}

// Vitest exposes no globals, so Testing Library cannot register its own cleanup
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

beforeEach(() => {
  resizeImageToDataUrl.mockResolvedValue({
    dataUrl: "data:image/jpeg;base64,AAAA",
    previewUrl: "blob:preview",
    width: 100,
    height: 50,
  });
  URL.createObjectURL = vi.fn(() => "blob:preview") as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn() as typeof URL.revokeObjectURL;
});

describe("useTextTranslation image transcription", () => {
  it("streams the transcription into the source text and keeps it on completion", async () => {
    const stream = heldStream();
    vi.mocked(api.streamImageTranscribe).mockImplementation(stream.request);
    const { hook, sourceTextChanges } = renderTranslation("old text");

    let pending!: Promise<void>;
    act(() => {
      pending = hook.result.current.transcribeImage(
        new File(["x"], "shot.png", { type: "image/png" }),
      );
    });
    await vi.waitFor(() => expect(stream.request).toHaveBeenCalled());
    await act(async () => {
      stream.complete("extracted text");
      await pending;
    });

    expect(sourceTextChanges()).toContain("extracted text");
    expect(sourceTextChanges().at(-1)).toBe("extracted text");
    expect(hook.result.current.isTranscribingImage).toBe(false);
    expect(vi.mocked(api.streamImageTranscribe).mock.calls[0]?.[0]).toMatchObject({
      provider_id: "vision-local",
      model: "m_default",
      image_data_url: "data:image/jpeg;base64,AAAA",
    });
  });

  it("restores the previous source text when transcription fails", async () => {
    const stream = heldStream();
    vi.mocked(api.streamImageTranscribe).mockImplementation(stream.request);
    const { hook, sourceTextChanges } = renderTranslation("keep me");

    let pending!: Promise<void>;
    act(() => {
      pending = hook.result.current.transcribeImage(
        new File(["x"], "shot.png", { type: "image/png" }),
      );
    });
    await vi.waitFor(() => expect(stream.request).toHaveBeenCalled());
    await act(async () => {
      stream.fail("The model returned no text for this image.");
      await pending;
    });

    expect(sourceTextChanges().at(-1)).toBe("keep me");
    expect(hook.result.current.translateError).toBeTruthy();
    expect(hook.result.current.isTranscribingImage).toBe(false);
  });

  it("restores the previous source text without an error banner when aborted", async () => {
    const stream = heldStream();
    vi.mocked(api.streamImageTranscribe).mockImplementation(stream.request);
    const { hook, dispatch, sourceTextChanges } = renderTranslation("original");

    let pending!: Promise<void>;
    act(() => {
      pending = hook.result.current.transcribeImage(
        new File(["x"], "shot.png", { type: "image/png" }),
      );
    });
    await vi.waitFor(() => expect(stream.request).toHaveBeenCalled());

    // New, clear and opening a history record call this, then put their own text in place
    act(() => hook.result.current.abortTranslation());
    expect(stream.request.mock.calls[0]?.[2]?.aborted).toBe(true);
    expect(sourceTextChanges().at(-1)).toBe("original");
    expect(hook.result.current.isTranscribingImage).toBe(false);
    expect(hook.result.current.imagePreviewUrl).toBeNull();

    // So nothing may be written once the aborted request has wound down
    const written = dispatch.mock.calls.length;
    await act(async () => {
      stream.complete("too late");
      await pending;
    });
    expect(dispatch.mock.calls).toHaveLength(written);
    expect(hook.result.current.translateError).toBeNull();
  });

  it("is busy from the start, so a second image cannot begin while the first is resized", async () => {
    const stream = heldStream();
    vi.mocked(api.streamImageTranscribe).mockImplementation(stream.request);
    let finishResize: (value: unknown) => void = () => {};
    resizeImageToDataUrl.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishResize = resolve;
        }),
    );
    const { hook } = renderTranslation("");
    const image = new File(["x"], "shot.png", { type: "image/png" });

    act(() => {
      void hook.result.current.transcribeImage(image);
      void hook.result.current.transcribeImage(image);
    });
    expect(hook.result.current.isTranscribingImage).toBe(true);
    expect(resizeImageToDataUrl).toHaveBeenCalledTimes(1);

    // Cleared before the resized image is ready: it must not be sent
    act(() => hook.result.current.abortTranslation());
    await act(async () => finishResize({ dataUrl: "data:,", previewUrl: "blob:late" }));
    expect(stream.request).not.toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:late");
    expect(hook.result.current.isTranscribingImage).toBe(false);
  });

  it("can start again after an image that could not be read", async () => {
    resizeImageToDataUrl.mockRejectedValueOnce(new Error("broken"));
    const { hook, sourceTextChanges } = renderTranslation("keep me");
    const image = new File(["x"], "shot.png", { type: "image/png" });
    await act(async () => hook.result.current.transcribeImage(image));
    expect(hook.result.current.translateError).toBeTruthy();
    expect(hook.result.current.isTranscribingImage).toBe(false);
    expect(sourceTextChanges()).toHaveLength(0);

    const stream = heldStream();
    vi.mocked(api.streamImageTranscribe).mockImplementation(stream.request);
    act(() => {
      void hook.result.current.transcribeImage(image);
    });
    await vi.waitFor(() => expect(stream.request).toHaveBeenCalled());
    expect(hook.result.current.translateError).toBeNull();
  });
});
