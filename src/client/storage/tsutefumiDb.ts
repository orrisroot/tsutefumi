/**
 * Unified IndexedDB connection, transaction, ID, tab-sync, and non-destructive
 * schema migration manager for `tsutefumi_db`.
 *
 * Schema versions:
 * - v1: `translation_histories` (keyPath: "id", index: "updated_at")
 * - v2: v1 plus `rule_profiles`, `preference_rules`, `glossary_entries` and
 *       `personalization_meta`; upgrading from v1 keeps `translation_histories` and its records.
 */

export const TSUTEFUMI_DB_NAME = "tsutefumi_db";
export const TSUTEFUMI_DB_VERSION = 2;
const DEFAULT_BLOCKED_TIMEOUT_MS = 4_000;

export const TSUTEFUMI_STORES = {
  translationHistories: "translation_histories",
  ruleProfiles: "rule_profiles",
  preferenceRules: "preference_rules",
  glossaryEntries: "glossary_entries",
  personalizationMeta: "personalization_meta",
} as const;

export function generateClientId(): string {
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

export interface TabSyncChannel {
  notify(): void;
  subscribe(listener: () => void): () => void;
}

/**
 * Cross-tab BroadcastChannel wrapper scoped by store/database name that filters
 * out messages sent by the same store instance to prevent duplicate same-tab reloads.
 */
export function createTabSyncChannel(channelName: string): TabSyncChannel {
  const senderId = generateClientId();

  return {
    notify(): void {
      if (typeof BroadcastChannel === "undefined") return;
      try {
        const channel = new BroadcastChannel(channelName);
        channel.postMessage({ type: "changed", senderId });
        channel.close();
      } catch {
        // Ignore BroadcastChannel errors in restricted environments
      }
    },

    subscribe(listener: () => void): () => void {
      if (typeof BroadcastChannel === "undefined") {
        return () => {};
      }
      try {
        const channel = new BroadcastChannel(channelName);
        channel.onmessage = (event: MessageEvent) => {
          const data = event.data as { senderId?: unknown } | null;
          if (data && typeof data === "object" && data.senderId === senderId) {
            return;
          }
          listener();
        };
        // Node (tests) only: a store's long-lived channel must not keep the process running
        (channel as { unref?: () => void }).unref?.();
        return () => {
          channel.close();
        };
      } catch {
        return () => {};
      }
    },
  };
}

export function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

export function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/**
 * Coordinate an IndexedDB transaction so request failures or synchronous throws
 * never leave an unobserved rejecting `transactionDone` promise.
 */
export async function runIdbTransaction<T>(
  db: IDBDatabase,
  storeNames: string | string[],
  mode: IDBTransactionMode,
  fn: (tx: IDBTransaction) => Promise<T> | T,
): Promise<T> {
  const tx = db.transaction(storeNames, mode);
  const done = transactionDone(tx);
  // Pre-attach a no-op rejection handler so early throws do not trigger UnhandledPromiseRejection.
  done.catch(() => {});

  try {
    const result = await fn(tx);
    await done;
    return result;
  } catch (err) {
    try {
      tx.abort();
    } catch {
      // Transaction may already be finished or inactive
    }
    throw err;
  }
}

/**
 * Idempotently ensure all v1 and v2 object stores and indexes exist.
 * Safe for both fresh installs (v0 -> v2) and upgrades from v1 (v1 -> v2).
 */
export function upgradeTsutefumiDb(
  db: IDBDatabase,
  _oldVersion = 0,
  _transaction?: IDBTransaction | null,
): void {
  if (!db.objectStoreNames.contains(TSUTEFUMI_STORES.translationHistories)) {
    const store = db.createObjectStore(TSUTEFUMI_STORES.translationHistories, { keyPath: "id" });
    store.createIndex("updated_at", "updated_at", { unique: false });
  }

  if (!db.objectStoreNames.contains(TSUTEFUMI_STORES.ruleProfiles)) {
    const store = db.createObjectStore(TSUTEFUMI_STORES.ruleProfiles, { keyPath: "id" });
    store.createIndex("updated_at", "updated_at", { unique: false });
    store.createIndex("ownership", "ownership", { unique: false });
  }

  if (!db.objectStoreNames.contains(TSUTEFUMI_STORES.preferenceRules)) {
    const store = db.createObjectStore(TSUTEFUMI_STORES.preferenceRules, { keyPath: "id" });
    store.createIndex("profile_id", "profile_id", { unique: false });
    store.createIndex("category", "category", { unique: false });
    store.createIndex("updated_at", "updated_at", { unique: false });
  }

  if (!db.objectStoreNames.contains(TSUTEFUMI_STORES.glossaryEntries)) {
    const store = db.createObjectStore(TSUTEFUMI_STORES.glossaryEntries, { keyPath: "id" });
    store.createIndex("profile_id", "profile_id", { unique: false });
    store.createIndex("source_term_normalized", "source_term_normalized", { unique: false });
    store.createIndex("updated_at", "updated_at", { unique: false });
  }

  if (!db.objectStoreNames.contains(TSUTEFUMI_STORES.personalizationMeta)) {
    db.createObjectStore(TSUTEFUMI_STORES.personalizationMeta, { keyPath: "key" });
  }
}

class IndexedDBBlockedTimeoutError extends Error {
  constructor() {
    super("IndexedDB open request remained blocked after grace period");
    this.name = "IndexedDBBlockedTimeoutError";
  }
}

export interface TsutefumiDbOpener {
  readonly dbName: string;
  openDb(): Promise<IDBDatabase | null>;
  isUsingMemoryFallback(): boolean;
}

export interface CreateTsutefumiDbOpenerOptions {
  dbName?: string;
  idbFactory?: IDBFactory | null;
  /** Grace period (ms) to wait after `onblocked` for other tabs to close v1 connections. */
  blockedTimeoutMs?: number;
}

export function createTsutefumiDbOpener(
  options?: CreateTsutefumiDbOpenerOptions,
): TsutefumiDbOpener {
  const dbName = options?.dbName ?? TSUTEFUMI_DB_NAME;
  const blockedTimeoutMs = Math.max(50, options?.blockedTimeoutMs ?? DEFAULT_BLOCKED_TIMEOUT_MS);
  const idbFactory =
    options && "idbFactory" in options
      ? options.idbFactory
      : typeof globalThis !== "undefined" && "indexedDB" in globalThis
        ? globalThis.indexedDB
        : null;

  let permanentMemoryFallback = !idbFactory;
  let lastOpenUsedFallback = permanentMemoryFallback;
  let dbPromise: Promise<IDBDatabase> | null = null;

  return {
    dbName,

    isUsingMemoryFallback(): boolean {
      return permanentMemoryFallback || lastOpenUsedFallback;
    },

    async openDb(): Promise<IDBDatabase | null> {
      if (permanentMemoryFallback || !idbFactory) {
        lastOpenUsedFallback = true;
        return null;
      }
      if (!dbPromise) {
        dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
          let settled = false;
          let blockedTimer: ReturnType<typeof setTimeout> | null = null;

          const clearBlockedTimer = () => {
            if (blockedTimer !== null) {
              clearTimeout(blockedTimer);
              blockedTimer = null;
            }
          };

          try {
            const req = idbFactory.open(dbName, TSUTEFUMI_DB_VERSION);
            req.onupgradeneeded = (event) => {
              clearBlockedTimer();
              const oldVersion =
                typeof (event as IDBVersionChangeEvent | undefined)?.oldVersion === "number"
                  ? (event as IDBVersionChangeEvent).oldVersion
                  : 0;
              upgradeTsutefumiDb(req.result, oldVersion, req.transaction ?? null);
            };
            req.onsuccess = () => {
              clearBlockedTimer();
              const db = req.result;
              if (settled) {
                // Request succeeded after we timed out on `onblocked`: close immediately so it never leaks.
                try {
                  db.close();
                } catch {
                  // Ignore close errors
                }
                return;
              }
              settled = true;
              db.onversionchange = () => {
                db.close();
                dbPromise = null;
              };
              db.onclose = () => {
                dbPromise = null;
              };
              resolve(db);
            };
            req.onerror = () => {
              clearBlockedTimer();
              if (settled) return;
              settled = true;
              reject(req.error ?? new Error("Failed to open IndexedDB"));
            };
            req.onblocked = () => {
              // Transient notification during multi-tab version upgrades: allow a bounded grace window
              // for other tabs' onversionchange handlers to close before timing out.
              if (settled || blockedTimer !== null) return;
              blockedTimer = setTimeout(() => {
                blockedTimer = null;
                if (settled) return;
                settled = true;
                reject(new IndexedDBBlockedTimeoutError());
              }, blockedTimeoutMs);
            };
          } catch (err) {
            clearBlockedTimer();
            if (!settled) {
              settled = true;
              reject(err);
            }
          }
        });
      }

      try {
        const db = await dbPromise;
        lastOpenUsedFallback = false;
        return db;
      } catch (err) {
        dbPromise = null;
        lastOpenUsedFallback = true;
        // Transient multi-tab upgrade blocks must not permanently lock the session into memory fallback.
        if (!(err instanceof IndexedDBBlockedTimeoutError)) {
          permanentMemoryFallback = true;
        }
        return null;
      }
    },
  };
}

/** Shared browser connection reused across historyStore and personalizationStore. */
export const defaultTsutefumiDb = createTsutefumiDbOpener();
