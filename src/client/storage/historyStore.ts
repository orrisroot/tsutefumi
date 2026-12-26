import type { HistorySummaryRecord, QAMessage, TranslationHistoryRecord } from "../types";
import { personalizationStore } from "./personalizationStore";
import {
  createTabSyncChannel,
  createTsutefumiDbOpener,
  defaultTsutefumiDb,
  generateClientId,
  requestToPromise,
  TSUTEFUMI_STORES,
  type TsutefumiDbOpener,
  transactionDone,
} from "./tsutefumiDb";

const STORE_NAME = TSUTEFUMI_STORES.translationHistories;
const SYNC_CHANNEL_NAME = "tsutefumi_history_sync";
const DEFAULT_MAX_NON_FAVORITE_RECORDS = 500;
const HISTORY_PREVIEW_MAX_CHARS = 240;
export const PRIVATE_HISTORY_ID_PREFIX = "private:";

export function isPrivateHistoryId(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith(PRIVATE_HISTORY_ID_PREFIX);
}

/**
 * True when work on a record must leave no trace in storage or personalization: Private Mode is
 * on, or the record was made in Private Mode, which keeps it private after the mode is off.
 */
export function isPrivateContext(
  privateMode: boolean,
  historyId: string | null | undefined,
): boolean {
  return privateMode || isPrivateHistoryId(historyId);
}

export interface HistoryListParams {
  q?: string;
  favorite?: boolean;
  limit?: number;
}

export interface HistoryListResult {
  results: TranslationHistoryRecord[];
  total: number;
}

export interface HistorySummaryListResult {
  results: HistorySummaryRecord[];
  total: number;
  usingMemoryFallback: boolean;
}

export interface UpsertTranslationParams {
  existingId?: string | null;
  saveAsNew?: boolean;
  provider_id: string;
  provider_name: string;
  model_name: string;
  source_lang: string;
  target_lang: string;
  source_text: string;
  translated_text: string;
  reasoning_text: string;
  tone: string;
  custom_instruction: string;
}

export interface HistoryStore {
  list(params?: HistoryListParams): Promise<HistoryListResult>;
  listSummaries(params?: HistoryListParams): Promise<HistorySummaryListResult>;
  isUsingMemoryFallback(): boolean;
  get(id: string): Promise<TranslationHistoryRecord | null>;
  upsertTranslation(params: UpsertTranslationParams): Promise<TranslationHistoryRecord>;
  toggleFavorite(id: string, isFavorite: boolean): Promise<TranslationHistoryRecord | null>;
  appendQAExchange(
    id: string,
    userMessage: QAMessage,
    assistantMessage: QAMessage,
  ): Promise<TranslationHistoryRecord | null>;
  clearQA(id: string): Promise<TranslationHistoryRecord | null>;
  delete(id: string): Promise<void>;
  /** Deletes all histories (or all but favorites) and reports which ids were removed. */
  clear(keepFavorites?: boolean): Promise<{ deleted: number; deletedIds: string[] }>;
  subscribe(listener: () => void): () => void;
}

export interface CreateHistoryStoreOptions {
  dbName?: string;
  idbFactory?: IDBFactory | null;
  dbOpener?: TsutefumiDbOpener;
  now?: () => string;
  generateId?: () => string;
  maxNonFavoriteRecords?: number;
  /** Called with the ids of deleted records, whether the user or the size limit deleted them. */
  onDeleted?: (ids: readonly string[]) => void;
}

export const generateHistoryId = generateClientId;

function normalizeQAMessage(raw: QAMessage): QAMessage {
  return {
    id: String(raw.id),
    role: raw.role === "assistant" ? "assistant" : "user",
    content: String(raw.content ?? ""),
    reasoning_text: String(raw.reasoning_text ?? ""),
    model_name: String(raw.model_name ?? ""),
    created_at: String(raw.created_at ?? ""),
  };
}

function normalizeRecord(raw: TranslationHistoryRecord): TranslationHistoryRecord {
  return {
    id: String(raw.id),
    provider_id: String(raw.provider_id ?? ""),
    provider_name: String(raw.provider_name ?? ""),
    model_name: String(raw.model_name ?? ""),
    source_lang: String(raw.source_lang ?? "auto"),
    target_lang: String(raw.target_lang ?? "en"),
    source_text: String(raw.source_text ?? ""),
    translated_text: String(raw.translated_text ?? ""),
    reasoning_text: String(raw.reasoning_text ?? ""),
    tone: String(raw.tone ?? "standard"),
    custom_instruction: String(raw.custom_instruction ?? ""),
    is_favorite: Boolean(raw.is_favorite),
    qa_messages: Array.isArray(raw.qa_messages) ? raw.qa_messages.map(normalizeQAMessage) : [],
    created_at: String(raw.created_at ?? ""),
    updated_at: String(raw.updated_at ?? raw.created_at ?? ""),
  };
}

function cloneRecord(record: TranslationHistoryRecord): TranslationHistoryRecord {
  return {
    ...record,
    qa_messages: record.qa_messages.map((m) => ({ ...m })),
  };
}

/**
 * The record a translation leaves: `existing` updated when it holds the same text between the
 * same languages (unless `saveAsNew`), otherwise a new record with an id from `newId`.
 */
export function buildTranslationRecord(
  existing: TranslationHistoryRecord | undefined,
  params: UpsertTranslationParams,
  timestamp: string,
  newId: () => string,
): TranslationHistoryRecord {
  if (
    existing &&
    !params.saveAsNew &&
    existing.source_text === params.source_text &&
    existing.source_lang === params.source_lang &&
    existing.target_lang === params.target_lang
  ) {
    return {
      ...normalizeRecord(existing),
      provider_id: params.provider_id,
      provider_name: params.provider_name,
      model_name: params.model_name,
      translated_text: params.translated_text,
      reasoning_text: params.reasoning_text,
      tone: params.tone,
      custom_instruction: params.custom_instruction,
      updated_at: timestamp,
    };
  }

  return {
    id: newId(),
    provider_id: params.provider_id,
    provider_name: params.provider_name,
    model_name: params.model_name,
    source_lang: params.source_lang,
    target_lang: params.target_lang,
    source_text: params.source_text,
    translated_text: params.translated_text,
    reasoning_text: params.reasoning_text,
    tone: params.tone,
    custom_instruction: params.custom_instruction,
    is_favorite: false,
    qa_messages: [],
    created_at: timestamp,
    updated_at: timestamp,
  };
}

function truncatePreview(text: string, maxChars = HISTORY_PREVIEW_MAX_CHARS): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}…`;
}

export function toHistorySummary(record: TranslationHistoryRecord): HistorySummaryRecord {
  return {
    id: record.id,
    provider_id: record.provider_id,
    provider_name: record.provider_name,
    model_name: record.model_name,
    source_lang: record.source_lang,
    target_lang: record.target_lang,
    source_preview: truncatePreview(record.source_text),
    translated_preview: truncatePreview(record.translated_text),
    tone: record.tone,
    is_favorite: record.is_favorite,
    qa_count: record.qa_messages.length,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}

interface SortableHistoryMeta {
  id: string;
  created_at: string;
  updated_at: string;
}

function compareRecordsDesc(a: SortableHistoryMeta, b: SortableHistoryMeta): number {
  if (a.updated_at !== b.updated_at) {
    return a.updated_at < b.updated_at ? 1 : -1;
  }
  if (a.created_at !== b.created_at) {
    return a.created_at < b.created_at ? 1 : -1;
  }
  if (a.id !== b.id) {
    return a.id < b.id ? 1 : -1;
  }
  return 0;
}

function matchesHistoryFilter(
  item: TranslationHistoryRecord,
  query: string,
  onlyFavorites: boolean,
): boolean {
  if (onlyFavorites && !item.is_favorite) {
    return false;
  }
  if (!query) {
    return true;
  }
  return (
    item.source_text.toLowerCase().includes(query) ||
    item.translated_text.toLowerCase().includes(query) ||
    item.custom_instruction.toLowerCase().includes(query) ||
    item.model_name.toLowerCase().includes(query) ||
    item.provider_name.toLowerCase().includes(query)
  );
}

function filterAndSortRecords(
  records: TranslationHistoryRecord[],
  params?: HistoryListParams,
): HistoryListResult {
  const query = (params?.q ?? "").trim().toLowerCase();
  const onlyFavorites = Boolean(params?.favorite);

  const filtered = records.filter((item) => matchesHistoryFilter(item, query, onlyFavorites));

  filtered.sort(compareRecordsDesc);

  const total = filtered.length;
  const results =
    typeof params?.limit === "number" && Number.isFinite(params.limit)
      ? filtered.slice(0, Math.max(1, Math.floor(params.limit)))
      : filtered;

  return { results, total };
}

export function createHistoryStore(options?: CreateHistoryStoreOptions): HistoryStore {
  const now = options?.now ?? (() => new Date().toISOString());
  const nextId = options?.generateId ?? generateHistoryId;
  const maxNonFavoriteRecords =
    options?.maxNonFavoriteRecords !== undefined
      ? Math.max(0, Math.floor(options.maxNonFavoriteRecords))
      : DEFAULT_MAX_NON_FAVORITE_RECORDS;

  const dbOpener: TsutefumiDbOpener =
    options?.dbOpener ??
    (options && ("dbName" in options || "idbFactory" in options)
      ? createTsutefumiDbOpener({
          dbName: options.dbName,
          ...("idbFactory" in options ? { idbFactory: options.idbFactory } : {}),
        })
      : defaultTsutefumiDb);

  const memoryFallback = new Map<string, TranslationHistoryRecord>();
  const tabSync = createTabSyncChannel(`${SYNC_CHANNEL_NAME}:${dbOpener.dbName}`);
  const notifyOtherTabs = () => tabSync.notify();

  const reportDeleted = (ids: readonly string[]) => {
    if (ids.length > 0) options?.onDeleted?.(ids);
  };

  const openDb = () => dbOpener.openDb();

  // Summaries of every stored record, kept in step with this tab's writes, so refreshing the
  // history list after a save reads no full records (texts, reasoning, Q&A). Searching reads the
  // full records, and a change from another tab drops the cache.
  let summaryCache: Map<string, HistorySummaryRecord> | null = null;
  // Bumped by every change, so a scan that overlapped one does not become the cache
  let summaryGeneration = 0;
  let watchingOtherTabs = false;

  const dropSummaryCache = () => {
    summaryCache = null;
    summaryGeneration += 1;
  };

  /** The cache is only safe while changes made in other tabs reach this store. */
  const watchOtherTabs = (): boolean => {
    if (!watchingOtherTabs && typeof BroadcastChannel !== "undefined") {
      // Kept for the store's lifetime, which for the app's store is the page's
      tabSync.subscribe(dropSummaryCache);
      watchingOtherTabs = true;
    }
    return watchingOtherTabs;
  };

  /** After a committed write in this tab: update the cached summaries and tell other tabs. */
  const afterWrite = (
    saved: readonly TranslationHistoryRecord[],
    removedIds: readonly string[] = [],
  ) => {
    summaryGeneration += 1;
    if (summaryCache) {
      for (const id of removedIds) summaryCache.delete(id);
      for (const record of saved) summaryCache.set(record.id, toHistorySummary(record));
    }
    notifyOtherTabs();
    reportDeleted(removedIds);
  };

  /** Reads every record and returns the summaries of those `keep` accepts, unsorted. */
  const scanSummaries = async (
    db: IDBDatabase,
    keep: (record: TranslationHistoryRecord) => boolean,
  ): Promise<HistorySummaryRecord[]> => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_NAME);
    const summaries: HistorySummaryRecord[] = [];
    const project = (raw: TranslationHistoryRecord) => {
      const normalized = normalizeRecord(raw);
      if (keep(normalized)) summaries.push(toHistorySummary(normalized));
    };

    // Stream via the updated_at index cursor when supported so full translation
    // payloads, reasoning logs, and Q&A threads are projected immediately and GC-eligible.
    const hasUpdatedAtIndex =
      typeof store.index === "function" &&
      (!store.indexNames || store.indexNames.contains("updated_at"));

    if (hasUpdatedAtIndex) {
      const cursorReq = store.index("updated_at").openCursor(null, "prev");
      await new Promise<void>((resolve, reject) => {
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor) {
            resolve();
            return;
          }
          project(cursor.value as TranslationHistoryRecord);
          cursor.continue();
        };
        cursorReq.onerror = () =>
          reject(cursorReq.error ?? new Error("IndexedDB cursor iteration failed"));
      });
    } else {
      const rawItems = await requestToPromise<TranslationHistoryRecord[]>(store.getAll());
      for (const raw of rawItems) project(raw);
    }
    await done;
    return summaries;
  };

  /**
   * Deletes the oldest non-favorite records over the limit, in the transaction that just saved
   * `saved`. When the cached summaries hold as many records as the store, they pick the records
   * to delete and only those are read; otherwise every record is read, and their summaries are
   * returned so the cache can start again from them.
   */
  const pruneOldRecords = async (
    store: IDBObjectStore,
    saved: TranslationHistoryRecord,
  ): Promise<{ removedIds: string[]; summaries: HistorySummaryRecord[] | null }> => {
    const totalCount = await requestToPromise<number>(store.count());
    if (totalCount <= maxNonFavoriteRecords) return { removedIds: [], summaries: null };

    const cached = summaryCache;
    if (cached && cached.size + (cached.has(saved.id) ? 0 : 1) === totalCount) {
      const nonFavorites: SortableHistoryMeta[] = [];
      for (const item of cached.values()) {
        if (item.id !== saved.id && !item.is_favorite) nonFavorites.push(item);
      }
      if (!saved.is_favorite) nonFavorites.push(saved);
      nonFavorites.sort(compareRecordsDesc);
      const candidates = nonFavorites.slice(maxNonFavoriteRecords);
      const current = await Promise.all(
        candidates.map(({ id }) =>
          requestToPromise<TranslationHistoryRecord | undefined>(store.get(id)),
        ),
      );
      // Another tab may have made one a favorite before this tab heard of it
      const removedIds = current
        .filter(
          (raw): raw is TranslationHistoryRecord => !!raw && !normalizeRecord(raw).is_favorite,
        )
        .map((raw) => String(raw.id));
      for (const id of removedIds) store.delete(id);
      return { removedIds, summaries: null };
    }

    const all = (await requestToPromise<TranslationHistoryRecord[]>(store.getAll())).map(
      normalizeRecord,
    );
    const removedIds = all
      .filter((item) => !item.is_favorite)
      .sort(compareRecordsDesc)
      .slice(maxNonFavoriteRecords)
      .map((item) => item.id);
    for (const id of removedIds) store.delete(id);
    const removed = new Set(removedIds);
    return {
      removedIds,
      summaries: all.filter((item) => !removed.has(item.id)).map(toHistorySummary),
    };
  };

  const getAllSummaries = async (db: IDBDatabase): Promise<HistorySummaryRecord[]> => {
    if (summaryCache) return Array.from(summaryCache.values(), (item) => ({ ...item }));
    // Listen before reading, so a change made meanwhile in another tab drops this scan
    const cacheable = watchOtherTabs();
    const generation = summaryGeneration;
    const scanned = await scanSummaries(db, () => true);
    if (cacheable && generation === summaryGeneration) {
      summaryCache = new Map(scanned.map((item) => [item.id, { ...item }]));
    }
    return scanned;
  };

  return {
    isUsingMemoryFallback(): boolean {
      return dbOpener.isUsingMemoryFallback();
    },

    async list(params?: HistoryListParams): Promise<HistoryListResult> {
      const db = await openDb();
      if (!db) {
        const all = Array.from(memoryFallback.values(), cloneRecord);
        return filterAndSortRecords(all, params);
      }

      const tx = db.transaction(STORE_NAME, "readonly");
      const done = transactionDone(tx);
      const store = tx.objectStore(STORE_NAME);
      const rawItems = await requestToPromise<TranslationHistoryRecord[]>(store.getAll());
      await done;

      const normalized = rawItems.map(normalizeRecord);
      return filterAndSortRecords(normalized, params);
    },

    async listSummaries(params?: HistoryListParams): Promise<HistorySummaryListResult> {
      const query = (params?.q ?? "").trim().toLowerCase();
      const onlyFavorites = Boolean(params?.favorite);
      const maxLimit =
        typeof params?.limit === "number" && Number.isFinite(params.limit)
          ? Math.max(1, Math.floor(params.limit))
          : undefined;

      const db = await openDb();
      if (!db) {
        const all = Array.from(memoryFallback.values(), cloneRecord);
        const filtered = filterAndSortRecords(all, params);
        return {
          results: filtered.results.map(toHistorySummary),
          total: filtered.total,
          usingMemoryFallback: dbOpener.isUsingMemoryFallback(),
        };
      }

      // Searching needs the full texts; the list itself only needs the summaries
      const summaries = query
        ? await scanSummaries(db, (record) => matchesHistoryFilter(record, query, onlyFavorites))
        : (await getAllSummaries(db)).filter((item) => !onlyFavorites || item.is_favorite);
      summaries.sort(compareRecordsDesc);
      const total = summaries.length;
      const results = maxLimit !== undefined ? summaries.slice(0, maxLimit) : summaries;
      return {
        results,
        total,
        usingMemoryFallback: dbOpener.isUsingMemoryFallback(),
      };
    },

    async get(id: string): Promise<TranslationHistoryRecord | null> {
      const db = await openDb();
      if (!db) {
        const found = memoryFallback.get(id);
        return found ? cloneRecord(found) : null;
      }

      const tx = db.transaction(STORE_NAME, "readonly");
      const done = transactionDone(tx);
      const store = tx.objectStore(STORE_NAME);
      const raw = await requestToPromise<TranslationHistoryRecord | undefined>(store.get(id));
      await done;

      return raw ? normalizeRecord(raw) : null;
    },

    async upsertTranslation(params: UpsertTranslationParams): Promise<TranslationHistoryRecord> {
      const timestamp = now();
      const db = await openDb();

      const buildNextRecord = (existing: TranslationHistoryRecord | undefined) =>
        buildTranslationRecord(existing, params, timestamp, nextId);

      if (!db) {
        const existing =
          params.existingId && !params.saveAsNew
            ? memoryFallback.get(params.existingId)
            : undefined;
        const record = buildNextRecord(existing);
        memoryFallback.set(record.id, cloneRecord(record));
        if (maxNonFavoriteRecords > 0) {
          const nonFavorites = Array.from(memoryFallback.values())
            .filter((item) => !item.is_favorite)
            .sort(compareRecordsDesc);
          const staleIds = nonFavorites.slice(maxNonFavoriteRecords).map((item) => item.id);
          for (const id of staleIds) memoryFallback.delete(id);
          reportDeleted(staleIds);
        }
        notifyOtherTabs();
        return cloneRecord(record);
      }

      // Listen before reading, so a change made meanwhile in another tab keeps a full read
      // during pruning from becoming the cache
      const cacheable = watchOtherTabs();
      const generation = summaryGeneration;
      const tx = db.transaction(STORE_NAME, "readwrite");
      const done = transactionDone(tx);
      const store = tx.objectStore(STORE_NAME);
      const existing =
        params.existingId && !params.saveAsNew
          ? await requestToPromise<TranslationHistoryRecord | undefined>(
              store.get(params.existingId),
            )
          : undefined;
      const record = buildNextRecord(existing);
      store.put(record);
      const pruned =
        maxNonFavoriteRecords > 0
          ? await pruneOldRecords(store, record)
          : { removedIds: [], summaries: null };
      await done;

      if (pruned.summaries && cacheable && generation === summaryGeneration) {
        summaryCache = new Map(pruned.summaries.map((item) => [item.id, item]));
      }
      afterWrite([record], pruned.removedIds);
      return cloneRecord(record);
    },

    async toggleFavorite(
      id: string,
      isFavorite: boolean,
    ): Promise<TranslationHistoryRecord | null> {
      const db = await openDb();
      if (!db) {
        const existing = memoryFallback.get(id);
        if (!existing) return null;
        const updated: TranslationHistoryRecord = {
          ...cloneRecord(existing),
          is_favorite: isFavorite,
        };
        memoryFallback.set(id, cloneRecord(updated));
        notifyOtherTabs();
        return updated;
      }

      const tx = db.transaction(STORE_NAME, "readwrite");
      const done = transactionDone(tx);
      const store = tx.objectStore(STORE_NAME);
      const existing = await requestToPromise<TranslationHistoryRecord | undefined>(store.get(id));
      if (!existing) {
        await done;
        return null;
      }

      const updated: TranslationHistoryRecord = {
        ...normalizeRecord(existing),
        is_favorite: isFavorite,
      };
      store.put(updated);
      await done;

      afterWrite([updated]);
      return cloneRecord(updated);
    },

    async appendQAExchange(
      id: string,
      userMessage: QAMessage,
      assistantMessage: QAMessage,
    ): Promise<TranslationHistoryRecord | null> {
      const timestamp = now();
      const db = await openDb();
      if (!db) {
        const existing = memoryFallback.get(id);
        if (!existing) return null;
        const updated: TranslationHistoryRecord = {
          ...cloneRecord(existing),
          qa_messages: [
            ...existing.qa_messages.map((m) => ({ ...m })),
            normalizeQAMessage(userMessage),
            normalizeQAMessage(assistantMessage),
          ],
          updated_at: timestamp,
        };
        memoryFallback.set(id, cloneRecord(updated));
        notifyOtherTabs();
        return cloneRecord(updated);
      }

      const tx = db.transaction(STORE_NAME, "readwrite");
      const done = transactionDone(tx);
      const store = tx.objectStore(STORE_NAME);
      const existing = await requestToPromise<TranslationHistoryRecord | undefined>(store.get(id));
      if (!existing) {
        await done;
        return null;
      }

      const normalized = normalizeRecord(existing);
      const updated: TranslationHistoryRecord = {
        ...normalized,
        qa_messages: [
          ...normalized.qa_messages,
          normalizeQAMessage(userMessage),
          normalizeQAMessage(assistantMessage),
        ],
        updated_at: timestamp,
      };
      store.put(updated);
      await done;

      afterWrite([updated]);
      return cloneRecord(updated);
    },

    async clearQA(id: string): Promise<TranslationHistoryRecord | null> {
      const db = await openDb();
      if (!db) {
        const existing = memoryFallback.get(id);
        if (!existing) return null;
        const updated: TranslationHistoryRecord = {
          ...cloneRecord(existing),
          qa_messages: [],
        };
        memoryFallback.set(id, cloneRecord(updated));
        notifyOtherTabs();
        return cloneRecord(updated);
      }

      const tx = db.transaction(STORE_NAME, "readwrite");
      const done = transactionDone(tx);
      const store = tx.objectStore(STORE_NAME);
      const existing = await requestToPromise<TranslationHistoryRecord | undefined>(store.get(id));
      if (!existing) {
        await done;
        return null;
      }

      const updated: TranslationHistoryRecord = {
        ...normalizeRecord(existing),
        qa_messages: [],
      };
      store.put(updated);
      await done;

      afterWrite([updated]);
      return cloneRecord(updated);
    },

    async delete(id: string): Promise<void> {
      const db = await openDb();
      if (!db) {
        memoryFallback.delete(id);
        notifyOtherTabs();
        reportDeleted([id]);
        return;
      }

      const tx = db.transaction(STORE_NAME, "readwrite");
      const done = transactionDone(tx);
      const store = tx.objectStore(STORE_NAME);
      store.delete(id);
      await done;

      afterWrite([], [id]);
    },

    async clear(keepFavorites = true): Promise<{ deleted: number; deletedIds: string[] }> {
      const db = await openDb();
      if (!db) {
        const deletedIds: string[] = [];
        for (const [key, item] of memoryFallback.entries()) {
          if (!keepFavorites || !item.is_favorite) {
            memoryFallback.delete(key);
            deletedIds.push(key);
          }
        }
        notifyOtherTabs();
        reportDeleted(deletedIds);
        return { deleted: deletedIds.length, deletedIds };
      }

      const tx = db.transaction(STORE_NAME, "readwrite");
      const done = transactionDone(tx);
      const store = tx.objectStore(STORE_NAME);
      const all = await requestToPromise<TranslationHistoryRecord[]>(store.getAll());

      const deletedIds: string[] = [];
      for (const raw of all) {
        const item = normalizeRecord(raw);
        if (!keepFavorites || !item.is_favorite) {
          store.delete(item.id);
          deletedIds.push(item.id);
        }
      }
      await done;

      afterWrite([], deletedIds);
      return { deleted: deletedIds.length, deletedIds };
    },

    subscribe(listener: () => void): () => void {
      // Drop the cache first: this listener may run before the store's own one
      return tabSync.subscribe(() => {
        dropSummaryCache();
        listener();
      });
    },
  };
}

export const historyStore = createHistoryStore({
  // Rules and glossary entries keep only their own text once the history they were taken from is
  // deleted: the excerpt and ids pointing at it go too. Failure leaves them as they were.
  onDeleted: (ids) => {
    void personalizationStore.forgetHistories(ids).catch(() => {});
  },
});
