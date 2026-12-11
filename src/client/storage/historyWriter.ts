import type { QAMessage, TranslationHistoryRecord } from "../types";
import {
  buildTranslationRecord,
  generateHistoryId,
  type HistoryStore,
  historyStore,
  isPrivateContext,
  isPrivateHistoryId,
  PRIVATE_HISTORY_ID_PREFIX,
  type UpsertTranslationParams,
} from "./historyStore";

export interface SaveTranslationInput extends Omit<UpsertTranslationParams, "existingId"> {
  /** The record the translation started from: updated when it holds the same text. */
  existing: TranslationHistoryRecord | null;
}

/**
 * Where translations and their Q&A are kept. Private Mode selects the writer that keeps them in
 * memory only, so the code that records results does not check the mode itself.
 */
export interface HistoryWriter {
  /** True when records are stored and listed in the history. */
  readonly persistent: boolean;
  saveTranslation(input: SaveTranslationInput): Promise<TranslationHistoryRecord>;
  /** Resolves to null when the record no longer exists. */
  appendQaExchange(
    record: TranslationHistoryRecord,
    question: QAMessage,
    answer: QAMessage,
  ): Promise<TranslationHistoryRecord | null>;
  /** Resolves to null when the record no longer exists. */
  clearQa(record: TranslationHistoryRecord): Promise<TranslationHistoryRecord | null>;
}

/** `record` with a Q&A exchange added, as kept in memory. */
export function withQaExchange(
  record: TranslationHistoryRecord,
  question: QAMessage,
  answer: QAMessage,
  timestamp: string = new Date().toISOString(),
): TranslationHistoryRecord {
  return {
    ...record,
    qa_messages: [...record.qa_messages, question, answer],
    updated_at: timestamp,
  };
}

export function createStoredHistoryWriter(
  store: Pick<HistoryStore, "upsertTranslation" | "appendQAExchange" | "clearQA">,
): HistoryWriter {
  return {
    persistent: true,
    saveTranslation: ({ existing, ...params }) =>
      store.upsertTranslation({
        ...params,
        // A record made in Private Mode was never stored: the translation becomes a new record
        existingId: existing && !isPrivateHistoryId(existing.id) ? existing.id : null,
      }),
    appendQaExchange: (record, question, answer) =>
      store.appendQAExchange(record.id, question, answer),
    clearQa: (record) => store.clearQA(record.id),
  };
}

export function createPrivateHistoryWriter(options?: {
  now?: () => string;
  generateId?: () => string;
}): HistoryWriter {
  const now = options?.now ?? (() => new Date().toISOString());
  const generateId = options?.generateId ?? generateHistoryId;
  const nextId = () => `${PRIVATE_HISTORY_ID_PREFIX}${generateId()}`;
  return {
    persistent: false,
    saveTranslation: async ({ existing, ...params }) =>
      buildTranslationRecord(
        // A stored record is never changed in Private Mode: the translation gets a private record
        existing && isPrivateHistoryId(existing.id) ? existing : undefined,
        params,
        now(),
        nextId,
      ),
    appendQaExchange: async (record, question, answer) =>
      withQaExchange(record, question, answer, now()),
    clearQa: async (record) => ({ ...record, qa_messages: [] }),
  };
}

const storedHistoryWriter = createStoredHistoryWriter(historyStore);
const privateHistoryWriter = createPrivateHistoryWriter();

/**
 * The writer for work in Private Mode or on `record`: a record made in Private Mode stays in
 * memory even after the mode is switched off.
 */
export function historyWriterFor(
  privateMode: boolean,
  record?: Pick<TranslationHistoryRecord, "id"> | null,
): HistoryWriter {
  return isPrivateContext(privateMode, record?.id) ? privateHistoryWriter : storedHistoryWriter;
}
