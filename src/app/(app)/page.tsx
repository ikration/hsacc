import Link from "next/link";
import { db } from "@/lib/db";
import { accountBalances, partyBalances, partyTotalsOf, salesSummary, stockAlerts, stockPosition } from "@/lib/ledger";
import { groupStockValues, totalStockValue } from "@/lib/group-stock";
import { ensureStock } from "@/lib/stock";
import { buckets, cashFlow, marginAnalytics, parseRange, RANGES, salesByGroup, salesTrend } from "@/lib/dashboard";
import { Notice, Stat, Stats, btnGhost } from "@/components/ui";
import { Icon, type IconName } from "@/components/icons";
import { Bars, C, ChartCard, Columns, Donut, Figure, Legend, PairColumns, fmtShort } from "@/components/charts";
import { MonthPicker } from "@/components/month-picker";
import { isMonthStr, monthLabel, monthOptions, monthShort, monthlySales, type ChannelMonth } from "@/lib/monthly-sales";
import { DailyReportButton } from "@/components/daily-report-button";
import { D, fmtMoney, fmtPct, sum, ZERO } from "@/lib/num";
import { marginPct } from "@/lib/costing";
import { fmtDate, fmtDateLong, toDate, todayStr } from "@/lib/dates";

const QUICK: { href: string; label: string; icon: IconName; c: string }[] = [
  { href: "/sales/new?type=retail", label: "Retail sale", icon: "sales", c: "text-sale bg-blue-50" },
  { href: "/sales/day-end", label: "Retail day-end", icon: "closing", c: "text-sale bg-blue-50" },
  { href: "/sales/wholesale-day-end", label: "Wholesale day-end", icon: "closing", c: "text-sale bg-blue-50" },
  { href: "/sales/new?type=wholesale", label: "Wholesale", icon: "sales", c: "text-sale bg-blue-50" },
  { href: "/purchases/new", label: "Purchase", icon: "purchase", c: "text-purchase bg-violet-50" },
  { href: "/money/new?type=RECEIPT", label: "Receipt", icon: "arrowIn", c: "text-good bg-green-50" },
  { href: "/money/new?type=PAYMENT", label: "Payment", icon: "arrowOut", c: "text-bad bg-orange-50" },
  { href: "/expenses/new", label: "Expense", icon: "expense", c: "text-bad bg-orange-50" },
];
const DOT = { SALE: "bg-sale", PURCHASE: "bg-purchase", RECEIPT: "bg-good", PAYMENT: "bg-bad", EXPENSE: "bg-bad", TRANSFER: "bg-mute", ADJUSTMENT: "bg-mute", OPENING_STOCK: "bg-mute" } as const;
const TYPE = { SALE: ["Sale", "/sales"], PURCHASE: ["Purchase", "/purchases"], RECEIPT: ["Receipt", "/money"], PAYMENT: ["Payment", "/money"], EXPENSE: ["Expense", "/expenses"], TRANSFER: ["Transfer", "/accounts/transfer"], ADJUSTMENT: ["Adjustment", "/stock/adjust"], OPENING_STOCK: ["Opening stock", "/stock/adjust"] } as const;

export default async function Dashboard({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const days = parseRange(sp.days);
  const today = todayStr();
  const day = toDate(today);
  const bs = buckets(today, days);
  const from = bs[0].from;
  await ensureStock();
  const month = isMonthStr(sp.month) ? sp.month : today.slice(0, 7);
  const [sales, money, accts, parties, stock, recent, products, trend, flow, groups, partyRecent, margin, months, monthOpts, items] = await Promise.all([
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
    db.voucher.findMany({ where: { partyId: { not: null }, type: { in: ["SALE", "PURCHASE", "RECEIPT", "PAYMENT"] } }, orderBy: [{ date: "desc" }, { id: "desc" }], take: 6, select: { id: true, number: true, type: true, date: true, amount: true, paidAmount: true, status: true, party: { select: { id: true, name: true } } } }),
    marginAnalytics(bs),
    monthlySales(month, 12),
    monthOptions(),
    stockPosition(today),
  ]);
  const alerts = stockAlerts(items);
  const mSel = months[0];
  const mMargin = (c: ChannelMonth) => (c.sales.isZero() ? "–" : c.costedSales.isZero() ? "Cost pending" : fmtMoney(c.margin));
  const sumOf = (t: string, k: "amount" | "paidAmount" = "amount") => D(money.find((m) => m.type === t)?._sum[k] ?? 0);
  const receipts = sumOf("RECEIPT");
  const supplierPaid = sumOf("PAYMENT").plus(sumOf("PURCHASE", "paidAmount"));
  const expenses = sumOf("EXPENSE");
  const cash = accts.filter((a) => a.account.type === "CASH").reduce((x, a) => x.plus(a.balance), ZERO);
  const bank = accts.filter((a) => a.account.type !== "CASH").reduce((x, a) => x.plus(a.balance), ZERO);
  // To receive and To pay are kept apart per party (a party can be both); the net is shown separately.
  const owing = parties.filter((p) => p.receive.gt(0)).sort((a, b) => b.receive.comparedTo(a.receive));
  const owed = parties.filter((p) => p.pay.gt(0)).sort((a, b) => b.pay.comparedTo(a.pay));
  const pt = partyTotalsOf(parties);
  const custOut = pt.receive;
  const suppOut = pt.pay;
  const stockValue = totalStockValue(stock);

  const retailP = sum(trend.map((t) => t.retail));
  const wholesaleP = sum(trend.map((t) => t.wholesale));
  const salesP = retailP.plus(wholesaleP);
  const profitP = sum(trend.map((t) => t.profit));
  const costedP = sum(trend.map((t) => t.costedSales));
  const mt = margin.totals;
  const inP = sum(flow.map((f) => f.cashIn.plus(f.bankIn)));
  const outP = sum(flow.map((f) => f.cashOut.plus(f.bankOut)));
  const netP = inP.minus(outP);
  const period = days === 7 ? "last 7 days" : days === 30 ? "last 30 days" : "last 3 months, by week";

  const topGroups = groups.length > 8 ? groups.slice(0, 7) : groups.slice();
  if (groups.length > 8) {
    const rest = groups.slice(7);
    topGroups.push({ name: `Other (${rest.length} groups)`, sales: sum(rest.map((g) => g.sales)), costedSales: sum(rest.map((g) => g.costedSales)), profit: sum(rest.map((g) => g.profit)) });
  }

  const moneyIn = sales.cash.plus(sales.bank).plus(receipts);
  const moneyOut = supplierPaid.plus(expenses);
  const rangeNav = (
    <nav className="no-print inline-flex rounded-[10px] bg-[#eef0f3] p-1 text-[13px]" aria-label="Period">
      {Object.entries(RANGES).map(([k, l]) => (
        <Link key={k} href={k === "30" ? "/" : `/?days=${k}`} scroll={false} className={`rounded-lg px-3 py-1.5 font-medium ${String(days) === k ? "bg-white text-ink shadow-[0_1px_2px_rgba(16,24,40,.12)]" : "text-mute hover:text-ink"}`}>
          {l}
        </Link>
      ))}
    </nav>
  );

  return (
    <>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight md:text-2xl">Home</h1>
          <div className="mt-0.5 text-sm text-mute">{fmtDateLong(today)}</div>
        </div>
        <DailyReportButton today={today} label={<><Icon name="download" className="size-4" />Daily report</>} className={btnGhost} />
      </div>
      {products === 0 && accts.length === 0 && (
        <Notice tone="info">No records yet. Start by adding your <Link className="underline" href="/settings">cash and bank accounts</Link>, then record a <Link className="underline" href="/purchases/new">purchase</Link> or <Link className="underline" href="/sales/new?type=retail">sale</Link>.</Notice>
      )}

      <StockBar low={alerts.low} negative={alerts.negative} />

      {/* one-tap entries (phones use the New button at the top) */}
      <div className="no-print mb-5 hidden grid-cols-4 gap-2 md:grid xl:grid-cols-8">
        {QUICK.map((q) => (
          <Link key={q.href} href={q.href} className="flex items-center gap-2.5 rounded-xl border border-line bg-white px-3 py-2.5 text-sm font-medium transition-colors hover:border-[#d0d5dd] hover:bg-bg">
            <span className={`flex size-8 shrink-0 items-center justify-center rounded-full ${q.c}`}><Icon name={q.icon} className="size-[18px]" /></span>
            {q.label}
          </Link>
        ))}
      </div>

      <h2 className="mb-2 text-[13px] font-semibold text-mute">Today</h2>
      <Stats cols={4}>
        <Stat bare label="Sales" value={fmtMoney(sales.total)} tone="sale" sub={sales.costedSales.isZero() ? (sales.total.isZero() ? "No sales yet" : "Cost pending") : `Profit ${fmtMoney(sales.profit)} · ${fmtPct(marginPct(sales.profit, sales.costedSales))}${sales.pendingSales.gt(0) ? " · part pending" : ""}`} href={`/sales?from=${today}&to=${today}`} />
        <Stat bare label="Money in" value={fmtMoney(moneyIn)} tone="good" sub={`Receipts ${fmtMoney(receipts)}`} href={`/receipts?from=${today}&to=${today}`} />
        <Stat bare label="Money out" value={fmtMoney(moneyOut)} tone="bad" sub={`Expenses ${fmtMoney(expenses)}`} href={`/payments?from=${today}&to=${today}`} />
        <Stat bare label="Purchases" value={fmtMoney(sumOf("PURCHASE"))} tone="purchase" sub={`Paid ${fmtMoney(sumOf("PURCHASE", "paidAmount"))}`} href={`/purchases?from=${today}&to=${today}`} />
      </Stats>

      <h2 className="mb-2 text-[13px] font-semibold text-mute">Right now</h2>
      <Stats cols={5}>
        <Stat bare label="Cash in hand" value={fmtMoney(cash)} href="/accounts" />
        <Stat bare label="In bank / UPI" value={fmtMoney(bank)} href="/accounts" />
        <Stat bare label="Receivable (In)" value={fmtMoney(custOut)} tone="good" href="/parties?show=receivable" />
        <Stat bare label="Payable (Out)" value={fmtMoney(suppOut)} tone="bad" href="/parties?show=payable" />
        <Stat bare label="Stock value" value={fmtMoney(stockValue)} href="/stock" />
      </Stats>

      <div className="mt-6 mb-3 flex flex-wrap items-end justify-between gap-2">
        <h2 className="text-[13px] font-semibold text-mute">Retail &amp; wholesale · by month</h2>
        <MonthPicker base={days === 30 ? "/" : `/?days=${days}`} month={month} options={(monthOpts.includes(month) ? monthOpts : [month, ...monthOpts]).map((m) => ({ value: m, label: monthLabel(m) }))} />
      </div>
      <ChartCard
        title={`${monthLabel(month)} sales`}
        sub="From the retail and wholesale day-end totals and invoices of the month"
        right={<div className="flex flex-wrap items-center gap-3"><Legend items={[{ label: "Retail", color: C.retail }, { label: "Wholesale", color: C.wholesale }]} /><Link href={`/reports?tab=salesmonthly&month=${month}`} className="text-[12.5px] font-medium text-navy">Monthly report</Link></div>}
      >
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
          <div>
            <div className="flex items-center gap-4">
              <Donut
                size={116}
                parts={[
                  { name: "Retail", value: mSel.retail.sales, color: C.retail },
                  { name: "Wholesale", value: mSel.wholesale.sales, color: C.wholesale },
                ]}
                center={<><span className="text-[11px] text-mute">Total</span><span className="num text-[15px] font-semibold">{fmtShort(mSel.total.sales)}</span></>}
              />
              <div className="grid min-w-0 flex-1 gap-2">
                <Figure label="Retail sales" value={fmtMoney(mSel.retail.sales)} color={C.retail} />
                <Figure label="Wholesale sales" value={fmtMoney(mSel.wholesale.sales)} color={C.wholesale} />
                <Figure label="Total sales" value={fmtMoney(mSel.total.sales)} />
              </div>
            </div>
            <div className="mt-4 grid grid-cols-3 gap-2 border-t border-line pt-3">
              <Figure label="Retail margin" value={mMargin(mSel.retail)} />
              <Figure label="Wholesale margin" value={mMargin(mSel.wholesale)} />
              <Figure label={`Total margin${mSel.marginPct ? ` · ${mSel.marginPct.toFixed(1)}%` : ""}`} value={mMargin(mSel.total)} tone="good" />
            </div>
            {!mSel.total.complete && !mSel.total.sales.isZero() && (
              <Link href={`/reports?tab=salesmonthly&month=${month}`} className="mt-3 block rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12.5px] text-amber-800 hover:bg-amber-100">
                Margin incomplete: {fmtMoney(mSel.total.pendingSales)} of {monthLabel(month)} sales have no cost entered, so the margin above is only for the rest.
              </Link>
            )}
          </div>
          <div>
            <div className="mb-2 text-[12.5px] font-medium text-mute">Monthly sales trend · 12 months to {monthShort(month)}</div>
            <PairColumns
              height={170}
              empty="No sales in these months yet"
              cols={[...months].reverse().map((r) => ({
                label: monthShort(r.month).slice(0, 3),
                href: `/?${days === 30 ? "" : `days=${days}&`}month=${r.month}`,
                active: r.month === month,
                note: monthLabel(r.month),
                bars: [
                  { name: "Retail", value: r.retail.sales, color: C.retail },
                  { name: "Wholesale", value: r.wholesale.sales, color: C.wholesale },
                ],
              }))}
            />
          </div>
        </div>
      </ChartCard>

      <div className="mt-6 mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[13px] font-semibold text-mute">Trends · {period}</h2>
        {rangeNav}
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        <ChartCard className="lg:col-span-2" title="Sales">
          <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Figure label="Total" value={fmtMoney(salesP)} />
            <Figure label="Retail" value={fmtMoney(retailP)} color={C.retail} />
            <Figure label="Wholesale" value={fmtMoney(wholesaleP)} color={C.wholesale} />
            <Figure label={`Profit · ${fmtPct(marginPct(profitP, costedP))}`} value={costedP.isZero() ? "–" : fmtMoney(profitP)} tone={profitP.isNegative() ? "bad" : "good"} />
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
        </ChartCard>

        <ChartCard title="Today's sales by payment">
          <div className="flex items-center gap-5">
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
            <div className="min-w-0 flex-1 space-y-2 text-[13px]">
              {[
                ["Cash", sales.cash, C.cash],
                ["Bank / UPI", sales.bank, C.bank],
                ["Credit", sales.credit.plus(sales.unlinked), C.credit],
              ].map(([l, v, c]) => (
                <div key={l as string} className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-mute"><span className="inline-block size-2.5 rounded-sm" style={{ background: c as string }} />{l as string}</span>
                  <span className="num font-medium">{fmtMoney(v as typeof ZERO)}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-line pt-3 text-[13px]">
            <TodayRow label="Retail" value={sales.retail} href={`/sales?channel=RETAIL&from=${today}&to=${today}`} />
            <TodayRow label="Wholesale" value={sales.wholesale} href={`/sales?channel=WHOLESALE&from=${today}&to=${today}`} />
          </div>
        </ChartCard>

        <ChartCard
          className="lg:col-span-3"
          title="Sales margin"
          sub="From the cost price or margin typed on each sale"
          right={<div className="flex flex-wrap items-center gap-3"><Legend items={[{ label: "Cost entered", color: C.cost }, { label: "Gross profit", color: C.profit }, { label: "Cost pending", color: C.pending }]} /><Link href={`/reports?tab=profit&from=${from}&to=${today}`} className="text-[12.5px] font-medium text-navy">Sales profit report</Link></div>}
        >
          {!mt.complete && mt.lines > 0 && (
            <Link href={`/reports?tab=profit&from=${from}&to=${today}&cost=pending`} className="mb-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800 hover:bg-amber-100">
              <span aria-hidden className="font-bold">!</span>
              <span>Profit report incomplete: {mt.salesPending} sale{mt.salesPending === 1 ? "" : "s"} ({fmtMoney(mt.pendingSales)}) have no cost entered. Profit and margin below are for the {fmtMoney(mt.costedSales)} with cost entered. Tap to see them.</span>
            </Link>
          )}
          <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
            <Figure label="Sales revenue" value={fmtMoney(mt.totalSales)} />
            <Figure label="Cost entered" value={mt.costedSales.isZero() ? "–" : fmtMoney(mt.totalCost)} color={C.cost} />
            <Figure label="Gross profit" value={mt.costedSales.isZero() ? "–" : fmtMoney(mt.grossProfit)} color={C.profit} tone={mt.grossProfit.isNegative() ? "bad" : "good"} />
            <Figure label="Profit margin" value={mt.marginPct === null ? "–" : `${mt.marginPct.toFixed(1)}%`} />
            <Figure label={`Cost pending · ${mt.salesPending} sale${mt.salesPending === 1 ? "" : "s"}`} value={fmtMoney(mt.pendingSales)} color={C.pending} />
          </div>
          <Columns
            empty="No sales in this period yet"
            cols={margin.points.map((p) => ({
              label: p.label,
              up: [
                { name: "Cost entered", value: p.cost, color: C.cost },
                { name: "Gross profit", value: p.profit.isNegative() ? ZERO : p.profit, color: C.profit },
                { name: "Cost pending sales", value: p.pendingSales, color: C.pending },
              ],
              extra: [{ name: "Sales", value: p.sales }, ...(p.profit.isNegative() ? [{ name: "Loss", value: p.profit }] : [])],
            }))}
          />
          <p className="mt-2 text-[12px] text-mute">Each bar is the sales: cost entered + gross profit, with sales still waiting for a cost on top.</p>
        </ChartCard>

        <ChartCard className="lg:col-span-2" title="Cash flow" right={<Legend items={[{ label: "In", color: C.inCash }, { label: "Out", color: C.outCash }]} />}>
          <div className="mb-4 grid grid-cols-3 gap-3">
            <Figure label="Money in" value={fmtMoney(inP)} tone="good" />
            <Figure label="Money out" value={fmtMoney(outP)} tone="bad" />
            <Figure label="Net" value={fmtMoney(netP)} />
          </div>
          <Columns
            empty="No money in or out in this period yet"
            cols={flow.map((f) => ({
              label: f.label,
              up: [
                { name: "Cash in", value: f.cashIn, color: C.inCash },
                { name: "Bank / UPI in", value: f.bankIn, color: C.inBank },
              ],
              down: [
                { name: "Cash out", value: f.cashOut, color: C.outCash },
                { name: "Bank / UPI out", value: f.bankOut, color: C.outBank },
              ],
            }))}
          />
          <p className="mt-2 text-[12px] text-mute">Darker: cash · lighter: bank / UPI</p>
        </ChartCard>

        <ChartCard title="Parties" right={<Link href="/parties" className="text-[12.5px] font-medium text-navy">All parties</Link>}>
          <div className="mb-4 grid grid-cols-3 gap-2">
            <Figure label="Receivables" value={fmtShort(custOut)} tone="good" />
            <Figure label="Payables" value={fmtShort(suppOut)} tone="bad" />
            <Figure label={pt.net.gte(0) ? "Net receivable" : "Net payable"} value={fmtShort(pt.net.abs())} />
          </div>
          <h3 className="mb-2 flex justify-between text-[12.5px] font-medium text-mute"><span>Top receivable (In)</span><span className="num text-good">{fmtMoney(custOut)}</span></h3>
          <Bars empty="No receivables" rows={owing.slice(0, 4).map((p) => ({ label: p.party.name, value: p.receive, color: C.inCash, href: `/parties/${p.party.id}` }))} />
          <h3 className="mt-5 mb-2 flex justify-between text-[12.5px] font-medium text-mute"><span>Top payable (Out)</span><span className="num text-bad">{fmtMoney(suppOut)}</span></h3>
          <Bars empty="No payables" rows={owed.slice(0, 4).map((p) => ({ label: p.party.name, value: p.pay, color: C.outCash, href: `/parties/${p.party.id}` }))} />
        </ChartCard>

        <ChartCard className="lg:col-span-2" title="Sales by group" right={topGroups.length > 0 && <Legend items={[{ label: "Sales", color: "#c7d7f5" }, { label: "Profit", color: C.wholesale }]} />}>
          <Bars
            empty="No sales in this period yet"
            rows={topGroups.map((g) => ({
              label: g.name,
              value: g.sales,
              color: "#c7d7f5",
              note: g.costedSales.isZero() ? "cost pending" : fmtPct(marginPct(g.profit, g.costedSales)),
              inner: { name: "Gross profit", value: g.profit, color: C.wholesale },
            }))}
          />
        </ChartCard>

        <ChartCard title="Recent entries">
          {recent.length === 0 ? (
            <p className="text-sm text-mute">Nothing yet.</p>
          ) : (
            <ul className="-my-2 divide-y divide-line text-sm">
              {recent.map((v) => {
                const [label, base] = TYPE[v.type];
                return (
                  <li key={v.id}>
                    <Link href={`${base}/${v.id}`} className={`flex items-center gap-3 py-2.5 ${v.status === "CANCELLED" ? "text-mute line-through" : ""}`}>
                      <span className={`size-2 shrink-0 rounded-full ${DOT[v.type]}`} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{v.party?.name ?? label}</span>
                        <span className="block text-[12px] text-mute">{label} · {v.number} · {fmtDate(v.date)}</span>
                      </span>
                      <span className="num font-semibold">{fmtMoney(v.amount)}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </ChartCard>

        <ChartCard className="lg:col-span-3" title="Recent party transactions" right={<Link href="/parties" className="text-[12.5px] font-medium text-navy">Parties</Link>}>
          {partyRecent.length === 0 ? (
            <p className="text-sm text-mute">No party transactions yet.</p>
          ) : (
            <ul className="-my-2 grid divide-y divide-line text-sm md:grid-cols-2 md:gap-x-6 md:divide-y-0 [&>li]:md:border-b [&>li]:md:border-line">
              {partyRecent.map((v) => {
                const [label] = TYPE[v.type];
                const unpaid = v.type === "SALE" || v.type === "PURCHASE" ? D(v.amount).minus(D(v.paidAmount)) : ZERO;
                return (
                  <li key={v.id}>
                    <Link href={`/parties/${v.party!.id}`} className={`flex items-center gap-3 py-2.5 ${v.status === "CANCELLED" ? "text-mute line-through" : ""}`}>
                      <span className={`size-2 shrink-0 rounded-full ${DOT[v.type]}`} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{v.party!.name}</span>
                        <span className="block text-[12px] text-mute">{label} · {v.number} · {fmtDate(v.date)}{unpaid.gt(0) ? ` · ${fmtMoney(unpaid)} on credit` : ""}</span>
                      </span>
                      <span className={`num font-semibold ${v.type === "RECEIPT" ? "text-good" : v.type === "PAYMENT" ? "text-bad" : ""}`}>{fmtMoney(v.amount)}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </ChartCard>
      </div>
    </>
  );
}

/** Reminder of items low on stock or below zero; not shown when there are none. */
function StockBar({ low, negative }: { low: number; negative: number }) {
  if (!low && !negative) return null;
  return (
    <Link href="/stock?show=low" className={`mb-5 flex items-center gap-3 rounded-xl border px-3.5 py-3 ${negative ? "border-red-200 bg-red-50 text-danger hover:bg-red-100" : "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100"}`}>
      <Icon name="stock" className="size-5 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold">{[negative > 0 && `${negative} below zero`, low > 0 && `${low} low on stock`].filter(Boolean).join(" · ")}</span>
        <span className="block text-[12.5px]">{negative ? "Check the count or add the missing purchase" : "Time to buy these items again"}</span>
      </span>
      <span className="text-[13px] font-medium whitespace-nowrap">See items</span>
    </Link>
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
