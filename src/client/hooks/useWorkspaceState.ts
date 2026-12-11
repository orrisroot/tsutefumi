import { useEffect, useMemo, useReducer } from "react";
import type { WorkspaceMode } from "../components/TranslatorWorkspace";
import { createWorkspaceState, workspaceReducer } from "../state/workspaceState";
import {
  loadCustomInstructionPreference,
  loadSourceLangPreference,
  loadTargetLangPreference,
  loadTonePreference,
  loadWorkspaceModePreference,
  saveCustomInstructionPreference,
  saveSourceLangPreference,
  saveTargetLangPreference,
  saveTonePreference,
  saveWorkspaceModePreference,
} from "../utils/preferences";

function loadWorkspaceState() {
  return createWorkspaceState({
    mode: loadWorkspaceModePreference(),
    sourceLang: loadSourceLangPreference(),
    targetLang: loadTargetLangPreference(),
    tone: loadTonePreference(),
    customInstruction: loadCustomInstructionPreference(),
  });
}

/**
 * The workspace state, the dispatch that changes it, and setters for the edits made in the
 * workspace's own controls. The mode, languages, tone and custom instruction are remembered
 * across visits; the custom instruction only when it was edited outside private mode.
 */
export function useWorkspaceState({ isPrivateNow }: { isPrivateNow: () => boolean }) {
  const [workspace, dispatch] = useReducer(workspaceReducer, undefined, loadWorkspaceState);
  const { mode, sourceLang, targetLang, tone, customInstruction } = workspace;

  // One identity for the life of the page, like the setters of useState
  const edits = useMemo(
    () => ({
      setMode: (next: WorkspaceMode) => dispatch({ type: "modeChanged", mode: next }),
      setSourceLang: (lang: string) => dispatch({ type: "sourceLangChanged", lang }),
      setTargetLang: (lang: string) => dispatch({ type: "targetLangChanged", lang }),
      setSourceText: (text: string) => dispatch({ type: "sourceTextChanged", text }),
      setTone: (next: string) => dispatch({ type: "toneChanged", tone: next }),
      setCustomInstruction: (instruction: string) =>
        dispatch({ type: "customInstructionChanged", instruction }),
    }),
    [],
  );

  useEffect(() => {
    saveWorkspaceModePreference(mode);
  }, [mode]);

  useEffect(() => {
    saveSourceLangPreference(sourceLang);
  }, [sourceLang]);

  useEffect(() => {
    saveTargetLangPreference(targetLang);
  }, [targetLang]);

  useEffect(() => {
    saveTonePreference(tone);
  }, [tone]);

  // Saves only edits made outside private mode: reading the live mode (not a dependency) keeps
  // text typed during private mode from being saved when private mode is turned off.
  useEffect(() => {
    if (!isPrivateNow()) {
      saveCustomInstructionPreference(customInstruction);
    }
  }, [customInstruction, isPrivateNow]);

  return { workspace, dispatch, edits };
}
