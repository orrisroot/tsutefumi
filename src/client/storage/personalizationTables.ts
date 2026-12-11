/** Tables of the personalization store: IndexedDB object stores, or Maps in memory as a fallback. */

import type {
  GlossaryEntryRecord,
  PersonalizationMetaRecord,
  PreferenceRuleRecord,
  RuleProfileRecord,
} from "../types";
import { cloneRecord } from "./personalizationRecords";
import {
  requestToPromise,
  runIdbTransaction,
  TSUTEFUMI_STORES,
  type TsutefumiDbOpener,
} from "./tsutefumiDb";

/** Meta key holding the ids of the profiles whose rules and terms apply. */
export const ACTIVE_PROFILES_META_KEY = "active_profile_ids";

/** Thin store-table view unifying IndexedDB objectStores and in-memory Maps. */
export interface TableAccess<T> {
  getAll(): Promise<T[]>;
  get(key: string): Promise<T | undefined>;
  count(): Promise<number>;
  put(value: T): void;
  delete(key: string): void;
  clear(existingKeys?: readonly string[]): void;
}

function wrapIdbStore<T>(store: IDBObjectStore): TableAccess<T> {
  return {
    getAll: () => requestToPromise<T[]>(store.getAll()),
    get: (key) => requestToPromise<T | undefined>(store.get(key)),
    count: () => requestToPromise<number>(store.count()),
    put: (value) => {
      store.put(value);
    },
    delete: (key) => {
      store.delete(key);
    },
    clear: (existingKeys) => {
      if (typeof store.clear === "function") {
        store.clear();
      } else if (existingKeys) {
        for (const k of existingKeys) store.delete(k);
      }
    },
  };
}

function wrapMemoryMap<T>(map: Map<string, T>, getKey: (v: T) => string): TableAccess<T> {
  return {
    getAll: async () => Array.from(map.values(), cloneRecord),
    get: async (key) => {
      const val = map.get(key);
      return val === undefined ? undefined : cloneRecord(val);
    },
    count: async () => map.size,
    put: (value) => {
      map.set(getKey(value), cloneRecord(value));
    },
    delete: (key) => {
      map.delete(key);
    },
    clear: () => {
      map.clear();
    },
  };
}

export interface StoreTables {
  profiles: TableAccess<RuleProfileRecord>;
  rules: TableAccess<PreferenceRuleRecord>;
  glossary: TableAccess<GlossaryEntryRecord>;
  meta: TableAccess<PersonalizationMetaRecord>;
}

/** Runs `fn` against the named tables, in one IndexedDB transaction when IndexedDB is available. */
export type WithTables = <T>(
  storeKeys: readonly (keyof StoreTables)[],
  mode: IDBTransactionMode,
  fn: (tables: StoreTables) => Promise<T>,
) => Promise<T>;

/** The table runner of one store; its memory fallback lives as long as the store does. */
export function createTableRunner(dbOpener: TsutefumiDbOpener): WithTables {
  const memProfiles = new Map<string, RuleProfileRecord>();
  const memRules = new Map<string, PreferenceRuleRecord>();
  const memGlossary = new Map<string, GlossaryEntryRecord>();
  const memMeta = new Map<string, PersonalizationMetaRecord>();

  return async <T>(
    storeKeys: readonly (keyof StoreTables)[],
    mode: IDBTransactionMode,
    fn: (tables: StoreTables) => Promise<T>,
  ): Promise<T> => {
    const db = await dbOpener.openDb();
    if (!db) {
      return fn({
        profiles: wrapMemoryMap(memProfiles, (p) => p.id),
        rules: wrapMemoryMap(memRules, (r) => r.id),
        glossary: wrapMemoryMap(memGlossary, (g) => g.id),
        meta: wrapMemoryMap(memMeta, (m) => m.key),
      });
    }

    const nameMap: Record<keyof StoreTables, string> = {
      profiles: TSUTEFUMI_STORES.ruleProfiles,
      rules: TSUTEFUMI_STORES.preferenceRules,
      glossary: TSUTEFUMI_STORES.glossaryEntries,
      meta: TSUTEFUMI_STORES.personalizationMeta,
    };
    const idbStoreNames = storeKeys.map((k) => nameMap[k]);

    return runIdbTransaction(db, idbStoreNames, mode, (tx) => {
      const getTable = <R>(key: keyof StoreTables): TableAccess<R> =>
        wrapIdbStore<R>(tx.objectStore(nameMap[key]));
      const proxy = {
        get profiles() {
          return getTable<RuleProfileRecord>("profiles");
        },
        get rules() {
          return getTable<PreferenceRuleRecord>("rules");
        },
        get glossary() {
          return getTable<GlossaryEntryRecord>("glossary");
        },
        get meta() {
          return getTable<PersonalizationMetaRecord>("meta");
        },
      };
      return fn(proxy);
    });
  };
}
