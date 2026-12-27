import "server-only";
// Payment record of the parties who buy on credit: how many days they take to pay, and who pays fast,
// on time or late. Read-only, worked out from the sales and receipts each time; nothing is stored.
//
// A credit bill = the part of a sale not paid with it (less goods returned), or old day-closing credit.
// Money settled against an invoice counts for that invoice. Money still on account is taken oldest bill
// first, after the opening balance, the way "Match old receipts" does it, so the record is right whether
// or not old receipts were matched. The opening balance has no bill date, so it is never timed.
// The part of a bill the owner marked as received has no payment date either: money on account is taken
// for it as for any bill, and what no receipt covers is left out, neither late nor on time.
import { Prisma } from "@prisma/client";
import { db } from "./db";
import { D, sum, ZERO, type Decimal } from "./num";
import { addDays, fromDate, toDate, todayStr } from "./dates";
import { getSettings } from "./settings";
import { partyBalances, type Tx } from "./ledger";
import { allocateOldest, invoiceDues, settledOn, unsettledReceipts } from "./settlements";

export type PayRating = "FAST" | "GOOD" | "NEW" | "MIXED" | "LATE";
export const PAY_RATINGS: Record<PayRating, string> = { FAST: "Pays fast", GOOD: "Pays on time", NEW: "Too early to say", MIXED: "Sometimes late", LATE: "Pays late" };
export const RATING_TONE: Record<PayRating, "good" | "navy" | "mute" | "brand" | "bad"> = { FAST: "good", GOOD: "good", NEW: "mute", MIXED: "brand", LATE: "bad" };
const ORDER = Object.keys(PAY_RATINGS) as PayRating[];

/** The filter on the record: good payers, late payers, or too early to say. */
export const PAY_SHOW = { good: "Good payers", late: "Late payers", new: "Too early to say" } as const;
export type PayShow = keyof typeof PAY_SHOW;
export const parsePayShow = (v: unknown): PayShow | undefined => (v === "good" || v === "late" || v === "new" ? v : undefined);
const SHOWS: Record<PayShow, PayRating[]> = { good: ["FAST", "GOOD"], late: ["MIXED", "LATE"], new: ["NEW"] };
export const inPayShow = (r: PayRating, show: PayShow | undefined) => !show || SHOWS[show].includes(r);

export type PayLimits = { fast: number; onTime: number };
export async function payLimits(): Promise<PayLimits> {
  const s = await getSettings();
  const n = (v: string, or: number) => (/^\d+$/.test(v) ? Number(v) : or);
  return { fast: n(s.payFastDays, 7), onTime: n(s.payOnTimeDays, 30) };
}

export type CreditBill = { date: string; credit: Decimal; paid: { date: string; amount: Decimal }[] };
export type PayStats = {
  rating: PayRating;
  /** credit bills looked at */
  bills: number;
  /** of those, the ones that say something: paid in full, or unpaid past the limit */
  counted: number;
  onTime: number;
  /** average days the money took, by amount; null when nothing was paid yet */
  avgDays: number | null;
  slowest: number | null;
  credit: Decimal;
  overdue: Decimal;
  /** age in days of the oldest overdue bill */
  overdueDays: number | null;
};

const daysBetween = (a: string, b: string) => Math.max(0, Math.round((toDate(b).getTime() - toDate(a).getTime()) / 86400000));

/** Fast or on time: at least 4 of 5 bills within the limit and nothing overdue now. Late: fewer than half. */
export function payStats(bills: CreditBill[], limits: PayLimits, today: string): PayStats {
  let counted = 0, onTime = 0, slowest: number | null = null, overdueDays: number | null = null;
  let overdue = ZERO, weighted = ZERO, paidSum = ZERO;
  for (const b of bills) {
    const left = b.credit.minus(sum(b.paid.map((p) => p.amount)));
    for (const p of b.paid) {
      weighted = weighted.plus(p.amount.times(daysBetween(b.date, p.date)));
      paidSum = paidSum.plus(p.amount);
    }
    if (isPaid(b.credit, left)) {
      const days = Math.max(0, ...b.paid.map((p) => daysBetween(b.date, p.date)));
      counted++;
      if (days <= limits.onTime) onTime++;
      slowest = Math.max(slowest ?? 0, days);
      continue;
    }
    const age = daysBetween(b.date, today);
    if (age <= limits.onTime) continue; // still has time
    counted++;
    overdue = overdue.plus(left);
    overdueDays = Math.max(overdueDays ?? 0, age);
  }
  const avg = paidSum.gt(0) ? weighted.div(paidSum).toNumber() : null;
  const share = counted ? onTime / counted : 0;
  const rating: PayRating =
    counted < 2 && overdue.isZero() ? "NEW" : share < 0.5 ? "LATE" : share < 0.8 || overdue.gt(0) ? "MIXED" : avg !== null && avg <= limits.fast ? "FAST" : "GOOD";
  return { rating, bills: bills.length, counted, onTime, avgDays: avg === null ? null : Math.round(avg), slowest, credit: sum(bills.map((b) => b.credit)), overdue, overdueDays };
}
/** A few rupees rounded off (up to 1% of the bill) don't keep it unpaid. */
const isPaid = (credit: Decimal, left: Decimal) => left.lte(credit.times(0.01));

/** The record covers a year of bills unless other dates are chosen. */
export const payRecordFrom = (today: string) => addDays(today, -365);

export type PayRecord = PayStats & { partyId: number; name: string; phone: string | null; owes: Decimal; lastPaid: string | null };

/**
 * Every party with a credit bill dated from..to (default: the last 12 months), best payers first. Bills
 * older than that count too while they are unpaid. Always as things stand today.
 */
export async function payRecords(f: { from?: string; to?: string; partyId?: number } = {}, tx: Tx = db): Promise<PayRecord[]> {
  const today = todayStr();
  const from = f.from ?? payRecordFrom(today), to = f.to ?? today;
  const pf = f.partyId ? Prisma.sql`AND v."partyId" = ${f.partyId}` : Prisma.empty;
  const [invoices, dayCredits, onAccount, returns, limits] = await Promise.all([
    invoiceDues(tx, { partyId: f.partyId }),
    tx.dayCredit.findMany({ where: { partyId: f.partyId }, include: { dayClosing: { select: { date: true } } } }),
    unsettledReceipts(tx, f.partyId),
    // goods returned without naming the bill: they clear the oldest bills on the day they came back
    tx.$queryRaw<{ partyId: number; date: Date; left: Prisma.Decimal }[]>`
      SELECT v."partyId", v."date", v."paidAmount" - v."amount" AS left FROM "Voucher" v
      WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."isReturn" AND v."returnOfId" IS NULL AND v."partyId" IS NOT NULL AND v."paidAmount" > v."amount" ${pf}`,
    payLimits(),
  ]);
  type Bill = CreditBill & { saleId: number | null; left: Decimal; closed: Decimal };
  const byParty = new Map<number, Bill[]>();
  const add = (id: number, b: Bill) => byParty.set(id, [...(byParty.get(id) ?? []), b]);
  const owing = invoices.filter((i) => i.partyId !== null && i.amount.minus(i.atSale).minus(i.returned).gt(0));
  const settled = await settledOn(tx, owing.map((i) => i.id));
  for (const i of owing) add(i.partyId!, { saleId: i.id, date: i.date, credit: i.amount.minus(i.atSale).minus(i.returned), left: i.due.plus(i.closed), closed: i.closed, paid: (settled.get(i.id) ?? []).map((s) => ({ date: s.date, amount: s.amount })) });
  for (const c of dayCredits) if (D(c.amount).gt(0)) add(c.partyId, { saleId: null, date: fromDate(c.dayClosing.date), credit: D(c.amount), left: D(c.amount), closed: ZERO, paid: [] });

  const balances = await partyBalances(tx, { ids: [...byParty.keys()] });
  const out: PayRecord[] = [];
  for (const b of balances) {
    const id = b.party.id, bills = byParty.get(id)!;
    const opening = D(b.party.openingBalance);
    const moneyIn = [...onAccount.filter((r) => r.partyId === id).map((r) => ({ date: r.date, left: r.left })), ...returns.filter((r) => r.partyId === id).map((r) => ({ date: fromDate(r.date), left: D(r.left) }))].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
    const owed: { date: string; left: Decimal; bill: Bill | null }[] = [...(opening.gt(0) ? [{ date: "", left: opening, bill: null }] : []), ...bills.map((x) => ({ date: x.date, left: x.left, bill: x }))];
    for (const a of allocateOldest(owed, moneyIn)) a.owed.bill?.paid.push({ date: a.money.date, amount: a.amount });
    for (const x of bills) {
      const undated = x.credit.minus(sum(x.paid.map((p) => p.amount)));
      if (x.closed.gt(0) && undated.gt(0)) x.credit = x.credit.minus(undated.lt(x.closed) ? undated : x.closed);
    }
    const shown = bills.filter((x) => x.credit.gt(0) && x.date <= to && (x.date >= from || !isPaid(x.credit, x.credit.minus(sum(x.paid.map((p) => p.amount))))));
    if (!shown.length) continue;
    const lastPaid = shown.flatMap((x) => x.paid.map((p) => p.date)).sort().pop() ?? null;
    out.push({ partyId: id, name: b.party.name, phone: b.party.phone, owes: b.receive, lastPaid, ...payStats(shown, limits, today) });
  }
  return out.sort((x, y) => ORDER.indexOf(x.rating) - ORDER.indexOf(y.rating) || (x.avgDays ?? 9999) - (y.avgDays ?? 9999) || y.credit.cmp(x.credit));
}

/** "8 of 9 bills on time · about 6 days to pay" */
export function payWords(r: PayStats): string {
  return [
    r.counted ? `${r.onTime} of ${r.counted} bill${r.counted === 1 ? "" : "s"} on time` : "No bill paid in full yet",
    r.avgDays === null ? "" : r.avgDays === 0 ? "pays the same day" : `about ${r.avgDays} day${r.avgDays === 1 ? "" : "s"} to pay`,
  ].filter(Boolean).join(" · ");
}
