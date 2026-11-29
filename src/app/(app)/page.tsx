import Link from "next/link";
import { db } from "@/lib/db";
import { accountBalances, partyBalances, salesSummary } from "@/lib/ledger";
import { groupStockValues, totalStockValue } from "@/lib/group-stock";
import { ensureStock } from "@/lib/stock";
import { buckets, cashFlow, parseRange, RANGES, salesByGroup, salesTrend } from "@/lib/dashboard";
import { Card, LinkButton, Notice, PageHead, btnBrand } from "@/components/ui";
import { Bars, C, ChartCard, Columns, Donut, Figure, Legend, fmtShort } from "@/components/charts";
import { DailyReportButton } from "@/components/daily-report-button";
import { D, fmtMoney, fmtPct, sum, ZERO } from "@/lib/num";
import { marginPct } from "@/lib/costing";
import { fmtDate, fmtDateLong, toDate, todayStr } from "@/lib/dates";

const TYPE = { SALE: ["Sale", "/sales"], PURCHASE: ["Purchase", "/purchases"], RECEIPT: ["Receipt", "/money"], PAYMENT: ["Payment", "/money"], EXPENSE: ["Expense", "/expenses"], TRANSFER: ["Transfer", "/accounts/transfer"], ADJUSTMENT: ["Adjustment", "/stock/adjust"], OPENING_STOCK: ["Opening stock", "/stock/adjust"] } as const;

export default async function Dashboard({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const days = parseRange(sp.days);
  const today = todayStr();
  const day = toDate(today);
  const bs = buckets(today, days);
  const from = bs[0].from;
  await ensureStock();
  const [sales, money, accts, parties, stock, recent, products, trend, flow, groups] = await Promise.all([
    salesSummary(today, today),
    db.voucher.groupBy({ by: ["type"], where: { date: day, status: "ACTIVE", type: { in: ["RECEIPT", "PAYMENT", "EXPENSE", "PURCHASE"] } }, _sum: { amount: true, paidAmount: true } }),
    accountBalances(),
    partyBalances(),
    groupStockValues(today),
    db.voucher.findMany({ orderBy: { id: "desc" }, take: 8, select: { id: true, number: true, type: true, date: true, amount: true, status: true, party: { select: { name: true } } } }),
    db.product.count(),
    salesTrend(bs),
    cashFlow(bs),
    salesByGroup(from, today),
  ]);
  const sumOf = (t: string, k: "amount" | "paidAmount" = "amount") => D(money.find((m) => m.type === t)?._sum[k] ?? 0);
  const receipts = sumOf("RECEIPT");
  const supplierPaid = sumOf("PAYMENT").plus(sumOf("PURCHASE", "paidAmount"));
  const expenses = sumOf("EXPENSE");
  const cash = accts.filter((a) => a.account.type === "CASH").reduce((x, a) => x.plus(a.balance), ZERO);
  const bank = accts.filter((a) => a.account.type !== "CASH").reduce((x, a) => x.plus(a.balance), ZERO);
  const owing = parties.filter((p) => p.balance.gt(0) && p.party.type !== "SUPPLIER").sort((a, b) => b.balance.comparedTo(a.balance));
  const owed = parties.filter((p) => p.balance.lt(0)).sort((a, b) => a.balance.comparedTo(b.balance));
  const custOut = sum(owing.map((p) => p.balance));
  const suppOut = sum(owed.map((p) => p.balance.abs()));
  const stockValue = totalStockValue(stock);

  const retailP = sum(trend.map((t) => t.retail));
  const wholesaleP = sum(trend.map((t) => t.wholesale));
  const salesP = retailP.plus(wholesaleP);
  const profitP = sum(trend.map((t) => t.profit));
  const inP = sum(flow.map((f) => f.cashIn.plus(f.bankIn)));
  const outP = sum(flow.map((f) => f.cashOut.plus(f.bankOut)));
  const netP = inP.minus(outP);
  const period = days === 7 ? "last 7 days" : days === 30 ? "last 30 days" : "last 3 months, by week";

  const topGroups = groups.length > 8 ? groups.slice(0, 7) : groups.slice();
  if (groups.length > 8) {
    const rest = groups.slice(7);
    topGroups.push({ name: `Other (${rest.length} groups)`, sales: sum(rest.map((g) => g.sales)), profit: sum(rest.map((g) => g.profit)) });
  }
  const holdMax = Math.max(1, ...[cash, bank, stockValue, custOut, suppOut].map((v) => v.toNumber()));

  return (
    <>
      <PageHead title="Dashboard" sub={fmtDateLong(today)} actions={<DailyReportButton today={today} className={`${btnBrand} min-h-11 px-5 text-base`} />} />
      {products === 0 && accts.length === 0 && (
        <Notice tone="info">No records available yet. Start by adding your <Link className="underline" href="/settings">cash and bank accounts</Link>, then record a <Link className="underline" href="/purchases/new">purchase</Link> or <Link className="underline" href="/sales/new?type=retail">sale</Link>.</Notice>
      )}

      <div className="no-print mb-4 flex flex-wrap gap-2">
        <LinkButton href="/sales/new?type=retail" kind="brand">+ New Retail Sale</LinkButton>
        <LinkButton href="/sales/new?type=wholesale" kind="primary">+ New Wholesale Sale</LinkButton>
        <LinkButton href="/money/new?type=RECEIPT">Receive Payment</LinkButton>
        <LinkButton href="/money/new?type=PAYMENT">Supplier Payment</LinkButton>
        <LinkButton href="/purchases/new">Add Purchase</LinkButton>
        <LinkButton href="/expenses/new">Add Expense</LinkButton>
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        <ChartCard title="Today" sub="How today's sales were paid">
          <div className="flex items-center gap-4">
            <Donut
              parts={[
                { name: "Cash", value: sales.cash, color: C.cash },
                { name: "Bank / UPI", value: sales.bank, color: C.bank },
                { name: "Credit", value: sales.credit.plus(sales.unlinked), color: C.credit },
              ]}
              center={
                <>
                  <span className="text-[11px] text-mute">Sales</span>
                  <span className="num text-base font-semibold">{fmtShort(sales.total)}</span>
                </>
              }
            />
            <div className="min-w-0 flex-1 space-y-1 text-[13px]">
              {[
                ["Cash", sales.cash, C.cash],
                ["Bank / UPI", sales.bank, C.bank],
                ["Credit", sales.credit.plus(sales.unlinked), C.credit],
              ].map(([l, v, c]) => (
                <div key={l as string} className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-mute"><span className="inline-block size-2.5 rounded-sm" style={{ background: c as string }} />{l as string}</span>
                  <span className="num">{fmtMoney(v as typeof ZERO)}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-line pt-3 text-[13px]">
            <TodayRow label="Retail" value={sales.retail} href={`/sales?channel=RETAIL&from=${today}&to=${today}`} />
            <TodayRow label="Wholesale" value={sales.wholesale} href={`/sales?channel=WHOLESALE&from=${today}&to=${today}`} />
            <TodayRow label={`Gross profit (${fmtPct(marginPct(sales.profit, sales.total))})`} value={sales.profit} tone={sales.profit.isNegative() ? "bad" : "good"} />
            <TodayRow label="Receipts" value={receipts} href={`/receipts?from=${today}&to=${today}`} />
            <TodayRow label="Supplier paid" value={supplierPaid} href={`/payments?from=${today}&to=${today}`} />
            <TodayRow label="Expenses" value={expenses} href={`/expenses?from=${today}&to=${today}`} />
          </div>
          {sales.unlinked.gt(0) && <p className="mt-2 text-[12px] text-mute">{fmtMoney(sales.unlinked)} of day totals not posted to cash/bank (shown as credit).</p>}
        </ChartCard>

        <ChartCard
          className="lg:col-span-2"
          title="Sales trend"
          sub={`Retail and wholesale, ${period}`}
          right={
            <nav className="no-print flex rounded-lg border border-line p-0.5 text-[13px]">
              {Object.entries(RANGES).map(([k, l]) => (
                <Link key={k} href={k === "30" ? "/" : `/?days=${k}`} scroll={false} className={`rounded-md px-2.5 py-1 ${String(days) === k ? "bg-navy font-medium text-white" : "text-mute hover:bg-tint"}`}>
                  {l}
                </Link>
              ))}
            </nav>
          }
        >
          <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Figure label="Total sales" value={fmtMoney(salesP)} />
            <Figure label="Retail" value={fmtMoney(retailP)} color={C.retail} />
            <Figure label="Wholesale" value={fmtMoney(wholesaleP)} color={C.wholesale} />
            <Figure label={`Gross profit · ${fmtPct(marginPct(profitP, salesP))}`} value={fmtMoney(profitP)} tone={profitP.isNegative() ? "bad" : "good"} />
          </div>
          <Columns
            empty="No sales in this period yet"
            cols={trend.map((t) => ({
              label: t.label,
              up: [
                { name: "Retail", value: t.retail, color: C.retail },
                { name: "Wholesale", value: t.wholesale, color: C.wholesale },
              ],
              extra: [{ name: "Gross profit", value: t.profit }],
            }))}
          />
          <div className="mt-2"><Legend items={[{ label: "Retail", color: C.retail }, { label: "Wholesale", color: C.wholesale }]} /></div>
        </ChartCard>

        <ChartCard className="lg:col-span-2" title="Cash flow" sub={`Money in (above the line) and out (below), ${period}. Transfers between your accounts are left out.`}>
          <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Figure label="Money in" value={fmtMoney(inP)} />
            <Figure label="Money out" value={fmtMoney(outP)} />
            <Figure label="Net" value={fmtMoney(netP)} tone={netP.isNegative() ? "bad" : "good"} />
          </div>
          <Columns
            empty="No money in or out in this period yet"
            cols={flow.map((f) => ({
              label: f.label,
              up: [
                { name: "Cash in", value: f.cashIn, color: C.cash },
                { name: "Bank / UPI in", value: f.bankIn, color: C.bank },
              ],
              down: [
                { name: "Cash out", value: f.cashOut, color: C.cash },
                { name: "Bank / UPI out", value: f.bankOut, color: C.bank },
              ],
            }))}
          />
          <div className="mt-2"><Legend items={[{ label: "Cash", color: C.cash }, { label: "Bank / UPI", color: C.bank }]} /></div>
        </ChartCard>

        <ChartCard title="Balances now" sub="On one scale, so you can compare">
          <Bars
            empty=""
            max={holdMax}
            rows={[
              { label: "Cash", value: cash, color: C.cash, href: "/accounts" },
              { label: "Bank / UPI", value: bank, color: C.bank, href: "/accounts" },
              { label: "Stock (at cost)", value: stockValue, color: C.retail, href: "/stock" },
              { label: "Customers owe you", value: custOut, color: C.wholesale, href: "/customers?due=1" },
              { label: "You owe suppliers", value: suppOut, color: C.credit, href: "/suppliers?due=1" },
            ]}
          />
        </ChartCard>

        <ChartCard className="lg:col-span-2" title="Sales and profit by group" sub={`${period.replace(", by week", "")}; margin % on the right`}>
          <Bars
            empty="No sales in this period yet"
            rows={topGroups.map((g) => ({
              label: g.name,
              value: g.sales,
              color: "#c9d9ea",
              note: fmtPct(marginPct(g.profit, g.sales)),
              inner: { name: "Gross profit", value: g.profit, color: C.wholesale },
            }))}
          />
          {topGroups.length > 0 && <div className="mt-3"><Legend items={[{ label: "Sales", color: "#c9d9ea" }, { label: "Gross profit", color: C.wholesale }]} /></div>}
        </ChartCard>

        <ChartCard title="Who owes whom" sub="Largest balances">
          <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-mute">Customers owe you · {fmtMoney(custOut)}</h3>
          <Bars empty="Nothing outstanding" rows={owing.slice(0, 5).map((p) => ({ label: p.party.name, value: p.balance, color: C.wholesale, href: `/parties/${p.party.id}` }))} />
          <h3 className="mb-2 mt-4 text-[12px] font-semibold uppercase tracking-wide text-mute">You owe suppliers · {fmtMoney(suppOut)}</h3>
          <Bars empty="Nothing outstanding" rows={owed.slice(0, 5).map((p) => ({ label: p.party.name, value: p.balance.abs(), color: C.retail, href: `/parties/${p.party.id}` }))} />
        </ChartCard>
      </div>

      <Card className="mt-3">
        <h2 className="mb-2 font-semibold">Recent entries</h2>
        {recent.length === 0 ? (
          <p className="text-sm text-mute">No records available yet. Add your first record using the buttons above.</p>
        ) : (
          <ul className="text-sm">
            {recent.map((v) => {
              const [label, base] = TYPE[v.type];
              return (
                <li key={v.id} className={`flex flex-wrap justify-between gap-2 border-b border-line py-1.5 last:border-0 ${v.status === "CANCELLED" ? "text-mute line-through" : ""}`}>
                  <span><span className="num text-mute">{fmtDate(v.date)}</span> <Link className="font-medium text-navy" href={`${base}/${v.id}`}>{v.number}</Link> {label}{v.party ? ` · ${v.party.name}` : ""}</span>
                  <span className="num">{fmtMoney(v.amount)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </>
  );
}

function TodayRow({ label, value, href, tone }: { label: string; value: typeof ZERO; href?: string; tone?: "good" | "bad" }) {
  const inner = (
    <>
      <div className="text-mute">{label}</div>
      <div className={`num font-semibold ${tone === "good" ? "text-good" : tone === "bad" ? "text-bad" : ""}`}>{fmtMoney(value)}</div>
    </>
  );
  return href ? <Link href={href} className="block rounded-md hover:bg-bg">{inner}</Link> : <div>{inner}</div>;
}
