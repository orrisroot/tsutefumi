/** Error bodies and codes the client turns into localized messages. */

import type { Context } from "hono";
import type { ApiErrorBody, ApiErrorCode } from "../../shared/types.ts";
import type { LLMClientError } from "../services/llmErrors.ts";

export function apiError(code: ApiErrorCode, detail: string): ApiErrorBody {
  return { detail, code };
}

export function methodNotAllowed(c: Context, allowHeader: string): Response {
  c.header("Allow", allowHeader);
  return c.json({ detail: "Method Not Allowed" }, 405);
}

/** What a failed provider call means to the user; the English message keeps the details. */
export function llmErrorCode(err: LLMClientError): ApiErrorCode {
  switch (err.errorKind) {
    case "timeout":
      return "upstream_timeout";
    case "connect":
      return "upstream_unreachable";
    case "upstream_http":
      return err.statusCode === 429 ? "provider_rate_limited" : "upstream_http";
    default:
      return "upstream_error";
  }
}
