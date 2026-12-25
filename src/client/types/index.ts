export type {
  ApiErrorCode,
  AppMeta,
  AudioTranscribeRequest,
  AudioTranscribeResult,
  AutoSuggestConfig,
  ConsolidatedRuleGroup,
  ConsolidatePreferencesStreamEvent,
  ConsolidatePreferencesStreamRequest,
  ConsolidatePreferencesStreamResult,
  ConsolidateRuleInput,
  ExtractedGlossaryCandidate,
  ExtractedPreferenceCandidate,
  ExtractedRuleCandidate,
  ExtractPreferencesStreamEvent,
  ExtractPreferencesStreamRequest,
  ExtractPreferencesStreamResult,
  FormatStreamEvent,
  FormatStreamRequest,
  FormatStreamResult,
  GlossaryEntryRecord,
  ImageTranscribeStreamEvent,
  ImageTranscribeStreamRequest,
  ImageTranscribeStreamResult,
  LanguageOption,
  LLMProvider,
  MarkdownFormatTemplate,
  ModelInfo,
  ModelListResponse,
  ModelModality,
  PersonalizationExportBundle,
  PersonalizationMetaRecord,
  PreferenceRuleCategory,
  PreferenceRuleRecord,
  PromptGlossaryEntry,
  PromptPreferenceRule,
  QAPastMessage,
  QAStreamEvent,
  QAStreamRequest,
  QAStreamResult,
  RuleApplyTarget,
  RuleOrigin,
  RuleProfileOwnership,
  RuleProfileRecord,
  RuleProvenance,
  RuleScope,
  RuleSyncMetadata,
  SpeechServices,
  SpeechSynthesisRequest,
  SpeechVoice,
  StreamErrorEvent,
  TonePreset,
  TranslateStreamEvent,
  TranslateStreamRequest,
  TranslateStreamResult,
} from "../../shared/types.ts";

export interface QAMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning_text: string;
  model_name: string;
  created_at: string;
}

export interface TranslationHistoryRecord {
  id: string;
  provider_id: string;
  provider_name: string;
  model_name: string;
  source_lang: string;
  target_lang: string;
  source_text: string;
  translated_text: string;
  reasoning_text: string;
  tone: string;
  custom_instruction: string;
  is_favorite: boolean;
  qa_messages: QAMessage[];
  created_at: string;
  updated_at: string;
}

/**
 * Lightweight projection used by the history sidebar so rendering hundreds of
 * history items does not keep megabytes of full texts, reasoning, or Q&A logs in React state.
 */
export interface HistorySummaryRecord {
  id: string;
  provider_id: string;
  provider_name: string;
  model_name: string;
  source_lang: string;
  target_lang: string;
  source_preview: string;
  translated_preview: string;
  tone: string;
  is_favorite: boolean;
  qa_count: number;
  created_at: string;
  updated_at: string;
}
