import { describe, expect, it } from "vitest";
import { sanitizeErrorText } from "../services/llmErrors.ts";

describe("sanitizeErrorText", () => {
  it("removes the configured URL, host, key and header values", () => {
    const text = sanitizeErrorText(
      "POST https://gpu.example.org:8443/v1 to gpu.example.org:8443 with key abcd1234 and hdr-secret-1",
      {
        baseUrl: "https://gpu.example.org:8443/v1",
        apiKey: "abcd1234",
        extraHeaders: { "X-Token": "hdr-secret-1" },
      },
    );
    expect(text).toBe("POST [REDACTED_URL] to [REDACTED_HOST] with key [REDACTED] and [REDACTED]");
  });

  it("removes credentials, addresses and internal host names it was not told about", () => {
    const text = sanitizeErrorText(
      "Bearer abc.def sk-abcdefgh12 token=xyz from 10.0.0.5:8080, [::1]:9 and gpu-01.corp.local.",
    );
    expect(text).toBe(
      "Bearer [REDACTED] [REDACTED] token=[REDACTED] from [REDACTED_HOST], [REDACTED_HOST] and [REDACTED_HOST].",
    );
  });

  it("keeps public host names and sentence punctuation", () => {
    expect(sanitizeErrorText("api.openai.com said: model not found.")).toBe(
      "api.openai.com said: model not found.",
    );
  });

  it("replaces control characters and caps the length", () => {
    expect(sanitizeErrorText("line one\n\u0000line two")).toBe("line one line two");
    const long = sanitizeErrorText("x".repeat(500));
    expect(long).toHaveLength(300);
    expect(long.endsWith("...")).toBe(true);
  });
});
