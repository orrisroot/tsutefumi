import { describe, expect, it } from "vitest";
import {
  detectInitialLocale,
  formatRelativeTimestamp,
  interpolate,
  LOCALE_MESSAGES,
} from "./index.tsx";

function collectShapeKeys(value: unknown, prefix = ""): string[] {
  if (Array.isArray(value)) {
    return [`${prefix}[]#${value.length}`];
  }
  if (value && typeof value === "object") {
    return Object.keys(value)
      .sort()
      .flatMap((key) =>
        collectShapeKeys(
          (value as Record<string, unknown>)[key],
          prefix ? `${prefix}.${key}` : key,
        ),
      );
  }
  return [prefix];
}

describe("frontend i18n", () => {
  it("keeps identical message key structure across all locale files", () => {
    const enKeys = collectShapeKeys(LOCALE_MESSAGES.en);
    const jaKeys = collectShapeKeys(LOCALE_MESSAGES.ja);
    expect(jaKeys).toEqual(enKeys);
  });

  it("detects initial locale from saved preference or browser languages", () => {
    expect(detectInitialLocale("ja", ["en-US"])).toBe("ja");
    expect(detectInitialLocale("en", ["ja-JP"])).toBe("en");
    expect(detectInitialLocale(null, ["ja-JP", "en-US"])).toBe("ja");
    expect(detectInitialLocale(null, ["en-GB"])).toBe("en");
    expect(detectInitialLocale(null, ["fr-FR", "ja"])).toBe("ja");
    expect(detectInitialLocale("unsupported", ["de-DE"])).toBe("en");
  });

  it("interpolates named placeholders cleanly", () => {
    expect(interpolate("{current} / {max} chars", { current: "1,200", max: "20,000" })).toBe(
      "1,200 / 20,000 chars",
    );
    expect(interpolate("Hello {missing}", {})).toBe("Hello {missing}");
  });

  it("formats relative timestamps in the active locale", () => {
    const now = Date.UTC(2026, 11, 6, 12, 0, 0);
    const tenSecAgo = new Date(now - 10_000).toISOString();
    const fiveMinAgo = new Date(now - 5 * 60_000).toISOString();
    const threeHoursAgo = new Date(now - 3 * 3600_000).toISOString();

    expect(formatRelativeTimestamp(tenSecAgo, "en", now)).toBe("Just now");
    expect(formatRelativeTimestamp(fiveMinAgo, "en", now)).toBe("5m ago");
    expect(formatRelativeTimestamp(threeHoursAgo, "en", now)).toBe("3h ago");

    expect(formatRelativeTimestamp(tenSecAgo, "ja", now)).toBe("たった今");
    expect(formatRelativeTimestamp(fiveMinAgo, "ja", now)).toBe("5分前");
    expect(formatRelativeTimestamp(threeHoursAgo, "ja", now)).toBe("3時間前");
  });
});
