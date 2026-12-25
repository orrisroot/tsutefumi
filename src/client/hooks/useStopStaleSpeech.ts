import { useCallback, useEffect, useRef } from "react";

interface UseStopStaleSpeechParams {
  /** The button whose text is being read, or null while silent. */
  speakingKey: string | null;
  /** What that button's pane shows now; empty when the pane is hidden or still being written. */
  shownText: string;
  stop: () => void;
}

/**
 * Stops reading aloud once the pane shows something else: another history record, swapped
 * languages, a new translation, or document mode, where no stop button is left to press.
 * Call the returned function with the text about to be read, and with the new text when the user
 * edits it, since correcting a passage while listening does not interrupt it.
 */
export function useStopStaleSpeech({ speakingKey, shownText, stop }: UseStopStaleSpeechParams) {
  const spokenTextRef = useRef("");

  useEffect(() => {
    if (speakingKey === null) return;
    if (!shownText.trim() || shownText !== spokenTextRef.current) stop();
  }, [speakingKey, shownText, stop]);

  return useCallback((text: string) => {
    spokenTextRef.current = text;
  }, []);
}
