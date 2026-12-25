import { useCallback, useEffect, useRef, useState } from "react";
import {
  MAX_AUDIO_BYTES,
  MAX_RECORDING_SECONDS,
  MAX_SOURCE_TEXT_CHARS,
} from "../../shared/constants.ts";
import { api, resolveAudioRealtimeUrl } from "../api/client";
import { releaseAbortController, replaceAbortController, runLlmStream } from "../api/llmStream";
import { useI18n } from "../i18n";
import { localizeApiError, localizeApiMessage } from "../i18n/apiErrors";
import type { WorkspaceAction, WorkspaceState } from "../state/workspaceState";
import { historyWriterFor } from "../storage/historyWriter";
import type {
  ImageTranscribeStreamResult,
  LLMProvider,
  PromptGlossaryEntry,
  PromptPreferenceRule,
  TranslateStreamResult,
} from "../types";
import {
  appendTranscriptToSource,
  blobToAudioDataUrl,
  getAudioContextConstructor,
  isAudioRecordingSupported,
  isLiveAudioRecordingSupported,
  joinSpeechText,
  type PcmCapture,
  pickAudioRecorderMimeType,
  startPcmCapture,
} from "../utils/audio";
import {
  AUTO_TRANSLATE_DEBOUNCE_MS,
  buildAutoTranslateSignature,
  loadAutoTranslatePreference,
  saveAutoTranslatePreference,
  shouldScheduleAutoTranslate,
} from "../utils/autoTranslate";
import { ImageProcessingError, resizeImageToDataUrl } from "../utils/image";
import { buildPersonalizationSignature } from "../utils/personalizationPrompt";
import { normalizeTonePreset } from "../utils/translationSettings";
import { usePrivateModeTracker } from "./usePrivateModeTracker";

/**
 * How long to wait after Stop without hearing from the server. It sends a heartbeat every 15
 * seconds while it still transcribes, however long that takes, so this means it is gone.
 */
const LIVE_FINISH_TIMEOUT_MS = 45_000;

export interface UseTextTranslationParams {
  workspace: WorkspaceState;
  dispatch: React.Dispatch<WorkspaceAction>;
  activeProvider: LLMProvider | null;
  /** Whether the backend has a speech-to-text service for voice input. */
  speechToTextEnabled?: boolean;
  selectedModel: string;
  resolvePreferences?: (params: {
    sourceLang: string;
    targetLang: string;
    sourceText: string;
    tone: string;
  }) => PromptPreferenceRule[];
  resolveGlossary?: (params: {
    sourceLang: string;
    targetLang: string;
    sourceText: string;
    tone: string;
  }) => PromptGlossaryEntry[];
  privateMode?: boolean;
  onResetBackTranslation: () => void;
  onResetQaState: () => void;
  onRefreshHistories: () => void;
}

export interface ExecuteTranslationOptions {
  tone?: string;
  customInstruction?: string;
  usePreviousTranslation?: boolean;
  saveAsNew?: boolean;
}

export function useTextTranslation({
  workspace,
  dispatch,
  activeProvider,
  speechToTextEnabled = false,
  selectedModel,
  resolvePreferences,
  resolveGlossary,
  privateMode = false,
  onResetBackTranslation,
  onResetQaState,
  onRefreshHistories,
}: UseTextTranslationParams) {
  const { messages } = useI18n();
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const {
    mode: workspaceMode,
    sourceLang,
    targetLang,
    sourceText,
    translatedText,
    tone: selectedTone,
    customInstruction,
    currentHistory,
  } = workspace;

  const [isTranslating, setIsTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [autoTranslate, setAutoTranslate] = useState<boolean>(() => loadAutoTranslatePreference());
  const [isSourceComposing, setIsSourceComposing] = useState(false);
  const [isAutoTranslatePending, setIsAutoTranslatePending] = useState(false);
  const [isTranscribingImage, setIsTranscribingImage] = useState(false);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [isStartingAudio, setIsStartingAudio] = useState(false);
  const [isRecordingAudio, setIsRecordingAudio] = useState(false);
  const [isTranscribingAudio, setIsTranscribingAudio] = useState(false);
  const audioRecordingSupported = isAudioRecordingSupported();

  const translateAbortRef = useRef<AbortController | null>(null);
  /** The image transcription in progress, from choosing the file until its text is in place. */
  const imageJobRef = useRef<{ controller: AbortController; previousSourceText: string } | null>(
    null,
  );
  const imagePreviewUrlRef = useRef<string | null>(null);
  const sourceTextRef = useRef(sourceText);
  sourceTextRef.current = sourceText;
  const sourceLangRef = useRef(sourceLang);
  sourceLangRef.current = sourceLang;
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioTranscribeAbortRef = useRef<AbortController | null>(null);
  const recordingGenerationRef = useRef(0);
  const audioStartPendingRef = useRef(false);
  const liveWsRef = useRef<WebSocket | null>(null);
  const livePendingWsRef = useRef<WebSocket | null>(null);
  const liveConnectCancelRef = useRef<(() => void) | null>(null);
  const liveCaptureRef = useRef<PcmCapture | null>(null);
  const liveAudioContextRef = useRef<AudioContext | null>(null);
  const liveStreamRef = useRef<MediaStream | null>(null);
  const liveBaseTextRef = useRef("");
  const liveCommittedTextRef = useRef("");
  const livePartialTextRef = useRef("");
  const liveLastFinalUtteranceIdRef = useRef(0);
  const livePartialUtteranceIdRef = useRef(0);
  const liveStoppingRef = useRef(false);
  const liveServerErrorShownRef = useRef(false);
  const liveSessionIdRef = useRef(0);
  const liveStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAutoTranslatedSigRef = useRef("");
  const { startPrivateWork } = usePrivateModeTracker(privateMode);
  // The translation and history change on every streamed frame. Reading them through refs keeps
  // executeTranslation, and every handler built on it, stable while a response streams.
  const translatedTextRef = useRef(translatedText);
  translatedTextRef.current = translatedText;
  const currentHistoryRef = useRef(currentHistory);
  currentHistoryRef.current = currentHistory;

  useEffect(() => {
    return () => {
      translateAbortRef.current?.abort();
      translateAbortRef.current = null;
      imageJobRef.current?.controller.abort();
      imageJobRef.current = null;
      if (imagePreviewUrlRef.current) {
        URL.revokeObjectURL(imagePreviewUrlRef.current);
        imagePreviewUrlRef.current = null;
      }
    };
  }, []);

  const clearImagePreview = useCallback(() => {
    if (imagePreviewUrlRef.current) {
      URL.revokeObjectURL(imagePreviewUrlRef.current);
      imagePreviewUrlRef.current = null;
    }
    setImagePreviewUrl(null);
  }, []);

  const setAudioStarting = useCallback((starting: boolean) => {
    audioStartPendingRef.current = starting;
    setIsStartingAudio(starting);
  }, []);

  const updateLiveSourceText = useCallback(() => {
    const transcript = joinSpeechText(liveCommittedTextRef.current, livePartialTextRef.current);
    const next = transcript
      ? appendTranscriptToSource(liveBaseTextRef.current, transcript)
      : liveBaseTextRef.current;
    dispatch({ type: "sourceTextChanged", text: next });
  }, [dispatch]);

  /** Keeps the tentative text of an utterance whose final transcript will not arrive. */
  const commitLivePartial = useCallback(() => {
    liveCommittedTextRef.current = joinSpeechText(
      liveCommittedTextRef.current,
      livePartialTextRef.current,
    );
    livePartialTextRef.current = "";
    livePartialUtteranceIdRef.current = 0;
    updateLiveSourceText();
  }, [updateLiveSourceText]);

  const stopLiveCapture = useCallback(() => {
    liveCaptureRef.current?.stop();
    liveCaptureRef.current = null;
    const stream = liveStreamRef.current;
    liveStreamRef.current = null;
    stream?.getTracks().forEach((track) => {
      track.stop();
    });
    const context = liveAudioContextRef.current;
    liveAudioContextRef.current = null;
    if (context) {
      void context.close().catch(() => {});
    }
  }, []);

  const releaseLiveMedia = useCallback(() => {
    if (liveStopTimerRef.current !== null) {
      clearTimeout(liveStopTimerRef.current);
      liveStopTimerRef.current = null;
    }
    liveConnectCancelRef.current?.();
    liveConnectCancelRef.current = null;
    const pendingSocket = livePendingWsRef.current;
    livePendingWsRef.current = null;
    const activeSocket = liveWsRef.current;
    liveWsRef.current = null;
    for (const socket of [pendingSocket, activeSocket]) {
      if (!socket) continue;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close();
      } catch {
        // Ignore socket close errors during cleanup
      }
    }
    stopLiveCapture();
  }, [stopLiveCapture]);

  const cleanupLiveSession = useCallback(
    (sessionId: number) => {
      if (liveSessionIdRef.current !== sessionId) return;
      releaseLiveMedia();
      liveStoppingRef.current = false;
      setIsRecordingAudio(false);
      setIsTranscribingAudio(false);
    },
    [releaseLiveMedia],
  );

  /**
   * Drop any voice input, whether starting, recording or being transcribed, and release the
   * microphone. Nothing more of it reaches the source text.
   */
  const cancelAudioInput = useCallback(() => {
    liveSessionIdRef.current += 1;
    releaseLiveMedia();
    liveStoppingRef.current = false;

    recordingGenerationRef.current += 1;
    if (recordingTimerRef.current !== null) {
      clearTimeout(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onerror = null;
      recorder.onstop = null;
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // Ignore cleanup errors from an already stopped recorder
        }
      }
    }
    mediaStreamRef.current?.getTracks().forEach((track) => {
      track.stop();
    });
    mediaStreamRef.current = null;
    recordedChunksRef.current = [];
    audioTranscribeAbortRef.current?.abort();
    audioTranscribeAbortRef.current = null;

    setAudioStarting(false);
    setIsRecordingAudio(false);
    setIsTranscribingAudio(false);
  }, [releaseLiveMedia, setAudioStarting]);

  useEffect(() => cancelAudioInput, [cancelAudioInput]);

  /**
   * Stop transcribing an image and put back the text it was replacing. This happens right away,
   * so a caller that replaces the workspace next has the last word.
   */
  const cancelImageTranscription = useCallback(() => {
    const job = imageJobRef.current;
    if (!job) return;
    imageJobRef.current = null;
    job.controller.abort();
    clearImagePreview();
    setIsTranscribingImage(false);
    dispatch({ type: "sourceTextChanged", text: job.previousSourceText });
  }, [clearImagePreview, dispatch]);

  /** Stop the work in progress that would still write to a workspace being replaced. */
  const abortTranslation = useCallback(() => {
    translateAbortRef.current?.abort();
    translateAbortRef.current = null;
    setIsTranslating(false);
    setIsAutoTranslatePending(false);
    cancelImageTranscription();
    cancelAudioInput();
  }, [cancelAudioInput, cancelImageTranscription]);

  /**
   * Transcribe an image (paste/drop/file) with the selected vision-capable model and stream the
   * result into the source pane, reusing the normal text workflow for translation afterwards.
   * The previous source text is restored when transcription fails.
   */
  const transcribeImage = useCallback(
    async (file: File) => {
      if (isTranslating || imageJobRef.current) return;
      // Voice input writes to the source text too
      if (isStartingAudio || isRecordingAudio || isTranscribingAudio) return;
      if (!activeProvider) {
        setTranslateError(messagesRef.current.app.noProvidersTranslateError);
        return;
      }

      const previousSourceText = sourceText;
      const job = { controller: new AbortController(), previousSourceText };
      imageJobRef.current = job;
      // Resizing a large image takes a moment; text typed meanwhile would be lost
      setIsTranscribingImage(true);
      setTranslateError(null);

      let resized: Awaited<ReturnType<typeof resizeImageToDataUrl>>;
      try {
        resized = await resizeImageToDataUrl(file);
      } catch (err) {
        if (imageJobRef.current !== job) return;
        imageJobRef.current = null;
        setIsTranscribingImage(false);
        const workspaceMessages = messagesRef.current.workspace;
        const message =
          err instanceof ImageProcessingError
            ? err.code === "unsupported_type"
              ? workspaceMessages.imageErrorUnsupportedType
              : err.code === "too_large"
                ? workspaceMessages.imageErrorTooLarge
                : workspaceMessages.imageErrorDecodeFailed
            : workspaceMessages.imageTranscribeErrorFallback;
        setTranslateError(message);
        return;
      }

      if (imageJobRef.current !== job) {
        URL.revokeObjectURL(resized.previewUrl);
        return;
      }

      clearImagePreview();
      imagePreviewUrlRef.current = resized.previewUrl;
      setImagePreviewUrl(resized.previewUrl);

      const outcome = await runLlmStream<ImageTranscribeStreamResult>({
        request: (onEvent, signal) =>
          api.streamImageTranscribe(
            {
              provider_id: activeProvider.id,
              model: selectedModel || activeProvider.default_model,
              image_data_url: resized.dataUrl,
            },
            onEvent,
            signal,
          ),
        signal: job.controller.signal,
        onProgress: ({ content }) => {
          dispatch({
            type: "sourceTextChanged",
            text: content.slice(0, MAX_SOURCE_TEXT_CHARS),
          });
        },
        fallbackMessage: messagesRef.current.workspace.imageTranscribeErrorFallback,
        errorMessages: messagesRef.current.apiErrors,
      });

      // Cancelled: the previous text is already back, or something else has replaced it
      if (imageJobRef.current !== job) return;
      imageJobRef.current = null;
      clearImagePreview();
      setIsTranscribingImage(false);
      if (outcome.status === "done") {
        dispatch({
          type: "sourceTextChanged",
          text: outcome.result.transcribed_text.slice(0, MAX_SOURCE_TEXT_CHARS),
        });
      } else {
        dispatch({ type: "sourceTextChanged", text: previousSourceText });
        if (outcome.status === "error") setTranslateError(outcome.error.message);
      }
    },
    [
      activeProvider,
      clearImagePreview,
      dispatch,
      isRecordingAudio,
      isStartingAudio,
      isTranscribingAudio,
      isTranslating,
      selectedModel,
      sourceText,
    ],
  );

  /** Explain why an image paste did nothing (the selected model cannot read images). */
  const notifyImageUnsupported = useCallback(() => {
    setTranslateError(messagesRef.current.workspace.imageUnsupportedModel);
  }, []);

  const transcribeRecordedAudio = useCallback(
    async (blob: Blob) => {
      const workspaceMessages = messagesRef.current.workspace;
      if (blob.size === 0) {
        setTranslateError(workspaceMessages.audioRecordingFailed);
        return;
      }
      if (blob.size > MAX_AUDIO_BYTES) {
        setTranslateError(workspaceMessages.audioTooLarge);
        return;
      }

      const controller = replaceAbortController(audioTranscribeAbortRef);
      setIsTranscribingAudio(true);
      try {
        let audioDataUrl: string;
        try {
          audioDataUrl = await blobToAudioDataUrl(blob);
        } catch {
          if (controller.signal.aborted) return;
          setTranslateError(workspaceMessages.audioTranscribeErrorFallback);
          return;
        }
        if (controller.signal.aborted) return;
        const result = await api.transcribeAudio(
          {
            audio_data_url: audioDataUrl,
            source_lang: sourceLangRef.current,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const transcript = result.transcribed_text.trim();
        if (!transcript) {
          setTranslateError(messagesRef.current.apiErrors.emptyResponse);
          return;
        }
        dispatch({
          type: "sourceTextChanged",
          text: appendTranscriptToSource(sourceTextRef.current, transcript),
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        const fallback = new Error(messagesRef.current.workspace.audioTranscribeErrorFallback);
        const error = err instanceof Error ? err : fallback;
        setTranslateError(localizeApiError(error, messagesRef.current.apiErrors).message);
      } finally {
        if (releaseAbortController(audioTranscribeAbortRef, controller)) {
          setIsTranscribingAudio(false);
        }
      }
    },
    [dispatch],
  );

  const restartLiveFinishTimer = useCallback(
    (sessionId: number) => {
      if (liveStopTimerRef.current !== null) clearTimeout(liveStopTimerRef.current);
      liveStopTimerRef.current = setTimeout(() => {
        liveStopTimerRef.current = null;
        if (liveSessionIdRef.current !== sessionId) return;
        commitLivePartial();
        setTranslateError(messagesRef.current.workspace.audioRealtimeErrorFallback);
        cleanupLiveSession(sessionId);
      }, LIVE_FINISH_TIMEOUT_MS);
    },
    [cleanupLiveSession, commitLivePartial],
  );

  const stopLiveAudioRecording = useCallback(() => {
    const ws = liveWsRef.current;
    const sessionId = liveSessionIdRef.current;
    liveStoppingRef.current = true;
    stopLiveCapture();
    setIsRecordingAudio(false);
    if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
      commitLivePartial();
      cleanupLiveSession(sessionId);
      return;
    }
    setIsTranscribingAudio(true);
    try {
      ws.send(JSON.stringify({ type: "stop" }));
    } catch {
      commitLivePartial();
      setTranslateError(messagesRef.current.workspace.audioRealtimeErrorFallback);
      cleanupLiveSession(sessionId);
      return;
    }
    restartLiveFinishTimer(sessionId);
  }, [cleanupLiveSession, commitLivePartial, restartLiveFinishTimer, stopLiveCapture]);

  const startLiveAudioRecording = useCallback(async () => {
    const workspaceMessages = messagesRef.current.workspace;
    const AudioContextCtor = getAudioContextConstructor();
    if (!AudioContextCtor || typeof WebSocket === "undefined") {
      setTranslateError(workspaceMessages.audioRecordingUnsupported);
      return;
    }

    setTranslateError(null);
    setAudioStarting(true);
    const sessionId = ++liveSessionIdRef.current;

    // When the session is cancelled meanwhile, cancelAudioInput has released what the refs hold;
    // the refs may belong to a newer session by then, so only local resources are released here.
    let audioContext: AudioContext;
    let stream: MediaStream;
    try {
      audioContext = new AudioContextCtor();
      liveAudioContextRef.current = audioContext;
      try {
        await audioContext.resume();
      } catch {
        // The context may still be resumed by the capture setup
      }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
      });
    } catch {
      if (liveSessionIdRef.current !== sessionId) return;
      setAudioStarting(false);
      releaseLiveMedia();
      setTranslateError(messagesRef.current.workspace.audioMicrophoneError);
      return;
    }
    if (liveSessionIdRef.current !== sessionId) {
      stream.getTracks().forEach((track) => {
        track.stop();
      });
      return;
    }
    liveStreamRef.current = stream;

    try {
      const ws = new WebSocket(
        resolveAudioRealtimeUrl({
          sourceLang: sourceLangRef.current,
        }),
      );
      ws.binaryType = "arraybuffer";
      livePendingWsRef.current = ws;

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const clearWaiter = () => {
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          liveConnectCancelRef.current = null;
        };
        const finish = (error?: Error) => {
          if (settled) return;
          settled = true;
          clearWaiter();
          if (!error) {
            resolve();
            return;
          }
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          reject(error);
        };
        timer = setTimeout(() => finish(new Error("realtime_connect_timeout")), 8000);
        liveConnectCancelRef.current = () => finish(new Error("realtime_connect_cancelled"));
        ws.onopen = () => {
          // Wait for the server's ready event before streaming audio
        };
        ws.onmessage = (event) => {
          if (typeof event.data !== "string") return;
          let message: unknown;
          try {
            message = JSON.parse(event.data);
          } catch {
            return;
          }
          if (!message || typeof message !== "object") return;
          const record = message as Record<string, unknown>;
          if (record.type === "ready") {
            finish();
          } else if (record.type === "error") {
            const localized = localizeApiMessage(
              {
                message: typeof record.message === "string" ? record.message : "",
                code: typeof record.code === "string" ? record.code : undefined,
                retryAfterSeconds:
                  typeof record.retry_after_seconds === "number"
                    ? record.retry_after_seconds
                    : undefined,
              },
              messagesRef.current.apiErrors,
            );
            finish(
              new Error(localized || messagesRef.current.workspace.audioRealtimeErrorFallback),
            );
          }
        };
        ws.onerror = () => finish(new Error("realtime_connect_error"));
        ws.onclose = () => finish(new Error("realtime_connect_closed"));
      });

      if (liveSessionIdRef.current !== sessionId) return;
      livePendingWsRef.current = null;
      liveWsRef.current = ws;
      liveBaseTextRef.current = sourceTextRef.current;
      liveCommittedTextRef.current = "";
      livePartialTextRef.current = "";
      liveLastFinalUtteranceIdRef.current = 0;
      livePartialUtteranceIdRef.current = 0;
      liveStoppingRef.current = false;
      liveServerErrorShownRef.current = false;

      const handleMessage = (event: MessageEvent) => {
        if (liveSessionIdRef.current !== sessionId) return;
        // Any message, heartbeats included, shows the server is still working on the transcript
        if (liveStoppingRef.current) restartLiveFinishTimer(sessionId);
        if (typeof event.data !== "string") return;
        let message: unknown;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!message || typeof message !== "object") return;
        const record = message as Record<string, unknown>;
        const utteranceId =
          typeof record.utterance_id === "number" && Number.isFinite(record.utterance_id)
            ? record.utterance_id
            : undefined;
        if (record.type === "partial" && typeof record.text === "string") {
          if (
            utteranceId !== undefined &&
            (utteranceId <= liveLastFinalUtteranceIdRef.current ||
              utteranceId < livePartialUtteranceIdRef.current)
          ) {
            return;
          }
          if (utteranceId !== undefined) {
            livePartialUtteranceIdRef.current = utteranceId;
          }
          livePartialTextRef.current = record.text;
          updateLiveSourceText();
        } else if (record.type === "final" && typeof record.text === "string") {
          if (utteranceId !== undefined && utteranceId <= liveLastFinalUtteranceIdRef.current) {
            return;
          }
          const text = record.text.trim();
          if (text) {
            liveCommittedTextRef.current = joinSpeechText(liveCommittedTextRef.current, text);
          }
          if (utteranceId !== undefined && livePartialUtteranceIdRef.current > utteranceId) {
            // Keep a newer utterance's partial visible until its own final arrives.
          } else {
            livePartialTextRef.current = "";
            livePartialUtteranceIdRef.current = 0;
          }
          if (utteranceId !== undefined) {
            liveLastFinalUtteranceIdRef.current = utteranceId;
          }
          updateLiveSourceText();
        } else if (record.type === "error") {
          liveServerErrorShownRef.current = true;
          if (utteranceId !== undefined && utteranceId === livePartialUtteranceIdRef.current) {
            liveLastFinalUtteranceIdRef.current = utteranceId;
            commitLivePartial();
          }
          const localized = localizeApiMessage(
            {
              message: typeof record.message === "string" ? record.message : "",
              code: typeof record.code === "string" ? record.code : undefined,
              retryAfterSeconds:
                typeof record.retry_after_seconds === "number"
                  ? record.retry_after_seconds
                  : undefined,
            },
            messagesRef.current.apiErrors,
          );
          setTranslateError(localized || messagesRef.current.workspace.audioRealtimeErrorFallback);
        } else if (record.type === "done") {
          livePartialTextRef.current = "";
          updateLiveSourceText();
          cleanupLiveSession(sessionId);
        }
      };

      ws.onmessage = handleMessage;
      ws.onerror = () => {
        // The close handler reports the failure
      };
      ws.onclose = () => {
        if (liveSessionIdRef.current !== sessionId) return;
        commitLivePartial();
        if (!liveServerErrorShownRef.current) {
          setTranslateError(messagesRef.current.workspace.audioRealtimeErrorFallback);
        }
        cleanupLiveSession(sessionId);
      };

      liveCaptureRef.current = startPcmCapture(audioContext, stream, (pcm) => {
        if (ws.readyState === WebSocket.OPEN && !liveStoppingRef.current) {
          try {
            ws.send(pcm);
          } catch {
            // The close handler reports the failure
          }
        }
      });
      for (const track of stream.getTracks()) {
        // The microphone was unplugged or its permission withdrawn; stopping it ourselves does
        // not fire this event.
        track.onended = () => {
          if (liveSessionIdRef.current === sessionId && !liveStoppingRef.current) {
            stopLiveAudioRecording();
          }
        };
      }
      setAudioStarting(false);
      setIsRecordingAudio(true);
      setIsTranscribingAudio(false);
    } catch (err) {
      if (liveSessionIdRef.current !== sessionId) return;
      setAudioStarting(false);
      releaseLiveMedia();
      const rawMessage = err instanceof Error ? err.message : "";
      const connectionFailure =
        rawMessage.startsWith("realtime_connect_") || !rawMessage
          ? workspaceMessages.audioRealtimeErrorFallback
          : rawMessage;
      setTranslateError(connectionFailure);
    }
  }, [
    cleanupLiveSession,
    commitLivePartial,
    releaseLiveMedia,
    restartLiveFinishTimer,
    setAudioStarting,
    stopLiveAudioRecording,
    updateLiveSourceText,
  ]);

  const startAudioRecording = useCallback(async () => {
    if (
      audioStartPendingRef.current ||
      mediaRecorderRef.current ||
      isRecordingAudio ||
      isTranscribingAudio ||
      isTranslating ||
      isTranscribingImage
    ) {
      return;
    }
    const workspaceMessages = messagesRef.current.workspace;
    if (!speechToTextEnabled) {
      setTranslateError(workspaceMessages.audioButtonUnsupportedTitle);
      return;
    }
    if (!isAudioRecordingSupported()) {
      setTranslateError(workspaceMessages.audioRecordingUnsupported);
      return;
    }
    if (isLiveAudioRecordingSupported()) {
      await startLiveAudioRecording();
      return;
    }

    setTranslateError(null);
    setAudioStarting(true);
    const generation = ++recordingGenerationRef.current;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      if (generation !== recordingGenerationRef.current) return;
      setAudioStarting(false);
      setTranslateError(messagesRef.current.workspace.audioMicrophoneError);
      return;
    }
    if (generation !== recordingGenerationRef.current) {
      stream.getTracks().forEach((track) => {
        track.stop();
      });
      return;
    }
    setAudioStarting(false);
    mediaStreamRef.current = stream;

    let recorder: MediaRecorder;
    try {
      const mimeType = pickAudioRecorderMimeType();
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch {
      stream.getTracks().forEach((track) => {
        track.stop();
      });
      mediaStreamRef.current = null;
      setTranslateError(messagesRef.current.workspace.audioRecordingFailed);
      return;
    }

    mediaRecorderRef.current = recorder;
    recordedChunksRef.current = [];
    const clearResources = () => {
      if (recordingTimerRef.current !== null) {
        clearTimeout(recordingTimerRef.current);
        recordingTimerRef.current = null;
      }
      mediaStreamRef.current?.getTracks().forEach((track) => {
        track.stop();
      });
      mediaStreamRef.current = null;
      if (mediaRecorderRef.current === recorder) {
        mediaRecorderRef.current = null;
      }
    };
    const finishRecording = () => {
      clearResources();
      if (generation !== recordingGenerationRef.current) return;
      setIsRecordingAudio(false);
      const chunks = recordedChunksRef.current;
      recordedChunksRef.current = [];
      const type = recorder.mimeType || chunks[0]?.type || "audio/webm";
      const blob = new Blob(chunks, { type });
      if (blob.size === 0) {
        setTranslateError(messagesRef.current.workspace.audioRecordingFailed);
        return;
      }
      void transcribeRecordedAudio(blob);
    };
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        recordedChunksRef.current.push(event.data);
      }
    };
    recorder.onerror = () => {
      recordingGenerationRef.current += 1;
      clearResources();
      setIsRecordingAudio(false);
      setTranslateError(messagesRef.current.workspace.audioRecordingFailed);
    };
    recorder.onstop = finishRecording;

    try {
      recorder.start();
    } catch {
      clearResources();
      setTranslateError(messagesRef.current.workspace.audioRecordingFailed);
      return;
    }
    setIsRecordingAudio(true);
    recordingTimerRef.current = setTimeout(() => {
      recordingTimerRef.current = null;
      if (recordingGenerationRef.current === generation && recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          finishRecording();
        }
      }
    }, MAX_RECORDING_SECONDS * 1000);
  }, [
    isRecordingAudio,
    isTranscribingAudio,
    isTranslating,
    isTranscribingImage,
    transcribeRecordedAudio,
    startLiveAudioRecording,
    setAudioStarting,
    speechToTextEnabled,
  ]);

  const stopAudioRecording = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    if (!recorder) return;
    if (recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        // The recorder's error/stop handler reports the failure
      }
    }
  }, []);

  const toggleAudioRecording = useCallback(() => {
    if (audioStartPendingRef.current) {
      cancelAudioInput();
    } else if (liveWsRef.current) {
      stopLiveAudioRecording();
    } else if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      stopAudioRecording();
    } else {
      void startAudioRecording();
    }
  }, [cancelAudioInput, startAudioRecording, stopAudioRecording, stopLiveAudioRecording]);

  const markAutoTranslated = useCallback(
    (params?: { sourceLang: string; targetLang: string; sourceText: string }) => {
      lastAutoTranslatedSigRef.current = params ? buildAutoTranslateSignature(params) : "";
      setIsAutoTranslatePending(false);
    },
    [],
  );

  const executeTranslation = useCallback(
    async (options?: ExecuteTranslationOptions) => {
      const trimmedSource = sourceText.trim();
      if (!trimmedSource) return;

      if (!activeProvider) {
        setTranslateError(messagesRef.current.app.noProvidersTranslateError);
        return;
      }

      const toneToUse = normalizeTonePreset(options?.tone ?? selectedTone);
      const instructionToUse = options?.customInstruction ?? customInstruction;
      const resolvedPreferences = resolvePreferences
        ? resolvePreferences({
            sourceLang,
            targetLang,
            sourceText,
            tone: toneToUse,
          })
        : [];
      const resolvedGlossary = resolveGlossary
        ? resolveGlossary({
            sourceLang,
            targetLang,
            sourceText,
            tone: toneToUse,
          })
        : [];
      const personalizationSignature = buildPersonalizationSignature(
        resolvedPreferences,
        resolvedGlossary,
      );
      const prevTranslation = options?.usePreviousTranslation ? translatedTextRef.current : "";
      const historyAtStart = currentHistoryRef.current;
      const keepPrivate = startPrivateWork();
      const requestedProviderId = activeProvider.id;
      const requestedModelId = selectedModel || activeProvider.default_model || "";
      const requestedSourceLang = sourceLang;
      const requestedTargetLang = targetLang;

      lastAutoTranslatedSigRef.current = buildAutoTranslateSignature({
        sourceLang,
        targetLang,
        sourceText,
      });
      setIsAutoTranslatePending(false);

      onResetBackTranslation();
      const controller = replaceAbortController(translateAbortRef);

      // A translation of the shown record's text, settings aside, updates that record
      const shouldReuseHistory =
        !options?.saveAsNew &&
        historyAtStart !== null &&
        historyAtStart.source_text === sourceText &&
        historyAtStart.source_lang === sourceLang &&
        historyAtStart.target_lang === targetLang;

      setIsTranslating(true);
      setTranslateError(null);
      dispatch({ type: "translationStarted", keepsHistory: shouldReuseHistory });
      if (!shouldReuseHistory) {
        onResetQaState();
      }

      const outcome = await runLlmStream<TranslateStreamResult>({
        request: (onEvent, signal) =>
          api.streamTranslate(
            {
              provider_id: activeProvider.id,
              model: selectedModel || activeProvider.default_model,
              source_text: sourceText,
              source_lang: sourceLang,
              target_lang: targetLang,
              tone: toneToUse,
              custom_instruction: instructionToUse,
              previous_translation: prevTranslation,
              ...(resolvedPreferences.length > 0 ? { user_preferences: resolvedPreferences } : {}),
              ...(resolvedGlossary.length > 0 ? { glossary_terms: resolvedGlossary } : {}),
            },
            onEvent,
            signal,
          ),
        signal: controller.signal,
        onProgress: ({ content, reasoning }) => {
          dispatch({
            type: "translationProgressed",
            translatedText: content,
            reasoningText: reasoning,
          });
        },
        fallbackMessage: messagesRef.current.app.translateErrorFallback,
        errorMessages: messagesRef.current.apiErrors,
      });

      try {
        if (outcome.status === "error") {
          setTranslateError(outcome.error.message);
        } else if (outcome.status === "done") {
          const result = outcome.result;
          dispatch({
            type: "translationFinished",
            translatedText: result.translated_text,
            reasoningText: result.reasoning_text,
            appliedSettings: {
              providerId: result.provider_id || requestedProviderId,
              modelId: requestedModelId || undefined,
              modelName: result.model_name,
              sourceLang: requestedSourceLang,
              targetLang: requestedTargetLang,
              tone: toneToUse,
              customInstruction: instructionToUse,
              personalizationSignature,
            },
          });
          // Private mode keeps the result out of history if it was on when the request started
          // or was switched on while it streamed.
          const historyWriter = historyWriterFor(keepPrivate());
          try {
            const saved = await historyWriter.saveTranslation({
              existing: shouldReuseHistory ? historyAtStart : null,
              saveAsNew: options?.saveAsNew ?? false,
              provider_id: result.provider_id,
              provider_name: result.provider_name,
              model_name: result.model_name,
              source_lang: sourceLang,
              target_lang: targetLang,
              source_text: sourceText,
              translated_text: result.translated_text,
              reasoning_text: result.reasoning_text,
              tone: toneToUse,
              custom_instruction: instructionToUse,
            });
            if (controller.signal.aborted) return;
            dispatch(
              historyWriter.persistent
                ? { type: "historyRecorded", record: saved }
                : // Q&A on the record while this streamed is not in `historyAtStart`
                  { type: "historyKeptInMemory", record: saved },
            );
            if (historyWriter.persistent) onRefreshHistories();
          } catch {
            // Do not overwrite a completed translation with an IndexedDB storage error
          }
        }
      } finally {
        if (releaseAbortController(translateAbortRef, controller)) {
          setIsTranslating(false);
        }
      }
    },
    [
      sourceText,
      activeProvider,
      selectedTone,
      customInstruction,
      resolvePreferences,
      resolveGlossary,
      startPrivateWork,
      sourceLang,
      targetLang,
      selectedModel,
      dispatch,
      onResetBackTranslation,
      onResetQaState,
      onRefreshHistories,
    ],
  );

  // The debounce timer calls the latest executeTranslation without restarting when it changes:
  // only input changes (text, languages, composition, provider) restart the 700ms wait.
  const executeTranslationRef = useRef(executeTranslation);
  executeTranslationRef.current = executeTranslation;

  const toggleAutoTranslate = useCallback(() => {
    setAutoTranslate((prev) => {
      const next = !prev;
      saveAutoTranslatePreference(next);
      if (!next) {
        setIsAutoTranslatePending(false);
      }
      return next;
    });
  }, []);

  const stopTranslate = useCallback(() => {
    lastAutoTranslatedSigRef.current = buildAutoTranslateSignature({
      sourceLang,
      targetLang,
      sourceText,
    });
    setIsAutoTranslatePending(false);
    translateAbortRef.current?.abort();
  }, [sourceLang, targetLang, sourceText]);

  // Optional debounced auto-translation mode (opt-in, pauses during IME composition)
  useEffect(() => {
    if (
      !shouldScheduleAutoTranslate({
        enabled:
          autoTranslate &&
          !isTranscribingImage &&
          !isStartingAudio &&
          !isRecordingAudio &&
          !isTranscribingAudio &&
          workspaceMode === "text",
        isComposing: isSourceComposing,
        hasProvider: Boolean(activeProvider),
        sourceLang,
        targetLang,
        sourceText,
        lastCompletedSignature: lastAutoTranslatedSigRef.current,
      })
    ) {
      setIsAutoTranslatePending(false);
      return;
    }

    setIsAutoTranslatePending(true);
    const timer = window.setTimeout(() => {
      setIsAutoTranslatePending(false);
      void executeTranslationRef.current({ usePreviousTranslation: false });
    }, AUTO_TRANSLATE_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    autoTranslate,
    isTranscribingImage,
    isStartingAudio,
    isRecordingAudio,
    isTranscribingAudio,
    workspaceMode,
    isSourceComposing,
    activeProvider,
    sourceLang,
    targetLang,
    sourceText,
  ]);

  return {
    isTranslating,
    translateError,
    setTranslateError,
    isTranscribingImage,
    imagePreviewUrl,
    transcribeImage,
    notifyImageUnsupported,
    isStartingAudio,
    isRecordingAudio,
    isTranscribingAudio,
    audioRecordingSupported,
    toggleAudioRecording,
    autoTranslate,
    isAutoTranslatePending,
    setIsSourceComposing,
    executeTranslation,
    stopTranslate,
    abortTranslation,
    toggleAutoTranslate,
    markAutoTranslated,
  };
}
