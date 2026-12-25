// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { SpeechServices } from "../types";
import { STORAGE_KEYS } from "../utils/preferences";
import { useSpeechServices } from "./useSpeechServices";

vi.mock("../api/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api/client")>();
  return { ...original, api: { ...original.api, getSpeechServices: vi.fn() } };
});

const SERVICES: SpeechServices = {
  stt: { name: "Whisper Server" },
  tts: {
    name: "Voice Server",
    streaming: false,
    voices: [
      { id: "vivian", name: "Vivian" },
      { id: "ryan", name: "Ryan" },
    ],
  },
};

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(api.getSpeechServices).mockResolvedValue(SERVICES);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function renderLoaded() {
  const { result } = renderHook(() => useSpeechServices());
  expect(result.current).toMatchObject({ stt: null, tts: null, voiceId: "" });
  await vi.waitFor(() => expect(result.current.tts).not.toBeNull());
  return result;
}

describe("useSpeechServices", () => {
  it("starts with the default voice and remembers the chosen one", async () => {
    const first = await renderLoaded();
    expect(first.current.voiceId).toBe("vivian");
    act(() => first.current.selectVoice("ryan"));
    expect(first.current.voiceId).toBe("ryan");
    cleanup();
    expect((await renderLoaded()).current.voiceId).toBe("ryan");
  });

  it("returns to the default when the chosen voice is no longer offered", async () => {
    window.localStorage.setItem(STORAGE_KEYS.speechVoice, "removed");
    expect((await renderLoaded()).current.voiceId).toBe("vivian");
  });

  it("leaves speech off when the services cannot be loaded", async () => {
    vi.mocked(api.getSpeechServices).mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() => useSpeechServices());
    await act(async () => {});
    expect(result.current).toMatchObject({ stt: null, tts: null, voiceId: "" });
  });
});
