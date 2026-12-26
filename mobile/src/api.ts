// Talks to the Husaini Shop portal (same server and database as the website).
import { Preferences } from "@capacitor/preferences";

export const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") || "https://hsacc.vercel.app";
const TOKEN_KEY = "hs_token";

let token: string | null = null;
let onSignedOut: () => void = () => {};

export const setSignedOutHandler = (fn: () => void) => (onSignedOut = fn);

export async function loadToken() {
  token = (await Preferences.get({ key: TOKEN_KEY })).value;
  return token;
}
export async function saveToken(t: string) {
  token = t;
  await Preferences.set({ key: TOKEN_KEY, value: t });
}
export async function clearToken() {
  token = null;
  await Preferences.remove({ key: TOKEN_KEY });
}

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

/**
 * The error text of a failed answer. Our server sends { error: "words" }; the hosting platform itself
 * (Vercel) can answer { error: { code, message } } when a request runs too long or is too big, which
 * used to show up as "[object Object]".
 */
function errorWords(error: unknown, status: number): string {
  if (typeof error === "string" && error.trim()) return error;
  const code = error && typeof error === "object" ? String((error as { code?: unknown }).code ?? "") : "";
  if (status === 504 || /TIMEOUT/i.test(code)) return "The server took too long to answer. Please try again.";
  if (status === 413 || /TOO_LARGE/i.test(code)) return "That was too long to send. Please try a shorter message.";
  return `Server error (${status}). Please try again.`;
}

export async function api<T>(path: string, opts: { method?: "GET" | "POST"; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((r) => (timer = setTimeout(() => r("timeout"), opts.timeoutMs ?? 25000)));
  let res: Response;
  try {
    const r = await Promise.race([
      fetch(API_URL + "/api/mobile" + path, {
        method: opts.method ?? "GET",
        headers: { Accept: "application/json", ...(token ? { Authorization: "Bearer " + token } : {}), ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      }),
      timeout,
    ]);
    if (r === "timeout") throw new ApiError("The server is taking too long. Please check your internet and try again.", 0);
    res = r;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(navigator.onLine === false ? "No internet connection. Please check and try again." : `Could not reach the shop server (${API_URL.replace(/^https?:\/\//, "")}). Please try again.`, 0);
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text().catch(() => "");
  let data: { error?: unknown } | null = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = null;
  }
  // A web page instead of an answer means the portal doesn't have the app's connection (yet).
  if (data === null) {
    // a page instead of JSON: the platform cut the request off, or the portal has no app connection yet
    if (res.status === 504 || res.status === 413) throw new ApiError(errorWords(null, res.status), res.status);
    throw new ApiError("The shop server is not ready for the app yet. Please update the portal (merge the app update) and try again.", res.status);
  }
  if (res.status === 401 && token) {
    await clearToken();
    onSignedOut();
  }
  if (!res.ok) throw new ApiError(errorWords(data.error, res.status), res.status);
  return data as T;
}

// ---------- Types returned by the server ----------
export type User = { id: number; name: string; username: string; role: "OWNER" | "STAFF" | "VIEWER" };
/** Owner and staff make entries; a view-only login only looks and downloads PDFs. */
export const canEdit = (me: { user: User }) => me.user.role !== "VIEWER";
export const ROLE_TEXT: Record<User["role"], string> = { OWNER: "Owner", STAFF: "Staff", VIEWER: "View only" };
export type Account = { id: number; name: string; type: "CASH" | "BANK" | "UPI" };
export type Group = { id: number; name: string };
export type Me = { user: User; shopName: string; currency: string; today: string; groups: Group[]; accounts: Account[] };
export type Item = { id: number; name: string; code: string | null; unit: string; groupId: number; group: string; stock: number; lastRate: number };
/** balance: net (+ they owe us, - we owe them). receive / pay: To receive and To pay, kept apart (a party can be both). */
export type Party = { id: number; name: string; phone: string | null; town: string | null; balance: number; receive?: number; pay?: number; type?: "CUSTOMER" | "SUPPLIER" | "BOTH" };
/** isReturn: a sales / purchase return (portals from 1.0.15): amount and paid are negative. */
export type Row = { id: number; number: string; date: string; party: string | null; amount: number; paid: number; status: string; channel: string | null; billNo: string | null; note: string | null; account: string | null; isReturn?: boolean; returnOf?: string | null; at?: string; partyId?: number | null; against?: Against[] };
/** An invoice a receipt was settled against, and how much of it (portals from app 1.0.39). */
export type Against = { saleId: number; number: string; date: string; amount: number };
/** Today's figures on the first page of a list (portals from app 1.0.19): total net of returns, entries, unpaid on them. */
export type TodayFigures = { date: string; total: number; count: number; pending: number };
export type Detail = {
  id: number;
  number: string;
  date: string;
  /** when it was entered (portals from app 1.0.19) */
  at?: string;
  channel: string | null;
  party: { id: number; name: string; phone: string | null } | null;
  billNo: string | null;
  note: string | null;
  status: string;
  discount: number;
  /** freight / transportation on the bill (older portals don't send it) */
  freight?: number;
  subtotal: number;
  amount: number;
  paid: number;
  outstanding: number;
  /** sales, portals from app 1.0.39: what is still due, and the receipts settled against it later */
  due?: number | null;
  settled?: { id: number; number: string; date: string; amount: number; account: string }[];
  // sales only, from portals with this update: cost of goods, profit and margin % (null while not worked out)
  cost?: number | null;
  profit?: number | null;
  marginPct?: number | null;
  /** some lines have no cost entered (Cost pending); cost / profit / margin are for the others */
  costPending?: boolean;
  pendingSales?: number;
  dayEnd?: boolean;
  /** RETAIL / WHOLESALE day-end total (portals from 1.0.10), and the notes typed on a wholesale one */
  dayEndKind?: "RETAIL" | "WHOLESALE" | null;
  dayEndNotes?: string | null;
  /** productId / groupId / stock: item lines from portals with Repeat (1.0.14); missing on value lines */
  lines: { name: string; unit: string; group: string; qty: number | null; rate: number | null; amount: number; cost?: number | null; productId?: number; groupId?: number | null; stock?: number }[];
  payments: { account: string; amount: number }[];
  /** portals from 1.0.15. A return: amounts and quantities are negative, returnOf is the entry it came from. */
  isReturn?: boolean;
  returnOf?: { id: number; number: string; date: string } | null;
  /** on a sale / purchase: its returns, and whether anything is left to return */
  returns?: { id: number; number: string; date: string; amount: number; refund: number; cancelled: boolean }[];
  canReturn?: boolean;
};
export type Saved = { id: number; number: string; amount: number; paid: number };
/** Remarks the portal saves on a day-end retail total; a wholesale one starts with WHOLESALE_DAY_END_NOTE. */
export const DAY_END_NOTE = "Day-end retail total";
export const WHOLESALE_DAY_END_NOTE = "Day-end wholesale total";
export function dayEndKind(note: string | null | undefined): "RETAIL" | "WHOLESALE" | null {
  if (!note) return null;
  if (note === DAY_END_NOTE) return "RETAIL";
  if (note === WHOLESALE_DAY_END_NOTE || note.startsWith(WHOLESALE_DAY_END_NOTE + " · ")) return "WHOLESALE";
  return null;
}
export type ChannelMonth = { sales: number; margin: number | null; pending: number; complete: boolean; dayEnds: number };
export type MonthlyRow = { month: string; label: string; retail: ChannelMonth; wholesale: ChannelMonth; total: ChannelMonth; marginPct: number | null };
export type Monthly = { month: string; months: number; options: { value: string; label: string }[]; rows: MonthlyRow[]; total: Omit<MonthlyRow, "month" | "label"> };
export type PartyKind = "CUSTOMER" | "SUPPLIER";
export type LedgerKind = "SALE" | "PURCHASE" | "RECEIPT" | "PAYMENT";
/** out = debit (goods sold / money paid), in = credit (money received / goods bought) */
export type StatementRow = { date: string; ref: string; kind?: LedgerKind; text: string; in: number; out: number; balance: number; cancelled: boolean; against?: string | null };
/** How a party pays for what it buys on credit (portals from app 1.0.41). */
export type PayRating = "FAST" | "GOOD" | "NEW" | "MIXED" | "LATE";
export type PayRecordBrief = { rating: PayRating; label: string; text: string; overdue: number; overdueDays: number | null };
export type PayRecordRow = PayRecordBrief & { party: Party; credit: number; owes: number; lastPaid: string | null };
export type PayRecords = { limits: { fast: number; onTime: number }; rows: PayRecordRow[] };
export type Statement = {
  record?: PayRecordBrief | null;
  party: { id: number; name: string; type: "CUSTOMER" | "SUPPLIER" | "BOTH"; phone: string | null; town: string | null; contactPerson?: string | null };
  opening: number;
  broughtForward?: number;
  closing: number;
  endBalance?: number;
  receive?: number;
  pay?: number;
  totals?: { sales: number; purchases: number; received: number; paid: number };
  filtered?: boolean;
  from?: string | null;
  to?: string | null;
  totalIn: number;
  totalOut: number;
  rows: StatementRow[]; // newest first
};
