/**
 * Minimal, dependency-free ZIP reader and writer using standard Web Streams
 * CompressionStream/DecompressionStream ("deflate-raw") for OOXML (.docx) files.
 * Includes ZIP bomb protection (entry count & total uncompressed byte caps).
 */

export interface ZipEntry {
  name: string;
  data: Uint8Array;
  compressionMethod: number;
}

const MAX_ZIP_ENTRIES = 2000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (CRC32_TABLE[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Archive exceeded maximum allowed uncompressed size.");
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

async function transformWithLimit(
  stream: CompressionStream | DecompressionStream,
  input: Uint8Array,
  maxBytes: number,
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const readPromise = readStreamWithLimit(stream.readable as ReadableStream<Uint8Array>, maxBytes);
  // Prevent unhandled rejection when readStreamWithLimit cancels an oversized stream before write completes.
  readPromise.catch(() => {});

  const copy = new Uint8Array(input.byteLength);
  copy.set(input);

  const writePromise = writer
    .write(copy)
    .then(() => writer.close())
    .catch(() => {
      // Secondary write errors after reader cancellation are expected on limit violations.
    });

  const result = await readPromise;
  await writePromise;
  return result;
}

async function inflateRaw(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  return transformWithLimit(new DecompressionStream("deflate-raw"), compressed, maxBytes);
}

async function deflateRaw(raw: Uint8Array): Promise<Uint8Array> {
  return transformWithLimit(new CompressionStream("deflate-raw"), raw, MAX_ZIP_UNCOMPRESSED_BYTES);
}

function findEocdOffset(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minOffset = Math.max(0, bytes.byteLength - 65557);
  for (let i = bytes.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      return i;
    }
  }
  return -1;
}

function isSafeArchivePath(name: string): boolean {
  if (!name || name.includes("\0")) return false;
  const normalized = name.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return false;
  return !normalized.split("/").some((segment) => segment === "..");
}

export async function readZipEntries(zipBytes: Uint8Array): Promise<ZipEntry[]> {
  if (zipBytes.byteLength < 22) {
    throw new Error("Invalid ZIP archive.");
  }

  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const eocdOffset = findEocdOffset(zipBytes);
  if (eocdOffset === -1) {
    throw new Error("Unable to locate ZIP end-of-central-directory record.");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralDirSize = view.getUint32(eocdOffset + 12, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error("Archive contains too many entries.");
  }
  if (centralDirOffset + centralDirSize > zipBytes.byteLength) {
    throw new Error("Corrupted ZIP central directory.");
  }

  const decoder = new TextDecoder("utf-8");
  const entries: ZipEntry[] = [];
  const seenNames = new Set<string>();
  let cursor = centralDirOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > zipBytes.byteLength) {
      throw new Error("Truncated ZIP central directory entry.");
    }
    if (view.getUint32(cursor, true) !== CENTRAL_DIR_HEADER_SIG) {
      throw new Error("Invalid ZIP central directory signature.");
    }

    const compressionMethod = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const fileNameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + fileNameLen;
    if (nameEnd > zipBytes.byteLength) {
      throw new Error("Truncated ZIP entry filename.");
    }
    const name = decoder.decode(zipBytes.subarray(nameStart, nameEnd));
    cursor = nameEnd + extraLen + commentLen;

    if (!isSafeArchivePath(name)) {
      throw new Error("Archive contains an unsafe file path.");
    }

    // Skip directory entries
    if (name.endsWith("/")) {
      continue;
    }

    const normalizedNameKey = name.toLowerCase();
    if (seenNames.has(normalizedNameKey)) {
      throw new Error("Archive contains duplicate file entries.");
    }
    seenNames.add(normalizedNameKey);

    if (localHeaderOffset + 30 > zipBytes.byteLength) {
      throw new Error("Invalid ZIP local header offset.");
    }
    if (view.getUint32(localHeaderOffset, true) !== LOCAL_FILE_HEADER_SIG) {
      throw new Error("Invalid ZIP local file header signature.");
    }

    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zipBytes.byteLength) {
      throw new Error("Truncated ZIP entry data.");
    }

    const remainingBudget = MAX_ZIP_UNCOMPRESSED_BYTES - totalUncompressed;
    if (uncompressedSize > remainingBudget) {
      throw new Error("Archive exceeded maximum allowed uncompressed size.");
    }

    const rawSlice = zipBytes.subarray(dataStart, dataEnd);
    let data: Uint8Array;
    if (compressionMethod === 0) {
      data = new Uint8Array(rawSlice);
    } else if (compressionMethod === 8) {
      data = await inflateRaw(rawSlice, remainingBudget);
    } else {
      throw new Error(`Unsupported ZIP compression method: ${compressionMethod}`);
    }

    if (data.byteLength !== uncompressedSize) {
      throw new Error("ZIP entry size does not match header metadata.");
    }
    totalUncompressed += data.byteLength;
    if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error("Archive exceeded maximum allowed uncompressed size.");
    }
    if (crc32(data) !== expectedCrc) {
      throw new Error("Corrupted ZIP entry checksum.");
    }

    entries.push({ name, data, compressionMethod });
  }

  return entries;
}

export async function writeZipEntries(entries: readonly ZipEntry[]): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const uncompressed = entry.data;
    const checksum = crc32(uncompressed);

    let method = entry.compressionMethod === 0 ? 0 : 8;
    let payload: Uint8Array;
    if (method === 8 && uncompressed.byteLength > 0) {
      payload = await deflateRaw(uncompressed);
    } else {
      method = 0;
      payload = uncompressed;
    }

    // Local file header (30 bytes + name)
    const localHeader = new Uint8Array(30 + nameBytes.byteLength);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, LOCAL_FILE_HEADER_SIG, true);
    lv.setUint16(4, 20, true); // version needed: 2.0
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, method, true);
    lv.setUint16(10, 0, true); // mod time
    lv.setUint16(12, 0, true); // mod date
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, payload.byteLength, true);
    lv.setUint32(22, uncompressed.byteLength, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lv.setUint16(28, 0, true); // extra len
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, payload);

    // Central directory header (46 bytes + name)
    const centralHeader = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, CENTRAL_DIR_HEADER_SIG, true);
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, method, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, payload.byteLength, true);
    cv.setUint32(24, uncompressed.byteLength, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint16(30, 0, true); // extra len
    cv.setUint16(32, 0, true); // comment len
    cv.setUint16(34, 0, true); // disk start
    cv.setUint16(36, 0, true); // internal attrs
    cv.setUint32(38, 0, true); // external attrs
    cv.setUint32(42, offset, true); // local header offset
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.byteLength + payload.byteLength;
  }

  let centralSize = 0;
  for (const part of centralParts) {
    centralSize += part.byteLength;
  }

  // End of central directory record (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, EOCD_SIG, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.byteLength;
  const output = new Uint8Array(totalSize);
  let writeCursor = 0;
  for (const part of localParts) {
    output.set(part, writeCursor);
    writeCursor += part.byteLength;
  }
  for (const part of centralParts) {
    output.set(part, writeCursor);
    writeCursor += part.byteLength;
  }
  output.set(eocd, writeCursor);

  return output;
}
