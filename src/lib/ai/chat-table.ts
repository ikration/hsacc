// A compact table shown under a chat answer: a one-line head, a few columns, at most ten rows.
// The plain-text reply is still sent beside it (older app versions and reading aloud use that).
//   rows: every row sent (at most ROW_CAP); show: how many the apps show before "+N more" is tapped
//   (absent = show them all); more: rows that exist but were not sent.
export type ChatTable = { head: string; columns: { label: string; num?: boolean }[]; rows: string[][]; show?: number; more?: number };

export const ROW_CAP = 200;

/** Builds a table: all rows (up to ROW_CAP), the first `show` of them visible until the list is opened. */
export function chatTable(head: string, columns: [string, boolean?][], rows: string[][], total = rows.length, show = 10): ChatTable {
  const sent = rows.slice(0, ROW_CAP);
  const t: ChatTable = { head, columns: columns.map(([label, num]) => (num ? { label, num: true } : { label })), rows: sent };
  if (sent.length > show) t.show = show;
  if (total > sent.length) t.more = total - sent.length;
  return t;
}

/** Rows hidden behind "+N more" (still in the table) plus rows not sent. */
export const hiddenRows = (t: ChatTable) => (t.show ? t.rows.length - t.show : 0) + (t.more ?? 0);

/** "show all", "sab dikhao", "poori list": the person wants the whole list open. */
export const wantsAll = (text: string) => /\b(all|every|full|whole|complete|entire|sab|sabhi|sabhee|saare|sare|saari|sari|sara|saara|poora|pura|poori|puri|poore|pure|tamam)\b/i.test(text);
