const CHECKPOINT_KEY_PREFIX = "tsutefumi_doc_cp:";
const MAX_CHECKPOINTS = 3;
const CHECKPOINT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CHECKPOINT_SERIALIZED_CHARS = 512_000;

export interface DocumentCheckpoint {
  fingerprint: string;
  fileName: string;
  totalChunks: number;
  completedChunks: Array<string | string[]>;
  updatedAt: number;
}

export interface DocumentFingerprintParams {
  fileName: string;
  fileSizeBytes: number;
  format: string;
  sourceLang: string;
  targetLang: string;
  tone: string;
  customInstruction: string;
  personalizationSignature?: string;
  chunkTexts: readonly string[];
}

export interface DocumentCheckpointStore {
  load(fingerprint: string): DocumentCheckpoint | null;
  save(checkpoint: Omit<DocumentCheckpoint, "updatedAt">): boolean;
  clear(fingerprint: string): void;
  clearAll(): void;
}

function fnv1a32(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * Deterministic, synchronous fingerprint tying a checkpoint to the exact
 * parsed document contents and translation settings.
 */
export function buildDocumentFingerprint(params: DocumentFingerprintParams): string {
  const parts = [
    params.fileName,
    String(params.fileSizeBytes),
    params.format,
    params.sourceLang,
    params.targetLang,
    params.tone,
    params.customInstruction.trim(),
    ...(params.personalizationSignature
      ? [`pref:${params.personalizationSignature.length}:${params.personalizationSignature}`]
      : []),
    String(params.chunkTexts.length),
  ];
  for (const chunk of params.chunkTexts) {
    parts.push(`${chunk.length}:${chunk}`);
  }
  const canonical = parts.join("\u001f");
  const h1 = fnv1a32(canonical, 0x811c9dc5);
  const h2 = fnv1a32(`v1:${canonical.length}:${canonical}`, 0x9e3779b1);
  return `${h1}${h2}`;
}

function isValidCompletedChunks(value: unknown): value is Array<string | string[]> {
  if (!Array.isArray(value)) return false;
  return value.every(
    (entry) =>
      typeof entry === "string" ||
      (Array.isArray(entry) && entry.every((item) => typeof item === "string")),
  );
}

function parseCheckpoint(raw: string | null): DocumentCheckpoint | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DocumentCheckpoint>;
    if (
      !parsed ||
      typeof parsed.fingerprint !== "string" ||
      typeof parsed.fileName !== "string" ||
      typeof parsed.totalChunks !== "number" ||
      !Number.isInteger(parsed.totalChunks) ||
      parsed.totalChunks <= 0 ||
      typeof parsed.updatedAt !== "number" ||
      !Number.isFinite(parsed.updatedAt) ||
      !isValidCompletedChunks(parsed.completedChunks)
    ) {
      return null;
    }
    return {
      fingerprint: parsed.fingerprint,
      fileName: parsed.fileName,
      totalChunks: parsed.totalChunks,
      completedChunks: parsed.completedChunks,
      updatedAt: parsed.updatedAt,
    };
  } catch {
    return null;
  }
}

function getDefaultSessionStorage(): Storage | null {
  try {
    if (typeof globalThis !== "undefined" && "sessionStorage" in globalThis) {
      return globalThis.sessionStorage;
    }
  } catch {
    // Restricted storage environment
  }
  return null;
}

export function createDocumentCheckpointStore(options?: {
  storage?: Storage | null;
  now?: () => number;
  maxCheckpoints?: number;
  ttlMs?: number;
  maxSerializedChars?: number;
}): DocumentCheckpointStore {
  const getStorage = (): Storage | null =>
    options && "storage" in options ? (options.storage ?? null) : getDefaultSessionStorage();
  const now = options?.now ?? (() => Date.now());
  const maxCheckpoints = Math.max(1, options?.maxCheckpoints ?? MAX_CHECKPOINTS);
  const ttlMs = Math.max(1_000, options?.ttlMs ?? CHECKPOINT_TTL_MS);
  const maxSerializedChars = Math.max(
    1_024,
    options?.maxSerializedChars ?? MAX_CHECKPOINT_SERIALIZED_CHARS,
  );

  const listEntries = (storage: Storage): Array<{ key: string; updatedAt: number }> => {
    const entries: Array<{ key: string; updatedAt: number }> = [];
    const currentNow = now();
    try {
      // Listed first: removing an entry while counting through them would skip the next one
      const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
      for (const key of keys) {
        if (!key?.startsWith(CHECKPOINT_KEY_PREFIX)) continue;
        const parsed = parseCheckpoint(storage.getItem(key));
        if (!parsed || currentNow - parsed.updatedAt > ttlMs) {
          storage.removeItem(key);
          continue;
        }
        entries.push({ key, updatedAt: parsed.updatedAt });
      }
    } catch {
      return entries;
    }
    return entries;
  };

  const pruneOverflow = (storage: Storage, keepKey?: string) => {
    const entries = listEntries(storage).sort((a, b) => b.updatedAt - a.updatedAt);
    let kept = 0;
    for (const entry of entries) {
      if (entry.key === keepKey) {
        kept += 1;
        continue;
      }
      if (kept >= maxCheckpoints) {
        try {
          storage.removeItem(entry.key);
        } catch {
          // Ignore storage cleanup errors
        }
      } else {
        kept += 1;
      }
    }
  };

  return {
    load(fingerprint: string): DocumentCheckpoint | null {
      const storage = getStorage();
      if (!storage || !fingerprint) return null;
      const key = `${CHECKPOINT_KEY_PREFIX}${fingerprint}`;
      try {
        const parsed = parseCheckpoint(storage.getItem(key));
        if (!parsed) {
          storage.removeItem(key);
          return null;
        }
        if (now() - parsed.updatedAt > ttlMs) {
          storage.removeItem(key);
          return null;
        }
        if (
          parsed.completedChunks.length === 0 ||
          parsed.completedChunks.length >= parsed.totalChunks
        ) {
          storage.removeItem(key);
          return null;
        }
        return parsed;
      } catch {
        return null;
      }
    },

    save(checkpoint: Omit<DocumentCheckpoint, "updatedAt">): boolean {
      const storage = getStorage();
      if (!storage || !checkpoint.fingerprint) return false;
      if (
        checkpoint.completedChunks.length === 0 ||
        checkpoint.completedChunks.length >= checkpoint.totalChunks
      ) {
        this.clear(checkpoint.fingerprint);
        return false;
      }

      const record: DocumentCheckpoint = {
        ...checkpoint,
        updatedAt: now(),
      };
      const serialized = JSON.stringify(record);
      if (serialized.length > maxSerializedChars) {
        return false;
      }

      const key = `${CHECKPOINT_KEY_PREFIX}${checkpoint.fingerprint}`;
      try {
        pruneOverflow(storage, key);
        storage.setItem(key, serialized);
        pruneOverflow(storage, key);
        return true;
      } catch {
        // Quota exceeded or private storage restriction: fail safely without disrupting translation.
        return false;
      }
    },

    clear(fingerprint: string): void {
      const storage = getStorage();
      if (!storage || !fingerprint) return;
      try {
        storage.removeItem(`${CHECKPOINT_KEY_PREFIX}${fingerprint}`);
      } catch {
        // Ignore storage errors
      }
    },

    clearAll(): void {
      const storage = getStorage();
      if (!storage) return;
      try {
        const keys: string[] = [];
        for (let i = 0; i < storage.length; i++) {
          const key = storage.key(i);
          if (key?.startsWith(CHECKPOINT_KEY_PREFIX)) {
            keys.push(key);
          }
        }
        for (const key of keys) {
          storage.removeItem(key);
        }
      } catch {
        // Ignore storage errors
      }
    },
  };
}

export const documentCheckpointStore = createDocumentCheckpointStore();

/**
 * Stands in for `store` in Private Mode: it reads and saves nothing, so a run leaves no document
 * text behind, while clearing still removes what runs outside Private Mode saved.
 */
export function createPrivateCheckpointStore(
  store: DocumentCheckpointStore,
): DocumentCheckpointStore {
  return {
    load: () => null,
    save: () => false,
    clear: (fingerprint) => store.clear(fingerprint),
    clearAll: () => store.clearAll(),
  };
}

const privateCheckpointStore = createPrivateCheckpointStore(documentCheckpointStore);

export function checkpointStoreFor(privateMode: boolean): DocumentCheckpointStore {
  return privateMode ? privateCheckpointStore : documentCheckpointStore;
}
