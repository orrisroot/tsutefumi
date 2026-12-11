import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import { localizeApiError, localizeApiMessage } from "./apiErrors";
import { LOCALE_MESSAGES } from "./index";

const ja = LOCALE_MESSAGES.ja.apiErrors;

describe("localizeApiMessage", () => {
  it("uses the user's language for known codes, with the wait when there is one", () => {
    expect(
      localizeApiMessage(
        {
          message: "Provider is rate-limited.",
          code: "provider_rate_limited",
          retryAfterSeconds: 30,
        },
        ja,
      ),
    ).toBe("AI プロバイダーが一時的に利用制限中です。30 秒後にもう一度お試しください。");
    expect(
      localizeApiMessage(
        { message: "Provider is rate-limited.", code: "provider_rate_limited" },
        ja,
      ),
    ).toBe("AI プロバイダーが一時的に利用制限中です。しばらくしてからもう一度お試しください。");
    expect(
      localizeApiMessage(
        { message: "Timed out.", code: "upstream_timeout" },
        LOCALE_MESSAGES.en.apiErrors,
      ),
    ).toBe("The AI provider took too long to respond. Please try again.");
  });

  it("keeps the server's text without a code or for a code it does not know", () => {
    expect(localizeApiMessage({ message: "Plain." }, ja)).toBe("Plain.");
    expect(localizeApiMessage({ message: "Newer.", code: "future_code" }, ja)).toBe("Newer.");
  });
});

describe("localizeApiError", () => {
  it("returns other errors unchanged and keeps the status of localized ones", () => {
    const plain = new Error("boom");
    expect(localizeApiError(plain, ja)).toBe(plain);
    const uncoded = new ApiError("Bad request.", { status: 400 });
    expect(localizeApiError(uncoded, ja)).toBe(uncoded);

    const localized = localizeApiError(
      new ApiError("Shutting down.", { status: 503, code: "server_shutting_down" }),
      ja,
    );
    expect(localized).toBeInstanceOf(ApiError);
    expect(localized).toMatchObject({ status: 503, code: "server_shutting_down" });
    expect(localized.message).toContain("サーバーが停止処理中");
  });
});
