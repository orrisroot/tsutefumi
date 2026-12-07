export interface LanguageOption {
  code: string;
  label: string;
  native_label: string;
}

export interface TonePreset {
  id: string;
  label: string;
  description: string;
}

export interface AppMeta {
  source_languages: LanguageOption[];
  target_languages: LanguageOption[];
  tones: TonePreset[];
  quick_qa_suggestions: string[];
}

export interface ModelInfo {
  id: string;
  owned_by: string;
}

/** Public provider metadata served from the backend (URLs and API keys stay backend-only). */
export interface LLMProvider {
  id: string;
  name: string;
  description: string;
  default_model: string;
  models: ModelInfo[];
  discover_models: boolean;
  allow_custom_model: boolean;
  is_default: boolean;
}

export interface TranslateStreamRequest {
  provider_id?: string | null;
  model?: string;
  source_text: string;
  source_lang: string;
  target_lang: string;
  tone: string;
  custom_instruction?: string;
  previous_translation?: string;
}

export interface TranslateStreamResult {
  provider_id: string;
  provider_name: string;
  model_name: string;
  translated_text: string;
  reasoning_text: string;
}

export type TranslateStreamEvent =
  | { type: "start"; provider_id: string; provider_name: string; model: string }
  | { type: "reasoning"; delta: string }
  | { type: "promote_to_reasoning"; delta: string }
  | { type: "content"; delta: string }
  | { type: "done"; result: TranslateStreamResult }
  | { type: "error"; message: string };

export interface QAPastMessage {
  role: "user" | "assistant";
  content: string;
}

export interface QAStreamRequest {
  source_text: string;
  translated_text: string;
  source_lang: string;
  target_lang: string;
  tone: string;
  custom_instruction?: string;
  past_messages?: QAPastMessage[];
  question: string;
  provider_id?: string | null;
  model?: string;
  ui_lang?: string;
}

export interface QAStreamResult {
  provider_id: string;
  provider_name: string;
  model_name: string;
  content: string;
  reasoning_text: string;
}

export type QAStreamEvent =
  | { type: "start"; provider_id: string; provider_name: string; model: string }
  | { type: "reasoning"; delta: string }
  | { type: "promote_to_reasoning"; delta: string }
  | { type: "content"; delta: string }
  | { type: "done"; result: QAStreamResult }
  | { type: "error"; message: string };

export type MarkdownFormatTemplate = "document" | "summary_bullets" | "bilingual" | "notes";

export interface FormatStreamRequest {
  source_text?: string;
  translated_text: string;
  source_lang: string;
  target_lang: string;
  template: MarkdownFormatTemplate;
  custom_instruction?: string;
  provider_id?: string | null;
  model?: string;
  ui_lang?: string;
}

export interface FormatStreamResult {
  provider_id: string;
  provider_name: string;
  model_name: string;
  formatted_text: string;
  reasoning_text: string;
}

export type FormatStreamEvent =
  | { type: "start"; provider_id: string; provider_name: string; model: string }
  | { type: "reasoning"; delta: string }
  | { type: "promote_to_reasoning"; delta: string }
  | { type: "content"; delta: string }
  | { type: "done"; result: FormatStreamResult }
  | { type: "error"; message: string };
