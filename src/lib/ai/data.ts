import "server-only";
// Read-only data tools for the AI assistant. Each one is a fixed query through the portal's own
// calculations (ledger.ts, sale-profit.ts, stock.ts, ...), so the answers are the same figures the
// reports show. The model never writes SQL and never sees more than these functions return.
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { D, ZERO, money, type Decimal } from "../num";
import { addDays, fromDate, isDateStr, toDate, todayStr } from "../dates";
import { accountBalances, dailySummary, partyBalances, partyStatement, partyTotalsOf, salesSummary, salesSummaryByDay, stockPosition } from "../ledger";
import { groupStockValues, totalStockValue } from "../group-stock";
import { ensureStock, positionsAt } from "../stock";
import { profitByItem, profitByParty, profitLines, profitTotals } from "../sale-profit";
import { cashFlow, salesByGroup } from "../dashboard";
import { isSimilar, nameKey } from "../quick-add";
import { fuzzyScore } from "./match";
import { ApiError, payStatus } from "../mobile-api";

export const n2 = (d: Decimal | Prisma.Decimal | null | undefined) => (d == null ? null : Number(money(D(d)).toString()));
const n = (d: Decimal | Prisma.Decimal | null | undefined) => (d == null ? 0 : Number(D(d).toString()));

/** A problem with what was asked (shown to the user / given back to the model); not a server fault. */
export class ToolError extends ApiError {
  constructor(message: string) {
    super(400, message);
  }
}

/** A date range from the model's arguments: both default to today, at most 400 days. */
export function range(a: { from?: unknown; to?: unknown }) {
  const today = todayStr();
  const to = isDateStr(a.to) ? a.to : today;
  let from = isDateStr(a.from) ? a.from : to;
  if (from > to) throw new ToolError("'from' is after 'to'.");
  if (from < addDays(to, -400)) from = addDays(to, -400);
  return { from, to };
}

const words = (q: string) => q.toLowerCase().split(/[^\p{L}\p{N}.]+/u).filter((w) => w.length > 0).slice(0, 6);

/** How well a name matches what was said (0 = not at all): the word score below, or the approximate one (match.ts). */
function score(name: string, q: string) {
  return Math.max(wordScore(name, q), fuzzyScore(name, q));
}

/** Scores how well a name matches what was said: every word found scores, a close spelling scores less. */
function wordScore(name: string, q: string) {
  const nk = nameKey(name), qk = nameKey(q);
  if (!qk) return 0;
  if (nk === qk) return 100;
  let s = nk.includes(qk) ? 60 : 0;
  const nameWords = words(name);
  for (const w of words(q)) {
    const wk = nameKey(w);
    if (!wk) continue;
    if (nameWords.some((x) => nameKey(x) === wk)) s += 20;
    else if (nk.includes(wk)) s += 12;
    else if (nameWords.some((x) => isSimilar(x, w))) s += 8;
  }
  if (!s && isSimilar(name, q)) s = 10;
  return s;
}

/** Best matches for a spoken name among rows, best first (exact names first). */
export function rank<T extends { name: string }>(rows: T[], q: string, take: number) {
  const scored = rows
    .map((r) => ({ r, s: score(r.name, q) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.r.name.localeCompare(b.r.name));
  // weak matches are dropped when a much better one exists, so a clear name isn't turned into a list
  const best = scored[0]?.s ?? 0;
  return scored
    .filter((x) => x.s >= best * 0.6)
    .slice(0, take)
    .map((x) => x.r);
}

// ---------- items ----------

export async function findItems(a: { query?: unknown; id?: number }) {
  const q = String(a.query ?? "").trim().slice(0, 80);
  if (!q) throw new ToolError("Give the item name to search for.");
  const all = await db.product.findMany({ where: { active: true }, select: { id: true, name: true, code: true, unit: true, groupId: true, salePrice: true, purchasePrice: true, group: { select: { name: true } } } });
  const byCode = all.filter((p) => (a.id ? p.id === a.id : p.code && p.code.toLowerCase() === q.toLowerCase()));
  const hits = byCode.length ? byCode : rank(all, q, 8);
  if (!hits.length) return { matches: [], note: "No item matches. Ask the user for the exact name; do not guess. It can be added as a new item if they want." };
  const ids = hits.map((h) => h.id);
  await ensureStock();
  const [pos, rates] = await Promise.all([
    positionsAt(todayStr(), db, ids),
    db.$queryRaw<{ productId: number; type: string; rate: Prisma.Decimal | null; amount: Prisma.Decimal; qty: Prisma.Decimal }[]>`
      SELECT DISTINCT ON (l."productId", v."type") l."productId", v."type"::text AS type, l."rate", l."amount", l."qty" FROM "VoucherLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
      WHERE v."type" IN ('SALE', 'PURCHASE') AND v."status" = 'ACTIVE' AND v."isReturn" = false AND l."productId" = ANY(${ids}::int[])
      ORDER BY l."productId", v."type", v."date" DESC, l."id" DESC`,
  ]);
  const last = (id: number, type: string) => {
    const r = rates.find((x) => x.productId === id && x.type === type);
    if (!r) return null;
    return r.rate != null ? n2(r.rate) : n(r.qty) ? n2(D(r.amount).div(D(r.qty))) : null;
  };
  return {
    matches: hits.map((p) => ({
      productId: p.id,
      name: p.name,
      code: p.code,
      group: p.group?.name ?? "(no group: can't be bought or sold until a group is set)",
      unit: p.unit,
      stockQty: n(pos.get(p.id)?.qty),
      lastSalePrice: last(p.id, "SALE") ?? n2(p.salePrice),
      lastPurchasePrice: last(p.id, "PURCHASE") ?? n2(p.purchasePrice),
    })),
    note: "Last prices are history only: never use them as the price unless the user agrees.",
  };
}

// ---------- parties ----------

export async function findParties(a: { query?: unknown }) {
  const q = String(a.query ?? "").trim().slice(0, 80);
  if (!q) throw new ToolError("Give the name or mobile number to search for.");
  const all = await db.party.findMany({ where: { active: true, mergedIntoId: null }, select: { id: true, name: true, type: true, phone: true, whatsapp: true, town: true } });
  const digits = q.replace(/\D/g, "");
  const byPhone = digits.length >= 5 ? all.filter((p) => [p.phone, p.whatsapp].some((x) => x && x.replace(/\D/g, "").includes(digits))) : [];
  const hits = byPhone.length ? byPhone.slice(0, 8) : rank(all, q, 8);
  if (!hits.length) return { matches: [], note: "No party matches. Ask the user; they may want to add a new party." };
  const bal = new Map((await partyBalances(db, { ids: hits.map((h) => h.id) })).map((b) => [b.party.id, b]));
  return {
    matches: hits.map((p) => ({ partyId: p.id, name: p.name, role: p.type, phone: p.phone, town: p.town, toReceive: n2(bal.get(p.id)?.receive), toPay: n2(bal.get(p.id)?.pay) })),
  };
}

/** `statement: false` leaves the entry list out (it reads the party's whole history). */
export async function partyBalance(a: { partyId?: unknown; from?: unknown; to?: unknown; statement?: boolean }) {
  const id = Number(a.partyId);
  if (!Number.isInteger(id) || id <= 0) throw new ToolError("partyId is needed (use find_parties first).");
  const hasRange = isDateStr(a.from) || isDateStr(a.to);
  const [b] = await partyBalances(db, { ids: [id] });
  if (!b) throw new ToolError("No party with that id.");
  const st = a.statement === false ? { rows: [] } : await partyStatement(id, db, hasRange ? range(a) : {});
  return {
    party: b.party.name,
    toReceive: n2(b.receive),
    toPay: n2(b.pay),
    net: n2(b.balance),
    netMeaning: b.balance.gt(0) ? "receivable (In)" : b.balance.lt(0) ? "payable (Out)" : "settled",
    totals: { sales: n2(b.totals.sales), purchases: n2(b.totals.purchases), receipts: n2(b.totals.receipts), payments: n2(b.totals.payments) },
    lastActivity: b.lastActivity,
    statement: {
      period: hasRange ? range(a) : "all time (latest 15 lines)",
      entries: st.rows.filter((r) => !r.cancelled).length,
      lines: st.rows.slice(-15).map((r) => ({ date: r.date, ref: r.ref, text: r.text, debit: n2(r.debit), credit: n2(r.credit), balance: n2(r.balance), cancelled: r.cancelled })),
    },
  };
}

export async function outstanding(a: { side?: unknown; limit?: unknown }) {
  const side = a.side === "pay" ? "pay" : "receive";
  const take = Math.min(200, Math.max(1, Number(a.limit) || 10));
  const all = await partyBalances();
  const rows = all.filter((b) => b[side].gt(0)).sort((x, y) => y[side].comparedTo(x[side]));
  return {
    side: side === "receive" ? "receivable (In): money to come in" : "payable (Out): money to go out",
    total: n2(rows.reduce((t, b) => t.plus(b[side]), ZERO)),
    parties: rows.length,
    top: rows.slice(0, take).map((b) => ({ partyId: b.party.id, name: b.party.name, amount: n2(b[side]), lastActivity: b.lastActivity })),
  };
}

// ---------- stock ----------

export async function getStock(a: { query?: unknown; id?: number; lowOnly?: unknown; group?: unknown; limit?: number }) {
  const q = String(a.query ?? "").trim();
  const group = String(a.group ?? "").trim();
  let groupId: number | undefined;
  if (group) {
    const gs = await db.productGroup.findMany({ select: { id: true, name: true } });
    const g = rank(gs, group, 1)[0];
    if (!g) throw new ToolError(`No group called "${group}".`);
    groupId = g.id;
  }
  let ids: number[] | undefined = a.id ? [a.id] : undefined;
  if (q && !ids) {
    const all = await db.product.findMany({ where: { active: true, ...(groupId ? { groupId } : {}) }, select: { id: true, name: true } });
    ids = rank(all, q, 10).map((p) => p.id);
    if (!ids.length) return { items: [], note: "No item matches that name." };
  }
  const rows = (await stockPosition(todayStr(), db, { groupId, productIds: ids })).filter((r) => r.product.active);
  const pick = a.lowOnly ? rows.filter((r) => r.low || r.negative) : rows;
  const sorted = ids ? ids.map((id) => pick.find((r) => r.product.id === id)).filter((r): r is (typeof pick)[number] => !!r) : pick.sort((x, y) => x.qty.comparedTo(y.qty));
  return {
    date: todayStr(),
    count: pick.length,
    items: sorted.slice(0, a.limit ?? 30).map((r) => ({ name: r.product.name, group: r.product.group?.name ?? null, qty: n(r.qty), unit: r.product.unit, value: n2(r.value), lowStockLevel: n(r.product.lowStockQty) || null, low: r.low, negative: r.negative })),
    note: a.lowOnly ? "Low = at or below the item's low-stock level set in Stock; items without a level are not counted." : "Quantities change only with purchases, adjustments and item-wise sales; sales entered by value reduce the group's stock value, not item quantities.",
  };
}

export async function stockMovement(a: { query?: unknown; id?: number; from?: unknown; to?: unknown }) {
  const q = String(a.query ?? "").trim();
  if (!q) throw new ToolError("Give the item name.");
  const all = await db.product.findMany({ where: { active: true, ...(a.id ? { id: a.id } : {}) }, select: { id: true, name: true, unit: true } });
  const p = a.id ? all[0] : rank(all, q, 1)[0];
  if (!p) return { note: "No item matches that name." };
  const { from, to } = range({ from: a.from ?? addDays(todayStr(), -30), to: a.to });
  await ensureStock();
  const days = await db.stockDay.findMany({ where: { productId: p.id, date: { gte: toDate(from), lte: toDate(to) } }, orderBy: { date: "asc" } });
  return {
    item: p.name,
    unit: p.unit,
    from,
    to,
    // totals over the whole period (the day list is only the latest 31)
    totals: { purchased: n(days.reduce((t, d) => t.plus(D(d.inQty)), ZERO)), sold: n(days.reduce((t, d) => t.plus(D(d.soldQty)), ZERO)), adjusted: n(days.reduce((t, d) => t.plus(D(d.adjQty)), ZERO)) },
    days: days.slice(-31).map((d) => ({ date: fromDate(d.date), opening: n(d.openingQty), purchased: n(d.inQty), adjusted: n(d.adjQty), sold: n(d.soldQty), closing: n(d.closingQty) })),
  };
}

export async function stockValue() {
  await ensureStock();
  const m = await groupStockValues(todayStr());
  const groups = await db.productGroup.findMany({ select: { id: true, name: true } });
  const name = new Map(groups.map((g) => [g.id, g.name]));
  return {
    date: todayStr(),
    total: n2(totalStockValue(m)),
    byGroup: [...m.values()].filter((g) => !g.value.isZero()).sort((x, y) => y.value.comparedTo(x.value)).map((g) => ({ group: g.groupId ? name.get(g.groupId) ?? "?" : "No group", value: n2(g.value), basis: g.count ? `counted on ${g.count.date}, then estimated` : "estimated from entries (weighted average cost)" })),
  };
}

// ---------- sales, purchases, money ----------

export async function salesReport(a: { from?: unknown; to?: unknown }) {
  const { from, to } = range(a);
  const [s, count, ret] = await Promise.all([
    salesSummary(from, to),
    db.voucher.count({ where: { type: "SALE", status: "ACTIVE", isReturn: false, date: { gte: toDate(from), lte: toDate(to) } } }),
    db.voucher.aggregate({ where: { type: "SALE", status: "ACTIVE", isReturn: true, date: { gte: toDate(from), lte: toDate(to) } }, _sum: { amount: true } }),
  ]);
  return {
    from,
    to,
    totalSales: n2(s.total),
    retail: n2(s.retail),
    wholesale: n2(s.wholesale),
    freightBilled: n2(s.freight),
    receivedCash: n2(s.cash),
    receivedBankUpi: n2(s.bank),
    onCredit: n2(s.credit.plus(s.unlinked)),
    salesReturns: n2(D(ret._sum.amount ?? 0).neg()),
    entries: count,
    profit: { grossProfit: n2(s.profit), onSalesWithCost: n2(s.costedSales), salesWithoutCost: n2(s.pendingSales), complete: s.pendingSales.isZero() },
    note: "Sales are net of returns. Profit counts only sales with a cost entered; when salesWithoutCost > 0 the profit is incomplete (say so).",
  };
}

/** Sales day by day with what was received and what is pending (at most 62 days, latest first). */
export async function salesByDay(a: { from?: unknown; to?: unknown }) {
  const r = range(a);
  const to = r.to;
  const from = addDays(r.from, 61) < to ? addDays(to, -61) : r.from;
  const days = await salesSummaryByDay(from, to);
  return {
    from,
    to,
    days: days.reverse().map((d) => ({ date: d.date, sales: n2(d.sales), received: n2(d.received), cash: n2(d.cash), bankUpi: n2(d.bank), pending: n2(d.pending) })),
  };
}

export async function topSelling(a: { from?: unknown; to?: unknown; by?: unknown; limit?: unknown }) {
  const { from, to } = range(a);
  const take = Math.min(100, Math.max(1, Number(a.limit) || 5));
  if (a.by === "group") {
    const g = await salesByGroup(from, to);
    return { from, to, by: "group", rows: g.slice(0, take).map((r) => ({ name: r.name, sales: n2(r.sales), profitOnCostedSales: n2(r.profit) })) };
  }
  const lines = await profitLines(from, to);
  const rows = a.by === "party" ? profitByParty(lines) : profitByItem(lines).sort((x, y) => y.totalSales.comparedTo(x.totalSales));
  return {
    from,
    to,
    by: a.by === "party" ? "party" : "item",
    rows: rows.slice(0, take).map((r) => ({ name: r.label, sales: n2(r.totalSales), qty: r.extra.qty != null ? n(D(r.extra.qty as Decimal)) : null, unit: r.extra.unit ?? null, grossProfit: r.costedSales.isZero() ? null : n2(r.grossProfit), profitComplete: r.complete })),
    note: "Sales entered by value (day-end totals, narrations) are listed by their narration or group, not by item.",
  };
}

export async function profitReport(a: { from?: unknown; to?: unknown }) {
  const { from, to } = range(a);
  const t = profitTotals(await profitLines(from, to));
  return {
    from,
    to,
    totalSales: n2(t.totalSales),
    salesWithCostEntered: n2(t.costedSales),
    costOfThoseSales: n2(t.totalCost),
    grossProfit: n2(t.grossProfit),
    marginPct: t.marginPct ? n2(t.marginPct) : null,
    salesPendingCost: n2(t.pendingSales),
    complete: t.complete,
    note: t.complete ? "Actual gross profit from the costs entered on every sale." : "Incomplete: some sales have no cost entered, so their profit is unknown. Gross profit and margin are for the sales with a cost only. Expenses are not deducted.",
  };
}

async function voucherList(type: "SALE" | "PURCHASE", a: { from?: unknown; to?: unknown; partyId?: unknown; limit?: unknown }) {
  const { from, to } = range(a);
  const partyId = Number(a.partyId) || undefined;
  const take = Math.min(25, Math.max(1, Number(a.limit) || 10));
  const where = { type, status: "ACTIVE" as const, date: { gte: toDate(from), lte: toDate(to) }, ...(partyId ? { partyId } : {}) };
  const [agg, rows] = await Promise.all([
    db.voucher.aggregate({ where, _sum: { amount: true, paidAmount: true }, _count: true }),
    db.voucher.findMany({ where, orderBy: [{ date: "desc" }, { id: "desc" }], take, select: { number: true, date: true, amount: true, paidAmount: true, status: true, isReturn: true, party: { select: { name: true } }, lines: { select: { qty: true, product: { select: { name: true, unit: true } } }, take: 4 }, valueLines: { select: { narration: true, item: true }, take: 3 } } }),
  ]);
  const total = D(agg._sum.amount ?? 0), paid = D(agg._sum.paidAmount ?? 0);
  return {
    from,
    to,
    entries: agg._count,
    total: n2(total),
    paidAtTheTime: n2(paid),
    unpaid: n2(total.minus(paid)),
    latest: rows.map((v) => ({
      number: v.number,
      date: fromDate(v.date),
      party: v.party?.name ?? (type === "SALE" ? "Walk-in" : null),
      amount: n2(v.amount),
      status: payStatus(v.status, D(v.amount), D(v.paidAmount)),
      isReturn: v.isReturn,
      items: [...v.lines.map((l) => `${n(l.qty)} ${l.product.unit} ${l.product.name}`), ...v.valueLines.map((l) => l.item || l.narration)].join(", "),
    })),
  };
}
export const listSales = (a: Parameters<typeof voucherList>[1]) => voucherList("SALE", a);
export const listPurchases = (a: Parameters<typeof voucherList>[1]) => voucherList("PURCHASE", a);

export async function moneyReport(a: { from?: unknown; to?: unknown; type?: unknown; partyId?: unknown }) {
  const { from, to } = range(a);
  const type = a.type === "PAYMENT" ? "PAYMENT" : a.type === "EXPENSE" ? "EXPENSE" : "RECEIPT";
  const partyId = Number(a.partyId) || undefined;
  const where = { type, status: "ACTIVE" as const, date: { gte: toDate(from), lte: toDate(to) }, ...(partyId ? { partyId } : {}) } as const;
  const [agg, rows] = await Promise.all([
    db.voucher.aggregate({ where, _sum: { amount: true }, _count: true }),
    db.voucher.findMany({ where, orderBy: [{ date: "desc" }, { id: "desc" }], take: 10, select: { number: true, date: true, amount: true, note: true, party: { select: { name: true } }, account: { select: { name: true } }, expenseCategory: { select: { name: true } } } }),
  ]);
  return {
    type: type === "RECEIPT" ? "receipts (money received from parties)" : type === "PAYMENT" ? "payments (money paid to parties)" : "expenses",
    from,
    to,
    entries: agg._count,
    total: n2(agg._sum.amount),
    latest: rows.map((v) => ({ number: v.number, date: fromDate(v.date), party: v.party?.name ?? v.expenseCategory?.name ?? null, amount: n2(v.amount), account: v.account?.name ?? null, note: v.note })),
    note: type === "RECEIPT" ? "Money received with a sale itself is counted in sales, not here." : undefined,
  };
}

export async function cashBank(a: { date?: unknown }) {
  const date = isDateStr(a.date) ? a.date : undefined;
  const rows = await accountBalances(date);
  const live = rows.filter((r) => r.account.active || !r.balance.isZero());
  const cash = live.filter((r) => r.account.type === "CASH").reduce((t, r) => t.plus(r.balance), ZERO);
  return {
    asOf: date ?? `now (${todayStr()})`,
    accounts: live.map((r) => ({ name: r.account.name, type: r.account.type, balance: n2(r.balance) })),
    cashTotal: n2(cash),
    bankAndUpiTotal: n2(live.filter((r) => r.account.type !== "CASH").reduce((t, r) => t.plus(r.balance), ZERO)),
  };
}

export async function findEntry(a: { number?: unknown }) {
  const num = String(a.number ?? "").trim().toUpperCase().replace(/\s+/g, "");
  if (!num) throw new ToolError("Give the entry number, like S-0012.");
  const v = await db.voucher.findFirst({
    where: { number: { equals: num, mode: "insensitive" } },
    include: { party: { select: { name: true } }, account: { select: { name: true } }, lines: { include: { product: { select: { name: true, unit: true } } } }, valueLines: true, payments: { include: { account: { select: { name: true } } } } },
  });
  if (!v) return { note: `No entry numbered ${num}.` };
  return {
    voucherId: v.id,
    number: v.number,
    type: v.isReturn ? `${v.type} RETURN` : v.type,
    date: fromDate(v.date),
    party: v.party?.name ?? null,
    amount: n2(v.amount),
    paid: v.type === "SALE" || v.type === "PURCHASE" ? n2(v.paidAmount) : null,
    status: v.status === "CANCELLED" ? `Cancelled (${v.cancelReason ?? ""})` : v.type === "SALE" || v.type === "PURCHASE" ? payStatus(v.status, D(v.amount), D(v.paidAmount)) : "Active",
    lines: [...v.lines.map((l) => ({ item: l.product.name, productId: l.productId, qty: n(l.qty), unit: l.product.unit, rate: l.rate != null ? n2(l.rate) : null, amount: n2(l.amount) })), ...v.valueLines.map((l) => ({ item: l.item || l.narration, amount: n2(l.sales) }))],
    payments: v.payments.map((p) => ({ account: p.account.name, amount: n2(p.amount) })),
    account: v.account?.name ?? null,
    note: v.note,
  };
}

// ---------- more figures for direct answers (direct.ts) ----------

/** Money that came in and went out in a period, cash and bank / UPI apart (as the dashboard's cash flow; own transfers left out). */
export async function moneyFlow(a: { from?: unknown; to?: unknown }) {
  const { from, to } = range(a);
  const [f] = await cashFlow([{ from, to, label: "" }]);
  return { from, to, cashIn: n2(f.cashIn), bankIn: n2(f.bankIn), cashOut: n2(f.cashOut), bankOut: n2(f.bankOut) };
}

/** Expenses on one head, or with a word in their note, optionally paid in cash or bank / UPI only. */
export async function expensesOn(a: { from?: unknown; to?: unknown; categoryId?: number; note?: string; mode?: "cash" | "bank" }) {
  const { from, to } = range(a);
  const where: Prisma.VoucherWhereInput = {
    type: "EXPENSE",
    status: "ACTIVE",
    date: { gte: toDate(from), lte: toDate(to) },
    ...(a.categoryId ? { expenseCategoryId: a.categoryId } : {}),
    ...(a.note ? { note: { contains: a.note, mode: "insensitive" } } : {}),
    ...(a.mode ? { account: { type: a.mode === "cash" ? "CASH" : { not: "CASH" } } } : {}),
  };
  const [agg, rows] = await Promise.all([
    db.voucher.aggregate({ where, _sum: { amount: true }, _count: true }),
    db.voucher.findMany({ where, orderBy: [{ date: "desc" }, { id: "desc" }], take: 50, select: { number: true, date: true, amount: true, note: true, expenseCategory: { select: { name: true } } } }),
  ]);
  return { from, to, total: n2(agg._sum.amount), entries: agg._count, latest: rows.map((v) => ({ number: v.number, date: fromDate(v.date), what: [v.expenseCategory?.name, v.note].filter(Boolean).join(" · ") || "—", amount: n2(v.amount) })) };
}

/** Sales figures and profit of one party, item (by its exact name) or group in a period. */
export async function figuresFor(a: { from?: unknown; to?: unknown; partyId?: number; groupId?: number; item?: string }) {
  const { from, to } = range(a);
  const lines = await linesFor({ ...a, from, to });
  const t = profitTotals(lines);
  return { from, to, sales: n2(t.totalSales), costedSales: n2(t.costedSales), profit: n2(t.grossProfit), marginPct: t.marginPct ? n2(t.marginPct) : null, pendingSales: n2(t.pendingSales), complete: t.complete, entries: t.salesWithCost + t.salesPending };
}
async function linesFor(a: { from: string; to: string; partyId?: number; groupId?: number; item?: string }) {
  const lines = await profitLines(a.from, a.to, { partyId: a.partyId, groupId: a.groupId, item: a.item });
  // the report's item filter is "contains": only this very item here
  return a.item ? lines.filter((l) => l.item.trim().toLowerCase() === a.item!.trim().toLowerCase()) : lines;
}

/** What one party bought in a period, item by item. */
export async function partyItems(a: { from?: unknown; to?: unknown; partyId: number }) {
  const { from, to } = range(a);
  const rows = profitByItem(await linesFor({ from, to, partyId: a.partyId })).sort((x, y) => y.totalSales.comparedTo(x.totalSales));
  return { from, to, total: n2(rows.reduce((t, r) => t.plus(r.totalSales), ZERO)), rows: rows.map((r) => ({ name: r.label, qty: r.extra.qty != null ? n(D(r.extra.qty as Decimal)) : null, unit: (r.extra.unit as string) || null, sales: n2(r.totalSales) })) };
}

/** Who bought one item in a period. */
export async function itemBuyers(a: { from?: unknown; to?: unknown; item: string }) {
  const { from, to } = range(a);
  const rows = profitByParty(await linesFor({ from, to, item: a.item }));
  return { from, to, total: n2(rows.reduce((t, r) => t.plus(r.totalSales), ZERO)), rows: rows.map((r) => ({ name: r.label, sales: n2(r.totalSales) })) };
}

/** Bills made in a period: how many, to how many named customers, and how many walk-in. */
export async function billCount(a: { from?: unknown; to?: unknown }) {
  const { from, to } = range(a);
  const rows = await db.voucher.groupBy({ by: ["partyId"], where: { type: "SALE", status: "ACTIVE", isReturn: false, date: { gte: toDate(from), lte: toDate(to) } }, _count: true });
  return { from, to, bills: rows.reduce((t, r) => t + r._count, 0), customers: rows.filter((r) => r.partyId !== null).length, walkIn: rows.find((r) => r.partyId === null)?._count ?? 0 };
}

/** The latest entries of one kind, optionally with one party. */
export async function lastEntries(a: { type: "SALE" | "PURCHASE" | "RECEIPT" | "PAYMENT" | "EXPENSE"; partyId?: number; limit?: number }) {
  const rows = await db.voucher.findMany({
    where: { type: a.type, status: "ACTIVE", isReturn: false, ...(a.partyId ? { partyId: a.partyId } : {}) },
    orderBy: [{ date: "desc" }, { id: "desc" }],
    take: a.limit ?? 5,
    select: { number: true, date: true, amount: true, party: { select: { name: true } }, expenseCategory: { select: { name: true } } },
  });
  return rows.map((v) => ({ number: v.number, date: fromDate(v.date), who: v.party?.name ?? v.expenseCategory?.name ?? (a.type === "SALE" ? "Walk-in" : "—"), amount: n2(v.amount) }));
}

/** Total sales of each day with sales, and the average per day (over days with sales). */
export async function salesDays(a: { from?: unknown; to?: unknown }) {
  const { from, to } = range(a);
  const days = (await dailySummary(from, to)).filter((d) => !d.sales.isZero());
  const total = days.reduce((t, d) => t.plus(d.sales), ZERO);
  return { from, to, total: n2(total), average: days.length ? n2(total.div(days.length)) : null, days: days.map((d) => ({ date: d.date, sales: n2(d.sales)! })) };
}

/** Gross profit less expenses of a period. Gross profit covers only the sales with a cost entered. */
export async function netProfit(a: { from?: unknown; to?: unknown }) {
  const [p, e] = await Promise.all([profitReport(a), moneyReport({ ...a, type: "EXPENSE" })]);
  return { from: p.from, to: p.to, gross: p.grossProfit, expenses: e.total ?? 0, net: n2(D(p.grossProfit ?? 0).minus(D(e.total ?? 0))), pendingSales: p.salesPendingCost, complete: p.complete };
}

/** What the shop has to receive and to pay in all, and the difference. */
export async function duesBoth() {
  const t = partyTotalsOf(await partyBalances());
  return { receive: n2(t.receive), pay: n2(t.pay), net: n2(t.net) };
}

/** What one party bought of one item in a period: quantity, value, and each sale with its rate. */
export async function partyItem(a: { from?: unknown; to?: unknown; partyId: number; item: string }) {
  const { from, to } = range(a);
  const lines = (await linesFor({ from, to, partyId: a.partyId, item: a.item })).reverse();
  const qty = lines.reduce((t, l) => t.plus(l.qty ?? ZERO), ZERO);
  return {
    from,
    to,
    sales: n2(lines.reduce((t, l) => t.plus(l.sales), ZERO)),
    qty: n(qty),
    unit: lines.find((l) => l.unit)?.unit ?? null,
    lines: lines.map((l) => ({ number: l.number ?? "—", date: l.date, qty: l.qty ? n(l.qty) : null, rate: l.qty && !l.qty.isZero() ? n2(l.sales.div(l.qty)) : null, amount: n2(l.sales) })),
  };
}

/** Goods returned by customers and returned to suppliers in a period. */
export async function returnsOf(a: { from?: unknown; to?: unknown }) {
  const { from, to } = range(a);
  const rows = await db.voucher.groupBy({ by: ["type"], where: { type: { in: ["SALE", "PURCHASE"] }, isReturn: true, status: "ACTIVE", date: { gte: toDate(from), lte: toDate(to) } }, _sum: { amount: true }, _count: true });
  const of = (t: string) => {
    const r = rows.find((x) => x.type === t);
    return { entries: r?._count ?? 0, total: n2(D(r?._sum.amount ?? 0).abs()) };
  };
  return { from, to, sale: of("SALE"), purchase: of("PURCHASE") };
}

/** One total for a period, to set two periods side by side. */
export async function totalOf(what: string, a: { from: string; to: string }): Promise<number | null> {
  switch (what) {
    case "profit":
      return (await profitReport(a)).grossProfit;
    case "purchases":
      return (await listPurchases({ ...a, limit: 1 })).total;
    case "expenses":
      return (await moneyReport({ ...a, type: "EXPENSE" })).total ?? 0;
    default:
      return (await salesReport(a)).totalSales;
  }
}
