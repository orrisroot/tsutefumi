import { describe, expect, it } from "vitest";
import { apiError, llmErrorCode } from "../routes/apiErrors.ts";
import { LLMClientError } from "../services/llmClient.ts";

describe("apiErrors", () => {
  it("builds error bodies that keep the English detail next to the code", () => {
    expect(apiError("rate_limited", "Rate limit exceeded.")).toEqual({
      detail: "Rate limit exceeded.",
      code: "rate_limited",
    });
  });

  it("maps provider failures to codes the client explains", () => {
    expect(llmErrorCode(new LLMClientError("t", null, "timeout"))).toBe("upstream_timeout");
    expect(llmErrorCode(new LLMClientError("c", null, "connect"))).toBe("upstream_unreachable");
    expect(llmErrorCode(new LLMClientError("h", 500, "upstream_http"))).toBe("upstream_http");
    expect(llmErrorCode(new LLMClientError("r", 429, "upstream_http"))).toBe(
      "provider_rate_limited",
    );
    for (const kind of ["redirect", "parse", "stream", "unknown"] as const) {
      expect(llmErrorCode(new LLMClientError(kind, null, kind))).toBe("upstream_error");
    }
  });
});
