import { dateWiseSales, type ChannelDay } from "@/lib/daily-sales";
import { isDateStr, monthStart, todayStr } from "@/lib/dates";
import type { Decimal } from "@/lib/num";
import type { WholesalePay } from "@/lib/wholesale-pay";
import { num, preflight, withUser } from "@/lib/mobile-api";

export const OPTIONS = preflight;

const pct = (d: Decimal | null) => (d === null ? null : num(d));
const ch = (c: ChannelDay) => ({ sales: num(c.sales), profit: num(c.profit), costed: num(c.costed), marginPct: pct(c.marginPct), sharePct: pct(c.sharePct) });
const wpay = (w: WholesalePay) => ({ cash: num(w.cash), bank: num(w.bank), credit: num(w.credit), unknown: num(w.unknown), freight: num(w.freight) });

/**
 * Date-wise sales & profit for the app: ?from=YYYY-MM-DD&to=YYYY-MM-DD (default: this month to today).
 * One row per day with a sale, latest first: retail, wholesale and total sales, profit, margin % and
 * each channel's share of the day's sales, and wholesale split into cash, bank / UPI and credit (wholesalePay). Profit and margin only from sales with a cost entered.
 */
export const GET = withUser(async (req) => {
  const sp = new URL(req.url).searchParams;
  const today = todayStr();
  const to = isDateStr(sp.get("to")) ? sp.get("to")! : today;
  const from = isDateStr(sp.get("from")) ? sp.get("from")! : monthStart(to);
  const r = await dateWiseSales(from, to);
  const tot = (t: (typeof r.rows)[number]["total"]) => ({ ...ch(t), pending: num(t.pending) });
  return {
    from: r.from,
    to: r.to,
    today: r.today,
    rows: r.rows.map((x) => ({ date: x.date, status: x.status, retail: ch(x.retail), wholesale: ch(x.wholesale), total: tot(x.total), wholesalePay: wpay(x.wholesalePay) })),
    total: { days: r.total.days, retail: ch(r.total.retail), wholesale: ch(r.total.wholesale), total: tot(r.total.total), wholesalePay: wpay(r.total.wholesalePay) },
  };
});
