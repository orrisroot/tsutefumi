import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_CUSTOM_INSTRUCTION_CHARS } from "../../shared/constants.ts";
import {
  loadCustomInstructionPreference,
  loadPersonalizationEnabledPreference,
  loadSelectedModelPreference,
  loadSelectedProviderPreference,
  loadSidebarOpenPreference,
  loadSourceLangPreference,
  loadTargetLangPreference,
  loadThemePreference,
  loadTonePreference,
  loadWorkspaceModePreference,
  providerModelStorageKey,
  STORAGE_KEYS,
  saveCustomInstructionPreference,
  savePersonalizationEnabledPreference,
  saveSelectedModelPreference,
  saveSelectedProviderPreference,
  saveSidebarOpenPreference,
  saveSourceLangPreference,
  saveTargetLangPreference,
  saveThemePreference,
  saveTonePreference,
  saveWorkspaceModePreference,
} from "./preferences";

function stubWindow(innerWidth = 1280) {
  const store = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
  vi.stubGlobal("window", { innerWidth, localStorage });
  return { store, localStorage };
}

describe("client localStorage preferences", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("prefixes every localStorage key with tsutefumi_", () => {
    for (const key of Object.values(STORAGE_KEYS)) {
      expect(key.startsWith("tsutefumi_")).toBe(true);
    }
    expect(providerModelStorageKey("prov-1")).toBe("tsutefumi_model:prov-1");
  });

  it("uses sensible defaults when localStorage is empty", () => {
    stubWindow(1280);
    expect(loadThemePreference()).toBe(false);
    expect(loadSidebarOpenPreference()).toBe(true);
    expect(loadSelectedProviderPreference()).toBe("");
    expect(loadSelectedModelPreference("prov-1")).toBe("");
    expect(loadWorkspaceModePreference()).toBe("text");
    expect(loadSourceLangPreference()).toBe("auto");
    expect(loadTargetLangPreference()).toBe("en");
    expect(loadTonePreference()).toBe("standard");
    expect(loadCustomInstructionPreference()).toBe("");
    expect(loadPersonalizationEnabledPreference()).toBe(true);

    // Narrow mobile viewports default the sidebar to closed when unset
    stubWindow(768);
    expect(loadSidebarOpenPreference()).toBe(false);
  });

  it("persists and restores theme, sidebar, provider/model, mode, languages, and tone settings", () => {
    const { store } = stubWindow(768);

    saveThemePreference(true);
    expect(store.get("tsutefumi_theme")).toBe("dark");
    expect(loadThemePreference()).toBe(true);

    saveSidebarOpenPreference(true);
    expect(store.get("tsutefumi_sidebar_open")).toBe("true");
    expect(loadSidebarOpenPreference()).toBe(true);
    saveSidebarOpenPreference(false);
    expect(store.get("tsutefumi_sidebar_open")).toBe("false");
    expect(loadSidebarOpenPreference()).toBe(false);

    saveSelectedProviderPreference("prov-a");
    expect(store.get("tsutefumi_provider_id")).toBe("prov-a");
    expect(loadSelectedProviderPreference()).toBe("prov-a");

    saveSelectedModelPreference("prov-a", "m_0123456789abcdef");
    expect(store.get("tsutefumi_model:prov-a")).toBe("m_0123456789abcdef");
    expect(loadSelectedModelPreference("prov-a")).toBe("m_0123456789abcdef");

    saveWorkspaceModePreference("document");
    expect(store.get("tsutefumi_workspace_mode")).toBe("document");
    expect(loadWorkspaceModePreference()).toBe("document");

    saveSourceLangPreference("ja");
    expect(store.get("tsutefumi_source_lang")).toBe("ja");
    expect(loadSourceLangPreference()).toBe("ja");

    saveTargetLangPreference("fr");
    expect(store.get("tsutefumi_target_lang")).toBe("fr");
    expect(loadTargetLangPreference()).toBe("fr");

    saveTonePreference("business");
    expect(store.get("tsutefumi_tone")).toBe("business");
    expect(loadTonePreference()).toBe("business");

    saveCustomInstructionPreference("Use formal academic phrasing.");
    expect(store.get("tsutefumi_custom_instruction")).toBe("Use formal academic phrasing.");
    expect(loadCustomInstructionPreference()).toBe("Use formal academic phrasing.");

    saveCustomInstructionPreference("");
    expect(store.has("tsutefumi_custom_instruction")).toBe(false);
    expect(loadCustomInstructionPreference()).toBe("");

    savePersonalizationEnabledPreference(false);
    expect(store.get("tsutefumi_personalization_enabled")).toBe("false");
    expect(loadPersonalizationEnabledPreference()).toBe(false);

    savePersonalizationEnabledPreference(true);
    expect(store.has("tsutefumi_personalization_enabled")).toBe(false);
    expect(loadPersonalizationEnabledPreference()).toBe(true);
  });

  it("falls back safely when stored preference values are invalid or oversized", () => {
    const { store } = stubWindow(1280);

    store.set(STORAGE_KEYS.sidebarOpen, "invalid");
    store.set(STORAGE_KEYS.workspaceMode, "unknown");
    store.set(STORAGE_KEYS.sourceLang, "xx");
    store.set(STORAGE_KEYS.targetLang, "auto");
    store.set(STORAGE_KEYS.tone, "unsupported");
    store.set(STORAGE_KEYS.customInstruction, "x".repeat(MAX_CUSTOM_INSTRUCTION_CHARS + 50));

    expect(loadSidebarOpenPreference()).toBe(true);
    expect(loadWorkspaceModePreference()).toBe("text");
    expect(loadSourceLangPreference()).toBe("auto");
    expect(loadTargetLangPreference()).toBe("en");
    expect(loadTonePreference()).toBe("standard");
    expect(loadCustomInstructionPreference()).toHaveLength(MAX_CUSTOM_INSTRUCTION_CHARS);

    // Invalid preference saves are ignored
    saveSourceLangPreference("xx");
    saveTargetLangPreference("auto");
    saveTonePreference("unsupported");
    expect(store.get(STORAGE_KEYS.sourceLang)).toBe("xx");
    expect(store.get(STORAGE_KEYS.targetLang)).toBe("auto");
    expect(store.get(STORAGE_KEYS.tone)).toBe("unsupported");
  });
});
