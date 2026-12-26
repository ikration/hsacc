// Date-wise sales & profit: one row per day with retail, wholesale, profit and their percentages,
// from the same daily totals as Reports → Daily sales & profit (dailySummary). Read-only.
//
// Percentages:
//  - share % = that channel's sales ÷ the day's total sales × 100 (retail % + wholesale % = 100)
//  - margin % = profit ÷ the sales with a cost entered × 100. Sales still waiting for a cost
//    (Cost pending) count in sales but never as profit, so they are left out of the margin too.
import { dailySummary } from "./ledger";
import { noWholesalePay, wholesalePayments, type WholesalePay } from "./wholesale-pay";
import { addDays, todayStr } from "./dates";
import { Decimal, ZERO } from "./num";

export const MAX_DAYS = 400;

export type ChannelDay = { sales: Decimal; profit: Decimal; costed: Decimal; marginPct: Decimal | null; sharePct: Decimal | null };
export type DateWiseRow = { date: string; retail: ChannelDay; wholesale: ChannelDay; total: ChannelDay & { pending: Decimal }; /** wholesale sold in cash, bank / UPI and on credit */ wholesalePay: WholesalePay; status: string };

export const pctOf = (part: Decimal, whole: Decimal) => (whole.isZero() ? null : part.div(whole).times(100).toDecimalPlaces(1));

function channel(sales: Decimal, profit: Decimal, costed: Decimal, daySales: Decimal): ChannelDay {
  return { sales, profit, costed, marginPct: pctOf(profit, costed), sharePct: pctOf(sales, daySales) };
}

/** Days from `from` to `to` (YYYY-MM-DD) that had a sale, latest first, and the period's total. */
export async function dateWiseSales(from: string, to: string) {
  if (from > to) [from, to] = [to, from];
  // keep the period to about a year so the screen stays quick
  if (addDays(from, MAX_DAYS) < to) from = addDays(to, -MAX_DAYS);
  const [days, pay] = await Promise.all([dailySummary(from, to), wholesalePayments(from, to)]);
  const payOf = new Map(pay.rows.map((r) => [r.date, r]));
  const rows: DateWiseRow[] = days
    .filter((d) => !d.sales.isZero())
    .map((d) => ({
      date: d.date,
      retail: channel(d.retailSales, d.retailProfit, d.retailCosted, d.sales),
      wholesale: channel(d.wholesaleSales, d.wholesaleProfit, d.wholesaleCosted, d.sales),
      total: { ...channel(d.sales, d.profit, d.costedSales, d.sales), sharePct: null, pending: d.pendingSales },
      wholesalePay: payOf.get(d.date) ?? noWholesalePay(),
      status: d.holiday ? "Leave" : d.status === "CLOSED" ? "Closed" : d.status === "OPEN" ? "Open" : "",
    }));
  const sum = (f: (r: DateWiseRow) => Decimal) => rows.reduce((a, r) => a.plus(f(r)), ZERO);
  const sales = sum((r) => r.total.sales);
  const total = {
    retail: channel(sum((r) => r.retail.sales), sum((r) => r.retail.profit), sum((r) => r.retail.costed), sales),
    wholesale: channel(sum((r) => r.wholesale.sales), sum((r) => r.wholesale.profit), sum((r) => r.wholesale.costed), sales),
    total: { ...channel(sales, sum((r) => r.total.profit), sum((r) => r.total.costed), sales), sharePct: null, pending: sum((r) => r.total.pending) },
    wholesalePay: pay.total,
    days: rows.length,
  };
  return { from, to, today: todayStr(), rows, total };
}
