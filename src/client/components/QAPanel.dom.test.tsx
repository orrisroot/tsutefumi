// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider, LOCALE_MESSAGES } from "../i18n";
import type { QAMessage } from "../types";
import { STORAGE_KEYS } from "../utils/preferences";
import { QAPanel } from "./QAPanel";

const en = LOCALE_MESSAGES.en;

const message = (id: string): QAMessage => ({
  id,
  role: "user",
  content: `Question ${id}`,
  reasoning_text: "",
  model_name: "",
  created_at: "2026-12-01T00:00:00.000Z",
});

const onSendQuestion = vi.fn();

function panel(props: { historyId: string; isStreaming?: boolean; streamingAnswer?: string }) {
  return (
    <I18nProvider>
      <QAPanel
        messages={[message(props.historyId)]}
        suggestions={[]}
        isStreaming={false}
        streamingAnswer=""
        streamingReasoning=""
        error={null}
        onSendQuestion={onSendQuestion}
        onStopStreaming={vi.fn()}
        onClearQA={vi.fn()}
        {...props}
      />
    </I18nProvider>
  );
}

const scrollIntoView = vi.fn();

beforeEach(() => {
  localStorage.setItem(STORAGE_KEYS.locale, "en");
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(scrollIntoView);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  scrollIntoView.mockClear();
  onSendQuestion.mockClear();
});

describe("QAPanel scrolling", () => {
  it("does not move the page when a record is opened", () => {
    const { rerender } = render(panel({ historyId: "a" }));
    rerender(panel({ historyId: "b" }));
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("follows an answer until the reader scrolls away from its end", () => {
    const { rerender } = render(panel({ historyId: "a" }));
    rerender(panel({ historyId: "a", isStreaming: true }));
    rerender(panel({ historyId: "a", isStreaming: true, streamingAnswer: "One" }));
    expect(scrollIntoView).toHaveBeenCalledTimes(2);

    // Everything is now far below the visible area
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, window.innerHeight + 500, 100, 0),
    );
    fireEvent.scroll(document);
    rerender(panel({ historyId: "a", isStreaming: true, streamingAnswer: "One two" }));
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });
});

describe("QAPanel question input", () => {
  it("does not send on the Enter that confirms a conversion", () => {
    render(panel({ historyId: "a" }));
    const input = screen.getByPlaceholderText(en.qa.inputPlaceholder);
    fireEvent.change(input, { target: { value: "変換" } });

    // Safari has already ended the composition; other browsers have not
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onSendQuestion).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    expect(onSendQuestion).toHaveBeenCalledWith("変換");
  });
});
