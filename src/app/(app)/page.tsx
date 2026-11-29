import Link from "next/link";
import { db } from "@/lib/db";
import { accountBalances, partyBalances, salesSummary } from "@/lib/ledger";
import { groupStockValues, totalStockValue } from "@/lib/group-stock";
import { PageHead, Stat, Card, LinkButton, Notice, btnBrand } from "@/components/ui";
import { DailyReportButton } from "@/components/daily-report-button";
import { fmtMoney, fmtPct, D, ZERO } from "@/lib/num";
import { marginPct } from "@/lib/costing";
import { todayStr, toDate, fmtDate, fmtDateLong } from "@/lib/dates";

const TYPE = { SALE: ["Sale", "/sales"], PURCHASE: ["Purchase", "/purchases"], RECEIPT: ["Receipt", "/money"], PAYMENT: ["Payment", "/money"], EXPENSE: ["Expense", "/expenses"], TRANSFER: ["Transfer", "/accounts/transfer"], ADJUSTMENT: ["Adjustment", "/stock/adjust"], OPENING_STOCK: ["Opening stock", "/stock/adjust"] } as const;

export default async function Dashboard() {
  const today = todayStr();
  const day = toDate(today);
  const [sales, money, accts, parties, stock, recent, products] = await Promise.all([
    salesSummary(today, today),
    db.voucher.groupBy({ by: ["type"], where: { date: day, status: "ACTIVE", type: { in: ["RECEIPT", "PAYMENT", "EXPENSE", "PURCHASE"] } }, _sum: { amount: true, paidAmount: true } }),
    accountBalances(),
    partyBalances(),
    groupStockValues(today),
    db.voucher.findMany({ orderBy: { id: "desc" }, take: 8, select: { id: true, number: true, type: true, date: true, amount: true, status: true, party: { select: { name: true } } } }),
    db.product.count(),
  ]);
  const sumOf = (t: string, k: "amount" | "paidAmount" = "amount") => D(money.find((m) => m.type === t)?._sum[k] ?? 0);
  const receipts = sumOf("RECEIPT");
  const supplierPaid = sumOf("PAYMENT").plus(sumOf("PURCHASE", "paidAmount"));
  const expenses = sumOf("EXPENSE");
  const cash = accts.filter((a) => a.account.type === "CASH").reduce((x, a) => x.plus(a.balance), ZERO);
  const bank = accts.filter((a) => a.account.type !== "CASH").reduce((x, a) => x.plus(a.balance), ZERO);
  const custOut = parties.filter((p) => p.balance.gt(0) && p.party.type !== "SUPPLIER").reduce((a, p) => a.plus(p.balance), ZERO);
  const suppOut = parties.filter((p) => p.balance.lt(0)).reduce((a, p) => a.plus(p.balance.abs()), ZERO);
  const stockValue = totalStockValue(stock);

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

      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-mute">Today</h2>
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
        <Stat label="Retail sales" value={fmtMoney(sales.retail)} tone="tint" href={`/sales?channel=RETAIL&from=${today}&to=${today}`} />
        <Stat label="Wholesale sales" value={fmtMoney(sales.wholesale)} tone="tint" href={`/sales?channel=WHOLESALE&from=${today}&to=${today}`} />
        <Stat label="Payment receipts" value={fmtMoney(receipts)} href={`/receipts?from=${today}&to=${today}`} />
        <Stat label="Supplier payments" value={fmtMoney(supplierPaid)} href={`/payments?from=${today}&to=${today}`} />
        <Stat label="Expenses" value={fmtMoney(expenses)} href={`/expenses?from=${today}&to=${today}`} />
      </div>
      <div className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-5">
        <Stat label="Total sales" value={fmtMoney(sales.total)} sub={`gross profit ${fmtMoney(sales.profit)} (${fmtPct(marginPct(sales.profit, sales.total))})`} />
        <Stat label="Cash sales" value={fmtMoney(sales.cash)} />
        <Stat label="Bank / UPI sales" value={fmtMoney(sales.bank)} />
        <Stat label="Credit sales" value={fmtMoney(sales.credit)} sub={sales.unlinked.gt(0) ? `${fmtMoney(sales.unlinked)} day totals not posted to cash/bank` : undefined} />
        <Stat label="Gross profit" value={fmtMoney(sales.profit)} tone={sales.profit.isNegative() ? "bad" : "good"} />
      </div>

      <h2 className="mt-5 mb-2 text-sm font-semibold uppercase tracking-wide text-mute">Balances now</h2>
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
        <Stat label="Cash balance" value={fmtMoney(cash)} href="/accounts" />
        <Stat label="Bank balance" value={fmtMoney(bank)} sub="bank + UPI" href="/accounts" />
        <Stat label="Customer outstanding" value={fmtMoney(custOut)} tone="good" href="/customers?due=1" />
        <Stat label="Supplier outstanding" value={fmtMoney(suppOut)} tone="bad" href="/suppliers?due=1" />
        <Stat label="Inventory value" value={fmtMoney(stockValue)} sub="estimated at cost" href="/stock" />
      </div>

      <Card className="mt-4">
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
