/** HTTP plumbing shared by the clients of upstream LLM and speech services. */

import { type ErrorRedactionContext, sanitizeErrorText } from "./llmErrors.ts";

const FORBIDDEN_HEADER_NAMES = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "accept-encoding",
]);

interface HeaderOptions {
  /** Default Content-Type; `null` omits it (for multipart FormData, where fetch sets the boundary). */
  contentType?: string | null;
  accept?: string;
}

export function buildHeaders(
  apiKey = "",
  extraHeaders?: Readonly<Record<string, string>>,
  options?: HeaderOptions,
): Record<string, string> {
  const headers: Record<string, string> = {};
  const keyByLower = new Map<string, string>();
  const setHeader = (name: string, value: string) => {
    const lower = name.toLowerCase();
    const existingKey = keyByLower.get(lower);
    if (existingKey && existingKey !== name) {
      delete headers[existingKey];
    }
    headers[name] = value;
    keyByLower.set(lower, name);
  };

  const contentType =
    options && "contentType" in options ? options.contentType : "application/json";
  if (contentType !== null && contentType !== undefined) {
    setHeader("Content-Type", contentType);
  }
  setHeader("Accept", options?.accept ?? "application/json");

  if (apiKey) {
    setHeader("Authorization", `Bearer ${apiKey}`);
  }
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      const trimmedKey = k.trim();
      if (!trimmedKey || typeof v !== "string") continue;
      const lower = trimmedKey.toLowerCase();
      if (FORBIDDEN_HEADER_NAMES.has(lower)) continue;
      // A provider-wide Content-Type would hide the multipart boundary that fetch sets.
      if (lower === "content-type" && contentType === null) continue;
      setHeader(trimmedKey, v);
    }
  }
  return headers;
}

const MAX_ERROR_BODY_BYTES = 16 * 1024;
export const MAX_UPSTREAM_JSON_BYTES = 5 * 1024 * 1024;
export const MAX_SSE_LINE_BUFFER_CHARS = 1024 * 1024;

/**
 * Drops a response whose body will not be read. An unread body keeps its connection to the
 * upstream server open until the garbage collector finds it.
 */
export async function discardBody(response: Response): Promise<void> {
  if (!response.body || response.body.locked) return;
  await response.body.cancel().catch(() => {});
}

export async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const contentLength = response.headers.get("content-length");
  if (contentLength) {
    const declared = Number.parseInt(contentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await discardBody(response);
      throw new Error("Response exceeded maximum allowed size");
    }
  }

  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf-8") > maxBytes) {
      throw new Error("Response exceeded maximum allowed size");
    }
    return text;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let totalBytes = 0;
  let result = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Response exceeded maximum allowed size");
      }
      result += decoder.decode(value, { stream: true });
    }
    result += decoder.decode();
    return result;
  } finally {
    reader.releaseLock();
  }
}

export async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const contentLength = response.headers.get("content-length");
  if (contentLength) {
    const declared = Number.parseInt(contentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await discardBody(response);
      throw new Error("Response exceeded maximum allowed size");
    }
  }

  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) {
      throw new Error("Response exceeded maximum allowed size");
    }
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Response exceeded maximum allowed size");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1 && chunks[0]) return chunks[0];
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export async function extractErrorMessage(
  response: Response,
  redactionCtx?: ErrorRedactionContext,
): Promise<string> {
  // Never reflect raw upstream auth or internal server error bodies to browsers.
  if (response.status === 401 || response.status === 403) {
    await discardBody(response);
    return "Authentication failed with the upstream LLM provider.";
  }
  if (response.status >= 500) {
    await discardBody(response);
    return "Upstream server error occurred.";
  }

  try {
    const text = await readBoundedText(response, MAX_ERROR_BODY_BYTES);
    const data: unknown = JSON.parse(text);
    if (data && typeof data === "object") {
      const record = data as Record<string, unknown>;
      const err = record.error;
      if (err && typeof err === "object" && (err as Record<string, unknown>).message) {
        return sanitizeErrorText(String((err as Record<string, unknown>).message), redactionCtx);
      }
      if (typeof err === "string" && err) {
        return sanitizeErrorText(err, redactionCtx);
      }
      if (record.detail) {
        return sanitizeErrorText(String(record.detail), redactionCtx);
      }
      if (record.message) {
        return sanitizeErrorText(String(record.message), redactionCtx);
      }
    }
  } catch {
    // ignore oversized or non-JSON error bodies
  }
  return `HTTP ${response.status} error occurred.`;
}
