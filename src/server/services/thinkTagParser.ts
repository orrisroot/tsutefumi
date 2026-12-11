/** Separates <think>/<thought> reasoning blocks from the answer in a streamed model reply. */

/** Text the parser emits: reasoning, answer content, or content reclassified as reasoning. */
export type ParsedTextEvent =
  | { kind: "reasoning"; text: string }
  | { kind: "content"; text: string }
  | { kind: "promote_to_reasoning"; text: string };

const OPEN_TAGS = ["<think>", "<thought>"] as const;
const CLOSE_TAG_FOR: Record<string, string> = {
  "<think>": "</think>",
  "<thought>": "</thought>",
};
const ALL_CLOSE_TAGS = Object.values(CLOSE_TAG_FOR);
const ALL_TAGS = [...OPEN_TAGS, ...ALL_CLOSE_TAGS];
const MAX_TAG_LENGTH = Math.max(...ALL_TAGS.map((tag) => tag.length));

function toAsciiLower(value: string): string {
  // ASCII-only lowercasing preserves 1:1 UTF-16 index alignment (e.g. avoids U+0130 expansion).
  return value.replace(/[A-Z]+/g, (segment) => segment.toLowerCase());
}

function longestTagPrefixSuffix(bufferLower: string, tags: readonly string[]): number {
  let maxLen = 0;
  for (const tag of tags) {
    const upper = Math.min(bufferLower.length, tag.length - 1);
    for (let length = upper; length > maxLen; length--) {
      if (bufferLower.endsWith(tag.slice(0, length))) {
        maxLen = length;
        break;
      }
    }
  }
  return maxLen;
}

/**
 * Stateful streaming parser separating <think>...</think> and <thought>...</thought> from content.
 *
 * Handles:
 * - Tags split across arbitrary chunk boundaries
 * - Case-insensitive tags
 * - Missing opening <think> tag when prompt template pre-filled it (detects stray </think>)
 * - Trimming leading newlines immediately after closing a think block before any real content
 */
export class ThinkTagStreamParser {
  private buffer = "";
  private inThink = false;
  private expectedCloseTag = "</think>";
  private hasEmittedContent = false;
  private hasClosedThink = false;
  private hasExternalReasoning = false;

  /** Indicate that upstream already provides reasoning in a separate field. */
  markExternalReasoning(): void {
    this.hasExternalReasoning = true;
  }

  private emitContent(text: string): ParsedTextEvent | null {
    if (!text) return null;
    let out = text;
    if (!this.hasEmittedContent) {
      out = out.replace(/^[\r\n]+/, "");
      if (!out) return null;
      this.hasEmittedContent = true;
    }
    return { kind: "content", text: out };
  }

  feed(chunk: string): ParsedTextEvent[] {
    if (!chunk) return [];

    const events: ParsedTextEvent[] = [];
    const buf = this.buffer + chunk;
    const lower = toAsciiLower(buf);
    let cursor = 0;

    while (cursor < buf.length) {
      if (!this.inThink) {
        let earliestIdx = -1;
        let matchedTag = "";
        let isOrphanClose = false;

        for (const tag of OPEN_TAGS) {
          const idx = lower.indexOf(tag, cursor);
          if (idx !== -1 && (earliestIdx === -1 || idx < earliestIdx)) {
            earliestIdx = idx;
            matchedTag = tag;
            isOrphanClose = false;
          }
        }

        for (const closeTag of ALL_CLOSE_TAGS) {
          const idx = lower.indexOf(closeTag, cursor);
          if (idx !== -1 && (earliestIdx === -1 || idx < earliestIdx)) {
            earliestIdx = idx;
            matchedTag = closeTag;
            isOrphanClose = true;
          }
        }

        if (earliestIdx !== -1) {
          const before = buf.slice(cursor, earliestIdx);
          cursor = earliestIdx + matchedTag.length;

          if (isOrphanClose) {
            if (!this.hasClosedThink && !this.hasExternalReasoning) {
              events.push({ kind: "promote_to_reasoning", text: before });
              this.hasEmittedContent = false;
              this.hasClosedThink = true;
            } else {
              const evt = this.emitContent(before);
              if (evt) events.push(evt);
            }
          } else {
            const evt = this.emitContent(before);
            if (evt) events.push(evt);
            this.inThink = true;
            this.expectedCloseTag = CLOSE_TAG_FOR[matchedTag];
          }
          continue;
        }

        const tailLen = Math.min(buf.length - cursor, MAX_TAG_LENGTH - 1);
        const keep = longestTagPrefixSuffix(lower.slice(buf.length - tailLen), ALL_TAGS);
        const emitEnd = buf.length - keep;
        if (emitEnd > cursor) {
          const toEmit = buf.slice(cursor, emitEnd);
          const evt = this.emitContent(toEmit);
          if (evt) events.push(evt);
        }
        cursor = emitEnd;
        break;
      }

      const closeTag = this.expectedCloseTag;
      const idx = lower.indexOf(closeTag, cursor);
      if (idx !== -1) {
        const before = buf.slice(cursor, idx);
        if (before) {
          events.push({ kind: "reasoning", text: before });
        }
        cursor = idx + closeTag.length;
        this.inThink = false;
        this.hasClosedThink = true;
        continue;
      }

      const tailLen = Math.min(buf.length - cursor, closeTag.length - 1);
      const keep = longestTagPrefixSuffix(lower.slice(buf.length - tailLen), [closeTag]);
      const emitEnd = buf.length - keep;
      if (emitEnd > cursor) {
        events.push({ kind: "reasoning", text: buf.slice(cursor, emitEnd) });
      }
      cursor = emitEnd;
      break;
    }

    this.buffer = buf.slice(cursor);
    return events;
  }

  flush(): ParsedTextEvent[] {
    if (!this.buffer) return [];
    const remaining = this.buffer;
    this.buffer = "";
    if (this.inThink) {
      return [{ kind: "reasoning", text: remaining }];
    }
    const evt = this.emitContent(remaining);
    return evt ? [evt] : [];
  }
}
