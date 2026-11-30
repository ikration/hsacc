import { db } from "@/lib/db";
import { accountBalances, partyBalances, partyTotalsOf, salesSummary } from "@/lib/ledger";
import { groupStockValues, totalStockValue } from "@/lib/group-stock";
import { ensureStock } from "@/lib/stock";
import { buckets, salesTrend } from "@/lib/dashboard";
import { D, ZERO } from "@/lib/num";
import { fromDate, toDate, todayStr } from "@/lib/dates";
import { num, preflight, withUser } from "@/lib/mobile-api";

export const OPTIONS = preflight;

const LABEL = { SALE: "Sale", PURCHASE: "Purchase", RECEIPT: "Receipt", PAYMENT: "Payment", EXPENSE: "Expense", TRANSFER: "Transfer", ADJUSTMENT: "Adjustment", OPENING_STOCK: "Opening stock" } as const;

/**
 * The app's Home screen: today's sales and money in/out, cash and bank now, what is outstanding,
 * stock value, the last 7 days of sales and the latest entries. Read-only; the same figures as the
 * portal's Home page.
 */
export const GET = withUser(async () => {
  const today = todayStr();
  const day = toDate(today);
  await ensureStock();
  const [sales, money, accts, parties, stock, trend, recent] = await Promise.all([
    salesSummary(today, today),
    db.voucher.groupBy({ by: ["type"], where: { date: day, status: "ACTIVE", type: { in: ["RECEIPT", "PAYMENT", "EXPENSE", "PURCHASE"] } }, _sum: { amount: true, paidAmount: true } }),
    accountBalances(),
    partyBalances(),
    groupStockValues(today),
    salesTrend(buckets(today, 7)),
    db.voucher.findMany({ where: { type: { in: ["SALE", "PURCHASE", "RECEIPT", "PAYMENT", "EXPENSE"] } }, orderBy: { id: "desc" }, take: 6, select: { id: true, number: true, type: true, date: true, amount: true, status: true, party: { select: { name: true } } } }),
  ]);
  const sumOf = (t: string, k: "amount" | "paidAmount" = "amount") => D(money.find((m) => m.type === t)?._sum[k] ?? 0);
  const receipts = sumOf("RECEIPT");
  const expenses = sumOf("EXPENSE");
  const supplierPaid = sumOf("PAYMENT").plus(sumOf("PURCHASE", "paidAmount"));
  const cash = accts.filter((a) => a.account.type === "CASH").reduce((x, a) => x.plus(a.balance), ZERO);
  const bank = accts.filter((a) => a.account.type !== "CASH").reduce((x, a) => x.plus(a.balance), ZERO);
  // To receive and To pay are kept apart per party (a party can be both)
  const { receive: toReceive, pay: toPay } = partyTotalsOf(parties);
  return {
    today,
    sales: { total: num(sales.total), retail: num(sales.retail), wholesale: num(sales.wholesale), profit: num(sales.profit), costedSales: num(sales.costedSales), pendingSales: num(sales.pendingSales), cash: num(sales.cash), bank: num(sales.bank), credit: num(sales.credit.plus(sales.unlinked)) },
    moneyIn: num(sales.cash.plus(sales.bank).plus(receipts)),
    moneyOut: num(supplierPaid.plus(expenses)),
    receipts: num(receipts),
    expenses: num(expenses),
    purchases: num(sumOf("PURCHASE")),
    cash: num(cash),
    bank: num(bank),
    toReceive: num(toReceive),
    toPay: num(toPay),
    stockValue: num(totalStockValue(stock)),
    week: trend.map((t) => ({ date: t.to, label: t.label, sales: num(t.retail.plus(t.wholesale)), retail: num(t.retail), wholesale: num(t.wholesale) })),
    recent: recent.map((v) => ({ id: v.id, number: v.number, type: v.type, label: LABEL[v.type], date: fromDate(v.date), amount: num(v.amount), party: v.party?.name ?? null, cancelled: v.status === "CANCELLED" })),
  };
});
