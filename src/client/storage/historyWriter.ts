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
 *
 * Q&A changes resolve to the record as storage now holds it, or to null when nothing was stored:
 * the private writer stores nothing, and a stored record may be gone. On null the caller makes the
 * change to the record it shows, which is then the only copy.
 */
export interface HistoryWriter {
  /** True when records are stored and listed in the history. */
  readonly persistent: boolean;
  /**
   * The private writer builds the record from `existing`, a copy taken when the translation
   * started: Q&A added to the shown record since is not in it.
   */
  saveTranslation(input: SaveTranslationInput): Promise<TranslationHistoryRecord>;
  appendQaExchange(
    record: TranslationHistoryRecord,
    question: QAMessage,
    answer: QAMessage,
  ): Promise<TranslationHistoryRecord | null>;
  clearQa(record: TranslationHistoryRecord): Promise<TranslationHistoryRecord | null>;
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
    appendQaExchange: async () => null,
    clearQa: async () => null,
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
