import { describe, expect, it } from "vitest";
import { resolveApiBase } from "./client";

describe("resolveApiBase", () => {
  it("uses explicit VITE_API_BASE_URL when provided", () => {
    expect(resolveApiBase("https://api.example.com/translate/api/", "./")).toBe(
      "https://api.example.com/translate/api",
    );
    expect(resolveApiBase("/custom-api/", "/")).toBe("/custom-api");
  });

  it("resolves to relative ./api for portable production builds", () => {
    expect(resolveApiBase("", "./")).toBe("./api");
    expect(resolveApiBase(undefined, "./")).toBe("./api");
    expect(resolveApiBase(undefined, "")).toBe("./api");
  });

  it("prefixes /api with Vite BASE_URL during root or subpath development", () => {
    expect(resolveApiBase("", "/")).toBe("/api");
    expect(resolveApiBase("", "/translate/")).toBe("/translate/api");
    expect(resolveApiBase("", "/tools/translate/")).toBe("/tools/translate/api");
  });
});
