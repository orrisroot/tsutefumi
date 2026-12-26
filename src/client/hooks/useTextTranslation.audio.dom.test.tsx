// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { I18nProvider } from "../i18n";
import type { WorkspaceAction, WorkspaceState } from "../state/workspaceState";
import type { AudioTranscribeRequest, LLMProvider } from "../types";
import { useTextTranslation } from "./useTextTranslation";

vi.mock("../api/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api/client")>();
  return {
    ...original,
    api: { ...original.api, transcribeAudio: vi.fn() },
  };
});

let lastRecorder: FakeMediaRecorder | null = null;

class FakeMediaRecorder {
  static isTypeSupported = (type: string) => type === "audio/webm;codecs=opus";
  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm;codecs=opus";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onerror: (() => void) | null = null;
  onstop: (() => void) | null = null;

  constructor(public stream: MediaStream) {
    lastRecorder = this;
  }

  start() {
    this.state = "recording";
  }

  stop() {
    this.state = "inactive";
    this.onstop?.();
  }
}

const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider>{children}</I18nProvider>;

const provider: LLMProvider = {
  id: "text-local",
  name: "Text Local",
  description: "",
  default_model: "m_default",
  models: [{ id: "m_default", name: "Text", owned_by: "", input: ["text"] }],
  discover_models: false,
  is_default: true,
};

function makeWorkspace(sourceText: string): WorkspaceState {
  return {
    mode: "text",
    sourceLang: "ja",
    targetLang: "en",
    sourceText,
    translatedText: "",
    reasoningText: "",
    tone: "standard",
    customInstruction: "",
    currentHistory: null,
    appliedSettings: null,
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
        speechToTextEnabled: true,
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

let getTracks: ReturnType<typeof vi.fn>;
let getUserMedia: ReturnType<typeof vi.fn>;

class FakeAudioWorkletNode {
  port: { onmessage: ((event: { data: Float32Array }) => void) | null } = { onmessage: null };
  connect = vi.fn();
  disconnect = vi.fn();

  constructor() {
    lastCaptureNode = this;
  }
}

let lastCaptureNode: FakeAudioWorkletNode | null = null;
let addModule: ReturnType<typeof vi.fn>;

class FakeAudioContext {
  sampleRate = 16000;
  destination = {};
  state = "running";
  createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
  audioWorklet = { addModule };
  createGain = vi.fn(() => ({ gain: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() }));
  resume = vi.fn(async () => {});
  close = vi.fn(async () => {});
}

const fakeSockets: FakeWebSocket[] = [];

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = FakeWebSocket.OPEN;
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  readonly sent: unknown[] = [];
  readonly url: string;
  closed = false;

  constructor(url: string) {
    this.url = url;
    fakeSockets.push(this);
  }

  send(data: unknown) {
    this.sent.push(data);
  }

  close() {
    this.closed = true;
    this.readyState = FakeWebSocket.CLOSED;
    const handler = this.onclose;
    this.onclose = null;
    handler?.();
  }

  emitMessage(message: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

let originalWebSocket: PropertyDescriptor | undefined;
let originalAudioContext: PropertyDescriptor | undefined;

beforeEach(() => {
  lastRecorder = null;
  lastCaptureNode = null;
  addModule = vi.fn(async () => {});
  fakeSockets.length = 0;
  getTracks = vi.fn(() => [{ stop: vi.fn() }]);
  getUserMedia = vi.fn(async () => ({ getTracks }) as unknown as MediaStream);
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
  originalWebSocket = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
  originalAudioContext = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (originalWebSocket) Object.defineProperty(globalThis, "WebSocket", originalWebSocket);
  else Reflect.deleteProperty(globalThis, "WebSocket");
  if (originalAudioContext) Object.defineProperty(globalThis, "AudioContext", originalAudioContext);
  else Reflect.deleteProperty(globalThis, "AudioContext");
  vi.clearAllMocks();
});

describe("useTextTranslation voice input", () => {
  it("records from the microphone and appends the transcript to the source text", async () => {
    vi.mocked(api.transcribeAudio).mockResolvedValue({
      transcribed_text: "こんにちは",
    });
    const { hook, sourceTextChanges } = renderTranslation("既存の文章");

    act(() => {
      hook.result.current.toggleAudioRecording();
    });
    await vi.waitFor(() => expect(hook.result.current.isRecordingAudio).toBe(true));
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(lastRecorder).not.toBeNull();

    act(() => {
      lastRecorder?.ondataavailable?.({
        data: new Blob(["audio"], { type: "audio/webm;codecs=opus" }),
      });
    });
    act(() => {
      hook.result.current.toggleAudioRecording();
    });

    await vi.waitFor(() => expect(api.transcribeAudio).toHaveBeenCalled());
    await vi.waitFor(() => expect(sourceTextChanges().at(-1)).toBe("既存の文章\nこんにちは"));
    expect(hook.result.current.isRecordingAudio).toBe(false);
    expect(hook.result.current.isTranscribingAudio).toBe(false);
    expect(getTracks).toHaveBeenCalled();

    const payload = vi.mocked(api.transcribeAudio).mock.calls[0]?.[0] as AudioTranscribeRequest;
    expect(payload).toMatchObject({ source_lang: "ja" });
    expect(payload.audio_data_url.startsWith("data:audio/webm;base64,")).toBe(true);
  });

  it("keeps the source text and shows a localized error when transcription fails", async () => {
    vi.mocked(api.transcribeAudio).mockRejectedValue(
      new Error("The speech-to-text model returned no text."),
    );
    const { hook, sourceTextChanges } = renderTranslation("keep me");

    act(() => {
      hook.result.current.toggleAudioRecording();
    });
    await vi.waitFor(() => expect(hook.result.current.isRecordingAudio).toBe(true));
    act(() => {
      lastRecorder?.ondataavailable?.({
        data: new Blob(["audio"], { type: "audio/webm;codecs=opus" }),
      });
    });
    act(() => {
      hook.result.current.toggleAudioRecording();
    });

    await vi.waitFor(() => expect(api.transcribeAudio).toHaveBeenCalled());
    await vi.waitFor(() => expect(hook.result.current.isTranscribingAudio).toBe(false));
    expect(hook.result.current.translateError).toBeTruthy();
    expect(sourceTextChanges()).toHaveLength(0);
  });

  it("streams microphone PCM over WebSocket and updates the source from live events", async () => {
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("AudioWorkletNode", FakeAudioWorkletNode);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const { hook, sourceTextChanges } = renderTranslation("既存");

    act(() => {
      hook.result.current.toggleAudioRecording();
    });
    await vi.waitFor(() => expect(fakeSockets).toHaveLength(1));
    const socket = fakeSockets[0];
    if (!socket) throw new Error("WebSocket was not created");
    expect(socket.url).toContain("/api/audio/realtime?");
    expect(socket.url).toContain("source_lang=ja");

    act(() => {
      socket.emitMessage({ type: "ready" });
    });
    await vi.waitFor(() => expect(hook.result.current.isRecordingAudio).toBe(true));

    act(() => {
      lastCaptureNode?.port.onmessage?.({ data: new Float32Array(1600).fill(0.5) });
    });
    expect(socket.sent.some((item) => item instanceof Uint8Array)).toBe(true);

    act(() => {
      socket.emitMessage({ type: "partial", text: "こんに", utterance_id: 1 });
    });
    expect(sourceTextChanges().at(-1)).toBe("既存\nこんに");

    act(() => {
      socket.emitMessage({ type: "final", text: "こんにちは", utterance_id: 1 });
    });
    expect(sourceTextChanges().at(-1)).toBe("既存\nこんにちは");

    act(() => {
      // Duplicate/stale events for a finalized utterance must not append again.
      socket.emitMessage({ type: "partial", text: "こんにちは", utterance_id: 1 });
      socket.emitMessage({ type: "final", text: "こんにちは", utterance_id: 1 });
    });
    expect(sourceTextChanges().at(-1)).toBe("既存\nこんにちは");

    act(() => {
      hook.result.current.toggleAudioRecording();
    });
    expect(hook.result.current.isRecordingAudio).toBe(false);
    expect(hook.result.current.isTranscribingAudio).toBe(true);
    expect(socket.sent).toContain(JSON.stringify({ type: "stop" }));

    act(() => {
      socket.emitMessage({ type: "final", text: "世界", utterance_id: 2 });
      socket.emitMessage({ type: "done" });
    });
    await vi.waitFor(() => expect(hook.result.current.isTranscribingAudio).toBe(false));
    expect(sourceTextChanges().at(-1)).toBe("既存\nこんにちは世界");
    expect(socket.closed).toBe(true);
  });

  /** Starts live voice input and returns its socket once the microphone is on. */
  async function startLive(sourceText: string) {
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("AudioWorkletNode", FakeAudioWorkletNode);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const rendered = renderTranslation(sourceText);
    const { hook } = rendered;
    act(() => {
      hook.result.current.toggleAudioRecording();
    });
    await vi.waitFor(() => expect(fakeSockets).toHaveLength(1));
    const socket = fakeSockets[0];
    if (!socket) throw new Error("WebSocket was not created");
    act(() => socket.emitMessage({ type: "ready" }));
    await vi.waitFor(() => expect(hook.result.current.isRecordingAudio).toBe(true));
    return { ...rendered, socket };
  }

  it("stops recording and writes nothing more once the workspace is replaced", async () => {
    const stop = vi.fn();
    getTracks = vi.fn(() => [{ stop }]);
    const { hook, sourceTextChanges, socket } = await startLive("ABC");
    const handleMessage = socket.onmessage;
    act(() => socket.emitMessage({ type: "partial", text: "途中", utterance_id: 1 }));
    expect(sourceTextChanges()).toEqual(["ABC\n途中"]);

    // New, clear and opening a history record all call this
    act(() => hook.result.current.abortTranslation());
    expect(hook.result.current.isRecordingAudio).toBe(false);
    expect(hook.result.current.isTranscribingAudio).toBe(false);
    expect(stop).toHaveBeenCalled();
    expect(socket.closed).toBe(true);

    act(() => {
      handleMessage?.({
        data: JSON.stringify({ type: "final", text: "途中です", utterance_id: 1 }),
      });
    });
    expect(sourceTextChanges()).toHaveLength(1);
    expect(hook.result.current.translateError).toBeNull();
  });

  it("drops a recorded clip that is still being transcribed", async () => {
    let finish: (value: Awaited<ReturnType<typeof api.transcribeAudio>>) => void = () => {};
    vi.mocked(api.transcribeAudio).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { hook, sourceTextChanges } = renderTranslation("ABC");
    act(() => hook.result.current.toggleAudioRecording());
    await vi.waitFor(() => expect(hook.result.current.isRecordingAudio).toBe(true));
    act(() => lastRecorder?.ondataavailable?.({ data: new Blob(["audio"]) }));
    act(() => hook.result.current.toggleAudioRecording());
    await vi.waitFor(() => expect(api.transcribeAudio).toHaveBeenCalled());

    act(() => hook.result.current.abortTranslation());
    expect(hook.result.current.isTranscribingAudio).toBe(false);
    await act(async () => finish({ transcribed_text: "遅い結果" }));
    expect(sourceTextChanges()).toHaveLength(0);
  });

  it("cancels a start that still waits for the microphone without hurting the next one", async () => {
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("AudioWorkletNode", FakeAudioWorkletNode);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const grants: Array<(stream: MediaStream) => void> = [];
    getUserMedia.mockImplementation(
      () =>
        new Promise<MediaStream>((resolve) => {
          grants.push(resolve);
        }),
    );
    const { hook } = renderTranslation("");
    const toggle = () => act(() => hook.result.current.toggleAudioRecording());

    toggle();
    await vi.waitFor(() => expect(grants).toHaveLength(1));
    expect(hook.result.current.isStartingAudio).toBe(true);
    toggle();
    expect(hook.result.current.isStartingAudio).toBe(false);
    toggle();
    await vi.waitFor(() => expect(grants).toHaveLength(2));

    const streamWith = (stop: () => void) =>
      ({ getTracks: () => [{ stop }] }) as unknown as MediaStream;
    const stopFirst = vi.fn();
    const stopSecond = vi.fn();
    await act(async () => grants[1]?.(streamWith(stopSecond)));
    await vi.waitFor(() => expect(fakeSockets).toHaveLength(1));
    await act(async () => grants[0]?.(streamWith(stopFirst)));
    expect(stopFirst).toHaveBeenCalled();

    act(() => fakeSockets[0]?.emitMessage({ type: "ready" }));
    await vi.waitFor(() => expect(hook.result.current.isRecordingAudio).toBe(true));
    expect(stopSecond).not.toHaveBeenCalled();
    expect(fakeSockets[0]?.closed).toBe(false);
  });

  it("keeps the tentative text when its final transcript fails or the connection drops", async () => {
    const { hook, sourceTextChanges, socket } = await startLive("");
    act(() => {
      socket.emitMessage({ type: "partial", text: "最初の文。", utterance_id: 1 });
      socket.emitMessage({ type: "error", message: "failed", utterance_id: 1 });
    });
    expect(hook.result.current.translateError).toBeTruthy();
    act(() => socket.emitMessage({ type: "partial", text: "次の文", utterance_id: 2 }));
    expect(sourceTextChanges().at(-1)).toBe("最初の文。次の文");

    act(() => socket.close());
    expect(sourceTextChanges().at(-1)).toBe("最初の文。次の文");
    expect(hook.result.current.isRecordingAudio).toBe(false);
  });

  it("waits for a slow final transcript as long as the server shows signs of life", async () => {
    const { hook, sourceTextChanges, socket } = await startLive("");
    act(() => socket.emitMessage({ type: "partial", text: "暫定", utterance_id: 1 }));
    vi.useFakeTimers();
    try {
      act(() => hook.result.current.toggleAudioRecording());
      for (let i = 0; i < 8; i++) {
        act(() => {
          vi.advanceTimersByTime(15_000);
          socket.emitMessage({ type: "heartbeat" });
        });
      }
      expect(hook.result.current.isTranscribingAudio).toBe(true);
      expect(hook.result.current.translateError).toBeNull();

      act(() => vi.advanceTimersByTime(45_000));
      expect(hook.result.current.isTranscribingAudio).toBe(false);
      expect(hook.result.current.translateError).toBeTruthy();
      expect(sourceTextChanges().at(-1)).toBe("暫定");
    } finally {
      vi.useRealTimers();
    }
  });

  it("finishes the recording when the microphone goes away", async () => {
    const track: { stop: () => void; onended?: () => void } = { stop: vi.fn() };
    getTracks = vi.fn(() => [track]);
    const { hook, socket } = await startLive("");
    act(() => track.onended?.());
    expect(hook.result.current.isRecordingAudio).toBe(false);
    expect(socket.sent).toContain(JSON.stringify({ type: "stop" }));
  });

  it("releases the microphone and reports it when the capture code cannot be loaded", async () => {
    const stop = vi.fn();
    getTracks = vi.fn(() => [{ stop }]);
    addModule.mockRejectedValue(new Error("blocked"));
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("AudioWorkletNode", FakeAudioWorkletNode);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const { hook } = renderTranslation("ABC");
    act(() => hook.result.current.toggleAudioRecording());
    await vi.waitFor(() => expect(hook.result.current.translateError).toBeTruthy());
    expect(hook.result.current.isStartingAudio).toBe(false);
    expect(stop).toHaveBeenCalled();
    expect(fakeSockets).toHaveLength(0);
  });

  it("records a clip instead where the browser has no AudioWorklet", async () => {
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("AudioWorkletNode", undefined);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const { hook } = renderTranslation("");
    act(() => hook.result.current.toggleAudioRecording());
    await vi.waitFor(() => expect(hook.result.current.isRecordingAudio).toBe(true));
    expect(lastRecorder).not.toBeNull();
    expect(fakeSockets).toHaveLength(0);
  });
});
