import { ApiError, type ErrorCode } from "../api/client";
import { interpolate, type Messages } from "./index";

export type ApiErrorMessages = Messages["apiErrors"];

// Every code needs a message: adding a code without one is a compile error.
const MESSAGE_KEYS: Record<ErrorCode, keyof ApiErrorMessages> = {
  server_shutting_down: "serverShuttingDown",
  rate_limited: "rateLimited",
  provider_rate_limited: "providerRateLimited",
  too_many_streams: "tooManyStreams",
  request_too_large: "requestTooLarge",
  provider_not_found: "providerNotFound",
  no_providers: "noProviders",
  model_not_selected: "modelNotSelected",
  model_not_allowed: "modelNotAllowed",
  model_not_vision_capable: "modelNotVisionCapable",
  model_not_text_capable: "modelNotTextCapable",
  speech_to_text_not_configured: "speechToTextNotConfigured",
  text_to_speech_not_configured: "textToSpeechNotConfigured",
  upstream_timeout: "upstreamTimeout",
  upstream_unreachable: "upstreamUnreachable",
  upstream_http: "upstreamHttp",
  upstream_error: "upstreamError",
  output_too_long: "outputTooLong",
  output_token_limit: "outputTokenLimit",
  reasoning_only: "reasoningOnly",
  empty_response: "emptyResponse",
  content_filter: "contentFilter",
  unexpected_format: "unexpectedFormat",
  internal_error: "internalError",
  stream_timeout: "streamTimeout",
  stream_incomplete: "streamIncomplete",
  stream_unreadable: "streamUnreadable",
};

function isErrorCode(code: string): code is ErrorCode {
  return Object.hasOwn(MESSAGE_KEYS, code);
}

/** A message from the API with the code that lets the client word it (an {@link ApiError} is one). */
export interface ApiMessage {
  message: string;
  code?: string;
  retryAfterSeconds?: number;
}

/**
 * The text for a coded message from the API in the user's language, or `message` itself when
 * the code is missing or unknown (such as a code from a newer server).
 */
export function localizeApiMessage(
  { message, code, retryAfterSeconds }: ApiMessage,
  messages: ApiErrorMessages,
): string {
  if (!code || !isErrorCode(code)) return message;
  const key =
    code === "provider_rate_limited" && !retryAfterSeconds
      ? "providerRateLimitedShortly"
      : MESSAGE_KEYS[code];
  return interpolate(messages[key], { seconds: retryAfterSeconds ?? "", detail: message });
}

/** The same error with its message in the user's language; other errors are returned as is. */
export function localizeApiError(err: Error, messages: ApiErrorMessages): Error {
  if (!(err instanceof ApiError)) return err;
  const message = localizeApiMessage(err, messages);
  if (message === err.message) return err;
  return new ApiError(message, {
    status: err.status,
    retryAfterSeconds: err.retryAfterSeconds,
    code: err.code,
  });
}
