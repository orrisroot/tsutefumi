import { useCallback, useState } from "react";
import type {
  PersonalizationModalInitialView,
  PersonalizationModalTab,
} from "../components/PersonalizationModal";
import type { GlossaryEntryPrefill } from "../components/personalization/GlossaryTab";
import type { PreferenceRulePrefill } from "../components/personalization/PreferenceRulesTab";

export interface OpenPersonalizationOptions {
  tab?: PersonalizationModalTab;
  rulePrefill?: PreferenceRulePrefill | null;
  glossaryPrefill?: GlossaryEntryPrefill | null;
}

/** Open/close state of the personalization modal and the view it opens with. */
export function usePersonalizationModalState() {
  const [initialView, setInitialView] = useState<PersonalizationModalInitialView | null>(null);

  const open = useCallback((openAddForm = false, options?: OpenPersonalizationOptions) => {
    setInitialView({
      tab: options?.tab ?? "rules",
      openAddForm,
      rulePrefill: options?.rulePrefill ?? null,
      glossaryPrefill: options?.glossaryPrefill ?? null,
    });
  }, []);

  /** Open on the rules tab without a form; safe to pass directly as an event handler. */
  const openDefault = useCallback(() => open(false), [open]);

  const close = useCallback(() => setInitialView(null), []);

  return { isOpen: initialView !== null, initialView, open, openDefault, close };
}
