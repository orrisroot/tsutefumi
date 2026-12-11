import { useCallback, useEffect, useState } from "react";
import { documentCheckpointStore } from "../storage/documentCheckpointStore";
import {
  loadPrivateModePreference,
  STORAGE_KEYS,
  savePrivateModePreference,
} from "../utils/preferences";
import { usePrivateModeTracker } from "./usePrivateModeTracker";

/**
 * The Private Mode switch. It is one setting for the whole browser, so it follows changes made in
 * other tabs: a tab left open does not keep saving history after Private Mode was turned on
 * elsewhere. Turning it on also drops the saved progress of document translations, which holds
 * document text.
 */
export function usePrivateMode() {
  const [privateMode, setPrivateMode] = useState<boolean>(() => loadPrivateModePreference());
  const { isPrivateNow } = usePrivateModeTracker(privateMode);

  useEffect(() => {
    savePrivateModePreference(privateMode);
    if (privateMode) {
      documentCheckpointStore.clearAll();
    }
  }, [privateMode]);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEYS.privateMode || event.key === null) {
        setPrivateMode(loadPrivateModePreference());
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  const togglePrivateMode = useCallback(() => {
    setPrivateMode((prev) => !prev);
  }, []);

  return { privateMode, isPrivateNow, togglePrivateMode };
}
