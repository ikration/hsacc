import type { Account, Party } from "./api";

/** Choices the app remembers on this phone, so everyday entries need fewer taps. */
function read<T>(k: string, fallback: T): T {
  try {
    const v = localStorage.getItem(k);
    return v == null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
}
function write(k: string, v: unknown) {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* storage off: nothing to remember */
  }
}

// ---------- Recent parties: the last few chosen, shown on top of the party list ----------
const RECENT = "hs_recent_parties";
const RECENT_MAX = 6;
export const recentParties = () => read<Party[]>(RECENT, []).filter((p) => p && typeof p.id === "number");
export function rememberParty(p: Party) {
  write(RECENT, [p, ...recentParties().filter((x) => x.id !== p.id)].slice(0, RECENT_MAX));
}

// ---------- Payment method last used, for each kind of entry ----------
export type PayFor = "sale" | "purchase" | "RECEIPT" | "PAYMENT";
const ACCT = (f: PayFor) => `hs_last_account_${f}`;
/** The cash / bank / UPI last used for this kind of entry, else cash, else the first account. */
export function lastAccount(f: PayFor, accounts: Account[]): number | null {
  const id = read<number | null>(ACCT(f), null);
  if (id != null && accounts.some((a) => a.id === id)) return id;
  return accounts.find((a) => a.type === "CASH")?.id ?? accounts[0]?.id ?? null;
}
export const rememberAccount = (f: PayFor, id: number | null) => id != null && write(ACCT(f), id);

// ---------- Retail or wholesale, last used for each party ----------
const CHANNEL = "hs_party_channel";
type Channel = "RETAIL" | "WHOLESALE";
export const partyChannel = (partyId: number): Channel | null => read<Record<string, Channel>>(CHANNEL, {})[partyId] ?? null;
export function rememberChannel(partyId: number, c: Channel) {
  const m = read<Record<string, Channel>>(CHANNEL, {});
  if (m[partyId] === c) return;
  m[partyId] = c;
  // keep the newest few hundred parties only
  const keys = Object.keys(m);
  if (keys.length > 500) delete m[keys[0]];
  write(CHANNEL, m);
}
