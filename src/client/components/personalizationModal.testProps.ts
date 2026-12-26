import type { PersonalizationModalProps } from "./PersonalizationModal";

/** Inert PersonalizationModal props; tests override only the groups they exercise. */
export function makePersonalizationModalProps(
  overrides: {
    data?: Partial<PersonalizationModalProps["data"]>;
    status?: Partial<PersonalizationModalProps["status"]>;
    initialView?: PersonalizationModalProps["initialView"];
  } = {},
): PersonalizationModalProps {
  return {
    data: {
      profiles: [],
      activeProfileIds: ["default"],
      rules: [],
      glossaryEntries: [],
      ...overrides.data,
    },
    status: {
      personalizationEnabled: true,
      autoSuggestEnabled: false,
      privateMode: false,
      usingMemoryFallback: false,
      hasProvider: false,
      ...overrides.status,
    },
    display: {
      languages: [
        { code: "auto", label: "Auto Detect", native_label: "Auto" },
        { code: "ja", label: "Japanese", native_label: "日本語" },
        { code: "en", label: "English", native_label: "English" },
      ],
      tones: [
        { id: "standard", label: "Standard", description: "Default tone" },
        { id: "business", label: "Business", description: "Formal business tone" },
      ],
      defaultTargetLang: "ja",
    },
    initialView: overrides.initialView,
    actions: {
      toggleEnabled: () => {},
      toggleAutoSuggest: async () => {},
      profiles: {
        add: async () => null,
        update: async () => null,
        remove: async () => false,
        toggleActive: async () => {},
      },
      rules: {
        add: async () => null,
        update: async () => null,
        toggle: async () => {},
        remove: async () => {},
        clear: async () => {},
      },
      glossary: {
        add: async () => null,
        update: async () => null,
        toggle: async () => {},
        remove: async () => {},
        clear: async () => {},
        exportCsv: async () => {},
        importCsv: async () => ({ imported: 0, skipped: 0, invalidLanguage: 0 }),
      },
      backup: {
        exportJson: async () => {},
        importJson: async () => ({
          profilesImported: 0,
          preferenceRulesImported: 0,
          glossaryEntriesImported: 0,
          skipped: 0,
        }),
      },
    },
    consolidation: {
      isRunning: false,
      reasoning: "",
      groups: [],
      error: null,
      completed: false,
      run: () => {},
      stop: () => {},
      clear: () => {},
      apply: async () => ({ created: [], removedIds: [], skippedGroups: 0 }),
    },
    onClose: () => {},
  };
}
