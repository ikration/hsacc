// A compact table shown under a chat answer: a one-line head, a few columns, at most ten rows.
// The plain-text reply is still sent beside it (older app versions and reading aloud use that).
export type ChatTable = { head: string; columns: { label: string; num?: boolean }[]; rows: string[][]; more?: number };

/** Builds a table, keeping only the first `max` rows and counting the rest. */
export function chatTable(head: string, columns: [string, boolean?][], rows: string[][], total = rows.length, max = 10): ChatTable {
  const shown = rows.slice(0, max);
  const t: ChatTable = { head, columns: columns.map(([label, num]) => (num ? { label, num: true } : { label })), rows: shown };
  if (total > shown.length) t.more = total - shown.length;
  return t;
}
