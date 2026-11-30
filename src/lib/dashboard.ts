// Figures for the dashboard charts. Everything is added up by the database; only one row per
// day (or per group) comes back. Read-only.

import { Prisma } from "@prisma/client";
import { db } from "./db";
import { D, ZERO, Decimal } from "./num";
import { addDays, fromDate } from "./dates";
import { dailySummary } from "./ledger";
import { profitLines, profitTotals, profitTrend } from "./sale-profit";

export const RANGES = { 7: "7 days", 30: "30 days", 90: "3 months" } as const;
export type RangeDays = keyof typeof RANGES;
export const parseRange = (v: unknown): RangeDays => (v === "7" ? 7 : v === "90" ? 90 : 30);

/** One bar on a time chart: a day, or a week when the range is long. */
export type Bucket = { from: string; to: string; label: string };

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const short = (s: string) => `${Number(s.slice(8, 10))} ${MON[Number(s.slice(5, 7)) - 1]}`;

export function buckets(to: string, days: RangeDays): Bucket[] {
  const step = days > 31 ? 7 : 1;
  const out: Bucket[] = [];
  for (let end = to; out.length * step < days; end = addDays(end, -step)) {
    const from = addDays(end, -(step - 1));
    out.unshift({ from, to: end, label: step === 1 ? short(end) : `${short(from)} – ${short(end)}` });
  }
  return out;
}

const bucketOf = (bs: Bucket[]) => (date: string) => bs.findIndex((b) => date >= b.from && date <= b.to);

export type SalesPoint = Bucket & { retail: Decimal; wholesale: Decimal; profit: Decimal; costedSales: Decimal; pendingSales: Decimal };

/** Retail and wholesale sales and gross profit per bucket. */
export async function salesTrend(bs: Bucket[]): Promise<SalesPoint[]> {
  const rows = await dailySummary(bs[0].from, bs[bs.length - 1].to);
  const pts = bs.map((b) => ({ ...b, retail: ZERO, wholesale: ZERO, profit: ZERO, costedSales: ZERO, pendingSales: ZERO }));
  const at = bucketOf(bs);
  for (const r of rows) {
    const p = pts[at(r.date)];
    if (!p) continue;
    p.retail = p.retail.plus(r.retailSales);
    p.wholesale = p.wholesale.plus(r.wholesaleSales);
    p.profit = p.profit.plus(r.profit);
    p.costedSales = p.costedSales.plus(r.costedSales);
    p.pendingSales = p.pendingSales.plus(r.pendingSales);
  }
  return pts;
}

/** Sales margin analytics for the dashboard: totals and the sales / cost / profit trend per bucket. */
export async function marginAnalytics(bs: Bucket[]) {
  const lines = await profitLines(bs[0].from, bs[bs.length - 1].to);
  return { totals: profitTotals(lines), points: profitTrend(lines, bs) };
}

export type FlowPoint = Bucket & { cashIn: Decimal; bankIn: Decimal; cashOut: Decimal; bankOut: Decimal };

/**
 * Money that came in and went out per bucket, split cash vs bank/UPI. Same sources as the account
 * balances: sale payments, closing-day receipts, day totals with an account and receipts come in;
 * supplier payments, expenses and the paid part of purchases go out. Transfers between our own
 * accounts are left out (nothing enters or leaves the business).
 */
export async function cashFlow(bs: Bucket[]): Promise<FlowPoint[]> {
  const from = bs[0].from, to = bs[bs.length - 1].to;
  const rows = await db.$queryRaw<{ date: Date; cash: boolean; dir: "in" | "out"; amount: Prisma.Decimal }[]>`
    SELECT x."date", a."type" = 'CASH' AS cash, x.dir, SUM(x.amount) AS amount FROM (
      SELECT v."date", p."accountId", 'in' AS dir, p."amount" AS amount
        FROM "VoucherPayment" p JOIN "Voucher" v ON v."id" = p."voucherId"
        WHERE v."status" = 'ACTIVE' AND v."date" BETWEEN ${from}::date AND ${to}::date
      UNION ALL
      SELECT d."date", r."accountId", 'in', r."amount"
        FROM "DayReceipt" r JOIN "DayClosing" d ON d."id" = r."dayClosingId"
        WHERE d."date" BETWEEN ${from}::date AND ${to}::date
      UNION ALL
      SELECT t."date", t."accountId", 'in', t."sales"
        FROM "DailySalesTotal" t WHERE t."accountId" IS NOT NULL AND t."date" BETWEEN ${from}::date AND ${to}::date
      UNION ALL
      SELECT v."date", v."accountId",
             CASE WHEN v."type" = 'RECEIPT' THEN 'in' ELSE 'out' END,
             CASE WHEN v."type" = 'PURCHASE' THEN v."paidAmount" ELSE v."amount" END
        FROM "Voucher" v
        WHERE v."status" = 'ACTIVE' AND v."accountId" IS NOT NULL AND v."type" IN ('RECEIPT', 'PAYMENT', 'EXPENSE', 'PURCHASE')
          AND v."date" BETWEEN ${from}::date AND ${to}::date
    ) x JOIN "Account" a ON a."id" = x."accountId"
    GROUP BY x."date", a."type" = 'CASH', x.dir`;
  const pts = bs.map((b) => ({ ...b, cashIn: ZERO, bankIn: ZERO, cashOut: ZERO, bankOut: ZERO }));
  const at = bucketOf(bs);
  for (const r of rows) {
    const p = pts[at(fromDate(r.date))];
    if (!p) continue;
    const k = r.dir === "in" ? (r.cash ? "cashIn" : "bankIn") : r.cash ? "cashOut" : "bankOut";
    p[k] = p[k].plus(D(r.amount));
  }
  return pts;
}

export type GroupSales = { name: string; sales: Decimal; profit: Decimal; costedSales: Decimal };

/** Sales and gross profit by inventory group for the range, biggest first. Day totals without a group get their own row. */
export async function salesByGroup(from: string, to: string): Promise<GroupSales[]> {
  const [rows, totals] = await Promise.all([
    // profit only from lines with a cost typed at the sale (see sale-profit.ts); others are Cost pending
    db.$queryRaw<{ groupId: number | null; sales: Prisma.Decimal | null; costed: Prisma.Decimal | null; cost: Prisma.Decimal | null }[]>`
      SELECT x."groupId", SUM(x.sales) AS sales, SUM(CASE WHEN x.cost IS NOT NULL THEN x.sales END) AS costed, SUM(x.cost) AS cost FROM (
        SELECT l."groupId", l."amount" AS sales, l."enteredCost" AS cost
          FROM "VoucherLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
          WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."date" BETWEEN ${from}::date AND ${to}::date
        UNION ALL
        SELECT l."groupId", l."sales", CASE WHEN l."costEntered" THEN l."cost" END
          FROM "SaleValueLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
          WHERE v."status" = 'ACTIVE' AND v."date" BETWEEN ${from}::date AND ${to}::date
        UNION ALL
        SELECT s."groupId", COALESCE(s."sales", 0), CASE WHEN s."inputMode" <> 'SALES' THEN s."cost" END
          FROM "SaleLine" s JOIN "DayClosing" d ON d."id" = s."dayClosingId"
          WHERE d."date" BETWEEN ${from}::date AND ${to}::date
      ) x GROUP BY x."groupId"`,
    db.dailySalesTotal.aggregate({ where: { date: { gte: new Date(from + "T00:00:00Z"), lte: new Date(to + "T00:00:00Z") } }, _sum: { sales: true, profit: true } }),
  ]);
  const ids = rows.map((r) => r.groupId).filter((x): x is number => x !== null);
  const groups = ids.length ? await db.productGroup.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  const name = new Map(groups.map((g) => [g.id, g.name]));
  const out: GroupSales[] = rows.map((r) => {
    const sales = D(r.sales ?? 0);
    const costed = D(r.costed ?? 0);
    return { name: r.groupId === null ? "No group" : name.get(r.groupId) ?? `Group ${r.groupId}`, sales, costedSales: costed, profit: costed.minus(D(r.cost ?? 0)) };
  });
  if (totals._sum.sales && !D(totals._sum.sales).isZero()) out.push({ name: "Day totals (not split)", sales: D(totals._sum.sales), costedSales: D(totals._sum.sales), profit: D(totals._sum.profit ?? 0) });
  return out.filter((g) => !g.sales.isZero() || !g.profit.isZero()).sort((a, b) => b.sales.comparedTo(a.sales));
}
