import type { HistorySummaryRecord, QAMessage, TranslationHistoryRecord } from "../types";

const DEFAULT_DB_NAME = "tsutefumi_db";
const DB_VERSION = 1;
const STORE_NAME = "translation_histories";
const SYNC_CHANNEL_NAME = "tsutefumi_history_sync";
const DEFAULT_MAX_NON_FAVORITE_RECORDS = 500;
const HISTORY_PREVIEW_MAX_CHARS = 240;
export const PRIVATE_HISTORY_ID_PREFIX = "private:";

export function isPrivateHistoryId(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith(PRIVATE_HISTORY_ID_PREFIX);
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
  clear(keepFavorites?: boolean): Promise<{ deleted: number }>;
  subscribe(listener: () => void): () => void;
}

export interface CreateHistoryStoreOptions {
  dbName?: string;
  idbFactory?: IDBFactory | null;
  now?: () => string;
  generateId?: () => string;
  maxNonFavoriteRecords?: number;
}

export function generateHistoryId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
    return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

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

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export function createHistoryStore(options?: CreateHistoryStoreOptions): HistoryStore {
  const dbName = options?.dbName ?? DEFAULT_DB_NAME;
  const now = options?.now ?? (() => new Date().toISOString());
  const nextId = options?.generateId ?? generateHistoryId;
  const maxNonFavoriteRecords =
    options?.maxNonFavoriteRecords !== undefined
      ? Math.max(0, Math.floor(options.maxNonFavoriteRecords))
      : DEFAULT_MAX_NON_FAVORITE_RECORDS;
  const idbFactory =
    options && "idbFactory" in options
      ? options.idbFactory
      : typeof globalThis !== "undefined" && "indexedDB" in globalThis
        ? globalThis.indexedDB
        : null;

  const memoryFallback = new Map<string, TranslationHistoryRecord>();
  let useMemoryFallback = !idbFactory;
  let dbPromise: Promise<IDBDatabase> | null = null;

  const notifyOtherTabs = () => {
    if (typeof BroadcastChannel === "undefined") return;
    try {
      const channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
      channel.postMessage({ type: "changed" });
      channel.close();
    } catch {
      // Ignore BroadcastChannel errors in restricted environments
    }
  };

  const openDb = async (): Promise<IDBDatabase | null> => {
    if (useMemoryFallback || !idbFactory) {
      return null;
    }
    if (!dbPromise) {
      dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        try {
          const req = idbFactory.open(dbName, DB_VERSION);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
              const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
              store.createIndex("updated_at", "updated_at", { unique: false });
            }
          };
          req.onsuccess = () => {
            const db = req.result;
            db.onversionchange = () => {
              db.close();
              dbPromise = null;
            };
            db.onclose = () => {
              dbPromise = null;
            };
            resolve(db);
          };
          req.onerror = () => reject(req.error ?? new Error("Failed to open IndexedDB"));
          req.onblocked = () => reject(new Error("IndexedDB open request was blocked"));
        } catch (err) {
          reject(err);
        }
      });
    }

    try {
      return await dbPromise;
    } catch {
      dbPromise = null;
      useMemoryFallback = true;
      return null;
    }
  };

  return {
    isUsingMemoryFallback(): boolean {
      return useMemoryFallback;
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
          usingMemoryFallback: useMemoryFallback,
        };
      }

      const tx = db.transaction(STORE_NAME, "readonly");
      const done = transactionDone(tx);
      const store = tx.objectStore(STORE_NAME);

      // Stream via the updated_at index cursor when supported so full translation
      // payloads, reasoning logs, and Q&A threads are projected immediately and GC-eligible.
      const hasUpdatedAtIndex =
        typeof store.index === "function" &&
        (!store.indexNames || store.indexNames.contains("updated_at"));

      if (hasUpdatedAtIndex) {
        const summaries: HistorySummaryRecord[] = [];
        const cursorReq = store.index("updated_at").openCursor(null, "prev");
        await new Promise<void>((resolve, reject) => {
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (!cursor) {
              resolve();
              return;
            }
            const normalized = normalizeRecord(cursor.value as TranslationHistoryRecord);
            if (matchesHistoryFilter(normalized, query, onlyFavorites)) {
              summaries.push(toHistorySummary(normalized));
            }
            cursor.continue();
          };
          cursorReq.onerror = () =>
            reject(cursorReq.error ?? new Error("IndexedDB cursor iteration failed"));
        });
        await done;

        summaries.sort(compareRecordsDesc);
        const total = summaries.length;
        const results = maxLimit !== undefined ? summaries.slice(0, maxLimit) : summaries;
        return {
          results,
          total,
          usingMemoryFallback: useMemoryFallback,
        };
      }

      const rawItems = await requestToPromise<TranslationHistoryRecord[]>(store.getAll());
      await done;

      const normalized = rawItems.map(normalizeRecord);
      const filtered = filterAndSortRecords(normalized, params);
      return {
        results: filtered.results.map(toHistorySummary),
        total: filtered.total,
        usingMemoryFallback: useMemoryFallback,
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

      const buildNextRecord = (
        existing: TranslationHistoryRecord | undefined,
      ): TranslationHistoryRecord => {
        if (
          existing &&
          !params.saveAsNew &&
          existing.source_text === params.source_text &&
          existing.source_lang === params.source_lang &&
          existing.target_lang === params.target_lang
        ) {
          const normalized = normalizeRecord(existing);
          return {
            ...normalized,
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
          id: nextId(),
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
      };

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
          for (const stale of nonFavorites.slice(maxNonFavoriteRecords)) {
            memoryFallback.delete(stale.id);
          }
        }
        notifyOtherTabs();
        return cloneRecord(record);
      }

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
      if (maxNonFavoriteRecords > 0) {
        const totalCount = await requestToPromise<number>(store.count());
        if (totalCount > maxNonFavoriteRecords) {
          const all = await requestToPromise<TranslationHistoryRecord[]>(store.getAll());
          const nonFavorites = all
            .map(normalizeRecord)
            .filter((item) => !item.is_favorite)
            .sort(compareRecordsDesc);
          for (const stale of nonFavorites.slice(maxNonFavoriteRecords)) {
            store.delete(stale.id);
          }
        }
      }
      await done;

      notifyOtherTabs();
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

      notifyOtherTabs();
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

      notifyOtherTabs();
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

      notifyOtherTabs();
      return cloneRecord(updated);
    },

    async delete(id: string): Promise<void> {
      const db = await openDb();
      if (!db) {
        memoryFallback.delete(id);
        notifyOtherTabs();
        return;
      }

      const tx = db.transaction(STORE_NAME, "readwrite");
      const done = transactionDone(tx);
      const store = tx.objectStore(STORE_NAME);
      store.delete(id);
      await done;

      notifyOtherTabs();
    },

    async clear(keepFavorites = true): Promise<{ deleted: number }> {
      const db = await openDb();
      if (!db) {
        let deleted = 0;
        for (const [key, item] of memoryFallback.entries()) {
          if (!keepFavorites || !item.is_favorite) {
            memoryFallback.delete(key);
            deleted += 1;
          }
        }
        notifyOtherTabs();
        return { deleted };
      }

      const tx = db.transaction(STORE_NAME, "readwrite");
      const done = transactionDone(tx);
      const store = tx.objectStore(STORE_NAME);
      const all = await requestToPromise<TranslationHistoryRecord[]>(store.getAll());

      let deleted = 0;
      for (const raw of all) {
        const item = normalizeRecord(raw);
        if (!keepFavorites || !item.is_favorite) {
          store.delete(item.id);
          deleted += 1;
        }
      }
      await done;

      notifyOtherTabs();
      return { deleted };
    },

    subscribe(listener: () => void): () => void {
      if (typeof BroadcastChannel === "undefined") {
        return () => {};
      }
      try {
        const channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
        channel.onmessage = () => listener();
        return () => {
          channel.close();
        };
      } catch {
        return () => {};
      }
    },
  };
}

export const historyStore = createHistoryStore();
