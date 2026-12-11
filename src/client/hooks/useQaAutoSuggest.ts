import { useCallback, useMemo } from "react";
import { isPrivateHistoryId } from "../storage/historyStore";
import type { QAMessage, TranslationHistoryRecord } from "../types";
import { findAutoSuggestCandidateKey } from "../utils/qaAutoSuggest";

export interface UseQaAutoSuggestParams {
  /** The user opted in to auto-suggestions. */
  enabled: boolean;
  privateMode: boolean;
  history: TranslationHistoryRecord | null;
  qaMessages: readonly QAMessage[];
  /** True while Q&A streams or an extraction panel / saved banner is already showing. */
  busy: boolean;
  dismissedKeys: readonly string[];
  dismissKey: (key: string) => Promise<void>;
  setEnabled: (enabled: boolean) => Promise<void>;
  /** Start a Q&A preference extraction for the current exchange. */
  startExtraction: () => void;
}

export interface QaAutoSuggestController {
  showBanner: boolean;
  /** Extract preferences from the exchange (and never offer it again). */
  accept: () => void;
  /** Hide the banner for this exchange only. */
  dismiss: () => void;
  /** Turn auto-suggestions off entirely. */
  disable: () => void;
}

/** Opt-in banner offering preference extraction after a Q&A exchange that states a preference. */
export function useQaAutoSuggest({
  enabled,
  privateMode,
  history,
  qaMessages,
  busy,
  dismissedKeys,
  dismissKey,
  setEnabled,
  startExtraction,
}: UseQaAutoSuggestParams): QaAutoSuggestController {
  const candidateKey = useMemo(() => {
    if (!enabled || privateMode || busy || !history || isPrivateHistoryId(history.id)) {
      return null;
    }
    return findAutoSuggestCandidateKey(history.id, qaMessages, dismissedKeys);
  }, [enabled, privateMode, busy, history, qaMessages, dismissedKeys]);

  const dismiss = useCallback(() => {
    if (candidateKey) void dismissKey(candidateKey);
  }, [candidateKey, dismissKey]);

  const accept = useCallback(() => {
    dismiss();
    startExtraction();
  }, [dismiss, startExtraction]);

  const disable = useCallback(() => {
    void setEnabled(false);
  }, [setEnabled]);

  return { showBanner: candidateKey !== null, accept, dismiss, disable };
}
