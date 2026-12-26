import { describe, expect, it, vi } from "vitest";
import { createHistoryStore, historyStore, type UpsertTranslationParams } from "./historyStore";
import { personalizationStore } from "./personalizationStore";
import { createTsutefumiDbOpener, type TsutefumiDbOpener } from "./tsutefumiDb";

/**
 * Lightweight in-memory IDBFactory mock that exercises open/onupgradeneeded,
 * transaction lifecycle (oncomplete), and objectStore CRUD requests.
 */
function createMockIDBFactory(stats?: { fullReads: number }): IDBFactory {
  const databases = new Map<string, Map<string, Map<string, unknown>>>();

  return {
    open(name: string) {
      const req: Record<string, unknown> = {
        result: undefined,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
      };

      queueMicrotask(() => {
        const isNew = !databases.has(name);
        let stores = databases.get(name);
        if (!stores) {
          stores = new Map();
          databases.set(name, stores);
        }

        const db = {
          objectStoreNames: {
            contains: (storeName: string) => stores.has(storeName),
          },
          createObjectStore: (storeName: string) => {
            if (!stores.has(storeName)) {
              stores.set(storeName, new Map());
            }
            return {
              createIndex: () => ({}),
            };
          },
          close: () => {},
          onversionchange: null,
          onclose: null,
          transaction: (storeName: string) => {
            const tx: Record<string, unknown> = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              error: null,
            };
            let pending = 0;
            let completed = false;
            let completionScheduled = false;

            const scheduleComplete = () => {
              if (completionScheduled || completed) return;
              completionScheduled = true;
              setTimeout(() => {
                completionScheduled = false;
                if (pending === 0 && !completed) {
                  completed = true;
                  if (typeof tx.oncomplete === "function") {
                    tx.oncomplete();
                  }
                }
              }, 0);
            };

            const makeRequest = <T>(compute: () => T) => {
              const idbReq: Record<string, unknown> = {
                result: undefined,
                error: null,
                onsuccess: null,
                onerror: null,
              };
              pending += 1;
              queueMicrotask(() => {
                try {
                  idbReq.result = compute();
                  pending -= 1;
                  if (typeof idbReq.onsuccess === "function") {
                    idbReq.onsuccess();
                  }
                } catch (err) {
                  idbReq.error = err;
                  tx.error = err;
                  pending -= 1;
                  if (typeof idbReq.onerror === "function") {
                    idbReq.onerror();
                  }
                  if (typeof tx.onerror === "function") {
                    tx.onerror();
                  }
                }
                scheduleComplete();
              });
              return idbReq;
            };

            tx.objectStore = (targetName: string) => {
              const data = stores.get(targetName || storeName);
              if (!data) {
                throw new Error(`Missing store ${targetName}`);
              }
              return {
                count: () => makeRequest(() => data.size),
                getAll: () =>
                  makeRequest(() => {
                    if (stats) stats.fullReads += 1;
                    return Array.from(data.values(), (v) => structuredClone(v));
                  }),
                get: (key: string) =>
                  makeRequest(() => {
                    const val = data.get(key);
                    return val === undefined ? undefined : structuredClone(val);
                  }),
                put: (value: { id: string }) =>
                  makeRequest(() => {
                    data.set(value.id, structuredClone(value));
                    return value.id;
                  }),
                delete: (key: string) =>
                  makeRequest(() => {
                    data.delete(key);
                    return undefined;
                  }),
                indexNames: {
                  contains: (indexName: string) => indexName === "updated_at",
                },
                index: (indexName: string) => ({
                  openCursor: (_query?: unknown, direction?: IDBCursorDirection) => {
                    if (stats) stats.fullReads += 1;
                    const cursorReq: Record<string, unknown> = {
                      result: null,
                      error: null,
                      onsuccess: null,
                      onerror: null,
                    };
                    const items = Array.from(data.values(), (v) => structuredClone(v)) as Array<
                      Record<string, unknown>
                    >;
                    items.sort((a, b) => {
                      const av = String(a[indexName] ?? "");
                      const bv = String(b[indexName] ?? "");
                      if (av === bv) return 0;
                      return direction === "prev" ? (av < bv ? 1 : -1) : av < bv ? -1 : 1;
                    });

                    let idx = 0;
                    const emitNext = () => {
                      pending += 1;
                      queueMicrotask(() => {
                        pending -= 1;
                        if (idx < items.length) {
                          const current = items[idx++];
                          cursorReq.result = {
                            value: current,
                            continue: () => emitNext(),
                          };
                        } else {
                          cursorReq.result = null;
                        }
                        if (typeof cursorReq.onsuccess === "function") {
                          cursorReq.onsuccess();
                        }
                        scheduleComplete();
                      });
                    };
                    emitNext();
                    return cursorReq;
                  },
                }),
              };
            };

            return tx;
          },
        };

        req.result = db;
        if (isNew && typeof req.onupgradeneeded === "function") {
          req.onupgradeneeded();
        }
        if (typeof req.onsuccess === "function") {
          req.onsuccess();
        }
      });

      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

function makeClock(startIso = "2026-12-04T09:00:00.000Z") {
  let current = new Date(startIso).getTime();
  return () => {
    const iso = new Date(current).toISOString();
    current += 1000;
    return iso;
  };
}

function makeIdGenerator() {
  let seq = 0;
  return () => `hist-${++seq}`;
}

describe.each([
  ["IndexedDB", () => createMockIDBFactory()],
  ["memory fallback", () => null],
])("historyStore (%s)", (_label, factoryBuilder) => {
  it("creates, updates in-place on tone change, and creates new on source change or saveAsNew", async () => {
    const store = createHistoryStore({
      dbName: "test_db_upsert",
      idbFactory: factoryBuilder(),
      now: makeClock(),
      generateId: makeIdGenerator(),
    });

    const first = await store.upsertTranslation({
      provider_id: "local-lm",
      provider_name: "Local LM Studio",
      model_name: "qwen3-translate",
      source_lang: "ja",
      target_lang: "en",
      source_text: "お見積り拝見しました。",
      translated_text: "Thank you for sending the quotation.",
      reasoning_text: "Formal business phrasing.",
      tone: "business",
      custom_instruction: "",
    });

    expect(first.id).toBe("hist-1");
    expect(first.is_favorite).toBe(false);
    expect(first.qa_messages).toEqual([]);

    // Mark favorite and attach Q&A, then re-translate with a new tone on the same source text
    await store.toggleFavorite(first.id, true);
    await store.appendQAExchange(
      first.id,
      {
        id: "qa-u1",
        role: "user",
        content: "もっと柔らかく言えますか？",
        reasoning_text: "",
        model_name: "qwen3-translate",
        created_at: "2026-12-04T09:00:02.000Z",
      },
      {
        id: "qa-a1",
        role: "assistant",
        content: "Thanks for the quote!",
        reasoning_text: "Casual option.",
        model_name: "qwen3-translate",
        created_at: "2026-12-04T09:00:03.000Z",
      },
    );

    const updated = await store.upsertTranslation({
      existingId: first.id,
      provider_id: "local-lm",
      provider_name: "Local LM Studio",
      model_name: "qwen3-translate",
      source_lang: "ja",
      target_lang: "en",
      source_text: "お見積り拝見しました。",
      translated_text: "Thanks for sending the quote!",
      reasoning_text: "",
      tone: "casual",
      custom_instruction: "短く",
    });

    expect(updated.id).toBe(first.id);
    expect(updated.translated_text).toBe("Thanks for sending the quote!");
    expect(updated.tone).toBe("casual");
    expect(updated.is_favorite).toBe(true);
    expect(updated.qa_messages).toHaveLength(2);
    expect(updated.created_at).toBe(first.created_at);
    expect(updated.updated_at > first.updated_at).toBe(true);

    // Explicit saveAsNew creates a separate record
    const cloned = await store.upsertTranslation({
      existingId: first.id,
      saveAsNew: true,
      provider_id: "local-lm",
      provider_name: "Local LM Studio",
      model_name: "qwen3-translate",
      source_lang: "ja",
      target_lang: "en",
      source_text: "お見積り拝見しました。",
      translated_text: "I reviewed your quote.",
      reasoning_text: "",
      tone: "concise",
      custom_instruction: "",
    });
    expect(cloned.id).toBe("hist-2");

    const all = await store.list();
    expect(all.total).toBe(2);
    expect(all.results.map((r) => r.id)).toEqual(["hist-2", "hist-1"]);
  });

  it("supports search, favorite filtering, QA clearing, deletion, and clearing non-favorites", async () => {
    const store = createHistoryStore({
      dbName: "test_db_queries",
      idbFactory: factoryBuilder(),
      now: makeClock(),
      generateId: makeIdGenerator(),
    });

    const h1 = await store.upsertTranslation({
      provider_id: "local-lm",
      provider_name: "Local LM Studio",
      model_name: "qwen3-32b",
      source_lang: "ja",
      target_lang: "en",
      source_text: "明日の会議について相談があります。",
      translated_text: "I would like to discuss tomorrow's meeting.",
      reasoning_text: "",
      tone: "business",
      custom_instruction: "社外向け",
    });
    const h2 = await store.upsertTranslation({
      provider_id: "ollama",
      provider_name: "Ollama",
      model_name: "gemma-3-27b",
      source_lang: "en",
      target_lang: "ja",
      source_text: "Sounds great, see you then!",
      translated_text: "いいね、またその時に！",
      reasoning_text: "",
      tone: "casual",
      custom_instruction: "",
    });

    await store.toggleFavorite(h1.id, true);
    await store.appendQAExchange(
      h1.id,
      {
        id: "u1",
        role: "user",
        content: "別案は？",
        reasoning_text: "",
        model_name: "qwen3-32b",
        created_at: "2026-12-04T09:00:05.000Z",
      },
      {
        id: "a1",
        role: "assistant",
        content: "Can we talk about tomorrow's meeting?",
        reasoning_text: "",
        model_name: "qwen3-32b",
        created_at: "2026-12-04T09:00:06.000Z",
      },
    );

    const searchBySource = await store.list({ q: "会議" });
    expect(searchBySource.total).toBe(1);
    expect(searchBySource.results[0].id).toBe(h1.id);
    expect(searchBySource.results[0].qa_messages).toHaveLength(2);

    const searchByModel = await store.list({ q: "GEMMA" });
    expect(searchByModel.total).toBe(1);
    expect(searchByModel.results[0].id).toBe(h2.id);

    const favOnly = await store.list({ favorite: true });
    expect(favOnly.total).toBe(1);
    expect(favOnly.results[0].id).toBe(h1.id);

    // Clear Q&A on h1
    const clearedQa = await store.clearQA(h1.id);
    expect(clearedQa?.qa_messages).toEqual([]);

    // Clear histories keeping favorites removes only h2
    const clearResult = await store.clear(true);
    expect(clearResult).toEqual({ deleted: 1, deletedIds: [h2.id] });
    expect(await store.get(h1.id)).not.toBeNull();
    expect(await store.get(h2.id)).toBeNull();

    // Delete remaining favorite explicitly
    await store.delete(h1.id);
    expect((await store.list()).total).toBe(0);
  });

  it("prunes oldest non-favorite records when maxNonFavoriteRecords is exceeded while preserving favorites", async () => {
    const deleted: string[][] = [];
    const store = createHistoryStore({
      dbName: "test_db_prune",
      idbFactory: factoryBuilder(),
      now: makeClock(),
      generateId: makeIdGenerator(),
      maxNonFavoriteRecords: 2,
      onDeleted: (ids) => deleted.push([...ids]),
    });

    const fav = await store.upsertTranslation({
      provider_id: "local-lm",
      provider_name: "Local LM",
      model_name: "qwen3",
      source_lang: "en",
      target_lang: "ja",
      source_text: "Favorite item",
      translated_text: "お気に入り",
      reasoning_text: "",
      tone: "standard",
      custom_instruction: "",
    });
    await store.toggleFavorite(fav.id, true);

    const n1 = await store.upsertTranslation({
      provider_id: "local-lm",
      provider_name: "Local LM",
      model_name: "qwen3",
      source_lang: "en",
      target_lang: "ja",
      source_text: "First",
      translated_text: "最初",
      reasoning_text: "",
      tone: "standard",
      custom_instruction: "",
    });
    const n2 = await store.upsertTranslation({
      provider_id: "local-lm",
      provider_name: "Local LM",
      model_name: "qwen3",
      source_lang: "en",
      target_lang: "ja",
      source_text: "Second",
      translated_text: "二番目",
      reasoning_text: "",
      tone: "standard",
      custom_instruction: "",
    });
    const n3 = await store.upsertTranslation({
      provider_id: "local-lm",
      provider_name: "Local LM",
      model_name: "qwen3",
      source_lang: "en",
      target_lang: "ja",
      source_text: "Third",
      translated_text: "三番目",
      reasoning_text: "",
      tone: "standard",
      custom_instruction: "",
    });

    const list = await store.list();
    expect(list.total).toBe(3);
    expect(list.results.map((r) => r.id)).toEqual([n3.id, n2.id, fav.id]);
    expect(await store.get(n1.id)).toBeNull();
    expect(deleted).toEqual([[n1.id]]);

    await store.delete(n2.id);
    await store.clear(true);
    expect(deleted).toEqual([[n1.id], [n2.id], [n3.id]]);
  });

  it("projects lightweight summaries via listSummaries while preserving full-text search", async () => {
    const store = createHistoryStore({
      dbName: "test_db_summaries",
      idbFactory: factoryBuilder(),
      now: makeClock(),
      generateId: makeIdGenerator(),
    });

    const longSource = `${"A".repeat(300)} hidden-needle-token`;
    const longTranslated = `${"B".repeat(300)} translated-tail`;
    const saved = await store.upsertTranslation({
      provider_id: "local-lm",
      provider_name: "Local LM",
      model_name: "qwen3",
      source_lang: "en",
      target_lang: "ja",
      source_text: longSource,
      translated_text: longTranslated,
      reasoning_text: "Very long chain of thought",
      tone: "business",
      custom_instruction: "",
    });
    await store.appendQAExchange(
      saved.id,
      {
        id: "u1",
        role: "user",
        content: "Question",
        reasoning_text: "",
        model_name: "qwen3",
        created_at: "2026-12-04T09:00:05.000Z",
      },
      {
        id: "a1",
        role: "assistant",
        content: "Answer",
        reasoning_text: "",
        model_name: "qwen3",
        created_at: "2026-12-04T09:00:06.000Z",
      },
    );

    const summaryRes = await store.listSummaries({ q: "hidden-needle-token" });
    expect(summaryRes.total).toBe(1);
    expect(summaryRes.usingMemoryFallback).toBe(_label === "memory fallback");
    const item = summaryRes.results[0];
    expect(item).toBeDefined();
    expect(item?.source_preview.length).toBeLessThanOrEqual(241);
    expect(item?.source_preview.endsWith("…")).toBe(true);
    expect(item?.translated_preview.length).toBeLessThanOrEqual(241);
    expect(item?.qa_count).toBe(2);
    expect("qa_messages" in (item as object)).toBe(false);
    expect("reasoning_text" in (item as object)).toBe(false);
  });
});

describe("historyStore summary cache (IndexedDB)", () => {
  const translation = (source: string): UpsertTranslationParams => ({
    provider_id: "local-lm",
    provider_name: "Local LM",
    model_name: "qwen3",
    source_lang: "en",
    target_lang: "ja",
    source_text: source,
    translated_text: `訳: ${source}`,
    reasoning_text: "",
    tone: "standard",
    custom_instruction: "",
  });

  it("follows this tab's writes without reading every record again", async () => {
    const stats = { fullReads: 0 };
    const idbFactory = createMockIDBFactory(stats);
    const clock = makeClock();
    const options = { dbName: "test_db_cache", idbFactory, now: clock };
    const store = createHistoryStore({
      ...options,
      generateId: makeIdGenerator(),
      maxNonFavoriteRecords: 2,
    });
    const ids = async (params?: { favorite?: boolean }) =>
      (await store.listSummaries(params)).results.map((item) => item.id);
    // Served from the cache, and the same as a store reading the database from scratch
    const expectInStep = async () => {
      const before = stats.fullReads;
      const cached = await store.listSummaries();
      expect(stats.fullReads).toBe(before);
      expect(cached).toEqual(await createHistoryStore(options).listSummaries());
      return cached.results;
    };

    const a = await store.upsertTranslation(translation("Alpha"));
    await store.toggleFavorite(a.id, true);
    const b = await store.upsertTranslation(translation("Beta"));
    const readsBefore = stats.fullReads;
    expect(await ids()).toEqual([b.id, a.id]);
    expect(stats.fullReads).toBe(readsBefore + 1);

    const c = await store.upsertTranslation(translation("Gamma"));
    expect((await expectInStep()).map((item) => item.id)).toEqual([c.id, b.id, a.id]);
    expect(await ids({ favorite: true })).toEqual([a.id]);

    const qaMessage = (id: string, role: "user" | "assistant") => ({
      id,
      role,
      content: role,
      reasoning_text: "",
      model_name: "qwen3",
      created_at: "2026-12-04T09:30:00.000Z",
    });
    await store.appendQAExchange(b.id, qaMessage("q1", "user"), qaMessage("a1", "assistant"));
    expect((await expectInStep())[0]).toMatchObject({ id: b.id, qa_count: 2 });
    await store.clearQA(b.id);
    expect((await expectInStep())[0]).toMatchObject({ id: b.id, qa_count: 0 });

    // Over the limit: the save prunes the oldest non-favorite, which leaves the list too
    const d = await store.upsertTranslation(translation("Delta"));
    expect((await expectInStep()).map((item) => item.id)).toEqual([d.id, b.id, a.id]);

    await store.toggleFavorite(a.id, false);
    await expectInStep();
    await store.delete(b.id);
    expect((await expectInStep()).map((item) => item.id)).toEqual([d.id, a.id]);
    await store.clear(true);
    expect(await expectInStep()).toEqual([]);

    // Searching reads the full texts
    await store.upsertTranslation(translation(`${"x".repeat(300)} needle`));
    const searchReads = stats.fullReads;
    expect((await store.listSummaries({ q: "needle" })).total).toBe(1);
    expect(stats.fullReads).toBe(searchReads + 1);
  });

  it("prunes from the cached summaries, reading only the records it deletes", async () => {
    const stats = { fullReads: 0 };
    const idbFactory = createMockIDBFactory(stats);
    const options = { dbName: "test_db_prune_cache", idbFactory, now: makeClock() };
    const store = createHistoryStore({
      ...options,
      generateId: makeIdGenerator(),
      maxNonFavoriteRecords: 2,
    });
    const savedWithReads = async (source: string) => {
      const before = stats.fullReads;
      const record = await store.upsertTranslation(translation(source));
      return { record, fullReads: stats.fullReads - before };
    };

    const fav = (await savedWithReads("Favorite")).record;
    await store.toggleFavorite(fav.id, true);
    const first = (await savedWithReads("First")).record;
    // Nothing cached yet: this save reads every record once, and its summaries become the cache
    const second = await savedWithReads("Second");
    expect(second.fullReads).toBe(1);
    const reads = stats.fullReads;
    expect(await store.listSummaries()).toEqual(await createHistoryStore(options).listSummaries());
    expect(stats.fullReads).toBe(reads + 1);

    const third = await savedWithReads("Third");
    expect(third.fullReads).toBe(0);
    expect(await store.get(first.id)).toBeNull();
    const fourth = await savedWithReads("Fourth");
    expect(fourth.fullReads).toBe(0);
    expect(await store.get(second.record.id)).toBeNull();

    const fresh = await createHistoryStore(options).listSummaries();
    expect(fresh.results.map((item) => item.id)).toEqual([
      fourth.record.id,
      third.record.id,
      fav.id,
    ]);
    const before = stats.fullReads;
    expect(await store.listSummaries()).toEqual(fresh);
    expect(stats.fullReads).toBe(before);
  });

  /** A second tab on the same database whose changes this tab is never told about. */
  const silentTab = (opener: TsutefumiDbOpener) =>
    createHistoryStore({
      dbOpener: {
        dbName: `${opener.dbName}:silent`,
        openDb: () => opener.openDb(),
        isUsingMemoryFallback: () => false,
      },
      now: makeClock("2026-12-04T10:00:00.000Z"),
    });

  it("never prunes a record another tab has just made a favorite", async () => {
    const dbName = "test_db_prune_favorite";
    const idbFactory = createMockIDBFactory();
    const opener = createTsutefumiDbOpener({ dbName, idbFactory });
    const store = createHistoryStore({
      dbOpener: opener,
      now: makeClock(),
      generateId: makeIdGenerator(),
      maxNonFavoriteRecords: 2,
    });
    const oldest = await store.upsertTranslation(translation("Oldest"));
    const middle = await store.upsertTranslation(translation("Middle"));
    expect((await store.listSummaries()).total).toBe(2);

    await silentTab(opener).toggleFavorite(oldest.id, true);
    const newest = await store.upsertTranslation(translation("Newest"));

    expect(await store.get(oldest.id)).toMatchObject({ is_favorite: true });
    const fresh = await createHistoryStore({ dbOpener: opener }).listSummaries();
    expect(fresh.results.map((item) => item.id)).toEqual([newest.id, middle.id, oldest.id]);
  });

  it("reads every record when the cached summaries are out of step with the database", async () => {
    const stats = { fullReads: 0 };
    const dbName = "test_db_prune_stale";
    const idbFactory = createMockIDBFactory(stats);
    const opener = createTsutefumiDbOpener({ dbName, idbFactory });
    const store = createHistoryStore({
      dbOpener: opener,
      now: makeClock(),
      generateId: makeIdGenerator(),
      maxNonFavoriteRecords: 3,
    });
    const freshIds = async () =>
      (await createHistoryStore({ dbOpener: opener }).listSummaries()).results.map(
        (item) => item.id,
      );
    const r1 = await store.upsertTranslation(translation("One"));
    const r2 = await store.upsertTranslation(translation("Two"));
    const r3 = await store.upsertTranslation(translation("Three"));
    expect((await store.listSummaries()).total).toBe(3);

    // Unknown to this tab, which still counts it among the newest three
    await silentTab(opener).delete(r3.id);
    const r4 = await store.upsertTranslation(translation("Four"));
    const reads = stats.fullReads;
    const r5 = await store.upsertTranslation(translation("Five"));
    expect(stats.fullReads).toBe(reads + 1);
    expect(await freshIds()).toEqual([r5.id, r4.id, r2.id]);
    expect(await store.get(r1.id)).toBeNull();

    // The full read put the cache back in step
    const readsBeforeSix = stats.fullReads;
    const r6 = await store.upsertTranslation(translation("Six"));
    const listed = (await store.listSummaries()).results.map((item) => item.id);
    expect(stats.fullReads).toBe(readsBeforeSix);
    expect(listed).toEqual([r6.id, r5.id, r4.id]);
    expect(await freshIds()).toEqual(listed);
  });

  it("drops the cached summaries when another tab changes the history", async () => {
    const idbFactory = createMockIDBFactory();
    const mine = createHistoryStore({ dbName: "test_db_tabs", idbFactory, now: makeClock() });
    const other = createHistoryStore({
      dbName: "test_db_tabs",
      idbFactory,
      now: makeClock("2026-12-04T10:00:00.000Z"),
    });

    // Subscribed before anything is cached, so this listener may run before the store's own
    let unsubscribe = () => {};
    const listedOnChange = new Promise<string[]>((resolve) => {
      unsubscribe = mine.subscribe(() => {
        void mine
          .listSummaries()
          .then((list) => resolve(list.results.map((item) => item.source_preview)));
      });
    });
    try {
      await mine.upsertTranslation(translation("Mine"));
      expect((await mine.listSummaries()).total).toBe(1);

      await other.upsertTranslation(translation("Theirs"));
      expect(await listedOnChange).toEqual(["Theirs", "Mine"]);
    } finally {
      unsubscribe();
    }
  });

  it("makes rules and terms forget histories the app's store deletes over its limit", async () => {
    const forget = vi.spyOn(personalizationStore, "forgetHistories").mockResolvedValue(0);
    try {
      const ids: string[] = [];
      for (let i = 0; i <= 500; i += 1) {
        const record = await historyStore.upsertTranslation({
          provider_id: "local-lm",
          provider_name: "Local LM",
          model_name: "qwen3",
          source_lang: "en",
          target_lang: "ja",
          source_text: `Text ${i}`,
          translated_text: "訳文",
          reasoning_text: "",
          tone: "standard",
          custom_instruction: "",
        });
        ids.push(record.id);
      }
      const kept = new Set((await historyStore.list()).results.map((record) => record.id));
      const pruned = ids.filter((id) => !kept.has(id));
      expect(pruned).toHaveLength(1);
      expect(forget.mock.calls).toEqual([[pruned]]);
    } finally {
      forget.mockRestore();
      await historyStore.clear(false);
    }
  });
});
