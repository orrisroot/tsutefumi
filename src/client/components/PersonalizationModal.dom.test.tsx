// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { I18nProvider, LOCALE_MESSAGES } from "../i18n";
import { STORAGE_KEYS } from "../utils/preferences";
import { PersonalizationModal } from "./PersonalizationModal";
import { makePersonalizationModalProps } from "./personalizationModal.testProps";

const p = LOCALE_MESSAGES.en.personalization;

function openOnSelection() {
  render(
    <I18nProvider>
      <PersonalizationModal
        {...makePersonalizationModalProps({
          initialView: {
            tab: "glossary",
            openAddForm: true,
            glossaryPrefill: { sourceTerm: "tenant", targetTerm: "組織", origin: "selection" },
          },
        })}
      />
    </I18nProvider>,
  );
}

const sourceTerm = () =>
  screen.queryByPlaceholderText<HTMLInputElement>(p.glossarySourceTermPlaceholder);

function leaveGlossaryAndReturn() {
  fireEvent.click(screen.getByRole("tab", { name: new RegExp(p.tabRules) }));
  fireEvent.click(screen.getByRole("tab", { name: new RegExp(p.tabGlossary) }));
}

beforeEach(() => {
  localStorage.setItem(STORAGE_KEYS.locale, "en");
});

afterEach(cleanup);

describe("PersonalizationModal opened on a selection", () => {
  it("keeps the add form closed on returning to the tab once the term is saved", async () => {
    openOnSelection();
    const form = sourceTerm()?.closest("form");
    if (!form) throw new Error("the add form is not open");
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(sourceTerm()).toBeNull();

    leaveGlossaryAndReturn();
    expect(sourceTerm()).toBeNull();
  });

  it("keeps the add form closed on returning to the tab once it is cancelled", () => {
    openOnSelection();
    fireEvent.click(screen.getByRole("button", { name: p.cancelButton }));
    leaveGlossaryAndReturn();
    expect(sourceTerm()).toBeNull();
  });

  it("offers the selection again when the tab was left with the form open", () => {
    openOnSelection();
    leaveGlossaryAndReturn();
    expect(sourceTerm()?.value).toBe("tenant");
  });
});
