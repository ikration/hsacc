// Dates are handled as "YYYY-MM-DD" strings in India time and stored as SQL DATE.
export const TZ = "Asia/Kolkata";

export function todayStr(at = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}
export const toDate = (s: string) => new Date(s + "T00:00:00.000Z");
export const fromDate = (d: Date) => d.toISOString().slice(0, 10);
export function isDateStr(s: unknown): s is string {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + "T00:00:00Z"));
}
export function addDays(s: string, n: number) {
  const d = toDate(s);
  d.setUTCDate(d.getUTCDate() + n);
  return fromDate(d);
}
export function fmtDate(s: string | Date) {
  const str = typeof s === "string" ? s : fromDate(s);
  const [y, m, d] = str.split("-");
  return `${d}-${m}-${y.slice(2)}`;
}
export function fmtDateLong(s: string) {
  return new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(toDate(s));
}
export const monthStart = (s: string) => s.slice(0, 8) + "01";
export function monthEnd(s: string) {
  const d = toDate(monthStart(s));
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return fromDate(d);
}
