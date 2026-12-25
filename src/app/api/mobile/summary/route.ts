import { db } from "@/lib/db";
import { accountBalances, partyBalances, partyTotalsOf, salesSummary, stockAlerts, stockPosition } from "@/lib/ledger";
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
  const [sales, money, accts, parties, stock, trend, recent, items] = await Promise.all([
    salesSummary(today, today),
    db.voucher.groupBy({ by: ["type"], where: { date: day, status: "ACTIVE", type: { in: ["RECEIPT", "PAYMENT", "EXPENSE", "PURCHASE"] } }, _sum: { amount: true, paidAmount: true } }),
    accountBalances(),
    partyBalances(),
    groupStockValues(today),
    salesTrend(buckets(today, 7)),
    db.voucher.findMany({ where: { type: { in: ["SALE", "PURCHASE", "RECEIPT", "PAYMENT", "EXPENSE"] } }, orderBy: { id: "desc" }, take: 6, select: { id: true, number: true, type: true, date: true, amount: true, status: true, isReturn: true, party: { select: { name: true } } } }),
    stockPosition(today),
  ]);
  const sumOf = (t: string, k: "amount" | "paidAmount" = "amount") => D(money.find((m) => m.type === t)?._sum[k] ?? 0);
  const receipts = sumOf("RECEIPT");
  const expenses = sumOf("EXPENSE");
  // Returns are saved negative, so sales, purchases and cash received at sales are net of them. Money in
  // and out show refunds on the side the money moved: refunds to customers out, from suppliers in.
  const [ret, custRefund] = await Promise.all([
    db.voucher.groupBy({ by: ["type"], where: { date: day, status: "ACTIVE", isReturn: true }, _sum: { amount: true, paidAmount: true } }),
    db.voucherPayment.aggregate({ where: { amount: { lt: 0 }, voucher: { type: "SALE", status: "ACTIVE", date: day } }, _sum: { amount: true } }),
  ]);
  const retOf = (t: string, k: "amount" | "paidAmount" = "amount") => D(ret.find((m) => m.type === t)?._sum[k] ?? 0).neg();
  const refundsOut = D(custRefund._sum.amount ?? 0).neg();
  const refundsIn = retOf("PURCHASE", "paidAmount");
  const supplierPaid = sumOf("PAYMENT").plus(sumOf("PURCHASE", "paidAmount")).plus(refundsIn);
  const cash = accts.filter((a) => a.account.type === "CASH").reduce((x, a) => x.plus(a.balance), ZERO);
  const bank = accts.filter((a) => a.account.type !== "CASH").reduce((x, a) => x.plus(a.balance), ZERO);
  // To receive and To pay are kept apart per party (a party can be both)
  const { receive: toReceive, pay: toPay } = partyTotalsOf(parties);
  return {
    today,
    sales: { total: num(sales.total), retail: num(sales.retail), wholesale: num(sales.wholesale), profit: num(sales.profit), costedSales: num(sales.costedSales), pendingSales: num(sales.pendingSales), cash: num(sales.cash), bank: num(sales.bank), credit: num(sales.credit.plus(sales.unlinked)) },
    moneyIn: num(sales.cash.plus(sales.bank).plus(refundsOut).plus(receipts).plus(refundsIn)),
    moneyOut: num(supplierPaid.plus(expenses).plus(refundsOut)),
    // today's returns (positive): value of goods returned, and money refunded each way
    returns: { sales: num(retOf("SALE")), purchases: num(retOf("PURCHASE")), refundsOut: num(refundsOut), refundsIn: num(refundsIn) },
    receipts: num(receipts),
    expenses: num(expenses),
    purchases: num(sumOf("PURCHASE")),
    cash: num(cash),
    bank: num(bank),
    toReceive: num(toReceive),
    toPay: num(toPay),
    stockValue: num(totalStockValue(stock)),
    // items for the low / below-zero stock bar (app 1.0.36)
    stockAlerts: stockAlerts(items),
    week: trend.map((t) => ({ date: t.to, label: t.label, sales: num(t.retail.plus(t.wholesale)), retail: num(t.retail), wholesale: num(t.wholesale) })),
    recent: recent.map((v) => ({ id: v.id, number: v.number, type: v.type, label: v.isReturn ? (v.type === "SALE" ? "Sales return" : "Purchase return") : LABEL[v.type], date: fromDate(v.date), amount: num(v.amount), party: v.party?.name ?? null, cancelled: v.status === "CANCELLED" })),
  };
});
