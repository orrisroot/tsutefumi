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
  upstream_timeout: "upstreamTimeout",
  upstream_unreachable: "upstreamUnreachable",
  upstream_http: "upstreamHttp",
  upstream_error: "upstreamError",
  output_too_long: "outputTooLong",
  output_token_limit: "outputTokenLimit",
  reasoning_only: "reasoningOnly",
  empty_response: "emptyResponse",
  content_filter: "contentFilter",
  internal_error: "internalError",
  stream_timeout: "streamTimeout",
  stream_incomplete: "streamIncomplete",
  stream_unreadable: "streamUnreadable",
};

function isErrorCode(code: string): code is ErrorCode {
  return Object.hasOwn(MESSAGE_KEYS, code);
}

/**
 * The same error with its message in the user's language. Errors without a known code (other
 * errors, or codes from a newer server) keep their own message.
 */
export function localizeApiError(err: Error, messages: ApiErrorMessages): Error {
  if (!(err instanceof ApiError) || !err.code || !isErrorCode(err.code)) return err;
  const seconds = err.retryAfterSeconds;
  const key =
    err.code === "provider_rate_limited" && !seconds
      ? "providerRateLimitedShortly"
      : MESSAGE_KEYS[err.code];
  const message = interpolate(messages[key], { seconds: seconds ?? "", detail: err.message });
  return new ApiError(message, {
    status: err.status,
    retryAfterSeconds: err.retryAfterSeconds,
    code: err.code,
  });
}
