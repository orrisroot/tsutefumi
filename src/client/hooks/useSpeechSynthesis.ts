import { useCallback, useEffect, useRef, useState } from "react";
import {
  isSpeechSynthesisSupported,
  pickBestVoice,
  resolveSpeechLang,
  splitTextForSpeech,
} from "../utils/speech";

export interface UseSpeechSynthesisResult {
  isSupported: boolean;
  speakingKey: string | null;
  speak: (key: string, text: string, langCode: string, fallbackLocale?: string) => void;
  stop: () => void;
}

export function useSpeechSynthesis(): UseSpeechSynthesisResult {
  const isSupported = isSpeechSynthesisSupported();
  const [speakingKey, setSpeakingKey] = useState<string | null>(null);
  const speakingKeyRef = useRef<string | null>(null);
  const sessionIdRef = useRef(0);
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);

  useEffect(() => {
    speakingKeyRef.current = speakingKey;
  }, [speakingKey]);

  useEffect(() => {
    if (!isSupported) return;
    const synth = window.speechSynthesis;

    const refreshVoices = () => {
      try {
        voicesRef.current = synth.getVoices();
      } catch {
        voicesRef.current = [];
      }
    };

    refreshVoices();
    synth.addEventListener?.("voiceschanged", refreshVoices);

    return () => {
      sessionIdRef.current += 1;
      synth.removeEventListener?.("voiceschanged", refreshVoices);
      try {
        synth.cancel();
      } catch {
        // Ignore browser speech cleanup errors
      }
    };
  }, [isSupported]);

  const stop = useCallback(() => {
    sessionIdRef.current += 1;
    setSpeakingKey(null);
    if (!isSupported) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore cancel errors
    }
  }, [isSupported]);

  const speak = useCallback(
    (key: string, text: string, langCode: string, fallbackLocale = "en") => {
      if (!isSupported) return;

      // Toggle off when clicking the currently playing button
      if (speakingKeyRef.current === key) {
        stop();
        return;
      }

      const chunks = splitTextForSpeech(text);
      if (chunks.length === 0) return;

      const synth = window.speechSynthesis;
      const sessionId = ++sessionIdRef.current;

      try {
        synth.cancel();
      } catch {
        // Ignore cancel errors
      }

      const bcp47 = resolveSpeechLang(langCode, text, fallbackLocale);
      let voices = voicesRef.current;
      if (voices.length === 0) {
        try {
          voices = synth.getVoices();
          voicesRef.current = voices;
        } catch {
          voices = [];
        }
      }
      const selectedVoice = pickBestVoice(voices, bcp47);

      setSpeakingKey(key);

      const speakChunkAt = (index: number) => {
        if (sessionIdRef.current !== sessionId) return;
        const chunk = chunks[index];
        if (!chunk) {
          setSpeakingKey(null);
          return;
        }

        const utterance = new SpeechSynthesisUtterance(chunk);
        utterance.lang = selectedVoice?.lang || bcp47;
        if (selectedVoice) {
          utterance.voice = selectedVoice;
        }

        utterance.onend = () => {
          if (sessionIdRef.current !== sessionId) return;
          if (index + 1 < chunks.length) {
            speakChunkAt(index + 1);
          } else {
            setSpeakingKey(null);
          }
        };

        utterance.onerror = () => {
          if (sessionIdRef.current !== sessionId) return;
          setSpeakingKey(null);
        };

        try {
          synth.speak(utterance);
        } catch {
          if (sessionIdRef.current === sessionId) {
            setSpeakingKey(null);
          }
        }
      };

      speakChunkAt(0);
    },
    [isSupported, stop],
  );

  return { isSupported, speakingKey, speak, stop };
}
