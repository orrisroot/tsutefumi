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
  /** Whether the server counts active browsers, so that browsers send their ID only when it does. */
  count_browsers: boolean;
}

/** A modality a model can consume or produce. `text` is the default for both directions. */
export type ModelModality = "text" | "image" | "audio";

export interface ModelInfo {
  id: string;
  name?: string;
  owned_by: string;
  /** Input capabilities (configured, or inferred from discovery metadata). Defaults to text. */
  input?: ModelModality[];
  /** Output capabilities. Defaults to text. */
  output?: ModelModality[];
}

/** A provider's models. With a warning, discovery failed and only configured models are listed. */
export interface ModelListResponse {
  models: ModelInfo[];
  /** Why discovery failed, in English; the client shows its own text for `warning_code`. */
  warning?: string;
  warning_code?: ApiErrorCode;
  /** With a rate-limit warning: seconds until models can be discovered again. */
  retry_after_seconds?: number;
}

/** A voice for reading aloud. */
export interface SpeechVoice {
  id: string;
  name: string;
}

/**
 * The speech services the administrator set up, independent of the LLM providers (connection
 * details and model IDs stay backend-only). `name` is where audio or text is sent to.
 */
export interface SpeechServices {
  /** Voice input; null when not configured. */
  stt: { name: string } | null;
  /** Reading aloud; null when not configured. */
  tts: {
    name: string;
    /** Whether PCM audio can be streamed while it is synthesized. */
    streaming: boolean;
    /** The voices users choose from; the first is the default. */
    voices: SpeechVoice[];
  } | null;
}

/** Public provider metadata served from the backend (URLs and API keys stay backend-only). */
export interface LLMProvider {
  id: string;
  name: string;
  description: string;
  default_model: string;
  models: ModelInfo[];
  discover_models: boolean;
  is_default: boolean;
}

export type RuleProfileOwnership = "personal" | "team";
export type PreferenceRuleCategory = "style" | "tone" | "terminology" | "qa";
export type RuleApplyTarget = "translate" | "qa";
export type RuleOrigin = "manual" | "qa_extract" | "qa_auto" | "selection" | "merged" | "import";

export interface RuleScope {
  /** Source language code (e.g. "en", "ja") or null for any source language. */
  source_lang: string | null;
  /** Target language code (e.g. "ja", "en") or null for any target language. */
  target_lang: string | null;
  /** Tone preset IDs where this rule applies; empty array means all tones. */
  tones: string[];
}

export interface RuleProvenance {
  history_id?: string | null;
  qa_message_ids?: string[];
  snippet?: string;
  merged_from_ids?: string[];
}

export interface RuleSyncMetadata {
  remote_id?: string | null;
  etag?: string | null;
  revision?: number;
  synced_at?: string | null;
}

export interface RuleProfileRecord {
  id: string;
  schema_version: 1;
  name: string;
  description: string;
  is_default: boolean;
  ownership: RuleProfileOwnership;
  read_only: boolean;
  enabled: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
  sync?: RuleSyncMetadata;
}

export interface PreferenceRuleRecord {
  id: string;
  schema_version: 1;
  profile_id: string;
  category: PreferenceRuleCategory;
  rule: string;
  applies_to: RuleApplyTarget[];
  scope: RuleScope;
  enabled: boolean;
  priority: number;
  origin: RuleOrigin;
  provenance: RuleProvenance | null;
  created_at: string;
  updated_at: string;
  sync?: RuleSyncMetadata;
}

export interface GlossaryEntryRecord {
  id: string;
  schema_version: 1;
  profile_id: string;
  source_term: string;
  source_term_normalized: string;
  target_term: string;
  do_not_translate: boolean;
  case_sensitive: boolean;
  note: string;
  scope: RuleScope;
  enabled: boolean;
  priority: number;
  origin: RuleOrigin;
  provenance: RuleProvenance | null;
  created_at: string;
  updated_at: string;
  sync?: RuleSyncMetadata;
}

export interface PersonalizationMetaRecord {
  key: string;
  value: unknown;
  updated_at: string;
}

export interface PersonalizationExportBundle {
  format: "tsutefumi-personalization";
  schema_version: 1;
  exported_at: string;
  profiles: RuleProfileRecord[];
  preference_rules: PreferenceRuleRecord[];
  glossary_entries: GlossaryEntryRecord[];
}

export interface PromptPreferenceRule {
  category: PreferenceRuleCategory;
  rule: string;
}

export interface PromptGlossaryEntry {
  source_term: string;
  target_term?: string;
  do_not_translate?: boolean;
  note?: string;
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
  user_preferences?: PromptPreferenceRule[];
  glossary_terms?: PromptGlossaryEntry[];
}

export interface TranslateStreamResult {
  provider_id: string;
  provider_name: string;
  model_name: string;
  translated_text: string;
  reasoning_text: string;
}

/**
 * Why a request or stream failed, for errors the UI explains to the user. The client shows its
 * own localized text for a code it knows and the English `detail` / `message` otherwise.
 * Errors users should never meet (auth, origin, method, content type, request validation)
 * carry no code.
 */
export type ApiErrorCode =
  | "server_shutting_down"
  | "rate_limited"
  | "provider_rate_limited"
  | "too_many_streams"
  | "request_too_large"
  | "provider_not_found"
  | "no_providers"
  | "model_not_selected"
  | "model_not_allowed"
  | "model_not_vision_capable"
  | "model_not_text_capable"
  | "speech_to_text_not_configured"
  | "text_to_speech_not_configured"
  | "upstream_timeout"
  | "upstream_unreachable"
  | "upstream_http"
  | "upstream_error"
  | "output_too_long"
  | "output_token_limit"
  | "reasoning_only"
  | "empty_response"
  | "content_filter"
  | "unexpected_format"
  | "internal_error";

/** JSON body of an API error response. */
export interface ApiErrorBody {
  detail: string;
  code?: ApiErrorCode;
}

/**
 * Final event of a stream that failed. `status` mirrors the HTTP status of the failure when the
 * stream had already started (for example 429 when the provider rate-limited the request), so
 * clients can retry the same way as for an HTTP error response.
 */
export interface StreamErrorEvent {
  type: "error";
  message: string;
  code?: ApiErrorCode;
  status?: number;
  retry_after_seconds?: number;
}

export type TranslateStreamEvent =
  | { type: "start"; provider_id: string; provider_name: string; model: string }
  | { type: "reasoning"; delta: string }
  | { type: "promote_to_reasoning"; delta: string }
  | { type: "content"; delta: string }
  | { type: "done"; result: TranslateStreamResult }
  | StreamErrorEvent;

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
  user_preferences?: PromptPreferenceRule[];
  glossary_terms?: PromptGlossaryEntry[];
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
  | StreamErrorEvent;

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
  | StreamErrorEvent;

/** Transcribe the text in an image with a vision-capable model (the result lands in the source pane). */
export interface ImageTranscribeStreamRequest {
  /** `data:image/<type>;base64,...` URL produced by the client-side image resize. */
  image_data_url: string;
  provider_id?: string | null;
  model?: string;
}

export interface ImageTranscribeStreamResult {
  provider_id: string;
  provider_name: string;
  model_name: string;
  transcribed_text: string;
  reasoning_text: string;
}

export type ImageTranscribeStreamEvent =
  | { type: "start"; provider_id: string; provider_name: string; model: string }
  | { type: "reasoning"; delta: string }
  | { type: "promote_to_reasoning"; delta: string }
  | { type: "content"; delta: string }
  | { type: "done"; result: ImageTranscribeStreamResult }
  | StreamErrorEvent;

/** Transcribe recorded speech to text (the result is appended to the source pane). */
export interface AudioTranscribeRequest {
  /** `data:audio/<type>;base64,...` URL captured from the browser microphone. */
  audio_data_url: string;
  /** Optional source language hint (Whisper language code); "auto" omits it. */
  source_lang?: string;
}

export interface AudioTranscribeResult {
  transcribed_text: string;
}

/** Synthesize speech audio for the supplied text. */
export interface SpeechSynthesisRequest {
  text: string;
  /** Optional text language hint (TsuteFumi language code or "auto"). */
  language?: string;
  /** ID of a configured voice; the default voice is used when it is missing or unknown. */
  voice?: string;
  /** Request streamed raw PCM (`audio/pcm`) instead of a complete audio blob. */
  stream?: boolean;
}

export interface ExtractedPreferenceCandidate {
  kind: "preference";
  category: PreferenceRuleCategory;
  rule: string;
  applies_to: RuleApplyTarget[];
  scope: RuleScope;
  reason: string;
}

export interface ExtractedGlossaryCandidate {
  kind: "glossary";
  source_term: string;
  target_term: string;
  do_not_translate: boolean;
  note: string;
  scope: RuleScope;
  reason: string;
}

export type ExtractedRuleCandidate = ExtractedPreferenceCandidate | ExtractedGlossaryCandidate;

export interface AutoSuggestConfig {
  enabled: boolean;
}

export interface ExtractPreferencesStreamRequest {
  source_text: string;
  translated_text: string;
  source_lang: string;
  target_lang: string;
  tone: string;
  custom_instruction?: string;
  qa_messages: QAPastMessage[];
  existing_preferences?: PromptPreferenceRule[];
  existing_glossary?: PromptGlossaryEntry[];
  include_glossary?: boolean;
  provider_id?: string | null;
  model?: string;
  ui_lang?: string;
}

export interface ExtractPreferencesStreamResult {
  provider_id: string;
  provider_name: string;
  model_name: string;
  candidates: ExtractedRuleCandidate[];
  reasoning_text: string;
}

export type ExtractPreferencesStreamEvent =
  | { type: "start"; provider_id: string; provider_name: string; model: string }
  | { type: "reasoning"; delta: string }
  | { type: "promote_to_reasoning"; delta: string }
  | { type: "done"; result: ExtractPreferencesStreamResult }
  | StreamErrorEvent;

export interface ConsolidateRuleInput {
  id: string;
  category: PreferenceRuleCategory;
  rule: string;
  applies_to: RuleApplyTarget[];
  scope: RuleScope;
}

export interface ConsolidatedRuleGroup {
  source_rule_ids: string[];
  merged_rule: string;
  category: PreferenceRuleCategory;
  applies_to: RuleApplyTarget[];
  scope: RuleScope;
  reason: string;
}

export interface ConsolidatePreferencesStreamRequest {
  rules: ConsolidateRuleInput[];
  provider_id?: string | null;
  model?: string;
  ui_lang?: string;
}

export interface ConsolidatePreferencesStreamResult {
  provider_id: string;
  provider_name: string;
  model_name: string;
  groups: ConsolidatedRuleGroup[];
  reasoning_text: string;
}

export type ConsolidatePreferencesStreamEvent =
  | { type: "start"; provider_id: string; provider_name: string; model: string }
  | { type: "reasoning"; delta: string }
  | { type: "promote_to_reasoning"; delta: string }
  | { type: "done"; result: ConsolidatePreferencesStreamResult }
  | StreamErrorEvent;

/** Text by display language, or under `""` for every language. */
export type LocalizedText = Readonly<Record<string, string>>;

/** Site branding the server embeds in index.html; null fields keep the default. */
export interface ClientBranding {
  title: LocalizedText | null;
  /** An empty text hides the tagline. */
  tagline: LocalizedText | null;
  logo_url: string | null;
}
