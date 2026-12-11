import { describe, expect, it } from "vitest";
import { MAX_SOURCE_TEXT_CHARS } from "../../shared/constants.ts";
import { createPrivateHistoryWriter, type SaveTranslationInput } from "../storage/historyWriter";
import type { QAMessage, TranslationHistoryRecord } from "../types";
import type { TranslationSettingsSnapshot } from "../utils/translationSettings";
import { createWorkspaceState, type WorkspaceState, workspaceReducer } from "./workspaceState";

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
    reasoning_text: "thinking",
    tone: "casual",
    custom_instruction: "short",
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

const SETTINGS: TranslationSettingsSnapshot = {
  providerId: "p",
  modelName: "model-a",
  sourceLang: "en",
  targetLang: "ja",
  tone: "standard",
  customInstruction: "",
};

function state(overrides: Partial<WorkspaceState> = {}): WorkspaceState {
  return {
    ...createWorkspaceState({
      mode: "text",
      sourceLang: "en",
      targetLang: "ja",
      tone: "standard",
      customInstruction: "",
    }),
    ...overrides,
  };
}

/** A workspace showing `shown`'s translation, as after opening it. */
function showing(shown: TranslationHistoryRecord): WorkspaceState {
  return workspaceReducer(state(), { type: "historyOpened", record: shown });
}

describe("workspaceReducer", () => {
  it("starts with the remembered settings and nothing translated", () => {
    expect(
      createWorkspaceState({
        mode: "document",
        sourceLang: "auto",
        targetLang: "en",
        tone: "formal",
        customInstruction: "keep it short",
      }),
    ).toEqual({
      mode: "document",
      sourceLang: "auto",
      targetLang: "en",
      sourceText: "",
      translatedText: "",
      reasoningText: "",
      tone: "formal",
      customInstruction: "keep it short",
      currentHistory: null,
      appliedSettings: null,
    });
  });

  it("keeps only preset tones", () => {
    expect(workspaceReducer(state(), { type: "toneChanged", tone: "casual" }).tone).toBe("casual");
    expect(workspaceReducer(state(), { type: "toneChanged", tone: "pirate" }).tone).toBe(
      "standard",
    );
  });

  it("opens a record with its text, settings and Q&A", () => {
    const opened = record({ qa_messages: [message("q", "user"), message("a", "assistant")] });
    const next = workspaceReducer(state({ mode: "document", sourceText: "draft" }), {
      type: "historyOpened",
      record: opened,
      personalizationSignature: "sig",
    });
    expect(next).toEqual({
      mode: "text",
      sourceLang: "en",
      targetLang: "ja",
      sourceText: "Hello",
      translatedText: "こんにちは",
      reasoningText: "thinking",
      tone: "casual",
      customInstruction: "short",
      currentHistory: opened,
      appliedSettings: {
        providerId: "p",
        modelName: "model-a",
        sourceLang: "en",
        targetLang: "ja",
        tone: "casual",
        customInstruction: "short",
        personalizationSignature: "sig",
      },
    });
  });

  it("opens an older record without a tone, reasoning or signature", () => {
    const next = showing(record({ tone: "retired-tone", reasoning_text: "" }));
    expect(next.tone).toBe("standard");
    expect(next.reasoningText).toBe("");
    expect(next.appliedSettings).not.toHaveProperty("personalizationSignature");
  });

  it("keeps the record when the translation is of its text, and drops it otherwise", () => {
    const shown = showing(record());
    const kept = workspaceReducer(shown, { type: "translationStarted", keepsHistory: true });
    expect(kept.currentHistory).toBe(shown.currentHistory);
    expect(kept).toMatchObject({ translatedText: "", reasoningText: "", appliedSettings: null });

    const dropped = workspaceReducer(shown, { type: "translationStarted", keepsHistory: false });
    expect(dropped.currentHistory).toBeNull();
  });

  it("shows a streamed translation and the settings it was made with", () => {
    const started = workspaceReducer(state({ sourceText: "Hi" }), {
      type: "translationStarted",
      keepsHistory: false,
    });
    const streaming = workspaceReducer(started, {
      type: "translationProgressed",
      translatedText: "や",
      reasoningText: "r",
    });
    expect(streaming).toMatchObject({ translatedText: "や", reasoningText: "r" });
    const finished = workspaceReducer(streaming, {
      type: "translationFinished",
      translatedText: "やあ",
      reasoningText: "rr",
      appliedSettings: SETTINGS,
    });
    expect(finished).toMatchObject({
      translatedText: "やあ",
      reasoningText: "rr",
      appliedSettings: SETTINGS,
    });
    const saved = record({ id: "h-new" });
    expect(
      workspaceReducer(finished, { type: "historyRecorded", record: saved }).currentHistory,
    ).toBe(saved);
  });

  it("updates the shown record, and ignores updates to a record no longer shown", () => {
    const shown = showing(record());
    const withQa = record({ qa_messages: [message("q", "user"), message("a", "assistant")] });
    expect(workspaceReducer(shown, { type: "historyUpdated", record: withQa }).currentHistory).toBe(
      withQa,
    );

    const other = record({ id: "h-2" });
    expect(workspaceReducer(shown, { type: "historyUpdated", record: other })).toBe(shown);
    const empty = state();
    expect(workspaceReducer(empty, { type: "historyUpdated", record: other })).toBe(empty);
  });

  it("marks the shown record as a favorite, and leaves other records to the list", () => {
    const shown = showing(record());
    const marked = workspaceReducer(shown, {
      type: "favoriteChanged",
      id: "h-1",
      isFavorite: true,
    });
    expect(marked.currentHistory?.is_favorite).toBe(true);
    expect(workspaceReducer(shown, { type: "favoriteChanged", id: "h-2", isFavorite: true })).toBe(
      shown,
    );
  });

  it("takes a document's translation without the record shown before", () => {
    const next = workspaceReducer(showing(record()), {
      type: "documentSentToText",
      sourceText: "Doc",
      translatedText: "文書",
      appliedSettings: SETTINGS,
    });
    expect(next).toMatchObject({
      sourceText: "Doc",
      translatedText: "文書",
      reasoningText: "",
      currentHistory: null,
      appliedSettings: SETTINGS,
    });
  });

  it("swaps a translation into the text to translate, which no record holds yet", () => {
    const longTranslation = "あ".repeat(MAX_SOURCE_TEXT_CHARS + 5);
    const next = workspaceReducer(showing(record({ translated_text: longTranslation })), {
      type: "languagesSwapped",
    });
    expect(next).toMatchObject({
      sourceLang: "ja",
      targetLang: "en",
      sourceText: "あ".repeat(MAX_SOURCE_TEXT_CHARS),
      translatedText: "",
      reasoningText: "",
      currentHistory: null,
      appliedSettings: null,
    });
  });

  it("swaps only the languages when nothing is translated", () => {
    const before = state({ sourceText: "Hello" });
    expect(workspaceReducer(before, { type: "languagesSwapped" })).toEqual({
      ...before,
      sourceLang: "ja",
      targetLang: "en",
    });
  });

  it("turns an auto-detected source into the other of Japanese and English", () => {
    const swap = (targetLang: string) =>
      workspaceReducer(state({ sourceLang: "auto", targetLang }), { type: "languagesSwapped" });
    expect(swap("ja")).toMatchObject({ sourceLang: "ja", targetLang: "en" });
    expect(swap("en")).toMatchObject({ sourceLang: "en", targetLang: "ja" });
    expect(swap("fr")).toMatchObject({ sourceLang: "fr", targetLang: "ja" });
  });

  it("clears the text, style and record, but keeps the mode and languages", () => {
    const shown = { ...showing(record()), mode: "document" as const };
    expect(workspaceReducer(shown, { type: "cleared" })).toEqual({
      ...state(),
      mode: "document",
    });
  });
});

describe("records kept only in memory", () => {
  const T1 = "2026-01-02T00:00:00.000Z";
  const privateRecord = record({
    id: "private:p",
    qa_messages: [message("q0", "user"), message("a0", "assistant")],
  });

  /** Saves a retranslation the way useTextTranslation does in private mode. */
  function retranslate(existing: TranslationHistoryRecord) {
    const input: SaveTranslationInput = {
      existing,
      saveAsNew: false,
      provider_id: "p",
      provider_name: "Provider",
      model_name: "model-b",
      source_lang: existing.source_lang,
      target_lang: existing.target_lang,
      source_text: existing.source_text,
      translated_text: "やあ",
      reasoning_text: "",
      tone: "business",
      custom_instruction: "",
    };
    return createPrivateHistoryWriter({ now: () => T1 }).saveTranslation(input);
  }

  const qaIds = (next: WorkspaceState) => next.currentHistory?.qa_messages.map((m) => m.id);
  const exchange = (historyId: string, n: number) =>
    ({
      type: "qaExchangeAdded",
      historyId,
      question: message(`q${n}`, "user"),
      answer: message(`a${n}`, "assistant"),
      updatedAt: T1,
    }) as const;

  it("keeps an exchange answered while a translation of the record streamed", async () => {
    const shown = showing(privateRecord);
    const atStart = shown.currentHistory as TranslationHistoryRecord;
    let next = workspaceReducer(shown, { type: "translationStarted", keepsHistory: true });
    next = workspaceReducer(next, exchange("private:p", 1));
    next = workspaceReducer(next, {
      type: "historyKeptInMemory",
      record: await retranslate(atStart),
    });

    expect(qaIds(next)).toEqual(["q0", "a0", "q1", "a1"]);
    expect(next.currentHistory?.translated_text).toBe("やあ");
  });

  it("adds an exchange answered after the translation to the new translation", async () => {
    const shown = showing(privateRecord);
    let next = workspaceReducer(shown, {
      type: "historyKeptInMemory",
      record: await retranslate(privateRecord),
    });
    next = workspaceReducer(next, exchange("private:p", 1));

    expect(qaIds(next)).toEqual(["q0", "a0", "q1", "a1"]);
    expect(next.currentHistory?.translated_text).toBe("やあ");
    expect(next.currentHistory?.updated_at).toBe(T1);
  });

  it("keeps the Q&A cleared while a translation of the record streamed", async () => {
    const shown = showing(privateRecord);
    let next = workspaceReducer(shown, { type: "qaCleared", historyId: "private:p" });
    next = workspaceReducer(next, {
      type: "historyKeptInMemory",
      record: await retranslate(privateRecord),
    });

    expect(qaIds(next)).toEqual([]);
    expect(next.currentHistory?.translated_text).toBe("やあ");
  });

  it("takes a new record as it is", async () => {
    const stored = record({ qa_messages: [message("q0", "user"), message("a0", "assistant")] });
    const saved = await retranslate(stored);
    const next = workspaceReducer(showing(stored), { type: "historyKeptInMemory", record: saved });

    expect(saved.id).not.toBe(stored.id);
    expect(next.currentHistory).toBe(saved);
  });

  it("leaves a record no longer shown alone", () => {
    const shown = showing(privateRecord);
    expect(workspaceReducer(shown, exchange("private:other", 1))).toBe(shown);
    expect(workspaceReducer(shown, { type: "qaCleared", historyId: "private:other" })).toBe(shown);
    const empty = state();
    expect(workspaceReducer(empty, exchange("private:p", 1))).toBe(empty);
  });
});
