export type {
  AppMeta,
  FormatStreamEvent,
  FormatStreamRequest,
  FormatStreamResult,
  LanguageOption,
  LLMProvider,
  MarkdownFormatTemplate,
  ModelInfo,
  QAPastMessage,
  QAStreamEvent,
  QAStreamRequest,
  QAStreamResult,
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
