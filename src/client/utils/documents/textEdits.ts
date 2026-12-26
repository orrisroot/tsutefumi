/** Replaces `text.slice(start, end)`; an insertion has `start === end`. */
export interface TextEdit {
  start: number;
  end: number;
  replacement: string;
}

/**
 * Applies non-overlapping edits in a single pass. Copying the whole document once per edit would
 * freeze the page for minutes on a long one.
 */
export function applyTextEdits(text: string, edits: readonly TextEdit[]): string {
  const parts: string[] = [];
  let cursor = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
    parts.push(text.slice(cursor, edit.start), edit.replacement);
    cursor = edit.end;
  }
  parts.push(text.slice(cursor));
  return parts.join("");
}
