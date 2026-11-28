// Figures for the 4-page daily report. Every total is added up by the database for the one day.
import { Prisma } from "@prisma/client";
import { db } from "./db";
import { accountBalances, type Tx } from "./ledger";
import { ensureStock } from "./stock";
import { addDays, toDate, fromDate } from "./dates";
import { D, ZERO, Decimal } from "./num";

type Ch = "RETAIL" | "WHOLESALE";
export type GroupSalesRow = { group: string; items: number; qty: Decimal; sales: Decimal; profit: Decimal | null };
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

async function groupSales(date: string, channel: Ch, tx: Tx) {
  const rows = await tx.$queryRaw<{ gid: number | null; items: bigint; qty: Prisma.Decimal | null; sales: Prisma.Decimal | null; cost: Prisma.Decimal | null; nocost: bigint }[]>`
    SELECT gid, COUNT(DISTINCT pid) AS items, SUM(qty) AS qty, SUM(amt) AS sales, SUM(cost) AS cost, COUNT(*) FILTER (WHERE cost IS NULL) AS nocost FROM (
      SELECT l."groupId" AS gid, l."productId" AS pid, l."qty", l."sales" AS amt, l."cost" FROM "SaleLine" l JOIN "DayClosing" d ON d."id" = l."dayClosingId"
        WHERE d."date" = ${date}::date AND l."channel" = ${channel}::"Channel"
      UNION ALL
      SELECT l."groupId", l."productId", l."qty", l."amount", l."cost" FROM "VoucherLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
        WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."date" = ${date}::date AND v."channel" = ${channel}::"Channel"
    ) x GROUP BY gid`;
  const groups = new Map((await tx.productGroup.findMany({ select: { id: true, name: true } })).map((g) => [g.id, g.name]));
  const out: GroupSalesRow[] = rows.map((r) => ({
    group: r.gid === null ? "No group" : groups.get(r.gid) ?? "?",
    items: Number(r.items),
    qty: D(r.qty ?? 0),
    sales: D(r.sales ?? 0),
    profit: Number(r.nocost) ? null : D(r.sales ?? 0).minus(D(r.cost ?? 0)),
  }));
  out.sort((a, b) => a.group.localeCompare(b.group));
  const totals = await tx.dailySalesTotal.findMany({ where: { date: toDate(date), channel }, select: { sales: true, profit: true } });
  if (totals.length)
    out.push({ group: "Day total (not split by group)", items: 0, qty: ZERO, sales: totals.reduce((a, t) => a.plus(D(t.sales)), ZERO), profit: totals.reduce((a, t) => a.plus(D(t.profit)), ZERO) });
  const total = {
    items: out.reduce((a, r) => a + r.items, 0),
    qty: out.reduce((a, r) => a.plus(r.qty), ZERO),
    sales: out.reduce((a, r) => a.plus(r.sales), ZERO),
    profit: out.some((r) => r.profit === null) ? null : out.reduce((a, r) => a.plus(r.profit!), ZERO),
  };
  return { rows: out, total };
}

export async function dailyReport(date: string, tx: Tx = db) {
  await ensureStock();
  const day = toDate(date);
  const [retail, wholesale, accounts, before, after, vouchers, salePay, dayRec, dayTot] = await Promise.all([
    groupSales(date, "RETAIL", tx),
    groupSales(date, "WHOLESALE", tx),
    tx.account.findMany({ select: { id: true, name: true, type: true } }),
    accountBalances(addDays(date, -1), tx),
    accountBalances(date, tx),
    tx.voucher.findMany({
      where: { date: day, status: "ACTIVE", type: { in: ["RECEIPT", "PAYMENT", "EXPENSE", "PURCHASE", "TRANSFER"] } },
      select: { id: true, number: true, type: true, accountId: true, toAccountId: true, amount: true, paidAmount: true, billNo: true, note: true, party: { select: { name: true, type: true } }, expenseCategory: { select: { name: true } } },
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
      receipts.push({ date, party: v.party?.name ?? "-", ref: v.number + (v.billNo ? ` / ${v.billNo}` : ""), method: v.accountId !== null && isCash.get(v.accountId) ? "Cash" : "Bank", account: v.accountId ? accName.get(v.accountId) ?? "" : "", amount: amt, remarks: v.note ?? "", customer });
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
    receipts,
    receiptTotals: { cash: rsum((r) => r.method === "Cash"), bank: rsum((r) => r.method === "Bank"), customer: rsum((r) => r.customer), other: rsum((r) => !r.customer), total: rsum(() => true) },
    flow,
    reconciled: flow.cash.expected.eq(flow.cash.closing) && flow.bank.expected.eq(flow.bank.closing),
    generatedAt: fromDate(new Date()),
  };
}
