// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider, LOCALE_MESSAGES } from "../i18n";
import { SpeakButton } from "./SpeakButton";

const w = LOCALE_MESSAGES.en.workspace;
const VOICES = [
  { id: "vivian", name: "Vivian" },
  { id: "ryan", name: "Ryan" },
];

afterEach(cleanup);

function renderButton(voices: typeof VOICES) {
  const onClick = vi.fn();
  const onChange = vi.fn();
  render(
    <I18nProvider>
      <SpeakButton
        state="idle"
        idleTitle={w.speakSourceTitle}
        onClick={onClick}
        voiceMenu={{ voices, value: "vivian", onChange }}
      />
    </I18nProvider>,
  );
  return { onClick, onChange };
}

describe("SpeakButton", () => {
  it("offers the voices beside the button without starting to read", () => {
    const { onClick, onChange } = renderButton(VOICES);
    fireEvent.click(screen.getByRole("button", { name: `${w.speakVoice}: Vivian` }));
    expect(screen.getByRole("menuitemradio", { name: "Vivian" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Ryan" }));
    expect(onChange).toHaveBeenCalledWith("ryan");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("shows no menu when there is nothing to choose", () => {
    renderButton(VOICES.slice(0, 1));
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });
});
