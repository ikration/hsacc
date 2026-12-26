// Choosing which invoices a receipt is for, on screen. Shared by the portal and the app: this file is
// copied to mobile/src/settle-pick.ts, so change both. The server checks everything again (settlements.ts).
export type PickInvoice = { id: number; number: string; date: string; amount: number; due: number };
/** invoice id → amount typed against it */
export type Picks = Record<number, string>;

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const text = (n: number) => String(r2(n));
const val = (s: string | undefined) => Number((s ?? "").replace(/,/g, "")) || 0;

export const pickedTotal = (p: Picks) => r2(Object.values(p).reduce((a, x) => a + val(x), 0));
export const picksToList = (p: Picks) => Object.entries(p).map(([id, x]) => ({ saleId: Number(id), amount: val(x) })).filter((x) => x.amount > 0);
export const picksFrom = (rows: { saleId: number; amount: number }[]): Picks => Object.fromEntries(rows.map((r) => [r.saleId, text(r.amount)]));

/** Puts the money on the invoices in the order given (oldest first) until it runs out. */
export function oldestFirst(list: PickInvoice[], amount: number): Picks {
  const out: Picks = {};
  let left = r2(amount);
  for (const i of list) {
    if (left <= 0) break;
    const take = Math.min(left, i.due);
    out[i.id] = text(take);
    left = r2(left - take);
  }
  return out;
}

/** Ticks or unticks an invoice. amount null: no amount typed yet, so the invoice's full due is taken. */
export function togglePick(p: Picks, inv: PickInvoice, amount: number | null): Picks {
  if (inv.id in p) {
    const rest = { ...p };
    delete rest[inv.id];
    return rest;
  }
  const take = amount === null ? inv.due : Math.min(inv.due, r2(amount - pickedTotal(p)));
  return take > 0 ? { ...p, [inv.id]: text(take) } : p;
}

/** What is wrong with the choice, in words; empty when it can be saved. */
export function pickProblem(list: PickInvoice[], p: Picks, amount: number, fmt: (n: number) => string): string {
  for (const i of list) if (val(p[i.id]) > i.due + 0.001) return `Only ${fmt(i.due)} is due on ${i.number}.`;
  const t = pickedTotal(p);
  if (t > amount + 0.001) return `The invoices add up to ${fmt(t)}, more than the ${fmt(amount)} received.`;
  return "";
}
