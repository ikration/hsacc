// Reads entries and calculates stock, balances and profit. Nothing here writes to the database
// except numbering. Every figure on every screen comes from these functions.

import { Prisma, type VoucherType } from "@prisma/client";
import { db } from "./db";
import { D, Decimal, ZERO, sum, money } from "./num";
import { runProduct, type ProductDay, type InputModeT } from "./costing";
import { loadStockEvents, ensureStock, positionsAt } from "./stock";
import { fromDate, toDate } from "./dates";

export type Tx = Prisma.TransactionClient | typeof db;

const PREFIX: Record<VoucherType, string> = {
  SALE: "S",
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

export { loadStockEvents };

/** Full recalculation in memory from all entries. Used only to verify the stored figures (tests, checks). */
export async function stockDays(tx: Tx = db, productIds?: number[]) {
  const events = await loadStockEvents(tx, productIds);
  const out = new Map<number, ProductDay[]>();
  for (const [pid, evs] of events) out.set(pid, runProduct(evs));
  return out;
}

/** Stock per product at the end of `date`, read from the stored daily stock. */
export async function stockPosition(date: string, tx: Tx = db, opts: { groupId?: number | "none"; productIds?: number[] } = {}) {
  await ensureStock();
  const where = {
    ...(opts.groupId === "none" ? { groupId: null } : opts.groupId ? { groupId: opts.groupId } : {}),
    ...(opts.productIds ? { id: { in: opts.productIds } } : {}),
  };
  const [pos, products] = await Promise.all([
    positionsAt(date, tx, opts.productIds),
    tx.product.findMany({
      where,
      select: { id: true, name: true, code: true, unit: true, active: true, lowStockQty: true, groupId: true, group: { select: { name: true } } },
      orderBy: [{ name: "asc" }],
    }),
  ]);
  return products.map((p) => {
    const ps = pos.get(p.id) ?? { qty: ZERO, value: ZERO, avgCost: ZERO };
    return {
      product: p,
      qty: ps.qty,
      value: ps.value,
      avgCost: ps.qty.gt(0) ? ps.value.div(ps.qty) : ps.avgCost,
      low: D(p.lowStockQty).gt(0) && ps.qty.lte(D(p.lowStockQty)),
      negative: ps.qty.isNegative(),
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
  groupId: number | null;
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
  await ensureStock();
  const [closing, products, todays, before] = await Promise.all([
    tx.dayClosing.findUnique({
      where: { date: toDate(date) },
      include: { saleLines: { orderBy: { id: "asc" } }, receipts: true, credits: { include: { party: { select: { id: true, name: true } } } } },
    }),
    tx.product.findMany({ select: { id: true, name: true, unit: true, groupId: true }, orderBy: { name: "asc" } }),
    tx.stockDay.findMany({ where: { date: toDate(date) } }),
    positionsAt(date, tx, undefined, true),
  ]);
  const todayBy = new Map(todays.map((t) => [t.productId, t]));

  const rows: ClosingRow[] = [];
  for (const p of products) {
    const t = todayBy.get(p.id);
    const b = before.get(p.id);
    if (!t && (!b || b.qty.isZero())) continue;
    const base = { productId: p.id, productName: p.name, unit: p.unit, groupId: p.groupId };
    rows.push(
      t
        ? {
            ...base,
            openingQty: D(t.openingQty),
            openingValue: D(t.openingValue),
            inQty: D(t.inQty),
            inValue: D(t.inValue),
            availableQty: D(t.openingQty).plus(D(t.inQty)),
            avgCost: D(t.avgCost),
            adjQty: D(t.adjQty),
            soldQty: D(t.soldQty),
            costOfSales: D(t.costOfSales),
            sales: D(t.sales),
            profit: D(t.sales).minus(D(t.costOfSales)),
            closingQty: D(t.closingQty),
            closingValue: D(t.closingValue),
          }
        : {
            ...base,
            openingQty: b!.qty,
            openingValue: b!.value,
            inQty: ZERO,
            inValue: ZERO,
            availableQty: b!.qty,
            avgCost: b!.qty.gt(0) ? b!.value.div(b!.qty).toDecimalPlaces(4) : b!.avgCost,
            adjQty: ZERO,
            soldQty: ZERO,
            costOfSales: ZERO,
            sales: ZERO,
            profit: ZERO,
            closingQty: b!.qty,
            closingValue: b!.value,
          },
    );
  }

  const lines: ClosingLine[] = (closing?.saleLines ?? []).map((l) => {
    const cost = D(l.cost ?? 0), sales = D(l.sales ?? 0);
    const c = { cost, sales, profit: sales.minus(cost) };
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
  const types: VoucherType[] = ["RECEIPT", "PAYMENT", "EXPENSE", "PURCHASE", "TRANSFER"];
  // Totals are added up by the database; only one row per account and type comes back.
  const [accounts, out, inT, dayRec, dayTot, salePay] = await Promise.all([
    tx.account.findMany({ orderBy: { id: "asc" } }),
    tx.voucher.groupBy({ by: ["type", "accountId"], where: { status: "ACTIVE", type: { in: types }, date: dateF, accountId: { not: null } }, _sum: { amount: true, paidAmount: true } }),
    tx.voucher.groupBy({ by: ["toAccountId"], where: { status: "ACTIVE", type: "TRANSFER", date: dateF, toAccountId: { not: null } }, _sum: { amount: true } }),
    upTo
      ? tx.$queryRaw<{ accountId: number; amount: Prisma.Decimal }[]>`SELECT r."accountId", SUM(r."amount") AS amount FROM "DayReceipt" r JOIN "DayClosing" d ON d."id" = r."dayClosingId" WHERE d."date" <= ${upTo}::date GROUP BY r."accountId"`
      : tx.$queryRaw<{ accountId: number; amount: Prisma.Decimal }[]>`SELECT "accountId", SUM("amount") AS amount FROM "DayReceipt" GROUP BY "accountId"`,
    tx.dailySalesTotal.groupBy({ by: ["accountId"], where: { accountId: { not: null }, date: dateF }, _sum: { sales: true } }),
    upTo
      ? tx.$queryRaw<{ accountId: number; amount: Prisma.Decimal }[]>`SELECT p."accountId", SUM(p."amount") AS amount FROM "VoucherPayment" p JOIN "Voucher" v ON v."id" = p."voucherId" WHERE v."status" = 'ACTIVE' AND v."date" <= ${upTo}::date GROUP BY p."accountId"`
      : tx.$queryRaw<{ accountId: number; amount: Prisma.Decimal }[]>`SELECT p."accountId", SUM(p."amount") AS amount FROM "VoucherPayment" p JOIN "Voucher" v ON v."id" = p."voucherId" WHERE v."status" = 'ACTIVE' GROUP BY p."accountId"`,
  ]);
  const bal = new Map<number, Decimal>(accounts.map((a) => [a.id, D(a.openingBalance)]));
  const add = (id: number | null, v: Decimal) => {
    if (id !== null && bal.has(id)) bal.set(id, bal.get(id)!.plus(v));
  };
  for (const v of out) {
    const amt = D(v._sum.amount ?? 0);
    if (v.type === "RECEIPT") add(v.accountId, amt);
    else if (v.type === "PAYMENT" || v.type === "EXPENSE" || v.type === "TRANSFER") add(v.accountId, amt.neg());
    else if (v.type === "PURCHASE") add(v.accountId, D(v._sum.paidAmount ?? 0).neg());
  }
  for (const t of inT) add(t.toAccountId, D(t._sum.amount ?? 0));
  for (const r of dayRec) add(r.accountId, D(r.amount));
  for (const t of dayTot) add(t.accountId, D(t._sum.sales ?? 0));
  for (const p of salePay) add(p.accountId, D(p.amount));
  return accounts.map((a) => ({ account: a, balance: bal.get(a.id)! }));
}

/** + means the party owes us; - means we owe them. Totals come from the database, not every entry. */
export async function partyBalances(tx: Tx = db) {
  const [parties, vouchers, credits] = await Promise.all([
    tx.party.findMany({ orderBy: { name: "asc" } }),
    tx.voucher.groupBy({
      by: ["partyId", "type"],
      where: { status: "ACTIVE", partyId: { not: null }, type: { in: ["RECEIPT", "PAYMENT", "PURCHASE", "SALE"] } },
      _sum: { amount: true, paidAmount: true },
      _max: { date: true },
    }),
    tx.$queryRaw<{ partyId: number; amount: Prisma.Decimal; last: Date }[]>`
      SELECT c."partyId", SUM(c."amount") AS amount, MAX(d."date") AS last FROM "DayCredit" c JOIN "DayClosing" d ON d."id" = c."dayClosingId" GROUP BY c."partyId"`,
  ]);
  const bal = new Map<number, Decimal>(parties.map((p) => [p.id, D(p.openingBalance)]));
  const last = new Map<number, string>();
  const add = (id: number, v: Decimal, d: Date | null) => {
    bal.set(id, (bal.get(id) ?? ZERO).plus(v));
    if (!d) return;
    const s = fromDate(d);
    if ((last.get(id) ?? "") < s) last.set(id, s);
  };
  for (const v of vouchers) add(v.partyId!, partyEffect(v.type, D(v._sum.amount ?? 0), D(v._sum.paidAmount ?? 0)), v._max.date);
  for (const c of credits) add(c.partyId, D(c.amount), c.last);
  return parties.map((p) => ({ party: p, balance: bal.get(p.id)!, lastActivity: last.get(p.id) ?? null }));
}

export function partyEffect(type: VoucherType, amount: Decimal, paid: Decimal) {
  if (type === "SALE") return amount.minus(paid); // what the customer still owes for the sale
  if (type === "RECEIPT") return amount.neg();
  if (type === "PAYMENT") return amount;
  if (type === "PURCHASE") return amount.minus(paid).neg();
  return ZERO;
}

export async function partyStatement(partyId: number, tx: Tx = db) {
  const [party, vouchers, credits] = await Promise.all([
    tx.party.findUniqueOrThrow({ where: { id: partyId } }),
    tx.voucher.findMany({
      where: { partyId, type: { in: ["RECEIPT", "PAYMENT", "PURCHASE", "SALE"] } },
      orderBy: [{ date: "asc" }, { id: "asc" }],
    }),
    tx.dayCredit.findMany({ where: { partyId }, include: { dayClosing: true } }),
  ]);
  // "out" and "in" are from the shop's side: goods sold or money paid went OUT; money received or goods bought came IN.
  // Out raises what the party owes us; In lowers it.
  type Row = { date: string; ref: string; href: string | null; text: string; out: Decimal; in: Decimal; cancelled: boolean };
  const rows: Row[] = [];
  for (const v of vouchers) {
    const amount = D(v.amount), paid = D(v.paidAmount);
    // A sale shows the goods that went out and the money received with it on the same line, so a
    // sale paid in full at the counter is listed for reference and leaves the balance unchanged.
    // A purchase likewise: goods came in, money paid with it went out.
    let out = ZERO, inn = ZERO, label: string;
    if (v.type === "SALE") {
      out = amount;
      inn = paid;
      label = `${v.channel === "WHOLESALE" ? "Wholesale" : "Retail"} sale` + (paid.isZero() ? " on credit" : paid.gte(amount) ? " (paid in full at sale)" : ` (paid ${paid.toFixed(2)} at sale)`);
    } else if (v.type === "PURCHASE") {
      inn = amount;
      out = paid;
      label = `Purchase ${fmtBill(v.billNo)}`.trim() + (paid.isZero() ? " on credit" : paid.gte(amount) ? " (paid in full)" : ` (paid ${paid.toFixed(2)} with it)`);
    } else {
      const e = partyEffect(v.type, amount, paid);
      out = e.gt(0) ? e : ZERO;
      inn = e.lt(0) ? e.neg() : ZERO;
      label = v.type === "RECEIPT" ? "Received" : "Paid";
    }
    rows.push({
      date: fromDate(v.date),
      ref: v.number,
      href: `/${v.type === "SALE" ? "sales" : v.type === "PURCHASE" ? "purchases" : "money"}/${v.id}`,
      text: label + (v.note ? ` · ${v.note}` : ""),
      out,
      in: inn,
      cancelled: v.status === "CANCELLED",
    });
  }
  for (const c of credits) {
    const d = fromDate(c.dayClosing.date);
    rows.push({ date: d, ref: "Day " + d, href: `/closing/${d}`, text: "Wholesale on credit", out: D(c.amount), in: ZERO, cancelled: false });
  }
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  let run = D(party.openingBalance);
  const withBal = rows.map((r) => {
    if (!r.cancelled) run = run.plus(r.out).minus(r.in);
    return { ...r, balance: run };
  });
  return { party, opening: D(party.openingBalance), rows: withBal, closing: run };
}
/** Balance in plain words from the shop's side: + they owe us (to receive), - we owe them (to pay). */
export function balanceWords(b: Decimal, fmt: (d: Decimal) => string) {
  return b.isZero() ? "Settled" : b.gt(0) ? `${fmt(b)} to receive` : `${fmt(b.neg())} to pay`;
}
const fmtBill = (b: string | null) => (b ? `bill ${b} ` : "");

export async function accountBook(accountId: number, from: string, to: string, tx: Tx = db) {
  const account = await tx.account.findUniqueOrThrow({ where: { id: accountId } });
  const all = await accountBalances(fromDateMinus1(from), tx);
  const opening = all.find((a) => a.account.id === accountId)!.balance;
  const range = { gte: toDate(from), lte: toDate(to) };
  const [vouchers, dayRec, dayTot, salePay] = await Promise.all([
    tx.voucher.findMany({
      where: { status: "ACTIVE", date: range, OR: [{ accountId }, { toAccountId: accountId }] },
      include: { party: true, expenseCategory: true, account: true, toAccount: true },
      orderBy: [{ date: "asc" }, { id: "asc" }],
    }),
    tx.dayReceipt.findMany({ where: { accountId, dayClosing: { date: range } }, include: { dayClosing: true } }),
    tx.dailySalesTotal.findMany({ where: { accountId, date: range }, select: { date: true, channel: true, sales: true } }),
    tx.voucherPayment.findMany({ where: { accountId, voucher: { status: "ACTIVE", date: range } }, select: { amount: true, voucher: { select: { id: true, number: true, date: true, channel: true, note: true, party: { select: { name: true } } } } } }),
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
  for (const p of salePay) {
    const v = p.voucher;
    rows.push({ date: fromDate(v.date), ref: v.number, href: `/sales/${v.id}`, text: `${v.channel === "WHOLESALE" ? "Wholesale" : "Retail"} sale${v.party ? " · " + v.party.name : ""}${v.note ? " · " + v.note : ""}`, inAmt: D(p.amount), outAmt: ZERO });
  }
  for (const t of dayTot) {
    const d = fromDate(t.date);
    rows.push({ date: d, ref: "Day " + d, href: `/reports?tab=daily&from=${d}&to=${d}`, text: `${t.channel === "RETAIL" ? "Retail" : "Wholesale"} sales (day total)`, inAmt: D(t.sales), outAmt: ZERO });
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
  await ensureStock();
  const range = { gte: toDate(from), lte: toDate(to) };
  const [sales, purchases, expenses, closings, totals, invoices, valueSales] = await Promise.all([
    tx.$queryRaw<{ date: Date; channel: "RETAIL" | "WHOLESALE"; sales: Prisma.Decimal | null; cost: Prisma.Decimal | null }[]>`
      SELECT d."date", s."channel", SUM(s."sales") AS sales, SUM(s."cost") AS cost
      FROM "SaleLine" s JOIN "DayClosing" d ON d."id" = s."dayClosingId"
      WHERE d."date" BETWEEN ${from}::date AND ${to}::date GROUP BY d."date", s."channel"`,
    tx.voucher.groupBy({ by: ["date"], where: { type: "PURCHASE", status: "ACTIVE", date: range }, _sum: { amount: true } }),
    tx.voucher.groupBy({ by: ["date"], where: { type: "EXPENSE", status: "ACTIVE", date: range }, _sum: { amount: true } }),
    tx.dayClosing.findMany({ where: { date: range }, select: { date: true, status: true, holiday: true } }),
    tx.dailySalesTotal.findMany({ where: { date: range }, select: { date: true, channel: true, sales: true, profit: true } }),
    tx.$queryRaw<{ date: Date; channel: "RETAIL" | "WHOLESALE"; sales: Prisma.Decimal | null; cost: Prisma.Decimal | null }[]>`
      SELECT v."date", v."channel", SUM(l."amount") AS sales, SUM(l."cost") AS cost
      FROM "VoucherLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
      WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."date" BETWEEN ${from}::date AND ${to}::date GROUP BY v."date", v."channel"`,
    tx.$queryRaw<{ date: Date; channel: "RETAIL" | "WHOLESALE"; sales: Prisma.Decimal | null; cost: Prisma.Decimal | null }[]>`
      SELECT v."date", v."channel", SUM(l."sales") AS sales, SUM(l."cost") AS cost
      FROM "SaleValueLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
      WHERE v."status" = 'ACTIVE' AND v."date" BETWEEN ${from}::date AND ${to}::date GROUP BY v."date", v."channel"`,
  ]);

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
    let r = map.get(date);
    if (!r) {
      r = { date, status: "-", holiday: false, retailSales: ZERO, retailProfit: ZERO, wholesaleSales: ZERO, wholesaleProfit: ZERO, sales: ZERO, cost: ZERO, profit: ZERO, purchases: ZERO, expenses: ZERO };
      map.set(date, r);
    }
    return r;
  };
  for (const c of closings) {
    const r = get(fromDate(c.date));
    r.status = c.status;
    r.holiday = c.holiday;
  }
  // day totals (from the WhatsApp sales chat) carry sales and profit; cost is the difference
  const all = [...sales, ...invoices, ...valueSales, ...totals.map((t) => ({ date: t.date, channel: t.channel, sales: t.sales, cost: D(t.sales).minus(D(t.profit)) as unknown as Prisma.Decimal }))];
  for (const x of all) {
    const r = get(fromDate(x.date));
    const sa = D(x.sales ?? 0), co = D(x.cost ?? 0), pr = sa.minus(co);
    if (x.channel === "RETAIL") {
      r.retailSales = r.retailSales.plus(sa);
      r.retailProfit = r.retailProfit.plus(pr);
    } else {
      r.wholesaleSales = r.wholesaleSales.plus(sa);
      r.wholesaleProfit = r.wholesaleProfit.plus(pr);
    }
    r.sales = r.sales.plus(sa);
    r.cost = r.cost.plus(co);
    r.profit = r.profit.plus(pr);
  }
  for (const p of purchases) get(fromDate(p.date)).purchases = D(p._sum.amount);
  for (const e of expenses) get(fromDate(e.date)).expenses = D(e._sum.amount);
  return [...map.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
}

/** Sales totals for a period: retail, wholesale, profit, and how they were paid. */
export async function salesSummary(from: string, to: string, tx: Tx = db) {
  const [days, pay, dayRec, dayCredit, totals] = await Promise.all([
    dailySummary(from, to, tx),
    tx.$queryRaw<{ type: string; amount: Prisma.Decimal }[]>`
      SELECT a."type", SUM(p."amount") AS amount FROM "VoucherPayment" p JOIN "Voucher" v ON v."id" = p."voucherId" JOIN "Account" a ON a."id" = p."accountId"
      WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."date" BETWEEN ${from}::date AND ${to}::date GROUP BY a."type"`,
    tx.$queryRaw<{ type: string; amount: Prisma.Decimal }[]>`
      SELECT a."type", SUM(r."amount") AS amount FROM "DayReceipt" r JOIN "DayClosing" d ON d."id" = r."dayClosingId" JOIN "Account" a ON a."id" = r."accountId"
      WHERE d."date" BETWEEN ${from}::date AND ${to}::date GROUP BY a."type"`,
    tx.$queryRaw<{ amount: Prisma.Decimal | null }[]>`
      SELECT SUM(c."amount") AS amount FROM "DayCredit" c JOIN "DayClosing" d ON d."id" = c."dayClosingId" WHERE d."date" BETWEEN ${from}::date AND ${to}::date`,
    tx.$queryRaw<{ type: string | null; amount: Prisma.Decimal }[]>`
      SELECT a."type", SUM(t."sales") AS amount FROM "DailySalesTotal" t LEFT JOIN "Account" a ON a."id" = t."accountId"
      WHERE t."date" BETWEEN ${from}::date AND ${to}::date GROUP BY a."type"`,
  ]);
  const s = (k: "retailSales" | "wholesaleSales" | "sales" | "profit") => days.reduce((a, r) => a.plus(r[k]), ZERO);
  const by = (rows: { type: string | null; amount: Prisma.Decimal }[], cash: boolean) => rows.filter((r) => r.type !== null && (r.type === "CASH") === cash).reduce((a, r) => a.plus(D(r.amount)), ZERO);
  const cash = by(pay, true).plus(by(dayRec, true)).plus(by(totals, true));
  const bank = by(pay, false).plus(by(dayRec, false)).plus(by(totals, false));
  const unlinked = totals.filter((t) => t.type === null).reduce((a, r) => a.plus(D(r.amount)), ZERO);
  const total = s("sales");
  return { retail: s("retailSales"), wholesale: s("wholesaleSales"), total, profit: s("profit"), cash, bank, unlinked, credit: total.minus(cash).minus(bank).minus(unlinked), closingCredit: D(dayCredit[0]?.amount ?? 0) };
}
