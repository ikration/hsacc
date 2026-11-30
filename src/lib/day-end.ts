// Day-end totals: the whole day's retail or wholesale sales in one entry (no items). Both are normal
// sales by value (a Voucher with one SaleValueLine, qty 1, price = the day's sales), so stock value,
// cash & bank, reports and PDFs handle them like any other sale. They are recognised by their remarks.
// Plain constants: used by the portal, the API and (copied) the Android app.

export const RETAIL_DAY_END_NOTE = "Day-end retail total";
export const WHOLESALE_DAY_END_NOTE = "Day-end wholesale total";
/** Item text on the single value line of a day-end total. */
export const DAY_END_ITEM = "Full day sales";

/** Retail day-end: remarks are exactly the marker. Wholesale: the marker, then " · " and the notes typed. */
export function dayEndKind(note: string | null | undefined): "RETAIL" | "WHOLESALE" | null {
  if (!note) return null;
  if (note === RETAIL_DAY_END_NOTE) return "RETAIL";
  if (note === WHOLESALE_DAY_END_NOTE || note.startsWith(WHOLESALE_DAY_END_NOTE + " · ")) return "WHOLESALE";
  return null;
}
export const wholesaleNote = (notes: string | null | undefined) => (notes?.trim() ? `${WHOLESALE_DAY_END_NOTE} · ${notes.trim()}` : WHOLESALE_DAY_END_NOTE);
/** The notes typed on a wholesale day-end total (without the marker). */
export const wholesaleNotes = (note: string | null | undefined) => (note && note.startsWith(WHOLESALE_DAY_END_NOTE + " · ") ? note.slice(WHOLESALE_DAY_END_NOTE.length + 3) : "");
