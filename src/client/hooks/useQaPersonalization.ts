import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { QAPersonalizationProps } from "../components/QAPanel";
import type { ExtractedRuleCandidate, QAMessage, TranslationHistoryRecord } from "../types";
import type { usePersonalization } from "./usePersonalization";
import type { ExtractionOrigin } from "./usePreferenceExtraction";
import { useQaAutoSuggest } from "./useQaAutoSuggest";

type Personalization = ReturnType<typeof usePersonalization>;

export interface UseQaPersonalizationParams {
  personalization: Pick<
    Personalization,
    | "profiles"
    | "activeProfileIds"
    | "autoSuggestEnabled"
    | "dismissedSuggestions"
    | "setAutoSuggestEnabled"
    | "dismissAutoSuggestKey"
    | "isExtracting"
    | "extractReasoning"
    | "extractCandidates"
    | "extractError"
    | "extractCompleted"
    | "runExtraction"
    | "stopExtraction"
    | "clearExtraction"
    | "saveExtractedCandidates"
  >;
  privateMode: boolean;
  /** Private Mode is on or the record was made in it: nothing is learned from its Q&A. */
  isPrivate: boolean;
  currentHistory: TranslationHistoryRecord | null;
  qaMessages: readonly QAMessage[];
  isQaStreaming: boolean;
  languages: QAPersonalizationProps["languages"];
  tones: QAPersonalizationProps["tones"];
  onOpenManage: QAPersonalizationProps["onOpenManage"];
}

/**
 * What the Q&A panel offers for learning from the conversation: extracting rules and terms on
 * request or from the opt-in banner, saving them, and the notice of what was saved.
 */
export function useQaPersonalization({
  personalization,
  privateMode,
  isPrivate,
  currentHistory,
  qaMessages,
  isQaStreaming,
  languages,
  tones,
  onOpenManage,
}: UseQaPersonalizationParams) {
  const {
    profiles,
    activeProfileIds,
    autoSuggestEnabled,
    dismissedSuggestions,
    setAutoSuggestEnabled,
    dismissAutoSuggestKey,
    isExtracting,
    extractReasoning,
    extractCandidates,
    extractError,
    extractCompleted,
    runExtraction,
    stopExtraction,
    clearExtraction,
    saveExtractedCandidates,
  } = personalization;

  const [savedNotice, setSavedNotice] = useState<{
    historyId: string | null;
    count: number;
  } | null>(null);

  const activeHistoryId = currentHistory?.id ?? null;
  const savedNoticeCount =
    !isPrivate && savedNotice && savedNotice.historyId === activeHistoryId ? savedNotice.count : 0;

  // Clear saved banner when navigating away from the history item where it was created
  const prevHistoryIdForNoticeRef = useRef<string | null>(activeHistoryId);
  useEffect(() => {
    if (prevHistoryIdForNoticeRef.current !== activeHistoryId) {
      prevHistoryIdForNoticeRef.current = activeHistoryId;
      setSavedNotice(null);
    }
  }, [activeHistoryId]);

  /** Drops the candidates and the saved notice, as when the Q&A is cleared. */
  const clear = useCallback(() => {
    clearExtraction();
    setSavedNotice(null);
  }, [clearExtraction]);

  const startExtraction = useCallback(
    (origin: ExtractionOrigin) => {
      setSavedNotice(null);
      void runExtraction(currentHistory, qaMessages, { origin });
    },
    [runExtraction, currentHistory, qaMessages],
  );

  const handleExtract = useCallback(() => startExtraction("qa_extract"), [startExtraction]);
  const handleStartAutoExtraction = useCallback(
    () => startExtraction("qa_auto"),
    [startExtraction],
  );

  const handleSaveExtracted = useCallback(
    async (selected: ExtractedRuleCandidate[], profileId?: string): Promise<number> => {
      const historyId = currentHistory?.id ?? null;
      const saved = await saveExtractedCandidates(selected, { historyId, profileId });
      if (saved.totalSaved > 0) {
        setSavedNotice({ historyId, count: saved.totalSaved });
      }
      return saved.totalSaved;
    },
    [saveExtractedCandidates, currentHistory?.id],
  );

  const handleDismissSavedNotice = useCallback(() => {
    setSavedNotice(null);
  }, []);

  // Opt-in auto-suggest banner for the latest completed Q&A exchange
  const autoSuggest = useQaAutoSuggest({
    enabled: autoSuggestEnabled,
    privateMode,
    history: currentHistory,
    qaMessages,
    busy:
      isQaStreaming ||
      isExtracting ||
      extractCompleted ||
      Boolean(extractError) ||
      savedNoticeCount > 0,
    dismissedKeys: dismissedSuggestions,
    dismissKey: dismissAutoSuggestKey,
    setEnabled: setAutoSuggestEnabled,
    startExtraction: handleStartAutoExtraction,
  });

  const panelProps = useMemo<QAPersonalizationProps>(
    () => ({
      isPrivate,
      isExtracting,
      extractReasoning,
      extractCandidates,
      extractError,
      extractCompleted,
      savedNoticeCount,
      showAutoSuggestBanner: autoSuggest.showBanner,
      profiles,
      activeProfileIds,
      languages,
      tones,
      onExtract: handleExtract,
      onAcceptAutoSuggest: autoSuggest.accept,
      onDismissAutoSuggest: autoSuggest.dismiss,
      onDisableAutoSuggest: autoSuggest.disable,
      onStopExtract: stopExtraction,
      onDismissExtract: clearExtraction,
      onSaveExtracted: handleSaveExtracted,
      onDismissSavedNotice: handleDismissSavedNotice,
      onOpenManage,
    }),
    [
      isPrivate,
      isExtracting,
      extractReasoning,
      extractCandidates,
      extractError,
      extractCompleted,
      savedNoticeCount,
      autoSuggest.showBanner,
      autoSuggest.accept,
      autoSuggest.dismiss,
      autoSuggest.disable,
      profiles,
      activeProfileIds,
      languages,
      tones,
      handleExtract,
      stopExtraction,
      clearExtraction,
      handleSaveExtracted,
      handleDismissSavedNotice,
      onOpenManage,
    ],
  );

  return { panelProps, clear };
}
