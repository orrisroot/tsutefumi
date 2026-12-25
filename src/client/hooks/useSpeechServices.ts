import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import type { SpeechServices } from "../types";
import { loadSpeechVoicePreference, saveSpeechVoicePreference } from "../utils/preferences";

/**
 * The speech services set up on the backend, and the voice this browser reads with. Until they
 * are loaded, or if that fails, voice input is off and text is read by on-device voices only.
 */
export function useSpeechServices() {
  const [services, setServices] = useState<SpeechServices>({ stt: null, tts: null });
  const [savedVoice, setSavedVoice] = useState(loadSpeechVoicePreference);

  useEffect(() => {
    let active = true;
    api
      .getSpeechServices()
      .then((loaded) => {
        if (active) setServices(loaded);
      })
      .catch(() => {
        // An unreachable backend is already reported when the providers fail to load
      });
    return () => {
      active = false;
    };
  }, []);

  const selectVoice = useCallback((voiceId: string) => {
    setSavedVoice(voiceId);
    saveSpeechVoicePreference(voiceId);
  }, []);

  const { stt, tts } = services;
  // The saved voice may have been removed from the configuration since it was chosen
  const voice = tts?.voices.find(({ id }) => id === savedVoice) ?? tts?.voices[0];
  return { stt, tts, voiceId: voice?.id ?? "", selectVoice };
}
