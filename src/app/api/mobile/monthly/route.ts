import { isMonthStr, monthLabel, monthlySales, monthOptions, monthsTotal, parseMonths, type ChannelMonth } from "@/lib/monthly-sales";
import { todayStr } from "@/lib/dates";
import { num, preflight, withUser } from "@/lib/mobile-api";

export const OPTIONS = preflight;

const ch = (c: ChannelMonth) => ({ sales: num(c.sales), margin: c.costedSales.isZero() ? null : num(c.margin), pending: num(c.pendingSales), complete: c.complete, dayEnds: c.dayEnds });

/** Monthly Sales & Margin for the app: ?month=YYYY-MM (latest shown) &months=6|12|24. Latest month first. */
export const GET = withUser(async (req) => {
  const sp = new URL(req.url).searchParams;
  const month = isMonthStr(sp.get("month")) ? sp.get("month")! : todayStr().slice(0, 7);
  const months = parseMonths(sp.get("months"));
  const [rows, options] = await Promise.all([monthlySales(month, months), monthOptions()]);
  const t = monthsTotal(rows);
  return {
    month,
    months,
    options: options.map((m) => ({ value: m, label: monthLabel(m) })),
    rows: rows.map((r) => ({ month: r.month, label: r.label, retail: ch(r.retail), wholesale: ch(r.wholesale), total: ch(r.total), marginPct: r.marginPct ? num(r.marginPct) : null })),
    total: { retail: ch(t.retail), wholesale: ch(t.wholesale), total: ch(t.total), marginPct: t.marginPct ? num(t.marginPct) : null },
  };
});
