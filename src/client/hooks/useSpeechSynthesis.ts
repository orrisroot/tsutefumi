import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, type SpeechStreamFormat } from "../api/client";
import {
  createPcmStreamPlayer,
  createSilentAudioBlob,
  getAudioContextConstructor,
  type PcmStreamPlayer,
} from "../utils/audio";
import {
  isSpeechSynthesisSupported,
  pickBestVoice,
  resolveSpeechLang,
  resolveSpeechLanguageCode,
  splitTextForQuickStart,
  splitTextForSpeech,
} from "../utils/speech";
import { createPartChannel, createSpeechPartQueue } from "../utils/speechQueue";

/** How long a button reports that no on-device voice fits its language. */
const VOICE_UNAVAILABLE_NOTICE_MS = 4000;
/** How long a button reports a failed read-aloud request. */
const SPEECH_ERROR_NOTICE_MS = 4000;
/** Longest part sent to the speech service. */
const BACKEND_TTS_MAX_PART_CHARS = 300;
/** Requests at once: the part being read and the next one. */
const BACKEND_TTS_REQUESTS_AT_ONCE = 2;
/** Audio buffered before streamed reading starts. */
const BACKEND_TTS_START_LEAD_SECONDS = 0.3;

/** The server turned a request away because this client already uses all its speech slots. */
function isSpeechServiceBusy(error: unknown): boolean {
  return error instanceof ApiError && error.status === 429 && error.code === "too_many_streams";
}

export interface UseSpeechSynthesisOptions {
  /** Speak through the backend's text-to-speech service; otherwise by on-device voices. */
  backend?: {
    /** The configured voice to read with. */
    voice: string;
    /** Receive raw PCM from the backend and play it with Web Audio as it arrives. */
    streaming: boolean;
  } | null;
}

export type LocalVoiceStatus = "available" | "unavailable" | "unknown";

export interface UseSpeechSynthesisResult {
  isSupported: boolean;
  speakingKey: string | null;
  /** Key of the button whose last press found no on-device voice (shown briefly). */
  voiceUnavailableKey: string | null;
  /** Key of the button whose last backend read-aloud request failed (shown briefly). */
  speechErrorKey: string | null;
  /** Whether a local browser voice exists, once the browser has loaded its voice list. */
  localVoiceStatus: (langCode: string, text: string, fallbackLocale?: string) => LocalVoiceStatus;
  speak: (key: string, text: string, langCode: string, fallbackLocale?: string) => void;
  stop: () => void;
}

export function useSpeechSynthesis(options?: UseSpeechSynthesisOptions): UseSpeechSynthesisResult {
  const backendTtsEnabled = Boolean(options?.backend);
  const voice = options?.backend?.voice ?? "";
  const streamingEnabled = options?.backend?.streaming === true;
  const browserTtsSupported = isSpeechSynthesisSupported();
  const isSupported = browserTtsSupported || backendTtsEnabled;

  const [speakingKey, setSpeakingKey] = useState<string | null>(null);
  const [voiceUnavailableKey, setVoiceUnavailableKey] = useState<string | null>(null);
  const [speechErrorKey, setSpeechErrorKey] = useState<string | null>(null);
  const [, setVoicesVersion] = useState(0);
  const unavailableTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speakingKeyRef = useRef<string | null>(null);
  const sessionIdRef = useRef(0);
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const backendAbortRef = useRef<AbortController | null>(null);
  const backendAudioRef = useRef<HTMLAudioElement | null>(null);
  const backendObjectUrlRef = useRef<string | null>(null);
  const backendPlaybackCancelRef = useRef<(() => void) | null>(null);
  const backendAudioContextRef = useRef<AudioContext | null>(null);
  const backendPcmPlayerRef = useRef<PcmStreamPlayer | null>(null);

  useEffect(() => {
    speakingKeyRef.current = speakingKey;
  }, [speakingKey]);

  useEffect(() => {
    return () => {
      if (unavailableTimerRef.current !== null) clearTimeout(unavailableTimerRef.current);
      if (errorTimerRef.current !== null) clearTimeout(errorTimerRef.current);
    };
  }, []);

  const clearBackendPlayback = useCallback(() => {
    backendAbortRef.current?.abort();
    backendAbortRef.current = null;
    const pcmPlayer = backendPcmPlayerRef.current;
    backendPcmPlayerRef.current = null;
    pcmPlayer?.cancel();
    const audioContext = backendAudioContextRef.current;
    backendAudioContextRef.current = null;
    if (audioContext) {
      try {
        void audioContext.close().catch(() => {});
      } catch {
        // Ignore AudioContext close errors during cleanup
      }
    }
    const cancelPlayback = backendPlaybackCancelRef.current;
    backendPlaybackCancelRef.current = null;
    cancelPlayback?.();
    const audio = backendAudioRef.current;
    backendAudioRef.current = null;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.pause();
      } catch {
        // Ignore pause errors during cleanup
      }
    }
    if (backendObjectUrlRef.current) {
      URL.revokeObjectURL(backendObjectUrlRef.current);
      backendObjectUrlRef.current = null;
    }
  }, []);

  const cancelBrowserSpeech = useCallback(() => {
    if (!browserTtsSupported) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore cancel errors
    }
  }, [browserTtsSupported]);

  const clearNotices = useCallback(() => {
    for (const timerRef of [unavailableTimerRef, errorTimerRef]) {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setVoiceUnavailableKey(null);
    setSpeechErrorKey(null);
  }, []);

  /** Replaces whatever is playing with a new backend read-aloud session. */
  const startBackendSession = useCallback(
    (key: string) => {
      sessionIdRef.current += 1;
      clearBackendPlayback();
      cancelBrowserSpeech();
      clearNotices();
      setSpeakingKey(key);
      speakingKeyRef.current = key;
      const controller = new AbortController();
      backendAbortRef.current = controller;
      return { id: sessionIdRef.current, signal: controller.signal };
    },
    [clearBackendPlayback, cancelBrowserSpeech, clearNotices],
  );

  /** Ends the current backend session; with a key, its button briefly reports a failure. */
  const endBackendSession = useCallback(
    (failedKey?: string) => {
      clearBackendPlayback();
      setSpeakingKey(null);
      speakingKeyRef.current = null;
      if (failedKey === undefined) return;
      clearNotices();
      setSpeechErrorKey(failedKey);
      errorTimerRef.current = setTimeout(() => {
        errorTimerRef.current = null;
        setSpeechErrorKey(null);
      }, SPEECH_ERROR_NOTICE_MS);
    },
    [clearBackendPlayback, clearNotices],
  );

  useEffect(() => {
    if (!browserTtsSupported) return;
    const synth = window.speechSynthesis;

    const refreshVoices = () => {
      try {
        const latest = synth.getVoices();
        // Some browsers briefly return an empty list around voiceschanged; keep the known voices.
        if (latest.length > 0) {
          voicesRef.current = latest;
          setVoicesVersion((version) => version + 1);
        }
      } catch {
        // Keep the previously loaded voices
      }
    };

    refreshVoices();
    synth.addEventListener?.("voiceschanged", refreshVoices);

    return () => {
      synth.removeEventListener?.("voiceschanged", refreshVoices);
    };
  }, [browserTtsSupported]);

  useEffect(() => {
    return () => {
      sessionIdRef.current += 1;
      clearBackendPlayback();
      if (!browserTtsSupported) return;
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore browser speech cleanup errors
      }
    };
  }, [browserTtsSupported, clearBackendPlayback]);

  // Another voice, or the service becoming available, ends what is being read the old way.
  const spokenWith = backendTtsEnabled ? `backend:${voice}` : "on-device";
  const spokenWithRef = useRef(spokenWith);
  useEffect(() => {
    if (spokenWithRef.current === spokenWith) return;
    spokenWithRef.current = spokenWith;
    sessionIdRef.current += 1;
    clearBackendPlayback();
    speakingKeyRef.current = null;
    setSpeakingKey(null);
    clearNotices();
    cancelBrowserSpeech();
  }, [spokenWith, clearBackendPlayback, clearNotices, cancelBrowserSpeech]);

  const stop = useCallback(() => {
    sessionIdRef.current += 1;
    speakingKeyRef.current = null;
    setSpeakingKey(null);
    clearBackendPlayback();
    cancelBrowserSpeech();
  }, [cancelBrowserSpeech, clearBackendPlayback]);

  const speak = useCallback(
    (key: string, text: string, langCode: string, fallbackLocale = "en") => {
      if (!isSupported) return;

      // Toggle off when clicking the currently playing button
      if (speakingKeyRef.current === key) {
        stop();
        return;
      }

      if (backendTtsEnabled) {
        const ttsLanguage = resolveSpeechLanguageCode(langCode, text, fallbackLocale);
        const AudioContextConstructor = streamingEnabled ? getAudioContextConstructor() : null;
        // Streamed speech is heard at once, however long the part is.
        const splitText = AudioContextConstructor ? splitTextForSpeech : splitTextForQuickStart;
        // Newlines are pauses in text, not useful input for the speech model; flatten them.
        const parts = splitText(text, BACKEND_TTS_MAX_PART_CHARS)
          .map((part) => part.replace(/\s+/g, " ").trim())
          .filter(Boolean);
        if (parts.length === 0) return;
        const partRequest = (index: number) => ({
          text: parts[index] ?? "",
          language: ttsLanguage,
          voice,
        });

        let audioContext: AudioContext | null = null;
        if (AudioContextConstructor) {
          try {
            audioContext = new AudioContextConstructor();
          } catch {
            audioContext = null;
          }
        }

        const session = startBackendSession(key);
        const isCurrent = () => sessionIdRef.current === session.id;

        if (audioContext) {
          const context = audioContext;
          backendAudioContextRef.current = context;
          try {
            void context.resume().catch(() => {});
          } catch {
            // Ignore resume errors
          }
          const player = createPcmStreamPlayer(context, BACKEND_TTS_START_LEAD_SECONDS);
          backendPcmPlayerRef.current = player;
          const channels = parts.map(() =>
            createPartChannel<[chunk: Uint8Array, format: SpeechStreamFormat]>(),
          );
          const queue = createSpeechPartQueue<void>({
            count: parts.length,
            maxInFlight: BACKEND_TTS_REQUESTS_AT_ONCE,
            maxAhead: 0,
            isBusy: isSpeechServiceBusy,
            fetchPart: async (index) => {
              let received = false;
              try {
                await api.streamSpeech(
                  { ...partRequest(index), stream: true },
                  {
                    onAudio: (chunk, format) => {
                      received = true;
                      channels[index]?.push([chunk, format]);
                    },
                  },
                  session.signal,
                );
              } catch (error) {
                // A part whose audio already played cannot be retried.
                if (received) throw new Error("The speech stream was cut off.", { cause: error });
                throw error;
              }
            },
          });

          void (async () => {
            let failed = false;
            let previousArrived: Promise<void> | null = null;
            let previousFailed = false;
            let previousAudible: Promise<void> = Promise.resolve();
            try {
              for (let index = 0; index < parts.length; index++) {
                await previousAudible;
                if (!isCurrent()) return;
                if (previousFailed) await previousArrived;
                const arrived = queue.take(index);
                if (previousArrived) {
                  await previousArrived;
                  if (!isCurrent()) return;
                  player.endStream();
                }
                previousAudible = player.whenPlayed();
                channels[index]?.drainTo(([chunk, format]) => player.append(chunk, format));
                previousArrived = arrived;
                previousFailed = false;
                arrived.catch(() => {
                  previousFailed = arrived === previousArrived;
                });
              }
              await previousArrived;
              if (!isCurrent()) return;
              player.endStream();
            } catch {
              failed = true;
              player.endStream();
            } finally {
              queue.close();
            }
            await player.whenPlayed();
            if (!isCurrent()) return;
            endBackendSession(failed ? key : undefined);
          })();
          return;
        }

        // Safari only plays an element that was first played during a click, and the speech
        // arrives after the click: play silence now and reuse the element for every part.
        const audio = new Audio();
        backendAudioRef.current = audio;
        const loadAudio = (blob: Blob) => {
          const previousUrl = backendObjectUrlRef.current;
          const url = URL.createObjectURL(blob);
          backendObjectUrlRef.current = url;
          audio.src = url;
          if (previousUrl) URL.revokeObjectURL(previousUrl);
        };
        loadAudio(createSilentAudioBlob());
        audio.play().catch(() => {
          // Loading the first part interrupts the silence; real failures show up there
        });

        const playPart = (blob: Blob) =>
          new Promise<void>((resolve, reject) => {
            loadAudio(blob);
            backendPlaybackCancelRef.current = resolve;
            audio.onended = () => resolve();
            audio.onerror = () => reject(new Error("Audio playback failed."));
            audio.play().catch(reject);
          });

        const queue = createSpeechPartQueue<Blob>({
          count: parts.length,
          maxInFlight: BACKEND_TTS_REQUESTS_AT_ONCE,
          maxAhead: 1,
          isBusy: isSpeechServiceBusy,
          fetchPart: (index) => api.synthesizeSpeech(partRequest(index), session.signal),
        });
        void (async () => {
          try {
            for (let index = 0; index < parts.length; index++) {
              const blob = await queue.take(index);
              if (!isCurrent()) return;
              await playPart(blob);
              if (!isCurrent()) return;
            }
            endBackendSession();
          } catch {
            if (!isCurrent()) return;
            endBackendSession(key);
          } finally {
            queue.close();
          }
        })();
        return;
      }

      if (!browserTtsSupported) return;
      const chunks = splitTextForSpeech(text);
      if (chunks.length === 0) return;

      const synth = window.speechSynthesis;
      const bcp47 = resolveSpeechLang(langCode, text, fallbackLocale);
      let voices = voicesRef.current;
      try {
        const latest = synth.getVoices();
        if (latest.length > 0) {
          voices = latest;
          voicesRef.current = latest;
          setVoicesVersion((version) => version + 1);
        }
      } catch {
        // Fall back to the cached voices
      }
      // Only on-device voices: without one, the browser's default voice may be an online
      // service that receives the text, so do not speak at all.
      const selectedVoice = pickBestVoice(voices, bcp47);
      if (!selectedVoice) {
        clearNotices();
        setVoiceUnavailableKey(key);
        unavailableTimerRef.current = setTimeout(() => {
          unavailableTimerRef.current = null;
          setVoiceUnavailableKey((prev) => (prev === key ? null : prev));
        }, VOICE_UNAVAILABLE_NOTICE_MS);
        return;
      }
      clearNotices();

      const sessionId = ++sessionIdRef.current;
      try {
        synth.cancel();
      } catch {
        // Ignore cancel errors
      }

      setSpeakingKey(key);
      speakingKeyRef.current = key;

      const speakChunkAt = (index: number) => {
        if (sessionIdRef.current !== sessionId) return;
        const chunk = chunks[index];
        if (!chunk) {
          speakingKeyRef.current = null;
          setSpeakingKey(null);
          return;
        }

        const utterance = new SpeechSynthesisUtterance(chunk);
        utterance.lang = selectedVoice.lang || bcp47;
        utterance.voice = selectedVoice;

        utterance.onend = () => {
          if (sessionIdRef.current !== sessionId) return;
          if (index + 1 < chunks.length) {
            speakChunkAt(index + 1);
          } else {
            speakingKeyRef.current = null;
            setSpeakingKey(null);
          }
        };

        utterance.onerror = () => {
          if (sessionIdRef.current !== sessionId) return;
          speakingKeyRef.current = null;
          setSpeakingKey(null);
        };

        try {
          synth.speak(utterance);
        } catch {
          if (sessionIdRef.current === sessionId) {
            speakingKeyRef.current = null;
            setSpeakingKey(null);
          }
        }
      };

      speakChunkAt(0);
    },
    [
      isSupported,
      stop,
      backendTtsEnabled,
      voice,
      browserTtsSupported,
      streamingEnabled,
      startBackendSession,
      endBackendSession,
      clearNotices,
    ],
  );

  const localVoiceStatus = useCallback(
    (langCode: string, text: string, fallbackLocale = "en"): LocalVoiceStatus => {
      if (backendTtsEnabled) return "available";
      if (!browserTtsSupported) return "unavailable";
      const voices = voicesRef.current;
      if (voices.length === 0) return "unknown";
      const bcp47 = resolveSpeechLang(langCode, text, fallbackLocale);
      return pickBestVoice(voices, bcp47) ? "available" : "unavailable";
    },
    [backendTtsEnabled, browserTtsSupported],
  );

  return {
    isSupported,
    speakingKey,
    voiceUnavailableKey,
    speechErrorKey,
    localVoiceStatus,
    speak,
    stop,
  };
}
