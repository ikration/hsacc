// Monthly Sales & Margin: retail and wholesale sales and margin per calendar month, from the same
// sale lines as the Sales profit report (sale-profit.ts), added up by the database. Read-only.
//
// Sales of a month = every active sale of that channel dated in the month: day-end totals, invoices
// by value or item-wise, imported WhatsApp day totals and old daily closings. Margin = sales − cost
// of the lines with a cost (or margin) entered. Lines without one are Cost pending: they count in
// sales but never as profit, and the month's margin is marked incomplete.
import { Prisma } from "@prisma/client";
import { db } from "./db";
import { D, Decimal, ZERO } from "./num";
import { monthEnd, todayStr } from "./dates";

export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "2026-11" → "November 2026" */
export const monthLabel = (m: string) => `${MONTH_NAMES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
/** "2026-11" → "Nov 2026" */
export const monthShort = (m: string) => `${MONTH_NAMES[Number(m.slice(5, 7)) - 1].slice(0, 3)} ${m.slice(0, 4)}`;
export const isMonthStr = (s: unknown): s is string => typeof s === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
export function addMonths(m: string, n: number) {
  const i = Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1 + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
}
export const MONTH_COUNTS = [6, 12, 24] as const;
export const parseMonths = (v: unknown) => (v === "6" || v === 6 ? 6 : v === "24" || v === 24 ? 24 : 12);

export type ChannelMonth = {
  sales: Decimal;
  /** sales of the lines with a cost entered, their cost, and the margin on them */
  costedSales: Decimal;
  cost: Decimal;
  margin: Decimal;
  /** sales still waiting for a cost (Cost pending) */
  pendingSales: Decimal;
  /** of the sales: entered as day-end totals */
  dayEndSales: Decimal;
  dayEnds: number;
  /** margin is final: every sale of the month has a cost */
  complete: boolean;
};
export type MonthRow = { month: string; label: string; retail: ChannelMonth; wholesale: ChannelMonth; total: ChannelMonth; /** total margin ÷ total sales × 100, only when complete */ marginPct: Decimal | null; /** margin ÷ costed sales × 100 (what the costed part earns) */ costedMarginPct: Decimal | null };

const empty = (): ChannelMonth => ({ sales: ZERO, costedSales: ZERO, cost: ZERO, margin: ZERO, pendingSales: ZERO, dayEndSales: ZERO, dayEnds: 0, complete: true });
function finish(c: ChannelMonth): ChannelMonth {
  return { ...c, margin: c.costedSales.minus(c.cost), complete: c.pendingSales.isZero() };
}
function add(a: ChannelMonth, b: ChannelMonth): ChannelMonth {
  return finish({ sales: a.sales.plus(b.sales), costedSales: a.costedSales.plus(b.costedSales), cost: a.cost.plus(b.cost), margin: ZERO, pendingSales: a.pendingSales.plus(b.pendingSales), dayEndSales: a.dayEndSales.plus(b.dayEndSales), dayEnds: a.dayEnds + b.dayEnds, complete: true });
}
const pct = (num: Decimal, den: Decimal) => (den.isZero() ? null : num.div(den).times(100).toDecimalPlaces(1));

type Raw = { m: string; channel: "RETAIL" | "WHOLESALE"; sales: Prisma.Decimal | null; costed: Prisma.Decimal | null; cost: Prisma.Decimal | null; dayend: Prisma.Decimal | null; dayends: bigint | number | null };

/** Month by month, latest first: `months` months ending with `toMonth` (YYYY-MM). */
export async function monthlySales(toMonth: string, months: number): Promise<MonthRow[]> {
  const fromMonth = addMonths(toMonth, -(months - 1));
  const from = `${fromMonth}-01`;
  const to = monthEnd(`${toMonth}-01`);
  const rows = await db.$queryRaw<Raw[]>`
    SELECT to_char(x.date, 'YYYY-MM') AS m, x.channel,
      SUM(x.sales) AS sales,
      SUM(CASE WHEN x.cost IS NOT NULL THEN x.sales END) AS costed,
      SUM(x.cost) AS cost,
      SUM(CASE WHEN x.dayend THEN x.sales END) AS dayend,
      COUNT(DISTINCT CASE WHEN x.dayend THEN x.vid END) AS dayends
    FROM (
      SELECT v."date", v."channel", v."id" AS vid, l."sales", CASE WHEN l."costEntered" THEN l."cost" END AS cost,
        (v."note" = 'Day-end retail total' OR v."note" LIKE 'Day-end wholesale total%') AS dayend
        FROM "SaleValueLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
        WHERE v."status" = 'ACTIVE' AND v."channel" IS NOT NULL AND v."date" BETWEEN ${from}::date AND ${to}::date
      UNION ALL
      SELECT v."date", v."channel", v."id", l."amount", l."enteredCost", false
        FROM "VoucherLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
        WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."channel" IS NOT NULL AND v."date" BETWEEN ${from}::date AND ${to}::date
      UNION ALL
      SELECT t."date", t."channel", 0, t."sales", t."sales" - t."profit", false
        FROM "DailySalesTotal" t WHERE t."date" BETWEEN ${from}::date AND ${to}::date
      UNION ALL
      SELECT d."date", s."channel", 0, COALESCE(s."sales", 0), CASE WHEN s."inputMode" <> 'SALES' THEN s."cost" END, false
        FROM "SaleLine" s JOIN "DayClosing" d ON d."id" = s."dayClosingId"
        WHERE d."date" BETWEEN ${from}::date AND ${to}::date
    ) x GROUP BY 1, 2`;
  const by = new Map<string, { RETAIL: ChannelMonth; WHOLESALE: ChannelMonth }>();
  for (const r of rows) {
    const e = by.get(r.m) ?? { RETAIL: empty(), WHOLESALE: empty() };
    const sales = D(r.sales ?? 0), costed = D(r.costed ?? 0);
    e[r.channel] = finish({ sales, costedSales: costed, cost: D(r.cost ?? 0), margin: ZERO, pendingSales: sales.minus(costed), dayEndSales: D(r.dayend ?? 0), dayEnds: Number(r.dayends ?? 0), complete: true });
    by.set(r.m, e);
  }
  const out: MonthRow[] = [];
  for (let i = 0; i < months; i++) {
    const month = addMonths(toMonth, -i);
    const e = by.get(month) ?? { RETAIL: empty(), WHOLESALE: empty() };
    const total = add(e.RETAIL, e.WHOLESALE);
    out.push({ month, label: monthLabel(month), retail: e.RETAIL, wholesale: e.WHOLESALE, total, marginPct: total.complete ? pct(total.margin, total.sales) : null, costedMarginPct: pct(total.margin, total.costedSales) });
  }
  return out;
}

/** Totals of several months (for the table's last row). */
export function monthsTotal(rows: MonthRow[]) {
  const retail = rows.reduce((a, r) => add(a, r.retail), empty());
  const wholesale = rows.reduce((a, r) => add(a, r.wholesale), empty());
  const total = add(retail, wholesale);
  return { retail, wholesale, total, marginPct: total.complete ? pct(total.margin, total.sales) : null, costedMarginPct: pct(total.margin, total.costedSales) };
}

/** Months that can be picked: from the first month with a sale up to this month, latest first. */
export async function monthOptions(): Promise<string[]> {
  const [r] = await db.$queryRaw<{ d: Date | null }[]>`
    SELECT LEAST((SELECT MIN("date") FROM "Voucher" WHERE "type" = 'SALE'), (SELECT MIN("date") FROM "DailySalesTotal"), (SELECT MIN("date") FROM "DayClosing")) AS d`;
  const now = todayStr().slice(0, 7);
  let first = r?.d ? r.d.toISOString().slice(0, 7) : now;
  if (first > now) first = now;
  // at least 24 months back, so the list is never too short to compare
  const floor = addMonths(now, -23);
  if (first > floor) first = floor;
  const out: string[] = [];
  for (let m = now; m >= first && out.length < 240; m = addMonths(m, -1)) out.push(m);
  return out;
}
