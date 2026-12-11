import { describe, expect, it, vi } from "vitest";
import type { QAMessage, TranslationHistoryRecord } from "../types";
import { type HistoryStore, isPrivateContext } from "./historyStore";
import {
  createPrivateHistoryWriter,
  createStoredHistoryWriter,
  historyWriterFor,
  type SaveTranslationInput,
} from "./historyWriter";

const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-01-02T00:00:00.000Z";

function record(overrides: Partial<TranslationHistoryRecord> = {}): TranslationHistoryRecord {
  return {
    id: "stored-1",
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
  return { id, role, content: id, reasoning_text: "", model_name: "", created_at: T1 };
}

function input(overrides: Partial<SaveTranslationInput> = {}): SaveTranslationInput {
  return {
    existing: null,
    provider_id: "p2",
    provider_name: "Provider 2",
    model_name: "model-b",
    source_lang: "en",
    target_lang: "ja",
    source_text: "Hello",
    translated_text: "やあ",
    reasoning_text: "thought",
    tone: "casual",
    custom_instruction: "be brief",
    ...overrides,
  };
}

function privateWriter() {
  let n = 0;
  return createPrivateHistoryWriter({ now: () => T1, generateId: () => `id-${++n}` });
}

describe("private history writer", () => {
  it("keeps a new translation under a private id", async () => {
    const saved = await privateWriter().saveTranslation(input());

    expect(saved).toEqual({
      id: "private:id-1",
      provider_id: "p2",
      provider_name: "Provider 2",
      model_name: "model-b",
      source_lang: "en",
      target_lang: "ja",
      source_text: "Hello",
      translated_text: "やあ",
      reasoning_text: "thought",
      tone: "casual",
      custom_instruction: "be brief",
      is_favorite: false,
      qa_messages: [],
      created_at: T1,
      updated_at: T1,
    });
  });

  it("updates a private record that holds the same text, keeping its Q&A", async () => {
    const existing = record({ id: "private:old", qa_messages: [message("q", "user")] });

    const saved = await privateWriter().saveTranslation(input({ existing }));

    expect(saved).toMatchObject({
      id: "private:old",
      translated_text: "やあ",
      tone: "casual",
      created_at: T0,
      updated_at: T1,
    });
    expect(saved.qa_messages).toEqual(existing.qa_messages);
  });

  it("never changes a stored record: the translation gets a private record", async () => {
    const existing = record();
    const before = structuredClone(existing);

    const saved = await privateWriter().saveTranslation(input({ existing }));

    expect(saved.id).toBe("private:id-1");
    expect(saved.qa_messages).toEqual([]);
    expect(existing).toEqual(before);
  });

  it("adds a record when asked to save as new or when the text differs", async () => {
    const existing = record({ id: "private:old" });
    const writer = privateWriter();

    expect((await writer.saveTranslation(input({ existing, saveAsNew: true }))).id).toBe(
      "private:id-1",
    );
    expect((await writer.saveTranslation(input({ existing, source_text: "Bye" }))).id).toBe(
      "private:id-2",
    );
  });

  it("adds and clears Q&A on a copy of the record", async () => {
    const writer = privateWriter();
    const original = record({ id: "private:r", qa_messages: [message("q0", "user")] });

    const appended = await writer.appendQaExchange(
      original,
      message("q1", "user"),
      message("a1", "assistant"),
    );
    expect(appended?.qa_messages.map((m) => m.id)).toEqual(["q0", "q1", "a1"]);
    expect(appended?.updated_at).toBe(T1);
    expect(original.qa_messages).toHaveLength(1);

    const cleared = await writer.clearQa(original);
    expect(cleared).toEqual({ ...original, qa_messages: [] });
    expect(original.qa_messages).toHaveLength(1);
  });
});

describe("stored history writer", () => {
  function fakeStore() {
    const saved = record({ id: "stored-new" });
    return {
      upsertTranslation: vi.fn<HistoryStore["upsertTranslation"]>(async () => saved),
      appendQAExchange: vi.fn<HistoryStore["appendQAExchange"]>(async () => saved),
      clearQA: vi.fn<HistoryStore["clearQA"]>(async () => saved),
    };
  }

  it("updates the stored record the translation started from", async () => {
    const store = fakeStore();
    await createStoredHistoryWriter(store).saveTranslation(input({ existing: record() }));

    expect(store.upsertTranslation).toHaveBeenCalledWith(
      expect.objectContaining({ existingId: "stored-1", translated_text: "やあ" }),
    );
    expect(store.upsertTranslation.mock.calls[0]?.[0]).not.toHaveProperty("existing");
  });

  it("stores a record made in Private Mode as a new record", async () => {
    const store = fakeStore();
    await createStoredHistoryWriter(store).saveTranslation(
      input({ existing: record({ id: "private:r" }) }),
    );

    expect(store.upsertTranslation).toHaveBeenCalledWith(
      expect.objectContaining({ existingId: null }),
    );
  });

  it("adds and clears Q&A by record id", async () => {
    const store = fakeStore();
    const writer = createStoredHistoryWriter(store);
    const question = message("q", "user");
    const answer = message("a", "assistant");

    await writer.appendQaExchange(record(), question, answer);
    await writer.clearQa(record());

    expect(store.appendQAExchange).toHaveBeenCalledWith("stored-1", question, answer);
    expect(store.clearQA).toHaveBeenCalledWith("stored-1");
  });
});

describe("isPrivateContext", () => {
  it("covers Private Mode and records made in it, even after the mode is switched off", () => {
    expect(isPrivateContext(true, null)).toBe(true);
    expect(isPrivateContext(true, "stored-1")).toBe(true);
    expect(isPrivateContext(false, "private:r")).toBe(true);
    expect(isPrivateContext(false, "stored-1")).toBe(false);
    expect(isPrivateContext(false, null)).toBe(false);
  });
});

describe("historyWriterFor", () => {
  it("keeps work in memory in Private Mode and on a record made in it", () => {
    expect(historyWriterFor(false).persistent).toBe(true);
    expect(historyWriterFor(false, record()).persistent).toBe(true);
    expect(historyWriterFor(true).persistent).toBe(false);
    expect(historyWriterFor(true, record()).persistent).toBe(false);
    expect(historyWriterFor(false, record({ id: "private:r" })).persistent).toBe(false);
  });

  it("agrees with isPrivateContext", () => {
    for (const privateMode of [false, true]) {
      for (const id of [null, "stored-1", "private:r"]) {
        expect(historyWriterFor(privateMode, id ? { id } : null).persistent).toBe(
          !isPrivateContext(privateMode, id),
        );
      }
    }
  });
});
