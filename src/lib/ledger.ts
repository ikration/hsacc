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

/** Sales returns are numbered SR-0001, purchase returns PR-0001, apart from the sales and purchases. */
export const RETURN_PREFIX = { SALE: "SR", PURCHASE: "PR" } as const;

export async function nextNumber(tx: Tx, type: VoucherType, isReturn = false) {
  const prefix = isReturn && (type === "SALE" || type === "PURCHASE") ? RETURN_PREFIX[type] : PREFIX[type];
  const last = await tx.voucher.findFirst({ where: { type, number: { startsWith: `${prefix}-` } }, orderBy: { id: "desc" }, select: { number: true } });
  const n = last ? parseInt(last.number.split("-")[1], 10) + 1 : 1;
  return `${prefix}-${String(n).padStart(4, "0")}`;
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

/**
 * The stock reminder on Home: how many items are below zero, and how many are low (at or under their
 * low-stock level but not below zero). No item is in both. The items are those of the Stock page's
 * "Low or below zero" list, so the two counts add up to its length.
 */
export function stockAlerts(rows: { product: { active: boolean }; qty: Decimal; low: boolean; negative: boolean }[]) {
  const shown = rows.filter((r) => r.product.active || !r.qty.isZero());
  return { low: shown.filter((r) => r.low && !r.negative).length, negative: shown.filter((r) => r.negative).length };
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

// ---------- Parties ----------
//
// One party can be both a customer and a supplier. Two separate figures are kept for each party,
// worked out from the entries (never stored):
//   receivable side = opening (if they owed us) + sales on credit (incl. day-end credit) − receipts
//   payable side    = opening (if we owed them) + purchases on credit − payments
// Money received or paid with the sale/purchase itself is taken off that sale/purchase only.
// If one side goes below zero it is an advance and moves to the other side (money they paid us in
// advance is something we owe them, and the other way round). Two advances cancel each other.
// To receive − To pay is always the same net balance as before (+ they owe us, − we owe them).

export type PartyTotals = {
  sales: Decimal; // every sale to them (value of goods), incl. day-end wholesale credit
  purchases: Decimal; // every purchase from them
  receipts: Decimal; // receipt entries from them
  payments: Decimal; // payment entries to them
  paidAtSale: Decimal; // money received with the sales themselves
  paidAtPurchase: Decimal; // money paid with the purchases themselves
};

/** Splits a party's position into To receive and To pay (see the note above). */
export function splitBalance(opening: Decimal, t: PartyTotals) {
  const r = (opening.gt(0) ? opening : ZERO).plus(t.sales).minus(t.paidAtSale).minus(t.receipts);
  const p = (opening.lt(0) ? opening.neg() : ZERO).plus(t.purchases).minus(t.paidAtPurchase).minus(t.payments);
  const advRec = r.lt(0) ? r.neg() : ZERO; // they paid us more than they owed: we owe them
  const advPay = p.lt(0) ? p.neg() : ZERO; // we paid them more than we owed: they owe us
  const both = Decimal.min(advRec, advPay);
  const receive = (r.gt(0) ? r : ZERO).plus(advPay).minus(both);
  const pay = (p.gt(0) ? p : ZERO).plus(advRec).minus(both);
  return { receive, pay, net: receive.minus(pay) };
}

const noTotals = (): PartyTotals => ({ sales: ZERO, purchases: ZERO, receipts: ZERO, payments: ZERO, paidAtSale: ZERO, paidAtPurchase: ZERO });

export type PartyBalance = {
  party: Prisma.PartyGetPayload<object>;
  /** net: + they owe us, − we owe them */
  balance: Decimal;
  receive: Decimal;
  pay: Decimal;
  totals: PartyTotals;
  lastActivity: string | null;
};

/**
 * Every party (or only `ids`) with To receive, To pay, net balance and totals. Totals are added up
 * by the database. Records merged into another party are left out unless `withMerged`.
 */
export async function partyBalances(tx: Tx = db, opts: { ids?: number[]; withMerged?: boolean; upTo?: string } = {}): Promise<PartyBalance[]> {
  const ids = opts.ids;
  if (ids && !ids.length) return [];
  const cond = [Prisma.sql`TRUE`];
  if (ids) cond.push(Prisma.sql`c."partyId" = ANY(${ids}::int[])`);
  if (opts.upTo) cond.push(Prisma.sql`d."date" <= ${opts.upTo}::date`);
  const [parties, vouchers, credits] = await Promise.all([
    tx.party.findMany({ where: { ...(ids ? { id: { in: ids } } : {}), ...(opts.withMerged || ids ? {} : { mergedIntoId: null }) }, orderBy: { name: "asc" } }),
    tx.voucher.groupBy({
      by: ["partyId", "type"],
      where: { status: "ACTIVE", partyId: ids ? { in: ids } : { not: null }, type: { in: ["RECEIPT", "PAYMENT", "PURCHASE", "SALE"] }, ...(opts.upTo ? { date: { lte: toDate(opts.upTo) } } : {}) },
      _sum: { amount: true, paidAmount: true },
      _max: { date: true },
    }),
    tx.$queryRaw<{ partyId: number; amount: Prisma.Decimal; last: Date }[]>`
      SELECT c."partyId", SUM(c."amount") AS amount, MAX(d."date") AS last FROM "DayCredit" c JOIN "DayClosing" d ON d."id" = c."dayClosingId"
      WHERE ${Prisma.join(cond, " AND ")} GROUP BY c."partyId"`,
  ]);
  const tot = new Map<number, PartyTotals>();
  const last = new Map<number, string>();
  const get = (id: number) => {
    let t = tot.get(id);
    if (!t) tot.set(id, (t = noTotals()));
    return t;
  };
  const seen = (id: number, d: Date | null) => {
    if (!d) return;
    const s = fromDate(d);
    if ((last.get(id) ?? "") < s) last.set(id, s);
  };
  for (const v of vouchers) {
    const t = get(v.partyId!), amt = D(v._sum.amount ?? 0), paid = D(v._sum.paidAmount ?? 0);
    if (v.type === "SALE") {
      t.sales = t.sales.plus(amt);
      t.paidAtSale = t.paidAtSale.plus(paid);
    } else if (v.type === "PURCHASE") {
      t.purchases = t.purchases.plus(amt);
      t.paidAtPurchase = t.paidAtPurchase.plus(paid);
    } else if (v.type === "RECEIPT") t.receipts = t.receipts.plus(amt);
    else if (v.type === "PAYMENT") t.payments = t.payments.plus(amt);
    seen(v.partyId!, v._max.date);
  }
  for (const c of credits) {
    const t = get(c.partyId);
    t.sales = t.sales.plus(D(c.amount));
    seen(c.partyId, c.last);
  }
  return parties.map((p) => {
    const totals = tot.get(p.id) ?? noTotals();
    const s = splitBalance(D(p.openingBalance), totals);
    return { party: p, balance: s.net, receive: s.receive, pay: s.pay, totals, lastActivity: last.get(p.id) ?? null };
  });
}

/** Sum of To receive and To pay over parties. */
export function partyTotalsOf(rows: { receive: Decimal; pay: Decimal }[]) {
  const receive = sum(rows.map((r) => r.receive)), pay = sum(rows.map((r) => r.pay));
  return { receive, pay, net: receive.minus(pay) };
}

/** Change in the net balance (+ they owe us more) from one entry. */
export function partyEffect(type: VoucherType, amount: Decimal, paid: Decimal) {
  if (type === "SALE") return amount.minus(paid); // what the customer still owes for the sale
  if (type === "RECEIPT") return amount.neg();
  if (type === "PAYMENT") return amount;
  if (type === "PURCHASE") return amount.minus(paid).neg();
  return ZERO;
}

export type LedgerKind = "SALE" | "PURCHASE" | "RECEIPT" | "PAYMENT";
export const LEDGER_KINDS: Record<LedgerKind, string> = { SALE: "Sale", PURCHASE: "Purchase", RECEIPT: "Receipt", PAYMENT: "Payment" };
export type StatementFilter = { from?: string; to?: string; kind?: LedgerKind | "" };

/**
 * One combined ledger for a party, from the shop's books:
 *   Debit  = goods sold to them or money paid to them (they owe us more; "Out" from the shop)
 *   Credit = money received from them or goods bought from them (they owe us less; "In" to the shop)
 *   Balance = opening + debits − credits: + to receive (Dr), − to pay (Cr).
 * A sale paid at the counter shows the sale as a debit and the money received with it as a credit on
 * the same line, so it is listed and leaves the balance unchanged (same for a purchase paid with it).
 *
 * With a date range, the first row is the balance brought forward to the start date. With a type
 * filter, only those rows are listed but each keeps its true running balance.
 */
export async function partyStatement(partyId: number, tx: Tx = db, f: StatementFilter = {}) {
  const [party, vouchers, credits] = await Promise.all([
    tx.party.findUniqueOrThrow({ where: { id: partyId } }),
    tx.voucher.findMany({
      where: { partyId, type: { in: ["RECEIPT", "PAYMENT", "PURCHASE", "SALE"] } },
      include: { payments: { include: { account: { select: { name: true } } } }, account: { select: { name: true } }, settles: { include: { sale: { select: { number: true } } }, orderBy: { saleId: "asc" } } },
      orderBy: [{ date: "asc" }, { id: "asc" }],
    }),
    tx.dayCredit.findMany({ where: { partyId }, include: { dayClosing: true } }),
  ]);
  // against: the invoice / bill number(s) a receipt or payment belongs to
  type Row = { date: string; ref: string; href: string | null; kind: LedgerKind; text: string; out: Decimal; in: Decimal; cancelled: boolean; seq: number; against: string | null };
  const rows: Row[] = [];
  for (const v of vouchers) {
    const amount = D(v.amount), paid = D(v.paidAmount);
    const base = {
      date: fromDate(v.date),
      ref: v.number,
      href: `/${v.type === "SALE" ? "sales" : v.type === "PURCHASE" ? "purchases" : "money"}/${v.id}`,
      cancelled: v.status === "CANCELLED",
      seq: v.id,
      note: v.note ? ` · ${v.note}` : "",
    };
    const accts = [...new Set(v.payments.map((p) => p.account.name).concat(v.account && !v.payments.length ? [v.account.name] : []))].join(", ");
    if ((v.type === "SALE" || v.type === "PURCHASE") && v.isReturn) {
      // Returns are saved negative. A sales return is a credit (In: they owe us less) and money refunded
      // to them a debit (Out); a purchase return is a debit and money the supplier refunded a credit.
      const sale = v.type === "SALE";
      const back = amount.neg(), refund = paid.neg();
      const label = sale ? `Sales return${v.channel === "WHOLESALE" ? " (wholesale)" : ""}` : `Purchase return ${fmtBill(v.billNo)}`.trim();
      rows.push({ ...base, kind: v.type as LedgerKind, text: label + base.note, out: sale ? ZERO : back, in: sale ? back : ZERO, against: null });
      if (refund.gt(0))
        rows.push({
          ...base,
          seq: v.id + 0.5,
          kind: sale ? "PAYMENT" : "RECEIPT",
          text: `Refund ${sale ? "paid" : "received"} against ${v.number}${accts ? ` · ${accts}` : ""}`,
          out: sale ? refund : ZERO,
          in: sale ? ZERO : refund,
          against: v.number,
        });
    } else if (v.type === "SALE" || v.type === "PURCHASE") {
      const sale = v.type === "SALE";
      // The invoice / bill once, on its own line: a sale is a debit (Out), a purchase a credit (In)
      const label = sale ? `${v.channel === "WHOLESALE" ? "Wholesale" : "Retail"} sale` : `Purchase ${fmtBill(v.billNo)}`.trim();
      // freight is part of the bill total; named so the party sees what the amount includes
      const freight = D(v.freight);
      const fr = freight.isZero() ? "" : ` (incl. freight ${freight.toFixed(2)})`;
      rows.push({ ...base, kind: v.type as LedgerKind, text: label + fr + base.note, out: sale ? amount : ZERO, in: sale ? ZERO : amount, against: null });
      // Money paid with it is its own receipt / payment line that names the invoice (never a Dr and Cr on one line)
      if (paid.gt(0))
        rows.push({
          ...base,
          seq: v.id + 0.5,
          kind: sale ? "RECEIPT" : "PAYMENT",
          text: `${sale ? "Received" : "Paid"} at ${sale ? "sale" : "purchase"} against ${v.number}${accts ? ` · ${accts}` : ""}`,
          out: sale ? ZERO : paid,
          in: sale ? paid : ZERO,
          against: v.number,
        });
    } else {
      const e = partyEffect(v.type, amount, paid);
      // invoices a receipt was settled against, with the amounts when they need telling apart
      const all = v.settles.length === 1 && D(v.settles[0].amount).eq(amount);
      const inv = v.settles.map((s) => s.sale.number + (all ? "" : ` (${D(s.amount).toFixed(2)})`)).join(", ");
      rows.push({
        ...base,
        kind: v.type as LedgerKind,
        text: (v.type === "RECEIPT" ? "Money received" : "Money paid") + (inv ? ` against ${inv}` : "") + (accts ? ` · ${accts}` : "") + base.note,
        out: e.gt(0) ? e : ZERO,
        in: e.lt(0) ? e.neg() : ZERO,
        against: v.settles.map((s) => s.sale.number).join(", ") || null,
      });
    }
  }
  for (const c of credits) {
    const d = fromDate(c.dayClosing.date);
    rows.push({ date: d, ref: "Day " + d, href: `/closing/${d}`, kind: "SALE", text: "Wholesale on credit (day closing)", out: D(c.amount), in: ZERO, cancelled: false, seq: 0, against: null });
  }
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.seq - b.seq));
  const opening = D(party.openingBalance);
  let run = opening;
  const all = rows.map((r) => {
    if (!r.cancelled) run = run.plus(r.out).minus(r.in);
    return { ...r, debit: r.out, credit: r.in, balance: run };
  });
  const closing = run;
  // balance brought forward to the start of the range
  let broughtForward = opening;
  for (const r of all) if (f.from && r.date < f.from) broughtForward = r.balance;
  const inRange = all.filter((r) => (!f.from || r.date >= f.from) && (!f.to || r.date <= f.to));
  const shown = inRange.filter((r) => !f.kind || r.kind === f.kind);
  const endBalance = inRange.length ? inRange[inRange.length - 1].balance : f.from ? broughtForward : opening;
  const live = shown.filter((r) => !r.cancelled);
  return {
    party,
    opening,
    /** balance at the start of the range (= opening when there is no start date) */
    broughtForward,
    rows: shown,
    totalDebit: sum(live.map((r) => r.debit)),
    totalCredit: sum(live.map((r) => r.credit)),
    /** balance at the end of the range */
    endBalance,
    /** balance now, after every entry */
    closing,
    filtered: !!(f.from || f.to || f.kind),
  };
}

/** Balance in plain words from the shop's side: + they owe us (to receive), - we owe them (to pay). */
export function balanceWords(b: Decimal, fmt: (d: Decimal) => string) {
  return b.isZero() ? "Settled" : b.gt(0) ? `${fmt(b)} receivable (In)` : `${fmt(b.neg())} payable (Out)`;
}
/** Running balance in ledger style: "₹500.00 Dr" (to receive) / "₹500.00 Cr" (to pay). */
export function balanceDrCr(b: Decimal, fmt: (d: Decimal) => string) {
  return b.isZero() ? "0.00" : b.gt(0) ? `${fmt(b)} Dr` : `${fmt(b.neg())} Cr`;
}
/** "Net receivable ₹3,000.00" / "Net payable ₹6,000.00" / "Settled". */
export function netWords(b: Decimal, fmt: (d: Decimal) => string) {
  return b.isZero() ? "Settled" : b.gt(0) ? `Net receivable ${fmt(b)}` : `Net payable ${fmt(b.neg())}`;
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
    else if (v.type === "PURCHASE" && v.isReturn) [inAmt, text] = [D(v.paidAmount).neg(), `Purchase return refund${v.party ? " from " + v.party.name : ""} (${v.number})`];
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
    const amt = D(p.amount);
    // a negative payment is money refunded on a sales return
    if (amt.lt(0)) rows.push({ date: fromDate(v.date), ref: v.number, href: `/sales/${v.id}`, text: `Refund on sales return${v.party ? " · " + v.party.name : ""}${v.note ? " · " + v.note : ""}`, inAmt: ZERO, outAmt: amt.neg() });
    else rows.push({ date: fromDate(v.date), ref: v.number, href: `/sales/${v.id}`, text: `${v.channel === "WHOLESALE" ? "Wholesale" : "Retail"} sale${v.party ? " · " + v.party.name : ""}${v.note ? " · " + v.note : ""}`, inAmt: amt, outAmt: ZERO });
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

type SalesAgg = { date: Date; channel: "RETAIL" | "WHOLESALE"; sales: Prisma.Decimal | null; costed: Prisma.Decimal | null; cost: Prisma.Decimal | null };

export async function dailySummary(from: string, to: string, tx: Tx = db) {
  await ensureStock();
  const range = { gte: toDate(from), lte: toDate(to) };
  const [sales, purchases, expenses, closings, totals, invoices, valueSales] = await Promise.all([
    // costed: sales of the lines with a cost typed at the sale; cost: their cost (see sale-profit.ts).
    // Lines without one are Cost pending and are left out of cost and profit.
    tx.$queryRaw<SalesAgg[]>`
      SELECT d."date", s."channel", SUM(s."sales") AS sales, SUM(CASE WHEN s."inputMode" <> 'SALES' THEN s."sales" END) AS costed, SUM(CASE WHEN s."inputMode" <> 'SALES' THEN s."cost" END) AS cost
      FROM "SaleLine" s JOIN "DayClosing" d ON d."id" = s."dayClosingId"
      WHERE d."date" BETWEEN ${from}::date AND ${to}::date GROUP BY d."date", s."channel"`,
    tx.voucher.groupBy({ by: ["date"], where: { type: "PURCHASE", status: "ACTIVE", date: range }, _sum: { amount: true } }),
    tx.voucher.groupBy({ by: ["date"], where: { type: "EXPENSE", status: "ACTIVE", date: range }, _sum: { amount: true } }),
    tx.dayClosing.findMany({ where: { date: range }, select: { date: true, status: true, holiday: true } }),
    tx.dailySalesTotal.findMany({ where: { date: range }, select: { date: true, channel: true, sales: true, profit: true } }),
    tx.$queryRaw<SalesAgg[]>`
      SELECT v."date", v."channel", SUM(l."amount") AS sales, SUM(CASE WHEN l."enteredCost" IS NOT NULL THEN l."amount" END) AS costed, SUM(l."enteredCost") AS cost
      FROM "VoucherLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
      WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."date" BETWEEN ${from}::date AND ${to}::date GROUP BY v."date", v."channel"`,
    tx.$queryRaw<SalesAgg[]>`
      SELECT v."date", v."channel", SUM(l."sales") AS sales, SUM(CASE WHEN l."costEntered" THEN l."sales" END) AS costed, SUM(CASE WHEN l."costEntered" THEN l."cost" END) AS cost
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
    /** of each channel's sales: the part with a cost entered (its profit is worked out on this) */
    retailCosted: Decimal;
    wholesaleCosted: Decimal;
    sales: Decimal;
    /** sales with a cost entered, and the rest (Cost pending) */
    costedSales: Decimal;
    pendingSales: Decimal;
    cost: Decimal;
    profit: Decimal;
    purchases: Decimal;
    expenses: Decimal;
  };
  const map = new Map<string, Row>();
  const get = (date: string) => {
    let r = map.get(date);
    if (!r) {
      r = { date, status: "-", holiday: false, retailSales: ZERO, retailProfit: ZERO, wholesaleSales: ZERO, wholesaleProfit: ZERO, retailCosted: ZERO, wholesaleCosted: ZERO, sales: ZERO, costedSales: ZERO, pendingSales: ZERO, cost: ZERO, profit: ZERO, purchases: ZERO, expenses: ZERO };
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
  const all: { date: Date; channel: "RETAIL" | "WHOLESALE"; sales: Prisma.Decimal | Decimal | null; costed: Prisma.Decimal | Decimal | null; cost: Prisma.Decimal | Decimal | null }[] = [
    ...sales,
    ...invoices,
    ...valueSales,
    ...totals.map((t) => ({ date: t.date, channel: t.channel, sales: t.sales, costed: t.sales, cost: D(t.sales).minus(D(t.profit)) })),
  ];
  for (const x of all) {
    const r = get(fromDate(x.date));
    const sa = D(x.sales ?? 0), cs = D(x.costed ?? 0), co = D(x.cost ?? 0), pr = cs.minus(co);
    if (x.channel === "RETAIL") {
      r.retailSales = r.retailSales.plus(sa);
      r.retailProfit = r.retailProfit.plus(pr);
      r.retailCosted = r.retailCosted.plus(cs);
    } else {
      r.wholesaleSales = r.wholesaleSales.plus(sa);
      r.wholesaleProfit = r.wholesaleProfit.plus(pr);
      r.wholesaleCosted = r.wholesaleCosted.plus(cs);
    }
    r.sales = r.sales.plus(sa);
    r.costedSales = r.costedSales.plus(cs);
    r.pendingSales = r.pendingSales.plus(sa.minus(cs));
    r.cost = r.cost.plus(co);
    r.profit = r.profit.plus(pr);
  }
  for (const p of purchases) get(fromDate(p.date)).purchases = D(p._sum.amount);
  for (const e of expenses) get(fromDate(e.date)).expenses = D(e._sum.amount);
  return [...map.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
}

/** Sales totals for a period: retail, wholesale, profit, and how they were paid. */
/**
 * salesSummary day by day: for each day with sales, the sales, what was received with them (cash,
 * bank / UPI: payments on invoices, day-end receipts, day totals with an account) and what is still
 * pending (sold on credit, or a day total with no account). Same sources and sums as salesSummary,
 * grouped by date, so the days add up to the period's figures.
 */
export async function salesSummaryByDay(from: string, to: string, tx: Tx = db) {
  type Row = { d: string; type: string | null; amount: Prisma.Decimal | null };
  const [days, pay, dayRec, totals, fr] = await Promise.all([
    dailySummary(from, to, tx),
    tx.$queryRaw<Row[]>`
      SELECT to_char(v."date", 'YYYY-MM-DD') AS d, a."type", SUM(p."amount") AS amount FROM "VoucherPayment" p JOIN "Voucher" v ON v."id" = p."voucherId" JOIN "Account" a ON a."id" = p."accountId"
      WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."date" BETWEEN ${from}::date AND ${to}::date GROUP BY 1, a."type"`,
    tx.$queryRaw<Row[]>`
      SELECT to_char(d."date", 'YYYY-MM-DD') AS d, a."type", SUM(r."amount") AS amount FROM "DayReceipt" r JOIN "DayClosing" d ON d."id" = r."dayClosingId" JOIN "Account" a ON a."id" = r."accountId"
      WHERE d."date" BETWEEN ${from}::date AND ${to}::date GROUP BY 1, a."type"`,
    tx.$queryRaw<Row[]>`
      SELECT to_char(t."date", 'YYYY-MM-DD') AS d, a."type", SUM(t."sales") AS amount FROM "DailySalesTotal" t LEFT JOIN "Account" a ON a."id" = t."accountId"
      WHERE t."date" BETWEEN ${from}::date AND ${to}::date GROUP BY 1, a."type"`,
    tx.$queryRaw<Row[]>`
      SELECT to_char(v."date", 'YYYY-MM-DD') AS d, NULL AS "type", SUM(v."freight") AS amount FROM "Voucher" v
      WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."date" BETWEEN ${from}::date AND ${to}::date GROUP BY 1`,
  ]);
  const sum = (rows: Row[], day: string, f: (r: Row) => boolean) => rows.filter((r) => r.d === day && f(r)).reduce((a, r) => a.plus(D(r.amount ?? 0)), ZERO);
  return days
    .filter((x) => !x.sales.isZero())
    .map((x) => {
      const cash = [pay, dayRec, totals].reduce((a, rows) => a.plus(sum(rows, x.date, (r) => r.type === "CASH")), ZERO);
      const bank = [pay, dayRec, totals].reduce((a, rows) => a.plus(sum(rows, x.date, (r) => r.type !== null && r.type !== "CASH")), ZERO);
      const freight = sum(fr, x.date, () => true);
      // pending = billed (sales + freight) less received: credit sales and day totals with no account
      return { date: x.date, sales: x.sales, freight, cash, bank, received: cash.plus(bank), pending: x.sales.plus(freight).minus(cash).minus(bank) };
    });
}

export async function salesSummary(from: string, to: string, tx: Tx = db) {
  const [days, pay, dayRec, dayCredit, totals, fr] = await Promise.all([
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
    tx.voucher.aggregate({ where: { type: "SALE", status: "ACTIVE", date: { gte: toDate(from), lte: toDate(to) } }, _sum: { freight: true } }),
  ]);
  // freight charged on invoices is billed and paid with them, but isn't sales of goods
  const freight = D(fr._sum.freight ?? 0);
  const s = (k: "retailSales" | "wholesaleSales" | "sales" | "profit" | "costedSales" | "pendingSales" | "cost") => days.reduce((a, r) => a.plus(r[k]), ZERO);
  const by = (rows: { type: string | null; amount: Prisma.Decimal }[], cash: boolean) => rows.filter((r) => r.type !== null && (r.type === "CASH") === cash).reduce((a, r) => a.plus(D(r.amount)), ZERO);
  const cash = by(pay, true).plus(by(dayRec, true)).plus(by(totals, true));
  const bank = by(pay, false).plus(by(dayRec, false)).plus(by(totals, false));
  const unlinked = totals.filter((t) => t.type === null).reduce((a, r) => a.plus(D(r.amount)), ZERO);
  const total = s("sales");
  return { retail: s("retailSales"), wholesale: s("wholesaleSales"), total, profit: s("profit"), costedSales: s("costedSales"), pendingSales: s("pendingSales"), cost: s("cost"), freight, cash, bank, unlinked, credit: total.plus(freight).minus(cash).minus(bank).minus(unlinked), closingCredit: D(dayCredit[0]?.amount ?? 0) };
}
