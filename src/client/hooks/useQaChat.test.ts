import { describe, expect, it } from "vitest";
import type { QAMessage, TranslationHistoryRecord } from "../types";
import { shownQaMessages } from "./useQaChat";

const T0 = "2026-01-01T00:00:00.000Z";

function record(overrides: Partial<TranslationHistoryRecord> = {}): TranslationHistoryRecord {
  return {
    id: "h-1",
    provider_id: "p",
    provider_name: "Provider",
    model_name: "model-a",
    source_lang: "en",
    target_lang: "ja",
    source_text: "Hello",
    translated_text: "こんにちは",
    reasoning_text: "",
    tone: "standard",
    custom_instruction: "",
    is_favorite: false,
    qa_messages: [],
    created_at: T0,
    updated_at: T0,
    ...overrides,
  };
}

function message(id: string, role: QAMessage["role"]): QAMessage {
  return { id, role, content: id, reasoning_text: "", model_name: "", created_at: T0 };
}

describe("shownQaMessages", () => {
  const kept = [message("q1", "user"), message("a1", "assistant")];
  const shown = record({ qa_messages: kept });

  it("is the record's own Q&A while nothing is pending", () => {
    expect(shownQaMessages(shown, null)).toBe(kept);
    expect(shownQaMessages(null, null)).toEqual([]);
  });

  it("adds the question being answered about the shown record", () => {
    const question = message("q2", "user");
    expect(shownQaMessages(shown, { historyId: "h-1", message: question })).toEqual([
      ...kept,
      question,
    ]);
  });

  it("leaves out a question about another record", () => {
    const question = message("q2", "user");
    expect(shownQaMessages(shown, { historyId: "h-2", message: question })).toBe(kept);
    expect(shownQaMessages(null, { historyId: "h-1", message: question })).toEqual([]);
  });
});
