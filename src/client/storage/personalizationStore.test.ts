import { describe, expect, it } from "vitest";
import { DEFAULT_PROFILE_ID, PERSONALIZATION_BUNDLE_FORMAT } from "../../shared/constants.ts";
import { createHistoryStore } from "./historyStore";
import { createPersonalizationStore } from "./personalizationStore";
import { createTsutefumiDbOpener, TSUTEFUMI_DB_VERSION, TSUTEFUMI_STORES } from "./tsutefumiDb";

/**
 * Multi-store, version-aware in-memory IDBFactory mock that exercises
 * v1 -> v2 schema upgrades, multi-store transactions, and objectStore CRUD.
 */
function createVersionedMockIDBFactory() {
  const databases = new Map<
    string,
    {
      version: number;
      stores: Map<string, { keyPath: string; indexes: Set<string>; data: Map<string, unknown> }>;
    }
  >();

  const factory: IDBFactory = {
    open(name: string, requestedVersion?: number) {
      const req: Record<string, unknown> = {
        result: undefined,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
      };

      queueMicrotask(() => {
        let entry = databases.get(name);
        const targetVersion = requestedVersion ?? entry?.version ?? 1;
        const needsUpgrade = !entry || targetVersion > entry.version;

        if (!entry) {
          entry = { version: 0, stores: new Map() };
          databases.set(name, entry);
        }

        const dbEntry = entry;
        const db = {
          get version() {
            return dbEntry.version;
          },
          objectStoreNames: {
            contains: (storeName: string) => dbEntry.stores.has(storeName),
          },
          createObjectStore: (storeName: string, opts?: { keyPath?: string }) => {
            let store = dbEntry.stores.get(storeName);
            if (!store) {
              store = {
                keyPath: opts?.keyPath ?? "id",
                indexes: new Set(),
                data: new Map(),
              };
              dbEntry.stores.set(storeName, store);
            }
            const created = store;
            return {
              createIndex: (indexName: string) => {
                created.indexes.add(indexName);
                return {};
              },
            };
          },
          close: () => {},
          onversionchange: null,
          onclose: null,
          transaction: (storeNames: string | string[]) => {
            const allowed = new Set(Array.isArray(storeNames) ? storeNames : [storeNames]);
            const tx: Record<string, unknown> = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              error: null,
              abort: () => {
                if (typeof tx.onabort === "function") tx.onabort();
              },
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
              if (!allowed.has(targetName)) {
                throw new Error(`Store ${targetName} not in transaction scope`);
              }
              const store = dbEntry.stores.get(targetName);
              if (!store) {
                throw new Error(`Missing store ${targetName}`);
              }
              const { keyPath, data, indexes } = store;
              return {
                count: () => makeRequest(() => data.size),
                getAll: () =>
                  makeRequest(() => Array.from(data.values(), (v) => structuredClone(v))),
                get: (key: string) =>
                  makeRequest(() => {
                    const val = data.get(key);
                    return val === undefined ? undefined : structuredClone(val);
                  }),
                put: (value: Record<string, unknown>) =>
                  makeRequest(() => {
                    const key = String(value[keyPath]);
                    data.set(key, structuredClone(value));
                    return key;
                  }),
                delete: (key: string) =>
                  makeRequest(() => {
                    data.delete(key);
                    return undefined;
                  }),
                clear: () =>
                  makeRequest(() => {
                    data.clear();
                    return undefined;
                  }),
                indexNames: {
                  contains: (indexName: string) => indexes.has(indexName),
                },
                index: (indexName: string) => ({
                  openCursor: (_query?: unknown, direction?: IDBCursorDirection) => {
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
                          cursorReq.result = {
                            value: items[idx++],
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
        if (needsUpgrade) {
          dbEntry.version = targetVersion;
          if (typeof req.onupgradeneeded === "function") {
            req.onupgradeneeded();
          }
        }
        if (typeof req.onsuccess === "function") {
          req.onsuccess();
        }
      });

      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  return { factory, databases };
}

function makeClock(startIso = "2026-12-09T04:00:00.000Z") {
  let current = new Date(startIso).getTime();
  return () => {
    const iso = new Date(current).toISOString();
    current += 1000;
    return iso;
  };
}

function makeIdGenerator(prefix = "id") {
  let seq = 0;
  return () => `${prefix}-${++seq}`;
}

describe("tsutefumi_db v1 -> v2 non-destructive migration", () => {
  it("preserves existing v1 translation_histories when upgrading in-place to v2 and keeps stores isolated", async () => {
    const { factory, databases } = createVersionedMockIDBFactory();
    const dbName = "tsutefumi_upgrade_test";

    // Simulate an existing v1 database with one saved history record
    await new Promise<void>((resolve, reject) => {
      const openV1 = factory.open(dbName, 1);
      openV1.onupgradeneeded = () => {
        const db = openV1.result;
        const store = db.createObjectStore(TSUTEFUMI_STORES.translationHistories, {
          keyPath: "id",
        });
        store.createIndex("updated_at", "updated_at", { unique: false });
      };
      openV1.onsuccess = () => {
        const db = openV1.result;
        const tx = db.transaction(TSUTEFUMI_STORES.translationHistories, "readwrite");
        tx.objectStore(TSUTEFUMI_STORES.translationHistories).put({
          id: "v1-hist-1",
          provider_id: "local-lm",
          provider_name: "Local LM",
          model_name: "qwen3",
          source_lang: "en",
          target_lang: "ja",
          source_text: "Hello world",
          translated_text: "こんにちは世界",
          reasoning_text: "",
          tone: "standard",
          custom_instruction: "",
          is_favorite: false,
          qa_messages: [],
          created_at: "2026-12-01T00:00:00.000Z",
          updated_at: "2026-12-01T00:00:00.000Z",
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      };
      openV1.onerror = () => reject(openV1.error);
    });

    // Open with unified v2 DB opener shared by historyStore and personalizationStore
    const dbOpener = createTsutefumiDbOpener({ dbName, idbFactory: factory });
    const history = createHistoryStore({ dbOpener, now: makeClock() });
    const personalization = createPersonalizationStore({
      dbOpener,
      now: makeClock(),
      generateId: makeIdGenerator("rule"),
    });

    // Existing v1 history must remain completely intact
    const loadedHist = await history.get("v1-hist-1");
    expect(loadedHist).not.toBeNull();
    expect(loadedHist?.translated_text).toBe("こんにちは世界");

    // New v2 stores are immediately usable on the same in-place DB
    const addedRule = await personalization.upsertPreferenceRule({
      category: "style",
      rule: "カタカナ語は控えめにする",
      origin: "qa_extract",
    });
    const addedTerm = await personalization.upsertGlossaryEntry({
      source_term: "TsuteFumi",
      do_not_translate: true,
    });

    expect(databases.get(dbName)?.version).toBe(TSUTEFUMI_DB_VERSION);
    expect(addedRule.profile_id).toBe(DEFAULT_PROFILE_ID);
    expect(addedTerm.source_term_normalized).toBe("tsutefumi");

    // Clearing translation history must NOT affect personalization rules or glossary entries
    await history.clear(false);
    expect((await history.list()).total).toBe(0);
    expect(await personalization.listPreferenceRules()).toHaveLength(1);
    expect(await personalization.listGlossaryEntries()).toHaveLength(1);
  });

  it("keeps listProfiles and exportBundle strictly read-only without writing to IndexedDB", async () => {
    const { factory, databases } = createVersionedMockIDBFactory();
    const dbName = "tsutefumi_readonly_check";
    const store = createPersonalizationStore({ dbName, idbFactory: factory, now: makeClock() });

    const profiles = await store.listProfiles();
    expect(profiles).toHaveLength(1);
    expect(profiles[0]?.id).toBe(DEFAULT_PROFILE_ID);

    const bundle = await store.exportBundle();
    expect(bundle.profiles).toHaveLength(1);
    // Underlying rule_profiles store remains empty (no timestamped write occurred on read)
    expect(databases.get(dbName)?.stores.get(TSUTEFUMI_STORES.ruleProfiles)?.data.size).toBe(0);
  });

  it("waits gracefully on transient onblocked during upgrade and closes late connections after timeout", async () => {
    let closedLateDb = false;
    let attempt = 0;
    const flakyFactory = {
      open() {
        attempt += 1;
        const currentAttempt = attempt;
        const req: Record<string, unknown> = {
          result: undefined,
          error: null,
          onsuccess: null,
          onerror: null,
          onupgradeneeded: null,
          onblocked: null,
        };

        const mockDb = {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => ({ createIndex: () => ({}) }),
          close: () => {
            if (currentAttempt === 1) closedLateDb = true;
          },
          onversionchange: null,
          onclose: null,
        };
        req.result = mockDb;

        queueMicrotask(() => {
          if (typeof req.onblocked === "function") req.onblocked();
          if (currentAttempt === 1) {
            // Arrive AFTER the 60ms grace window -> opener must close this late connection
            setTimeout(() => {
              if (typeof req.onsuccess === "function") req.onsuccess();
            }, 90);
          } else {
            // Arrive WITHIN the 60ms grace window -> opener must recover cleanly!
            setTimeout(() => {
              if (typeof req.onsuccess === "function") req.onsuccess();
            }, 15);
          }
        });
        return req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const opener = createTsutefumiDbOpener({
      dbName: "tsutefumi_blocked_test",
      idbFactory: flakyFactory,
      blockedTimeoutMs: 60,
    });

    // First attempt times out transiently
    const first = await opener.openDb();
    expect(first).toBeNull();
    expect(opener.isUsingMemoryFallback()).toBe(true);

    // Wait for late onsuccess to fire and verify it gets closed instead of leaking
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(closedLateDb).toBe(true);

    // Second attempt succeeds after transient block clears (not permanently stuck in fallback)
    const second = await opener.openDb();
    expect(second).not.toBeNull();
    expect(opener.isUsingMemoryFallback()).toBe(false);
  });
});

describe.each([
  ["IndexedDB", () => createVersionedMockIDBFactory().factory],
  ["memory fallback", () => null],
])("personalizationStore (%s)", (_label, factoryBuilder) => {
  it("supports preference rules CRUD, bulk deduplication, toggles, and clearing", async () => {
    const store = createPersonalizationStore({
      dbName: "test_pref_crud",
      idbFactory: factoryBuilder(),
      now: makeClock(),
      generateId: makeIdGenerator("pref"),
    });

    const r1 = await store.upsertPreferenceRule({
      category: "style",
      rule: "  英→日では常体（だ・である）を使う。\n ",
      scope: { source_lang: "en", target_lang: "ja", tones: ["business"] },
      applies_to: ["translate"],
      origin: "manual",
    });
    expect(r1.id).toBe("pref-1");
    expect(r1.rule).toBe("英→日では常体（だ・である）を使う。");
    expect(r1.profile_id).toBe(DEFAULT_PROFILE_ID);
    expect(r1.scope).toEqual({ source_lang: "en", target_lang: "ja", tones: ["business"] });

    // Bulk add skips exact/normalized duplicate within the same scope and adds distinct rule
    const bulk = await store.addPreferenceRules([
      {
        category: "style",
        rule: "英→日では常体(だ・である)を使う", // NFKC + trailing punct duplicate in same scope
        scope: { source_lang: "en", target_lang: "ja", tones: ["business"] },
        origin: "qa_extract",
      },
      {
        category: "qa",
        rule: "解説は箇条書きで簡潔にする",
        origin: "qa_extract",
        provenance: { history_id: "hist-9", snippet: "もっと簡潔に箇条書きで答えて" },
      },
    ]);
    expect(bulk).toHaveLength(1);
    expect(bulk[0]?.category).toBe("qa");
    expect(bulk[0]?.applies_to).toEqual(["qa"]);
    expect(bulk[0]?.provenance?.history_id).toBe("hist-9");

    // Same wording under a different scope must NOT be dropped as a duplicate
    const distinctScope = await store.addPreferenceRules([
      {
        category: "style",
        rule: "英→日では常体（だ・である）を使う。",
        scope: { source_lang: "en", target_lang: "ja", tones: ["casual"] },
        origin: "manual",
      },
    ]);
    expect(distinctScope).toHaveLength(1);
    const distinctId = distinctScope[0]?.id;
    expect(distinctId).toBeTruthy();
    if (distinctId) {
      await store.deletePreferenceRule(distinctId);
    }

    // Toggle off & filter enabledOnly
    await store.togglePreferenceRule(r1.id, false);
    const enabledOnly = await store.listPreferenceRules({ enabledOnly: true });
    expect(enabledOnly).toHaveLength(1);
    expect(enabledOnly[0]?.id).toBe(bulk[0]?.id);

    // Delete & clear
    await store.deletePreferenceRule(r1.id);
    expect(await store.listPreferenceRules()).toHaveLength(1);

    const cleared = await store.clearPreferenceRules();
    expect(cleared.deleted).toBe(1);
    expect(await store.listPreferenceRules()).toEqual([]);
  });

  it("supports Phase 2 profiles, glossary entries, cascading delete, and metadata", async () => {
    const store = createPersonalizationStore({
      dbName: "test_phase2_foundation",
      idbFactory: factoryBuilder(),
      now: makeClock(),
      generateId: makeIdGenerator("p2"),
    });

    const defaultProfile = await store.ensureDefaultProfile();
    expect(defaultProfile.id).toBe(DEFAULT_PROFILE_ID);
    expect(defaultProfile.is_default).toBe(true);

    // Cannot delete default profile
    expect(await store.deleteProfile(DEFAULT_PROFILE_ID)).toBe(false);

    const teamProfile = await store.upsertProfile({
      name: "Engineering Team",
      ownership: "team",
      read_only: false,
    });
    await store.setActiveProfileIds([DEFAULT_PROFILE_ID, teamProfile.id]);
    expect(await store.getActiveProfileIds()).toEqual([DEFAULT_PROFILE_ID, teamProfile.id]);

    await store.upsertPreferenceRule({
      profile_id: teamProfile.id,
      category: "style",
      rule: "Use concise technical phrasing",
    });
    const gloss = await store.upsertGlossaryEntry({
      profile_id: teamProfile.id,
      source_term: "Workspace",
      target_term: "ワークスペース",
      note: "UI label",
    });
    expect(gloss.source_term_normalized).toBe("workspace");

    // Scope-distinct glossary entries for the same term must NOT collide
    const glossZh = await store.addGlossaryEntries([
      {
        profile_id: teamProfile.id,
        source_term: "Workspace",
        target_term: "工作区",
        scope: { source_lang: "en", target_lang: "zh-Hans", tones: [] },
      },
    ]);
    expect(glossZh).toHaveLength(1);

    // Read-only profiles block local mutations unless bypassReadOnly is set
    await store.upsertProfile({ id: teamProfile.id, name: "Engineering Team", read_only: true });
    await expect(
      store.upsertPreferenceRule({
        profile_id: teamProfile.id,
        category: "style",
        rule: "Should fail on read-only",
      }),
    ).rejects.toThrow("read-only");

    // Deleting custom profile cascades its rules/glossary and removes it from activeProfileIds
    expect(await store.deleteProfile(teamProfile.id)).toBe(true);
    expect(await store.listPreferenceRules({ profileIds: [teamProfile.id] })).toEqual([]);
    expect(await store.listGlossaryEntries({ profileIds: [teamProfile.id] })).toEqual([]);
    expect(await store.getActiveProfileIds()).toEqual([DEFAULT_PROFILE_ID]);
  });

  it("reconciles active_profile_ids on replace import, preserves Phase 2 origins, strips sync, and guards default profile", async () => {
    const store = createPersonalizationStore({
      dbName: "test_import_security",
      idbFactory: factoryBuilder(),
      now: makeClock(),
      generateId: makeIdGenerator("sec"),
    });

    const customProfile = await store.upsertProfile({ name: "Temporary Profile" });
    await store.setActiveProfileIds([customProfile.id]);
    expect(await store.getActiveProfileIds()).toEqual([customProfile.id]);

    const craftedBundle = {
      format: PERSONALIZATION_BUNDLE_FORMAT,
      schema_version: 1,
      exported_at: "2026-12-09T00:00:00.000Z",
      profiles: [
        { id: DEFAULT_PROFILE_ID, name: "Default" },
        { id: DEFAULT_PROFILE_ID, name: "Duplicate Default" },
        { id: "work", name: "Work", is_default: true },
        { name: "Missing ID" },
      ],
      preference_rules: [
        {
          id: "r1",
          profile_id: DEFAULT_PROFILE_ID,
          category: "style",
          rule: "Preserve Phase 2 origin",
          origin: "qa_auto",
          sync: { remote_id: "remote-leak-1" },
          created_at: "not-a-valid-date",
        },
      ],
      glossary_entries: [
        {
          id: "g1",
          profile_id: "work",
          source_term: "API",
          do_not_translate: true,
          origin: "merged",
          sync: { remote_id: "remote-leak-2" },
        },
      ],
    };

    const res = await store.importBundle(craftedBundle, { mode: "replace" });
    expect(res.profilesImported).toBe(2);
    expect(res.preferenceRulesImported).toBe(1);
    expect(res.glossaryEntriesImported).toBe(1);

    // Dangling custom active_profile_ids must be reconciled back to ["default"]
    expect(await store.getActiveProfileIds()).toEqual([DEFAULT_PROFILE_ID]);

    // Non-default imported profile cannot forge is_default=true and remains deletable
    const profiles = await store.listProfiles();
    const work = profiles.find((p) => p.id === "work");
    expect(work?.is_default).toBe(false);
    expect(await store.deleteProfile("work")).toBe(true);

    // Phase 2 origin preserved, sync metadata stripped, invalid timestamp replaced
    const rules = await store.listPreferenceRules();
    expect(rules[0]?.origin).toBe("qa_auto");
    expect(rules[0]?.sync).toBeUndefined();
    expect(Number.isFinite(Date.parse(rules[0]?.created_at ?? ""))).toBe(true);
  });

  it("keeps merge imports out of read-only profiles that already exist", async () => {
    const store = createPersonalizationStore({
      dbName: "test_import_read_only",
      idbFactory: factoryBuilder(),
      now: makeClock(),
      generateId: makeIdGenerator("ro"),
    });
    const teamBundle = {
      format: PERSONALIZATION_BUNDLE_FORMAT,
      schema_version: 1,
      exported_at: "2026-12-09T00:00:00.000Z",
      profiles: [{ id: "team", name: "Team", ownership: "team", read_only: true }],
      preference_rules: [{ id: "t1", profile_id: "team", rule: "Team rule" }],
      glossary_entries: [],
    };
    const first = await store.importBundle(teamBundle, { mode: "merge" });
    expect(first.preferenceRulesImported).toBe(1);

    // A later backup cannot slip entries into the read-only profile
    const res = await store.importBundle(
      {
        ...teamBundle,
        profiles: [],
        preference_rules: [{ id: "x1", profile_id: "team", rule: "Injected rule" }],
        glossary_entries: [
          { id: "x2", profile_id: "team", source_term: "API", do_not_translate: true },
        ],
      },
      { mode: "merge" },
    );
    expect(res.preferenceRulesImported).toBe(0);
    expect(res.glossaryEntriesImported).toBe(0);
    expect(res.skipped).toBe(2);
    expect((await store.listPreferenceRules()).map((r) => r.rule)).toEqual(["Team rule"]);
    expect(await store.listGlossaryEntries()).toEqual([]);

    // The user can still remove the imported read-only profile
    expect(await store.deleteProfile("team")).toBe(true);
    expect(await store.listPreferenceRules()).toEqual([]);
  });

  it("forgets provenance that points at deleted histories and keeps the entries", async () => {
    const store = createPersonalizationStore({
      dbName: "test_forget_histories",
      idbFactory: factoryBuilder(),
      now: makeClock(),
      generateId: makeIdGenerator("fh"),
    });
    const fromDeleted = await store.upsertPreferenceRule({
      category: "style",
      rule: "Rule from a deleted history",
      origin: "qa_extract",
      provenance: { history_id: "h-gone", qa_message_ids: ["q1"], snippet: "secret excerpt" },
    });
    const fromKept = await store.upsertPreferenceRule({
      category: "style",
      rule: "Rule from a kept history",
      origin: "qa_extract",
      provenance: { history_id: "h-kept", snippet: "kept excerpt" },
    });
    const merged = await store.upsertPreferenceRule({
      category: "style",
      rule: "Merged rule",
      origin: "merged",
      provenance: { history_id: "h-gone", merged_from_ids: ["a", "b"] },
    });
    const term = await store.upsertGlossaryEntry({
      source_term: "Tenant",
      target_term: "テナント",
      provenance: { history_id: "h-gone", snippet: "another excerpt" },
    });

    expect(await store.forgetHistories(["h-gone", "h-unrelated"])).toBe(3);

    const rules = new Map((await store.listPreferenceRules()).map((r) => [r.id, r]));
    expect(rules.get(fromDeleted.id)?.provenance).toBeNull();
    expect(rules.get(fromDeleted.id)?.updated_at).toBe(fromDeleted.updated_at);
    expect(rules.get(fromKept.id)?.provenance).toEqual({
      history_id: "h-kept",
      snippet: "kept excerpt",
    });
    expect(rules.get(merged.id)?.provenance).toEqual({ merged_from_ids: ["a", "b"] });
    const glossary = await store.listGlossaryEntries();
    expect(glossary.find((g) => g.id === term.id)?.provenance).toBeNull();

    // Nothing left to forget
    expect(await store.forgetHistories(["h-gone"])).toBe(0);
    expect(await store.forgetHistories([])).toBe(0);
  });

  it("exports and imports versioned JSON bundles across merge and replace modes while preserving glossary entries", async () => {
    const sourceStore = createPersonalizationStore({
      dbName: "test_export_src",
      idbFactory: factoryBuilder(),
      now: makeClock(),
      generateId: makeIdGenerator("src"),
    });

    await sourceStore.upsertPreferenceRule({
      category: "tone",
      rule: "社内チャットでは過剰にへりくだらない",
      origin: "qa_extract",
    });
    await sourceStore.upsertGlossaryEntry({
      source_term: "Deploy",
      target_term: "デプロイ",
      origin: "manual",
    });

    const bundle = await sourceStore.exportBundle();
    expect(bundle.format).toBe(PERSONALIZATION_BUNDLE_FORMAT);
    expect(bundle.schema_version).toBe(1);
    expect(bundle.preference_rules).toHaveLength(1);
    expect(bundle.glossary_entries).toHaveLength(1);

    const targetStore = createPersonalizationStore({
      dbName: "test_export_dst",
      idbFactory: factoryBuilder(),
      now: makeClock(),
      generateId: makeIdGenerator("dst"),
    });

    await targetStore.upsertPreferenceRule({
      category: "style",
      rule: "既存のルール",
    });

    // Merge import adds new rule + glossary without deleting existing rule
    const mergeRes = await targetStore.importBundle(bundle, { mode: "merge" });
    expect(mergeRes.preferenceRulesImported).toBe(1);
    expect(mergeRes.glossaryEntriesImported).toBe(1);
    expect(await targetStore.listPreferenceRules()).toHaveLength(2);
    expect(await targetStore.listGlossaryEntries()).toHaveLength(1);

    // Importing the same bundle again skips duplicates cleanly
    const dupRes = await targetStore.importBundle(bundle, { mode: "merge" });
    expect(dupRes.preferenceRulesImported).toBe(0);
    expect(dupRes.glossaryEntriesImported).toBe(0);
    expect(dupRes.skipped).toBeGreaterThanOrEqual(2);

    // Replace mode replaces existing records and remaps unknown profile IDs to default
    const orphanBundle = {
      ...bundle,
      preference_rules: [
        { ...bundle.preference_rules[0], id: "dup-id", profile_id: "missing-prof" },
        {
          ...bundle.preference_rules[0],
          id: "dup-id",
          rule: "別ルール",
          profile_id: "missing-prof",
        },
      ],
    };
    const replaceRes = await targetStore.importBundle(orphanBundle, { mode: "replace" });
    expect(replaceRes.preferenceRulesImported).toBe(2);
    const afterReplace = await targetStore.listPreferenceRules();
    expect(afterReplace).toHaveLength(2);
    expect(afterReplace.every((r) => r.profile_id === DEFAULT_PROFILE_ID)).toBe(true);
    expect(new Set(afterReplace.map((r) => r.id)).size).toBe(2);

    // Rejects invalid format / version
    await expect(targetStore.importBundle({ format: "wrong", schema_version: 1 })).rejects.toThrow(
      "Unsupported backup format.",
    );
    await expect(
      targetStore.importBundle({ format: PERSONALIZATION_BUNDLE_FORMAT, schema_version: 99 }),
    ).rejects.toThrow("Unsupported backup schema version.");
  });

  it("atomically consolidates preference rules with merged provenance and clears glossary entries safely", async () => {
    const store = createPersonalizationStore({
      dbName: "test_phase2_consolidate",
      idbFactory: factoryBuilder(),
      now: makeClock(),
      generateId: makeIdGenerator("cons"),
    });

    const r1 = await store.upsertPreferenceRule({
      category: "style",
      rule: "日本語ではカタカナ語を控えめにする",
      priority: 2,
      scope: { source_lang: "en", target_lang: "ja", tones: [] },
    });
    const r2 = await store.upsertPreferenceRule({
      category: "style",
      rule: "直訳カタカナより自然な日本語を選ぶ",
      priority: 5,
      scope: { source_lang: "en", target_lang: "ja", tones: [] },
    });
    const rOtherProfile = await store.upsertProfile({ name: "Other" });
    const r3 = await store.upsertPreferenceRule({
      profile_id: rOtherProfile.id,
      category: "style",
      rule: "別プロファイルのルール",
    });

    const merged = await store.consolidatePreferenceRules([
      {
        source_rule_ids: [r1.id, r2.id],
        merged_rule: "英→日翻訳では直訳カタカナ語を避け自然な日本語表現を優先する",
        category: "style",
        reason: "同じカタカナ語回避方針のため統合",
      },
      {
        // Cross-profile merge must be safely skipped
        source_rule_ids: [r1.id, r3.id],
        merged_rule: "Should not merge across profiles",
        category: "style",
      },
    ]);

    expect(merged.created).toHaveLength(1);
    expect(merged.skippedGroups).toBe(1);
    expect(merged.removedIds).toEqual([r1.id, r2.id]);
    expect(merged.created[0]?.origin).toBe("merged");
    // Scope and targets are derived from the source rules, not from caller input
    expect(merged.created[0]?.scope).toEqual({ source_lang: "en", target_lang: "ja", tones: [] });
    expect(merged.created[0]?.applies_to).toEqual(["translate", "qa"]);
    expect(merged.created[0]?.priority).toBe(5);
    expect(merged.created[0]?.provenance?.merged_from_ids).toEqual([r1.id, r2.id]);

    const remainingDefault = await store.listPreferenceRules({ profileIds: [DEFAULT_PROFILE_ID] });
    expect(remainingDefault).toHaveLength(1);
    expect(remainingDefault[0]?.id).toBe(merged.created[0]?.id);
    // Other profile's rule stays completely untouched
    expect(await store.listPreferenceRules({ profileIds: [rOtherProfile.id] })).toHaveLength(1);

    // Glossary clear respects profile filter and read_only profiles
    await store.upsertGlossaryEntry({
      profile_id: DEFAULT_PROFILE_ID,
      source_term: "Tenant",
      target_term: "組織",
    });
    await store.upsertGlossaryEntry({
      profile_id: rOtherProfile.id,
      source_term: "Workspace",
      target_term: "ワークスペース",
    });
    await store.upsertProfile({ id: rOtherProfile.id, name: "Other", read_only: true });

    const cleared = await store.clearGlossaryEntries();
    expect(cleared.deleted).toBe(1);
    expect(await store.listGlossaryEntries({ profileIds: [DEFAULT_PROFILE_ID] })).toEqual([]);
    expect(await store.listGlossaryEntries({ profileIds: [rOtherProfile.id] })).toHaveLength(1);
  });

  it("clears only the listed records, never read-only ones, and nothing for an empty list", async () => {
    const store = createPersonalizationStore({
      dbName: "test_clear_by_ids",
      idbFactory: factoryBuilder(),
      now: makeClock(),
      generateId: makeIdGenerator("ids"),
    });
    await store.ensureDefaultProfile();
    const locked = await store.upsertProfile({ name: "Locked" });
    const keep = await store.upsertGlossaryEntry({
      profile_id: DEFAULT_PROFILE_ID,
      source_term: "Tenant",
      target_term: "組織",
    });
    const drop = await store.upsertGlossaryEntry({
      profile_id: DEFAULT_PROFILE_ID,
      source_term: "Invoice",
      target_term: "請求書",
    });
    const lockedEntry = await store.upsertGlossaryEntry({
      profile_id: locked.id,
      source_term: "Workspace",
      target_term: "ワークスペース",
    });
    await store.upsertProfile({ id: locked.id, name: "Locked", read_only: true });

    expect(await store.clearGlossaryEntries({ ids: [] })).toEqual({ deleted: 0 });
    expect(await store.listGlossaryEntries()).toHaveLength(3);

    const cleared = await store.clearGlossaryEntries({ ids: [drop.id, lockedEntry.id] });
    expect(cleared.deleted).toBe(1);
    const remaining = (await store.listGlossaryEntries()).map((entry) => entry.id).sort();
    expect(remaining).toEqual([keep.id, lockedEntry.id].sort());
  });
  it("refuses stale, mixed-state, or scope-conflicting consolidation groups", async () => {
    const store = createPersonalizationStore({
      dbName: "test_phase2_consolidate_guards",
      idbFactory: factoryBuilder(),
      now: makeClock(),
      generateId: makeIdGenerator("guard"),
    });

    const a = await store.upsertPreferenceRule({ category: "style", rule: "Rule A" });
    const b = await store.upsertPreferenceRule({ category: "style", rule: "Rule B" });
    const snapshot = { [a.id]: a.updated_at, [b.id]: b.updated_at };

    // Rule B edited after the analysis snapshot -> group skipped, nothing removed
    await store.upsertPreferenceRule({ id: b.id, category: "style", rule: "Rule B (edited)" });
    const stale = await store.consolidatePreferenceRules([
      {
        source_rule_ids: [a.id, b.id],
        merged_rule: "Merged A+B",
        category: "style",
        expected_updated_at: snapshot,
      },
    ]);
    expect(stale).toEqual({ created: [], removedIds: [], skippedGroups: 1 });
    expect(await store.listPreferenceRules()).toHaveLength(2);

    // Enabled + disabled rules must not merge (would revive disabled guidance)
    await store.togglePreferenceRule(b.id, false);
    const mixed = await store.consolidatePreferenceRules([
      { source_rule_ids: [a.id, b.id], merged_rule: "Merged A+B", category: "style" },
    ]);
    expect(mixed.skippedGroups).toBe(1);

    // Conflicting tone restrictions must not merge
    const formal = await store.upsertPreferenceRule({
      category: "tone",
      rule: "Formal phrasing",
      scope: { source_lang: null, target_lang: "ja", tones: ["business"] },
    });
    const casual = await store.upsertPreferenceRule({
      category: "tone",
      rule: "Casual phrasing",
      scope: { source_lang: null, target_lang: "ja", tones: ["casual"] },
    });
    const toneConflict = await store.consolidatePreferenceRules([
      { source_rule_ids: [formal.id, casual.id], merged_rule: "Merged tone", category: "tone" },
    ]);
    expect(toneConflict.skippedGroups).toBe(1);
    expect(await store.listPreferenceRules()).toHaveLength(4);
  });
});
