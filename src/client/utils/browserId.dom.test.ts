// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BROWSER_ID_PATTERN } from "../../shared/constants.ts";
import { STORAGE_KEYS } from "./preferences";

/** A fresh copy of the modules, as after a page load. */
async function loadPage() {
  vi.resetModules();
  const { getBrowserId } = await import("./browserId");
  const { api } = await import("../api/client");
  return { getBrowserId, api };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("getBrowserId", () => {
  it("creates one random ID and keeps it across page loads", async () => {
    const id = (await loadPage()).getBrowserId();
    expect(id).toMatch(BROWSER_ID_PATTERN);
    expect(localStorage.getItem(STORAGE_KEYS.browserId)).toBe(id);
    expect((await loadPage()).getBrowserId()).toBe(id);
  });

  it("replaces a stored value the server would not accept", async () => {
    localStorage.setItem(STORAGE_KEYS.browserId, "bad value\n");
    const id = (await loadPage()).getBrowserId();
    expect(id).toMatch(BROWSER_ID_PATTERN);
    expect(localStorage.getItem(STORAGE_KEYS.browserId)).toBe(id);
  });

  it("stays the same within a page when the browser refuses storage", async () => {
    const refuse = () => {
      throw new DOMException("denied", "SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(refuse);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(refuse);
    const { getBrowserId } = await loadPage();
    expect(getBrowserId()).toBe(getBrowserId());
  });
});

describe("API requests", () => {
  function stubServer(meta: { count_browsers?: boolean }) {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(meta));
    vi.stubGlobal("fetch", fetchMock);
    return () => new Headers(fetchMock.mock.lastCall?.[1]?.headers);
  }

  it("neither create nor send a browser ID unless the server counts browsers", async () => {
    for (const meta of [{ count_browsers: false }, {}]) {
      const sentHeaders = stubServer(meta);
      const { api } = await loadPage();
      await api.getMeta();
      await api.transcribeAudio({ audio_data_url: "data:audio/wav;base64,AA==" });
      expect(sentHeaders().get("Content-Type")).toBe("application/json");
      expect(sentHeaders().has("X-TsuteFumi-Browser-Id")).toBe(false);
      expect(localStorage.getItem(STORAGE_KEYS.browserId)).toBeNull();
    }
  });

  it("send the browser ID with POST requests only", async () => {
    const sentHeaders = stubServer({ count_browsers: true });
    const { getBrowserId, api } = await loadPage();

    await api.getMeta();
    expect([...sentHeaders()]).toEqual([]);

    await api.transcribeAudio({ audio_data_url: "data:audio/wav;base64,AA==" });
    expect(sentHeaders().get("X-TsuteFumi-Browser-Id")).toBe(getBrowserId());
    await api.synthesizeSpeech({ text: "Hello" });
    expect(sentHeaders().get("X-TsuteFumi-Browser-Id")).toBe(getBrowserId());
    expect(sentHeaders().get("Accept")).toBe("audio/*, application/json");
  });
});
