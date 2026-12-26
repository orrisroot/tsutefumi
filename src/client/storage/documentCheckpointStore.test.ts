import { describe, expect, it } from "vitest";
import {
  checkpointStoreFor,
  createDocumentCheckpointStore,
  createPrivateCheckpointStore,
  documentCheckpointStore,
} from "./documentCheckpointStore";

function memoryStorage(): Storage {
  const backing = new Map<string, string>();
  return {
    get length() {
      return backing.size;
    },
    clear: () => backing.clear(),
    getItem: (key) => backing.get(key) ?? null,
    key: (index) => Array.from(backing.keys())[index] ?? null,
    removeItem: (key) => {
      backing.delete(key);
    },
    setItem: (key, value) => {
      backing.set(key, value);
    },
  };
}

const checkpoint = (fingerprint: string) => ({
  fingerprint,
  fileName: "guide.txt",
  totalChunks: 3,
  completedChunks: ["one"],
});

describe("expired checkpoints", () => {
  it("are all removed in one pass", () => {
    const storage = memoryStorage();
    let time = 0;
    const store = createDocumentCheckpointStore({ storage, ttlMs: 1_000, now: () => time });
    for (const name of ["a", "b", "c"]) store.save(checkpoint(name));
    time = 5_000;
    store.save(checkpoint("new"));
    expect(storage.length).toBe(1);
  });
});

describe("private checkpoint store", () => {
  it("neither saves nor reads document text", () => {
    const storage = memoryStorage();
    const store = createDocumentCheckpointStore({ storage });
    store.save(checkpoint("saved-earlier"));
    const privateStore = createPrivateCheckpointStore(store);

    expect(privateStore.save(checkpoint("in-private"))).toBe(false);
    expect(storage.length).toBe(1);
    expect(store.load("in-private")).toBeNull();
    expect(privateStore.load("saved-earlier")).toBeNull();
  });

  it("still clears what was saved outside Private Mode", () => {
    const store = createDocumentCheckpointStore({ storage: memoryStorage() });
    store.save(checkpoint("a"));
    store.save(checkpoint("b"));
    const privateStore = createPrivateCheckpointStore(store);

    privateStore.clear("a");
    expect(store.load("a")).toBeNull();
    expect(store.load("b")).not.toBeNull();

    privateStore.clearAll();
    expect(store.load("b")).toBeNull();
  });

  it("is chosen in Private Mode only", () => {
    expect(checkpointStoreFor(false)).toBe(documentCheckpointStore);
    expect(checkpointStoreFor(true)).not.toBe(documentCheckpointStore);
    expect(checkpointStoreFor(true).load("anything")).toBeNull();
  });
});
