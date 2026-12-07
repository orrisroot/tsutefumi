/**
 * Incremental Server-Sent Events (SSE) parser for fetch ReadableStream responses.
 */
export const DEFAULT_MAX_SSE_BUFFER_CHARS = 2 * 1024 * 1024;

export class SseBufferParser<T> {
  private buffer = "";
  private readonly maxBufferChars: number;

  constructor(maxBufferChars: number = DEFAULT_MAX_SSE_BUFFER_CHARS) {
    this.maxBufferChars = Math.max(1024, maxBufferChars);
  }

  feed(chunk: string): T[] {
    this.buffer += chunk.replace(/\r\n/g, "\n");
    const events: T[] = [];

    let delimiterIdx = this.buffer.indexOf("\n\n");
    while (delimiterIdx !== -1) {
      const rawBlock = this.buffer.slice(0, delimiterIdx);
      this.buffer = this.buffer.slice(delimiterIdx + 2);
      if (rawBlock.length > this.maxBufferChars) {
        this.buffer = "";
        throw new Error("SSE event exceeded maximum allowed buffer size.");
      }
      const parsed = this.parseBlock(rawBlock);
      if (parsed !== null) {
        events.push(parsed);
      }
      delimiterIdx = this.buffer.indexOf("\n\n");
    }

    if (this.buffer.length > this.maxBufferChars) {
      this.buffer = "";
      throw new Error("SSE stream exceeded maximum allowed buffer size.");
    }

    return events;
  }

  flush(): T[] {
    if (!this.buffer.trim()) {
      this.buffer = "";
      return [];
    }
    const parsed = this.parseBlock(this.buffer);
    this.buffer = "";
    return parsed !== null ? [parsed] : [];
  }

  private parseBlock(block: string): T | null {
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) {
      return null;
    }
    const payload = dataLines.join("\n").trim();
    if (!payload || payload === "[DONE]") {
      return null;
    }
    try {
      return JSON.parse(payload) as T;
    } catch {
      return null;
    }
  }
}
