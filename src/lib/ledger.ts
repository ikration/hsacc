// Reads entries and calculates stock, balances and profit. Nothing here writes to the database
// except numbering. Every figure on every screen comes from these functions.

import type { Prisma, VoucherType } from "@prisma/client";
import { db } from "./db";
import { D, Decimal, ZERO, sum, money } from "./num";
import { runProduct, positionAt, positionBefore, type ProductDay, type StockEvent, type InputModeT } from "./costing";
import { fromDate, toDate } from "./dates";

type Tx = Prisma.TransactionClient | typeof db;

const PREFIX: Record<VoucherType, string> = {
  PURCHASE: "P",
  RECEIPT: "R",
  PAYMENT: "Y",
  EXPENSE: "E",
  TRANSFER: "T",
  ADJUSTMENT: "A",
  OPENING_STOCK: "O",
};

export async function nextNumber(tx: Tx, type: VoucherType) {
  const last = await tx.voucher.findFirst({ where: { type }, orderBy: { id: "desc" }, select: { number: true } });
  const n = last ? parseInt(last.number.split("-")[1], 10) + 1 : 1;
  return `${PREFIX[type]}-${String(n).padStart(4, "0")}`;
}

// ---------- Stock ----------

export async function loadStockEvents(tx: Tx = db, productIds?: number[]) {
  const pf = productIds ? { productId: { in: productIds } } : {};
  const [lines, sales] = await Promise.all([
    tx.voucherLine.findMany({
      where: { ...pf, voucher: { status: "ACTIVE", type: { in: ["PURCHASE", "OPENING_STOCK", "ADJUSTMENT"] } } },
      select: { productId: true, qty: true, amount: true, voucher: { select: { type: true, date: true } } },
    }),
    tx.saleLine.findMany({
      where: pf,
      select: { id: true, productId: true, qty: true, inputMode: true, inputValue: true, dayClosing: { select: { date: true } } },
    }),
  ]);
  const byProduct = new Map<number, StockEvent[]>();
  const push = (pid: number, e: StockEvent) => {
    const l = byProduct.get(pid) ?? [];
    l.push(e);
    byProduct.set(pid, l);
  };
  for (const l of lines) {
    const date = fromDate(l.voucher.date);
    if (l.voucher.type === "ADJUSTMENT") push(l.productId, { date, kind: "ADJ", qty: D(l.qty) });
    else push(l.productId, { date, kind: "IN", qty: D(l.qty), value: D(l.amount) });
  }
  for (const s of sales) {
    push(s.productId, {
      date: fromDate(s.dayClosing.date),
      kind: "SALE",
      qty: D(s.qty),
      lineId: s.id,
      mode: s.inputMode as InputModeT,
      input: D(s.inputValue),
    });
  }
  return byProduct;
}

export async function stockDays(tx: Tx = db, productIds?: number[]) {
  const events = await loadStockEvents(tx, productIds);
  const out = new Map<number, ProductDay[]>();
  for (const [pid, evs] of events) out.set(pid, runProduct(evs));
  return out;
}

/** Current (or as-at-date) stock per product. */
export async function stockPosition(date: string, tx: Tx = db) {
  const [days, products] = await Promise.all([
    stockDays(tx),
    tx.product.findMany({ include: { group: true }, orderBy: [{ name: "asc" }] }),
  ]);
  return products.map((p) => {
    const pd = days.get(p.id) ?? [];
    const pos = positionAt(pd, date);
    return {
      product: p,
      qty: pos.qty,
      value: pos.value,
      avgCost: pos.qty.gt(0) ? pos.value.div(pos.qty) : pos.avgCost,
      low: D(p.lowStockQty).gt(0) && pos.qty.lte(D(p.lowStockQty)),
      negative: pos.qty.isNegative(),
    };
  });
}

// ---------- Daily closing ----------

export async function lastClosedDate(tx: Tx = db) {
  const d = await tx.dayClosing.findFirst({ where: { status: "CLOSED" }, orderBy: { date: "desc" }, select: { date: true } });
  return d ? fromDate(d.date) : null;
}

/** A date is locked when it is on or before the latest closed day, unless that date was reopened. */
export async function isDateLocked(date: string, tx: Tx = db) {
  const [last, own] = await Promise.all([lastClosedDate(tx), tx.dayClosing.findUnique({ where: { date: toDate(date) } })]);
  if (own) return own.status === "CLOSED";
  return last !== null && date <= last;
}

export type ClosingRow = {
  productId: number;
  productName: string;
  unit: string;
  openingQty: Decimal;
  openingValue: Decimal;
  inQty: Decimal;
  inValue: Decimal;
  availableQty: Decimal;
  avgCost: Decimal;
  adjQty: Decimal;
  soldQty: Decimal;
  costOfSales: Decimal;
  sales: Decimal;
  profit: Decimal;
  closingQty: Decimal;
  closingValue: Decimal;
};

export type ClosingLine = {
  id: number;
  productId: number;
  channel: "RETAIL" | "WHOLESALE";
  qty: Decimal;
  inputMode: InputModeT;
  inputValue: Decimal;
  cost: Decimal;
  sales: Decimal;
  profit: Decimal;
};

export async function closingView(date: string, tx: Tx = db) {
  const [closing, products, days] = await Promise.all([
    tx.dayClosing.findUnique({
      where: { date: toDate(date) },
      include: { saleLines: { orderBy: { id: "asc" } }, receipts: true, credits: { include: { party: true } } },
    }),
    tx.product.findMany({ orderBy: { name: "asc" } }),
    stockDays(tx),
  ]);

  const rows: ClosingRow[] = [];
  const lineCalc = new Map<number, { cost: Decimal; sales: Decimal; profit: Decimal }>();
  for (const p of products) {
    const pd = days.get(p.id) ?? [];
    const today = pd.find((d) => d.date === date);
    const before = positionBefore(pd, date);
    if (!today && before.qty.isZero() && !p.active) continue;
    if (!today && before.qty.isZero()) continue;
    const r: ClosingRow = today
      ? {
          productId: p.id,
          productName: p.name,
          unit: p.unit,
          openingQty: today.openingQty,
          openingValue: today.openingValue,
          inQty: today.inQty,
          inValue: today.inValue,
          availableQty: today.openingQty.plus(today.inQty),
          avgCost: today.avgCost,
          adjQty: today.adjQty,
          soldQty: today.soldQty,
          costOfSales: today.costOfSales,
          sales: today.sales,
          profit: today.profit,
          closingQty: today.closingQty,
          closingValue: today.closingValue,
        }
      : {
          productId: p.id,
          productName: p.name,
          unit: p.unit,
          openingQty: before.qty,
          openingValue: before.value,
          inQty: ZERO,
          inValue: ZERO,
          availableQty: before.qty,
          avgCost: before.qty.gt(0) ? before.value.div(before.qty).toDecimalPlaces(4) : before.avgCost,
          adjQty: ZERO,
          soldQty: ZERO,
          costOfSales: ZERO,
          sales: ZERO,
          profit: ZERO,
          closingQty: before.qty,
          closingValue: before.value,
        };
    rows.push(r);
    for (const l of today?.saleLines ?? []) lineCalc.set(l.lineId, l);
  }

  const lines: ClosingLine[] = (closing?.saleLines ?? []).map((l) => {
    const c = lineCalc.get(l.id) ?? { cost: ZERO, sales: ZERO, profit: ZERO };
    return {
      id: l.id,
      productId: l.productId,
      channel: l.channel,
      qty: D(l.qty),
      inputMode: l.inputMode as InputModeT,
      inputValue: D(l.inputValue),
      ...c,
    };
  });

  const t = (ch?: "RETAIL" | "WHOLESALE") => {
    const ls = ch ? lines.filter((l) => l.channel === ch) : lines;
    return { sales: sum(ls.map((l) => l.sales)), cost: sum(ls.map((l) => l.cost)), profit: sum(ls.map((l) => l.profit)) };
  };
  const totals = { all: t(), retail: t("RETAIL"), wholesale: t("WHOLESALE") };
  const received = sum((closing?.receipts ?? []).map((r) => D(r.amount)));
  const credit = sum((closing?.credits ?? []).map((c) => D(c.amount)));

  return {
    date,
    closing,
    status: closing?.status ?? "OPEN",
    rows,
    lines,
    totals,
    received,
    credit,
    unsettled: money(totals.all.sales.minus(received).minus(credit)),
    shortages: rows.filter((r) => r.closingQty.isNegative()),
    stockValue: sum(rows.map((r) => r.closingValue)),
  };
}

export function snapshotOf(v: Awaited<ReturnType<typeof closingView>>) {
  return {
    sales: v.totals.all.sales.toFixed(2),
    cost: v.totals.all.cost.toFixed(2),
    profit: v.totals.all.profit.toFixed(2),
    stockValue: v.stockValue.toFixed(2),
    products: Object.fromEntries(v.rows.map((r) => [r.productName, { qty: r.closingQty.toString(), value: r.closingValue.toFixed(2) }])),
  };
}

// ---------- Money ----------

export async function accountBalances(upTo?: string, tx: Tx = db) {
  const dateF = upTo ? { lte: toDate(upTo) } : undefined;
  const [accounts, vouchers, dayRec] = await Promise.all([
    tx.account.findMany({ orderBy: { id: "asc" } }),
    tx.voucher.findMany({
      where: { status: "ACTIVE", type: { in: ["RECEIPT", "PAYMENT", "EXPENSE", "PURCHASE", "TRANSFER"] }, date: dateF },
      select: { type: true, accountId: true, toAccountId: true, amount: true, paidAmount: true },
    }),
    tx.dayReceipt.findMany({ where: { dayClosing: { date: dateF } }, select: { accountId: true, amount: true } }),
  ]);
  const bal = new Map<number, Decimal>(accounts.map((a) => [a.id, D(a.openingBalance)]));
  const add = (id: number | null, v: Decimal) => {
    if (id !== null && bal.has(id)) bal.set(id, bal.get(id)!.plus(v));
  };
  for (const v of vouchers) {
    const amt = D(v.amount);
    if (v.type === "RECEIPT") add(v.accountId, amt);
    else if (v.type === "PAYMENT" || v.type === "EXPENSE") add(v.accountId, amt.neg());
    else if (v.type === "PURCHASE") add(v.accountId, D(v.paidAmount).neg());
    else if (v.type === "TRANSFER") {
      add(v.accountId, amt.neg());
      add(v.toAccountId, amt);
    }
  }
  for (const r of dayRec) add(r.accountId, D(r.amount));
  return accounts.map((a) => ({ account: a, balance: bal.get(a.id)! }));
}

/** + means the party owes us; - means we owe them. */
export async function partyBalances(tx: Tx = db) {
  const [parties, vouchers, credits] = await Promise.all([
    tx.party.findMany({ orderBy: { name: "asc" } }),
    tx.voucher.findMany({
      where: { status: "ACTIVE", partyId: { not: null }, type: { in: ["RECEIPT", "PAYMENT", "PURCHASE"] } },
      select: { type: true, partyId: true, amount: true, paidAmount: true, date: true },
    }),
    tx.dayCredit.findMany({ select: { partyId: true, amount: true, dayClosing: { select: { date: true } } } }),
  ]);
  const bal = new Map<number, Decimal>(parties.map((p) => [p.id, D(p.openingBalance)]));
  const last = new Map<number, string>();
  const add = (id: number, v: Decimal, d: Date) => {
    bal.set(id, (bal.get(id) ?? ZERO).plus(v));
    const s = fromDate(d);
    if ((last.get(id) ?? "") < s) last.set(id, s);
  };
  for (const v of vouchers) add(v.partyId!, partyEffect(v.type, D(v.amount), D(v.paidAmount)), v.date);
  for (const c of credits) add(c.partyId, D(c.amount), c.dayClosing.date);
  return parties.map((p) => ({ party: p, balance: bal.get(p.id)!, lastActivity: last.get(p.id) ?? null }));
}

export function partyEffect(type: VoucherType, amount: Decimal, paid: Decimal) {
  if (type === "RECEIPT") return amount.neg();
  if (type === "PAYMENT") return amount;
  if (type === "PURCHASE") return amount.minus(paid).neg();
  return ZERO;
}

export async function partyStatement(partyId: number, tx: Tx = db) {
  const [party, vouchers, credits] = await Promise.all([
    tx.party.findUniqueOrThrow({ where: { id: partyId } }),
    tx.voucher.findMany({
      where: { partyId, type: { in: ["RECEIPT", "PAYMENT", "PURCHASE"] } },
      orderBy: [{ date: "asc" }, { id: "asc" }],
    }),
    tx.dayCredit.findMany({ where: { partyId }, include: { dayClosing: true } }),
  ]);
  type Row = { date: string; ref: string; href: string | null; text: string; debit: Decimal; credit: Decimal; cancelled: boolean };
  const rows: Row[] = [];
  for (const v of vouchers) {
    const e = partyEffect(v.type, D(v.amount), D(v.paidAmount));
    const label =
      v.type === "PURCHASE"
        ? `Purchase ${fmtBill(v.billNo)}(total ${D(v.amount).toFixed(2)}, paid ${D(v.paidAmount).toFixed(2)})`
        : v.type === "RECEIPT"
          ? "Received"
          : "Paid";
    rows.push({
      date: fromDate(v.date),
      ref: v.number,
      href: `/${v.type === "PURCHASE" ? "purchases" : "money"}/${v.id}`,
      text: label + (v.note ? ` · ${v.note}` : ""),
      debit: e.gt(0) ? e : ZERO,
      credit: e.lt(0) ? e.neg() : ZERO,
      cancelled: v.status === "CANCELLED",
    });
  }
  for (const c of credits) {
    const d = fromDate(c.dayClosing.date);
    rows.push({ date: d, ref: "Day " + d, href: `/closing/${d}`, text: "Wholesale on credit", debit: D(c.amount), credit: ZERO, cancelled: false });
  }
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  let run = D(party.openingBalance);
  const withBal = rows.map((r) => {
    if (!r.cancelled) run = run.plus(r.debit).minus(r.credit);
    return { ...r, balance: run };
  });
  return { party, opening: D(party.openingBalance), rows: withBal, closing: run };
}
const fmtBill = (b: string | null) => (b ? `bill ${b} ` : "");

export async function accountBook(accountId: number, from: string, to: string, tx: Tx = db) {
  const account = await tx.account.findUniqueOrThrow({ where: { id: accountId } });
  const all = await accountBalances(fromDateMinus1(from), tx);
  const opening = all.find((a) => a.account.id === accountId)!.balance;
  const range = { gte: toDate(from), lte: toDate(to) };
  const [vouchers, dayRec] = await Promise.all([
    tx.voucher.findMany({
      where: { status: "ACTIVE", date: range, OR: [{ accountId }, { toAccountId: accountId }] },
      include: { party: true, expenseCategory: true, account: true, toAccount: true },
      orderBy: [{ date: "asc" }, { id: "asc" }],
    }),
    tx.dayReceipt.findMany({ where: { accountId, dayClosing: { date: range } }, include: { dayClosing: true } }),
  ]);
  type Row = { date: string; ref: string; href: string; text: string; inAmt: Decimal; outAmt: Decimal };
  const rows: Row[] = [];
  for (const v of vouchers) {
    let inAmt = ZERO,
      outAmt = ZERO,
      text = "";
    const amt = D(v.amount);
    if (v.type === "RECEIPT") [inAmt, text] = [amt, `Receipt from ${v.party?.name ?? "-"}`];
    else if (v.type === "PAYMENT") [outAmt, text] = [amt, `Payment to ${v.party?.name ?? "-"}`];
    else if (v.type === "EXPENSE") [outAmt, text] = [amt, `Expense: ${v.expenseCategory?.name ?? ""}`];
    else if (v.type === "PURCHASE") [outAmt, text] = [D(v.paidAmount), `Purchase paid${v.party ? " to " + v.party.name : ""}`];
    else if (v.type === "TRANSFER") {
      if (v.accountId === accountId) [outAmt, text] = [amt, `Transfer to ${v.toAccount?.name}`];
      else [inAmt, text] = [amt, `Transfer from ${v.account?.name}`];
    }
    if (inAmt.isZero() && outAmt.isZero()) continue;
    const base = v.type === "PURCHASE" ? "purchases" : v.type === "EXPENSE" ? "expenses" : v.type === "TRANSFER" ? "accounts/transfer" : "money";
    rows.push({ date: fromDate(v.date), ref: v.number, href: `/${base}/${v.id}`, text: text + (v.note ? ` · ${v.note}` : ""), inAmt, outAmt });
  }
  for (const r of dayRec) {
    const d = fromDate(r.dayClosing.date);
    rows.push({ date: d, ref: "Day " + d, href: `/closing/${d}`, text: "Sales received", inAmt: D(r.amount), outAmt: ZERO });
  }
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  let run = opening;
  const withBal = rows.map((r) => ((run = run.plus(r.inAmt).minus(r.outAmt)), { ...r, balance: run }));
  return { account, opening, rows: withBal, closing: run };
}
function fromDateMinus1(s: string) {
  const d = toDate(s);
  d.setUTCDate(d.getUTCDate() - 1);
  return fromDate(d);
}

// ---------- Reports ----------

export async function dailySummary(from: string, to: string, tx: Tx = db) {
  const [days, purchases, expenses, closings] = await Promise.all([
    stockDays(tx),
    tx.voucher.groupBy({
      by: ["date"],
      where: { type: "PURCHASE", status: "ACTIVE", date: { gte: toDate(from), lte: toDate(to) } },
      _sum: { amount: true },
    }),
    tx.voucher.groupBy({
      by: ["date"],
      where: { type: "EXPENSE", status: "ACTIVE", date: { gte: toDate(from), lte: toDate(to) } },
      _sum: { amount: true },
    }),
    tx.dayClosing.findMany({ where: { date: { gte: toDate(from), lte: toDate(to) } }, include: { saleLines: true } }),
  ]);
  const lineInfo = new Map<number, { cost: Decimal; sales: Decimal; profit: Decimal }>();
  for (const pd of days.values()) for (const d of pd) if (d.date >= from && d.date <= to) for (const l of d.saleLines) lineInfo.set(l.lineId, l);

  type Row = {
    date: string;
    status: string;
    holiday: boolean;
    retailSales: Decimal;
    retailProfit: Decimal;
    wholesaleSales: Decimal;
    wholesaleProfit: Decimal;
    sales: Decimal;
    cost: Decimal;
    profit: Decimal;
    purchases: Decimal;
    expenses: Decimal;
  };
  const map = new Map<string, Row>();
  const get = (date: string) => {
    if (!map.has(date))
      map.set(date, {
        date,
        status: "-",
        holiday: false,
        retailSales: ZERO,
        retailProfit: ZERO,
        wholesaleSales: ZERO,
        wholesaleProfit: ZERO,
        sales: ZERO,
        cost: ZERO,
        profit: ZERO,
        purchases: ZERO,
        expenses: ZERO,
      });
    return map.get(date)!;
  };
  for (const c of closings) {
    const r = get(fromDate(c.date));
    r.status = c.status;
    r.holiday = c.holiday;
    for (const l of c.saleLines) {
      const info = lineInfo.get(l.id);
      if (!info) continue;
      if (l.channel === "RETAIL") {
        r.retailSales = r.retailSales.plus(info.sales);
        r.retailProfit = r.retailProfit.plus(info.profit);
      } else {
        r.wholesaleSales = r.wholesaleSales.plus(info.sales);
        r.wholesaleProfit = r.wholesaleProfit.plus(info.profit);
      }
      r.sales = r.sales.plus(info.sales);
      r.cost = r.cost.plus(info.cost);
      r.profit = r.profit.plus(info.profit);
    }
  }
  for (const p of purchases) get(fromDate(p.date)).purchases = D(p._sum.amount);
  for (const e of expenses) get(fromDate(e.date)).expenses = D(e._sum.amount);
  return [...map.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
}
