// Figures for the 4-page daily report. Every total is added up by the database for the one day.
import { withAgainst } from "./settlements";
import { Prisma } from "@prisma/client";
import { db } from "./db";
import { accountBalances, type Tx } from "./ledger";
import { ensureStock } from "./stock";
import { salesRegister } from "./register";
import { wholesalePayments } from "./wholesale-pay";
import { addDays, toDate, fromDate } from "./dates";
import { D, ZERO, Decimal, fmtQty } from "./num";

type Ch = "RETAIL" | "WHOLESALE";
export type SalesRow = { customer: string; group: string; item: string; qtyPrice: string; narration: string; sales: Decimal; cost: Decimal | null; profit: Decimal | null; received: Decimal | null; outstanding: Decimal | null };
export type ReceiptRow = { date: string; party: string; ref: string; method: "Cash" | "Bank"; account: string; amount: Decimal; remarks: string; customer: boolean };
export type FlowSide = {
  opening: Decimal;
  inRetail: Decimal;
  inWholesale: Decimal;
  inClosing: Decimal; // sales money entered in an old daily closing (not split retail / wholesale)
  inCustomer: Decimal;
  inOther: Decimal;
  transferIn: Decimal;
  outSupplier: Decimal;
  outExpense: Decimal;
  outOther: Decimal;
  transferOut: Decimal;
  totalIn: Decimal;
  totalOut: Decimal;
  closing: Decimal;
  expected: Decimal; // opening + in − out, must equal closing
};

export type DailyReport = Awaited<ReturnType<typeof dailyReport>>;

/** "10 kg × 52" from a sale line's quantity, unit and price. */
function qtyPrice(r: { qty: Prisma.Decimal | null; unit: string | null; rate: Prisma.Decimal | null }) {
  if (r.qty === null) return "";
  const q = `${fmtQty(r.qty)}${r.unit ? " " + r.unit : ""}`;
  return r.rate === null ? q : `${q} × ${fmtQty(r.rate)}`;
}

/** Sale lines of one day and channel, as entered (value lines, item-wise sales, old closings, day totals). */
async function salesOf(date: string, channel: Ch, tx: Tx) {
  const raw = await salesRegister(date, date, { channel }, tx);
  const seen = new Set<number>();
  const rows: SalesRow[] = raw.map((r) => {
    const sales = D(r.sales), cost = r.cost === null ? null : D(r.cost);
    const first = r.vid > 0 && !seen.has(r.vid);
    if (r.vid > 0) seen.add(r.vid);
    const received = first && r.vpaid !== null ? D(r.vpaid) : null;
    return { customer: r.customer ?? (r.vid > 0 ? "Walk-in" : "–"), group: r.grp ?? "No group", item: r.item ?? "", qtyPrice: qtyPrice(r), narration: r.narration ?? "", sales, cost, profit: cost === null ? null : sales.minus(cost), received, outstanding: received !== null && r.vamount !== null ? D(r.vamount).minus(received) : null };
  });
  const sum = (f: (r: SalesRow) => Decimal | null) => rows.reduce((a, r) => a.plus(f(r) ?? ZERO), ZERO);
  return {
    rows,
    // profit and margin only over the lines with a cost entered; the rest is Cost pending
    total: {
      sales: sum((r) => r.sales),
      cost: sum((r) => r.cost),
      costedSales: sum((r) => (r.cost === null ? null : r.sales)),
      pendingSales: sum((r) => (r.cost === null ? r.sales : null)),
      profit: rows.some((r) => r.profit !== null) ? sum((r) => r.profit) : null,
      received: sum((r) => r.received),
      outstanding: sum((r) => r.outstanding),
    },
  };
}

export async function dailyReport(date: string, tx: Tx = db) {
  await ensureStock();
  const day = toDate(date);
  const [retail, wholesale, wholesalePay, accounts, before, after, vouchers, salePay, dayRec, dayTot] = await Promise.all([
    salesOf(date, "RETAIL", tx),
    salesOf(date, "WHOLESALE", tx),
    wholesalePayments(date, date, tx),
    tx.account.findMany({ select: { id: true, name: true, type: true } }),
    accountBalances(addDays(date, -1), tx),
    accountBalances(date, tx),
    tx.voucher.findMany({
      where: { date: day, status: "ACTIVE", type: { in: ["RECEIPT", "PAYMENT", "EXPENSE", "PURCHASE", "TRANSFER"] } },
      select: { id: true, number: true, type: true, accountId: true, toAccountId: true, amount: true, paidAmount: true, billNo: true, note: true, party: { select: { name: true, type: true } }, expenseCategory: { select: { name: true } }, settles: { select: { sale: { select: { number: true } } }, orderBy: { saleId: "asc" } } },
      orderBy: { id: "asc" },
    }),
    tx.$queryRaw<{ accountId: number; channel: Ch; amount: Prisma.Decimal }[]>`
      SELECT p."accountId", v."channel", SUM(p."amount") AS amount FROM "VoucherPayment" p JOIN "Voucher" v ON v."id" = p."voucherId"
      WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."date" = ${date}::date GROUP BY 1, 2`,
    tx.$queryRaw<{ accountId: number; amount: Prisma.Decimal }[]>`
      SELECT r."accountId", SUM(r."amount") AS amount FROM "DayReceipt" r JOIN "DayClosing" d ON d."id" = r."dayClosingId" WHERE d."date" = ${date}::date GROUP BY 1`,
    tx.dailySalesTotal.findMany({ where: { date: day, accountId: { not: null } }, select: { accountId: true, channel: true, sales: true } }),
  ]);
  const isCash = new Map(accounts.map((a) => [a.id, a.type === "CASH"]));
  const accName = new Map(accounts.map((a) => [a.id, a.name]));
  const side = (cash: boolean): FlowSide => {
    const sumBal = (xs: typeof before) => xs.filter((x) => (x.account.type === "CASH") === cash).reduce((a, x) => a.plus(x.balance), ZERO);
    return { opening: sumBal(before), inRetail: ZERO, inWholesale: ZERO, inClosing: ZERO, inCustomer: ZERO, inOther: ZERO, transferIn: ZERO, outSupplier: ZERO, outExpense: ZERO, outOther: ZERO, transferOut: ZERO, totalIn: ZERO, totalOut: ZERO, closing: sumBal(after), expected: ZERO };
  };
  const flow = { cash: side(true), bank: side(false) };
  const sideOf = (accountId: number | null) => (accountId === null || !isCash.has(accountId) ? null : isCash.get(accountId) ? flow.cash : flow.bank);
  const add = (accountId: number | null, k: keyof FlowSide, v: Decimal) => {
    const s = sideOf(accountId);
    if (s) s[k] = s[k].plus(v);
  };

  const receipts: ReceiptRow[] = [];
  for (const v of vouchers) {
    const amt = D(v.amount);
    const customer = !!v.party && v.party.type !== "SUPPLIER";
    if (v.type === "RECEIPT") {
      add(v.accountId, customer ? "inCustomer" : "inOther", amt);
      receipts.push({ date, party: v.party?.name ?? "-", ref: v.number + (v.billNo ? ` / ${v.billNo}` : ""), method: v.accountId !== null && isCash.get(v.accountId) ? "Cash" : "Bank", account: v.accountId ? accName.get(v.accountId) ?? "" : "", amount: amt, remarks: withAgainst(v.settles.map((s) => s.sale), v.note), customer });
    } else if (v.type === "PAYMENT") add(v.accountId, v.party && v.party.type !== "CUSTOMER" ? "outSupplier" : "outOther", amt);
    else if (v.type === "PURCHASE") add(v.accountId, "outSupplier", D(v.paidAmount));
    else if (v.type === "EXPENSE") add(v.accountId, "outExpense", amt);
    else if (v.type === "TRANSFER") {
      add(v.accountId, "transferOut", amt);
      add(v.toAccountId, "transferIn", amt);
    }
  }
  for (const p of salePay) add(p.accountId, p.channel === "WHOLESALE" ? "inWholesale" : "inRetail", D(p.amount));
  for (const t of dayTot) add(t.accountId, t.channel === "WHOLESALE" ? "inWholesale" : "inRetail", D(t.sales));
  for (const r of dayRec) add(r.accountId, "inClosing", D(r.amount));
  for (const s of [flow.cash, flow.bank]) {
    s.totalIn = s.inRetail.plus(s.inWholesale).plus(s.inClosing).plus(s.inCustomer).plus(s.inOther).plus(s.transferIn);
    s.totalOut = s.outSupplier.plus(s.outExpense).plus(s.outOther).plus(s.transferOut);
    s.expected = s.opening.plus(s.totalIn).minus(s.totalOut);
  }
  const rsum = (f: (r: ReceiptRow) => boolean) => receipts.filter(f).reduce((a, r) => a.plus(r.amount), ZERO);
  return {
    date,
    retail,
    wholesale,
    /** the day's wholesale by how it was sold: cash, bank / UPI, on credit */
    wholesalePay: wholesalePay.total,
    receipts,
    receiptTotals: { cash: rsum((r) => r.method === "Cash"), bank: rsum((r) => r.method === "Bank"), customer: rsum((r) => r.customer), other: rsum((r) => !r.customer), total: rsum(() => true) },
    flow,
    reconciled: flow.cash.expected.eq(flow.cash.closing) && flow.bank.expected.eq(flow.bank.closing),
    generatedAt: fromDate(new Date()),
  };
}
