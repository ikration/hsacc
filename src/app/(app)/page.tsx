import Link from "next/link";
import { db } from "@/lib/db";
import { closingView, accountBalances, partyBalances, stockPosition, dailySummary } from "@/lib/ledger";
import { PageHead, Stat, Card, LinkButton, Notice } from "@/components/ui";
import { fmtMoney, fmtQty, fmtPct, D, Decimal } from "@/lib/num";
import { marginPct } from "@/lib/costing";
import { todayStr, monthStart, addDays, fmtDate, fmtDateLong, fromDate } from "@/lib/dates";

const TYPE = { PURCHASE: ["Purchase", "/purchases"], RECEIPT: ["Receipt", "/money"], PAYMENT: ["Payment", "/money"], EXPENSE: ["Expense", "/expenses"], TRANSFER: ["Transfer", "/accounts/transfer"], ADJUSTMENT: ["Adjustment", "/stock/adjust"], OPENING_STOCK: ["Opening stock", "/stock/adjust"] } as const;

export default async function Dashboard() {
  const today = todayStr();
  const ms = monthStart(today);
  const fromD = addDays(today, -13) < ms ? addDays(today, -13) : ms;
  const [tv, days, accts, parties, stock, recent, open, counts] = await Promise.all([
    closingView(today),
    dailySummary(fromD, today),
    accountBalances(),
    partyBalances(),
    stockPosition(today),
    db.voucher.findMany({ orderBy: { id: "desc" }, take: 8, include: { party: { select: { name: true } } } }),
    db.dayClosing.findMany({ where: { status: "OPEN", date: { lt: new Date(today + "T00:00:00Z") } }, orderBy: { date: "asc" }, take: 5 }),
    Promise.all([db.product.count(), db.party.count(), db.account.count()]),
  ]);
  const month = days.filter((r) => r.date >= ms);
  const m = month.reduce((a, r) => ({ sales: a.sales.plus(r.sales), profit: a.profit.plus(r.profit), purchases: a.purchases.plus(r.purchases), expenses: a.expenses.plus(r.expenses) }), { sales: D(0), profit: D(0), purchases: D(0), expenses: D(0) });
  const cash = accts.filter((a) => a.account.type === "CASH").reduce((x, a) => x.plus(a.balance), D(0));
  const bank = accts.filter((a) => a.account.type !== "CASH").reduce((x, a) => x.plus(a.balance), D(0));
  const recv = parties.filter((p) => p.balance.gt(0) && p.party.type !== "SUPPLIER");
  const pay = parties.filter((p) => p.balance.lt(0));
  const adv = parties.filter((p) => p.balance.gt(0) && p.party.type === "SUPPLIER");
  const sumB = (xs: typeof parties) => xs.reduce((a, p) => a.plus(p.balance.abs()), D(0));
  const low = stock.filter((s) => s.low || s.negative);
  const stockValue = stock.reduce((a, s) => a.plus(s.value), D(0));
  const last7 = days.filter((r) => r.date >= addDays(today, -13)).filter((r) => r.sales.gt(0)).slice(0, 7).reverse();
  const max = last7.reduce((a, r) => (r.sales.gt(a) ? r.sales : a), D(1));

  return (
    <>
      <PageHead
        title={fmtDateLong(today)}
        sub={<>Today&apos;s closing is <Link className="text-navy underline" href={`/closing/${today}`}>{tv.status === "CLOSED" ? "closed" : "open"}</Link></>}
        actions={<><LinkButton href={`/closing/${today}`} kind="brand">Daily closing</LinkButton><LinkButton href="/purchases/new">+ Purchase</LinkButton><LinkButton href="/money/new?type=PAYMENT">+ Payment / Receipt</LinkButton><LinkButton href="/expenses/new">+ Expense</LinkButton></>}
      />
      {counts[0] === 0 && <Notice tone="info">Getting started: add <Link className="underline" href="/settings">accounts</Link>, <Link className="underline" href="/stock/products/new">products</Link> and <Link className="underline" href="/parties/new">customers & suppliers</Link>, then enter <Link className="underline" href="/stock/adjust/new?type=OPENING_STOCK">opening stock</Link>.</Notice>}
      {open.length > 0 && <Notice tone="info">Days still open: {open.map((o) => <Link key={o.id} className="mr-2 underline" href={`/closing/${fromDate(o.date)}`}>{fmtDate(o.date)}</Link>)}</Notice>}

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
        <Stat label="Retail sales today" value={fmtMoney(tv.totals.retail.sales)} sub={`profit ${fmtMoney(tv.totals.retail.profit)} (${fmtPct(marginPct(tv.totals.retail.profit, tv.totals.retail.sales))})`} tone="tint" href={`/closing/${today}`} />
        <Stat label="Wholesale sales today" value={fmtMoney(tv.totals.wholesale.sales)} sub={`profit ${fmtMoney(tv.totals.wholesale.profit)} (${fmtPct(marginPct(tv.totals.wholesale.profit, tv.totals.wholesale.sales))})`} tone="tint" href={`/closing/${today}`} />
        <Stat label="Cash in hand" value={fmtMoney(cash)} sub={`Bank + UPI ${fmtMoney(bank)}`} href="/accounts" />
        <Stat label="To receive" value={fmtMoney(sumB(recv))} sub={`${recv.length} customers`} tone="good" href="/parties?type=CUSTOMER&due=1" />
        <Stat label="To pay" value={fmtMoney(sumB(pay))} sub={`advances given ${fmtMoney(sumB(adv))}`} tone="bad" href="/parties?type=SUPPLIER&due=1" />
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-5">
        <Stat label="Sales this month" value={fmtMoney(m.sales)} />
        <Stat label="Gross profit this month" value={fmtMoney(m.profit)} sub={fmtPct(marginPct(m.profit, m.sales)) + " margin"} />
        <Stat label="Expenses this month" value={fmtMoney(m.expenses)} />
        <Stat label="Net profit this month" value={fmtMoney(m.profit.minus(m.expenses))} tone={m.profit.minus(m.expenses).isNegative() ? "bad" : "good"} href="/reports?tab=monthly" />
        <Stat label="Stock value" value={fmtMoney(stockValue)} sub={`purchases this month ${fmtMoney(m.purchases)}`} href="/stock" />
      </div>

      <div className="mt-4 grid gap-3 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card>
          <h2 className="mb-2 font-semibold">Recent sales days</h2>
          {last7.length === 0 ? <p className="text-sm text-mute">No sales entered yet.</p> : (
            <div className="space-y-1.5">
              {last7.map((r) => (
                <Link key={r.date} href={`/closing/${r.date}`} className="grid grid-cols-[64px_minmax(0,1fr)_96px] items-center gap-2 text-[13px]">
                  <span className="num">{fmtDate(r.date)}</span>
                  <span className="h-3.5 rounded bg-navy" style={{ width: `${r.sales.div(max).times(100).toFixed(1)}%` }}>
                    <span className="block h-full rounded-l bg-brand" style={{ width: `${r.sales.isZero() ? 0 : Decimal.max(r.profit, 0).div(r.sales).times(100).toFixed(1)}%` }} />
                  </span>
                  <span className="num text-right">{fmtMoney(r.sales, { decimals: false })}</span>
                </Link>
              ))}
              <div className="pt-1 text-xs text-mute"><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-brand" />Profit <span className="ml-3 mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-navy" />Rest of sales</div>
            </div>
          )}
        </Card>
        <Card>
          <h2 className="mb-2 font-semibold">Low stock</h2>
          {low.length === 0 ? <p className="text-sm text-mute">Nothing low.</p> : (
            <ul className="text-sm">
              {low.slice(0, 8).map((s) => (
                <li key={s.product.id} className="flex justify-between border-b border-line py-1.5">
                  <Link href={`/stock/products/${s.product.id}`} className="text-navy">{s.product.name}</Link>
                  <span className={`num ${s.negative ? "font-semibold text-bad" : ""}`}>{fmtQty(s.qty)} {s.product.unit}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card className="mt-3">
        <h2 className="mb-2 font-semibold">Recent entries</h2>
        <ul className="text-sm">
          {recent.map((v) => {
            const [label, base] = TYPE[v.type];
            return (
              <li key={v.id} className={`flex flex-wrap justify-between gap-2 border-b border-line py-1.5 ${v.status === "CANCELLED" ? "text-mute line-through" : ""}`}>
                <span><span className="num text-mute">{fmtDate(v.date)}</span> <Link className="font-medium text-navy" href={`${base}/${v.id}`}>{v.number}</Link> {label}{v.party ? ` · ${v.party.name}` : ""}</span>
                <span className="num">{fmtMoney(v.amount)}</span>
              </li>
            );
          })}
          {recent.length === 0 && <li className="text-mute">No entries yet.</li>}
        </ul>
      </Card>
    </>
  );
}
