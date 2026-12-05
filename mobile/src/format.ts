let currency = "INR";
let fmt = new Intl.NumberFormat("en-IN", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function setCurrency(c: string) {
  if (!c || c === currency) return;
  try {
    fmt = new Intl.NumberFormat(c === "INR" ? "en-IN" : "en", { style: "currency", currency: c, minimumFractionDigits: 2, maximumFractionDigits: 2 });
    currency = c;
  } catch {
    /* unknown currency code: keep the previous one */
  }
}
export const money = (n: number) => fmt.format(n || 0);
/** Money without ".00" when it is whole rupees, for tight figure boxes. */
export const moneyShort = (n: number) => money(n).replace(/\.00$/, "");
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const qtyText = (n: number) => String(Math.round(n * 1000) / 1000);

/** Reads a typed number ("1,250.50" or "12") as a number; blank or invalid is NaN. */
export function parseNum(s: string) {
  const t = s.replace(/,/g, "").trim();
  if (!t || !/^\d*\.?\d*$/.test(t)) return NaN;
  return Number(t);
}
/** Keeps only digits and one decimal point while typing. */
export function cleanNum(s: string) {
  let t = s.replace(/[^\d.]/g, "");
  const i = t.indexOf(".");
  if (i >= 0) t = t.slice(0, i + 1) + t.slice(i + 1).replace(/\./g, "");
  return t.slice(0, 14);
}

export function todayLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function dateText(s: string) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}
export const newKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "k" + Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);

/** A party's net balance in plain words, from the shop's side: + they owe us, - we owe them. */
export function balanceWords(b: number) {
  if (Math.abs(b) < 0.005) return "Settled";
  return b > 0 ? `${money(b)} receivable (In)` : `${money(-b)} payable (Out)`;
}
/** Net balance: "Net receivable ₹3,000.00" / "Net payable ₹6,000.00" / "Settled". */
export function netWords(b: number) {
  if (Math.abs(b) < 0.005) return "Settled";
  return b > 0 ? `Net receivable ${money(b)}` : `Net payable ${money(-b)}`;
}
/** Running balance in ledger style: "₹500.00 Dr" (to receive) / "₹500.00 Cr" (to pay). */
export function drCr(b: number) {
  if (Math.abs(b) < 0.005) return "0.00";
  return b > 0 ? `${money(b)} Dr` : `${money(-b)} Cr`;
}
/** "Receive ₹X · Pay ₹Y" for a party with both, else its single side. */
export function receivePayText(p: { balance: number; receive?: number; pay?: number }) {
  const r = p.receive ?? Math.max(0, p.balance), y = p.pay ?? Math.max(0, -p.balance);
  if (r < 0.005 && y < 0.005) return "Settled";
  if (r >= 0.005 && y >= 0.005) return `Receivable (In) ${money(r)} · Payable (Out) ${money(y)}`;
  return r >= 0.005 ? `Receivable (In) ${money(r)}` : `Payable (Out) ${money(y)}`;
}

/** A name typed in CAPITALS reads as shouting in a list: show it as "Murtaza Bhai Loha Wala". Only how it looks; the saved name is unchanged. */
export const nice = (s: string | null | undefined) =>
  s && s.length > 3 && s === s.toUpperCase() && /[A-Z]{2}/.test(s) ? s.toLowerCase().replace(/(^|[\s(./&-])([a-z])/g, (_, a: string, c: string) => a + c.toUpperCase()) : s ?? "";

/** "3:45 pm" from an ISO time, in the phone's time zone. */
export function timeText(iso: string | null | undefined) {
  if (!iso) return "";
  const t = new Date(iso);
  return isNaN(t.getTime()) ? "" : t.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true }).replace(/\s?([ap])\.?m\.?/i, " $1m").toLowerCase();
}
const ymd = (t: Date) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
/**
 * Short date (and time) for a list row, like a chat list: "3:45 pm" today, "Yesterday, 3:45 pm", "2 Dec, 3:45 pm",
 * "2 Dec 2025" in another year. The time is shown only when the entry was made on its own date (not back-dated).
 */
export function whenText(date: string, at?: string | null) {
  const today = todayLocal();
  const y = new Date();
  y.setDate(y.getDate() - 1);
  const t = at ? new Date(at) : null;
  const time = t && !isNaN(t.getTime()) && ymd(t) === date ? timeText(at) : "";
  const [yy, mm, dd] = date.split("-").map(Number);
  const day = date === today ? "Today" : date === ymd(y) ? "Yesterday" : new Date(yy, mm - 1, dd).toLocaleDateString("en-IN", { day: "numeric", month: "short", ...(String(yy) !== today.slice(0, 4) ? { year: "numeric" } : {}) });
  if (date === today && time) return time;
  return time ? `${day}, ${time}` : day;
}
/** Up to two initials for a name's round avatar ("Pradeep Bhai Jhole" → "PB"). */
export function initials(name: string) {
  const w = name.replace(/[^A-Za-z0-9\s]/g, " ").trim().split(/\s+/).filter(Boolean);
  return ((w[0]?.[0] ?? "") + (w[1]?.[0] ?? "")).toUpperCase() || "•";
}
