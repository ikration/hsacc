// Monthly Sales & Margin report screen: month selector only (no day dates), a retail vs wholesale
// chart, and the table month by month (latest first). Same figures as the PDF and Excel export.
import Link from "next/link";
import { monthlySales, monthsTotal, monthOptions, monthLabel, monthShort, MONTH_COUNTS, type ChannelMonth, type MonthRow } from "@/lib/monthly-sales";
import { fmtMoney } from "@/lib/num";
import { C, ChartCard, Donut, Figure, Legend, PairColumns, fmtShort } from "./charts";
import { MonthPicker } from "./month-picker";
import { ExportPdfButton } from "./export-pdf-button";
import { LinkButton, Table } from "./ui";

const th = "px-3 py-2 font-medium";
const MarginCell = ({ c }: { c: ChannelMonth }) => {
  if (c.sales.isZero()) return <span className="text-mute">–</span>;
  if (c.costedSales.isZero()) return <span className="text-[12.5px] font-medium text-amber-700">Cost pending</span>;
  return (
    <span>
      <span className={c.margin.isNegative() ? "text-bad" : ""}>{fmtMoney(c.margin)}</span>
      {!c.complete && <span className="block text-[11.5px] font-medium text-amber-700" title={`${fmtMoney(c.pendingSales)} of sales have no cost entered`}>incomplete</span>}
    </span>
  );
};

export async function MonthlySalesView({ month, months }: { month: string; months: number }) {
  const [rows, opts] = await Promise.all([monthlySales(month, months), monthOptions()]);
  const t = monthsTotal(rows);
  const sel = rows[0];
  const qs = `month=${month}&months=${months}`;
  const pctText = (r: Pick<MonthRow, "marginPct" | "costedMarginPct" | "total">) => (r.total.sales.isZero() ? "–" : r.marginPct ? `${r.marginPct.toFixed(1)}%` : r.total.costedSales.isZero() ? "–" : "incomplete");
  return (
    <>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <MonthPicker base="/reports?tab=salesmonthly" month={month} months={months} counts={[...MONTH_COUNTS]} options={(opts.includes(month) ? opts : [month, ...opts]).map((m) => ({ value: m, label: monthLabel(m) }))} />
        <div className="no-print flex flex-wrap gap-2">
          <ExportPdfButton href={`/api/pdf?doc=salesmonthly&${qs}`} label="Download PDF" />
          <LinkButton href={`/api/export?report=salesmonthly&${qs}`}>Excel</LinkButton>
        </div>
      </div>

      <div className="mb-3 grid gap-3 lg:grid-cols-3">
        <ChartCard className="lg:col-span-2" title="Retail vs wholesale sales" sub={`${monthLabel(rows[rows.length - 1].month)} to ${monthLabel(month)} · tap a month to select it`} right={<Legend items={[{ label: "Retail", color: C.retail }, { label: "Wholesale", color: C.wholesale }]} />}>
          <PairColumns
            empty="No sales in these months yet"
            cols={[...rows].reverse().map((r) => ({
              label: monthShort(r.month).replace(" 20", " '"),
              href: `/reports?tab=salesmonthly&month=${r.month}&months=${months}`,
              active: r.month === month,
              note: r.total.complete ? undefined : "margin incomplete",
              bars: [
                { name: "Retail", value: r.retail.sales, color: C.retail },
                { name: "Wholesale", value: r.wholesale.sales, color: C.wholesale },
              ],
            }))}
          />
        </ChartCard>
        <ChartCard title={monthLabel(month)} sub="Retail and wholesale share">
          <div className="flex items-center gap-4">
            <Donut
              size={120}
              parts={[
                { name: "Retail", value: sel.retail.sales, color: C.retail },
                { name: "Wholesale", value: sel.wholesale.sales, color: C.wholesale },
              ]}
              center={
                <>
                  <span className="text-[11px] text-mute">Total</span>
                  <span className="num text-[15px] font-semibold">{fmtShort(sel.total.sales)}</span>
                </>
              }
            />
            <div className="grid min-w-0 flex-1 gap-2">
              <Figure label="Retail sales" value={fmtMoney(sel.retail.sales)} color={C.retail} />
              <Figure label="Wholesale sales" value={fmtMoney(sel.wholesale.sales)} color={C.wholesale} />
            </div>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2 border-t border-line pt-3">
            <Figure label="Retail margin" value={sel.retail.costedSales.isZero() ? "–" : fmtShort(sel.retail.margin)} />
            <Figure label="Wholesale margin" value={sel.wholesale.costedSales.isZero() ? "–" : fmtShort(sel.wholesale.margin)} />
            <Figure label={`Total · ${pctText(sel)}`} value={sel.total.costedSales.isZero() ? "–" : fmtShort(sel.total.margin)} tone={sel.total.complete ? "good" : undefined} />
          </div>
          {!sel.total.complete && !sel.total.sales.isZero() && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-[12.5px] text-amber-800">Margin incomplete: {fmtMoney(sel.total.pendingSales)} of {monthLabel(month)} sales have no cost entered.</p>}
        </ChartCard>
      </div>

      {!t.total.complete && (
        <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
          Margin incomplete: {fmtMoney(t.total.pendingSales)} of sales in these months have no cost or margin entered (Cost pending). Their margin is not counted, so the margins below are only for sales with a cost. Margin % shows only for months where every sale has a cost.{" "}
          <Link className="font-semibold underline" href="/reports?tab=profit&cost=pending">See the sales without cost</Link>
        </div>
      )}

      <Table
        head={
          <tr>
            <th className={th}>Month</th>
            <th className={`${th} text-right`}>Retail sales</th>
            <th className={`${th} text-right`}>Retail margin</th>
            <th className={`${th} text-right`}>Wholesale sales</th>
            <th className={`${th} text-right`}>Wholesale margin</th>
            <th className={`${th} text-right`}>Total sales</th>
            <th className={`${th} text-right`}>Total margin</th>
            <th className={`${th} text-right`}>Margin %</th>
          </tr>
        }
        foot={
          <tr>
            <td>Total ({months} months)</td>
            <td className="num text-right">{fmtMoney(t.retail.sales)}</td>
            <td className="num text-right"><MarginCell c={t.retail} /></td>
            <td className="num text-right">{fmtMoney(t.wholesale.sales)}</td>
            <td className="num text-right"><MarginCell c={t.wholesale} /></td>
            <td className="num text-right">{fmtMoney(t.total.sales)}</td>
            <td className="num text-right"><MarginCell c={t.total} /></td>
            <td className="num text-right">{pctText(t)}</td>
          </tr>
        }
      >
        {rows.map((r) => (
          <tr key={r.month} className={r.month === month ? "bg-tint/50" : ""}>
            <td className="whitespace-nowrap font-medium">
              <Link className="text-navy" href={`/sales?from=${r.month}-01&to=${r.month}-${new Date(Date.UTC(Number(r.month.slice(0, 4)), Number(r.month.slice(5, 7)), 0)).getUTCDate()}`}>{r.label}</Link>
            </td>
            <td className="num text-right">{fmtMoney(r.retail.sales)}</td>
            <td className="num text-right"><MarginCell c={r.retail} /></td>
            <td className="num text-right">{fmtMoney(r.wholesale.sales)}</td>
            <td className="num text-right"><MarginCell c={r.wholesale} /></td>
            <td className="num text-right font-semibold">{fmtMoney(r.total.sales)}</td>
            <td className="num text-right"><MarginCell c={r.total} /></td>
            <td className="num text-right">{pctText(r)}</td>
          </tr>
        ))}
      </Table>
      <p className="mt-2 text-sm text-mute">
        Sales are every active retail or wholesale sale dated in the month: day-end totals and invoices. Margin = sales − the cost (or margin) entered. Sales without a cost are <b>Cost pending</b>: counted in sales, never as profit. Retail and wholesale day-end PDFs for one month: {" "}
        <a className="text-navy underline" href={`/api/pdf?doc=dayend&channel=RETAIL&month=${month}`}>retail</a> · <a className="text-navy underline" href={`/api/pdf?doc=dayend&channel=WHOLESALE&month=${month}`}>wholesale</a>.
      </p>
    </>
  );
}
