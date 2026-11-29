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

export async function api<T>(path: string, opts: { method?: "GET" | "POST"; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 25000);
  let res: Response;
  try {
    res = await fetch(API_URL + "/api/mobile" + path, {
      method: opts.method ?? "GET",
      headers: { ...(token ? { Authorization: "Bearer " + token } : {}), ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: ctrl.signal,
    });
  } catch {
    throw new ApiError(ctrl.signal.aborted ? "The server is taking too long. Please check your internet and try again." : "No internet connection. Please check and try again.", 0);
  } finally {
    clearTimeout(timer);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (res.status === 401 && token) {
    await clearToken();
    onSignedOut();
  }
  if (!res.ok) throw new ApiError(data.error || `Server error (${res.status}). Please try again.`, res.status);
  return data as T;
}

// ---------- Types returned by the server ----------
export type User = { id: number; name: string; username: string; role: "OWNER" | "STAFF" };
export type Account = { id: number; name: string; type: "CASH" | "BANK" | "UPI" };
export type Group = { id: number; name: string };
export type Me = { user: User; shopName: string; currency: string; today: string; groups: Group[]; accounts: Account[] };
export type Item = { id: number; name: string; code: string | null; unit: string; groupId: number; group: string; stock: number; lastRate: number };
export type Party = { id: number; name: string; phone: string | null; town: string | null; balance: number };
export type Row = { id: number; number: string; date: string; party: string | null; amount: number; paid: number; status: string; channel: string | null; billNo: string | null; note: string | null; account: string | null };
export type Detail = {
  id: number;
  number: string;
  date: string;
  channel: string | null;
  party: { id: number; name: string; phone: string | null } | null;
  billNo: string | null;
  note: string | null;
  status: string;
  discount: number;
  subtotal: number;
  amount: number;
  paid: number;
  outstanding: number;
  lines: { name: string; unit: string; group: string; qty: number | null; rate: number | null; amount: number }[];
  payments: { account: string; amount: number }[];
};
export type Saved = { id: number; number: string; amount: number; paid: number };
