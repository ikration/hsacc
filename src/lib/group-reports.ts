// Group-wise and item-wise purchase, sales, profit and stock figures.
// Totals are added up by the database; only one row per group or item comes back to the app.
// Purchases and sales use the group stored on each entry, so moving an item to another group later
// doesn't rewrite old reports. Stock positions use the group the item had on that date.

import { Prisma } from "@prisma/client";
import { db } from "./db";
import { D, ZERO, Decimal } from "./num";
import { ensureStock, positionsAt } from "./stock";
import { addDays, fromDate } from "./dates";
import { marginPct } from "./costing";
import { groupStockValues } from "./group-stock";

export type Period = "total" | "day" | "month" | "year";
export type GroupRow = {
  key: number | null; // group id or product id
  name: string;
  period?: string;
  items: number;
  openingQty: Decimal;
  openingValue: Decimal;
  purchaseQty: Decimal;
  purchaseValue: Decimal;
  otherInValue: Decimal; // opening stock entered and stock adjustments in the period
  soldQty: Decimal;
  sales: Decimal;
  cost: Decimal;
  profit: Decimal;
  margin: Decimal | null;
  closingQty: Decimal;
  closingValue: Decimal;
};

type Filter = { from: string; to: string; groupId?: number; productId?: number; channel?: "RETAIL" | "WHOLESALE" };

export async function groupHistory() {
  const [products, changes] = await Promise.all([
    db.product.findMany({ select: { id: true, name: true, groupId: true, active: true, unit: true } }),
    db.productGroupChange.findMany({ orderBy: { effectiveDate: "asc" }, select: { productId: true, fromGroupId: true, effectiveDate: true } }),
  ]);
  const byProduct = new Map<number, { from: number | null; date: string }[]>();
  for (const c of changes) {
    const l = byProduct.get(c.productId) ?? [];
    l.push({ from: c.fromGroupId, date: fromDate(c.effectiveDate) });
    byProduct.set(c.productId, l);
  }
  const current = new Map(products.map((p) => [p.id, p.groupId]));
  /** The group a product belonged to at the end of `date`. */
  const groupAt = (pid: number, date: string) => {
    const later = byProduct.get(pid)?.find((c) => c.date > date);
    return later ? later.from : current.get(pid) ?? null;
  };
  return { products, groupAt };
}

/** One row per group (or per item when `byItem`) for the period. */
export async function groupSummary(f: Filter, byItem: boolean): Promise<GroupRow[]> {
  await ensureStock();
  const keyCol = byItem ? Prisma.sql`l."productId"` : Prisma.sql`l."groupId"`;
  const gFilter = f.groupId ? Prisma.sql`AND l."groupId" = ${f.groupId}` : Prisma.empty;
  const pFilter = f.productId ? Prisma.sql`AND l."productId" = ${f.productId}` : Prisma.empty;
  const chS = f.channel ? Prisma.sql`AND l."channel" = ${f.channel}::"Channel"` : Prisma.empty;
  const chV = f.channel ? Prisma.sql`AND v."channel" = ${f.channel}::"Channel"` : Prisma.empty;
  type Agg = { k: number | null; qty: Prisma.Decimal | null; amt: Prisma.Decimal | null; cost?: Prisma.Decimal | null };
  const withTotals = !byItem && !f.groupId && !f.productId;
  const valueKey = byItem ? Prisma.sql`${VALUE_SALES}::int` : Prisma.sql`l."groupId"`;
  const [purch, other, sales, adj, hist, groups, before, after, dayTotals, valueSales, gOpen, gClose] = await Promise.all([
    db.$queryRaw<Agg[]>`SELECT ${keyCol} AS k, SUM(l."qty") AS qty, SUM(l."amount") AS amt FROM "VoucherLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
      WHERE v."type" = 'PURCHASE' AND v."status" = 'ACTIVE' AND v."date" BETWEEN ${f.from}::date AND ${f.to}::date ${gFilter} ${pFilter} GROUP BY 1`,
    db.$queryRaw<Agg[]>`SELECT ${keyCol} AS k, SUM(l."qty") AS qty, SUM(l."amount") AS amt FROM "VoucherLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
      WHERE v."type" = 'OPENING_STOCK' AND v."status" = 'ACTIVE' AND v."date" BETWEEN ${f.from}::date AND ${f.to}::date ${gFilter} ${pFilter} GROUP BY 1`,
    db.$queryRaw<Agg[]>`SELECT k, SUM(qty) AS qty, SUM(amt) AS amt, SUM(cost) AS cost FROM (
        SELECT ${keyCol} AS k, l."qty", l."sales" AS amt, l."cost" FROM "SaleLine" l JOIN "DayClosing" d ON d."id" = l."dayClosingId"
          WHERE d."date" BETWEEN ${f.from}::date AND ${f.to}::date ${gFilter} ${pFilter} ${chS}
        UNION ALL
        SELECT ${keyCol} AS k, l."qty", l."amount" AS amt, l."cost" FROM "VoucherLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
          WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."date" BETWEEN ${f.from}::date AND ${f.to}::date ${gFilter} ${pFilter} ${chV}
      ) x GROUP BY k`,
    // adjustments are valued at the day's average cost, which only the stored stock knows
    db.$queryRaw<{ productId: number; date: Date; adjValue: Prisma.Decimal }[]>`SELECT "productId", "date", "adjValue" FROM "StockDay"
      WHERE "date" BETWEEN ${f.from}::date AND ${f.to}::date AND "adjQty" <> 0 ${f.productId ? Prisma.sql`AND "productId" = ${f.productId}` : Prisma.empty}`,
    groupHistory(),
    db.productGroup.findMany({ select: { id: true, name: true, active: true } }),
    positionsAt(addDays(f.from, -1), db, f.productId ? [f.productId] : undefined),
    positionsAt(f.to, db, f.productId ? [f.productId] : undefined),
    withTotals
      ? db.dailySalesTotal.aggregate({ where: { date: { gte: new Date(f.from + "T00:00:00Z"), lte: new Date(f.to + "T00:00:00Z") }, ...(f.channel ? { channel: f.channel } : {}) }, _sum: { sales: true, profit: true } })
      : null,
    // value-based sales (group, no items): per group, or one row when looking inside a group
    f.productId
      ? []
      : db.$queryRaw<Agg[]>`SELECT ${valueKey} AS k, SUM(l."sales") AS amt, SUM(l."cost") AS cost FROM "SaleValueLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
          WHERE v."status" = 'ACTIVE' AND v."date" BETWEEN ${f.from}::date AND ${f.to}::date ${gFilter} ${chV} GROUP BY 1`,
    byItem ? null : groupStockValues(addDays(f.from, -1)),
    byItem ? null : groupStockValues(f.to),
  ]);
  const gName = new Map(groups.map((g) => [g.id, g.name]));
  const pInfo = new Map(hist.products.map((p) => [p.id, p]));
  const rows = new Map<number | null, GroupRow>();
  const row = (k: number | null) => {
    let r = rows.get(k);
    if (!r) {
      const name = byItem ? pInfo.get(k!)?.name ?? "?" : k === null ? "No group" : gName.get(k) ?? "?";
      r = { key: k, name, items: 0, openingQty: ZERO, openingValue: ZERO, purchaseQty: ZERO, purchaseValue: ZERO, otherInValue: ZERO, soldQty: ZERO, sales: ZERO, cost: ZERO, profit: ZERO, margin: null, closingQty: ZERO, closingValue: ZERO };
      rows.set(k, r);
    }
    return r;
  };
  const keyOf = (pid: number, date: string) => (byItem ? pid : hist.groupAt(pid, date));
  const inScope = (pid: number, date: string) => (!f.productId || pid === f.productId) && (!f.groupId || hist.groupAt(pid, date) === f.groupId);

  for (const a of purch) Object.assign(row(a.k), { purchaseQty: D(a.qty ?? 0), purchaseValue: D(a.amt ?? 0) });
  for (const a of other) row(a.k).otherInValue = row(a.k).otherInValue.plus(D(a.amt ?? 0));
  for (const a of sales) Object.assign(row(a.k), { soldQty: D(a.qty ?? 0), sales: D(a.amt ?? 0), cost: D(a.cost ?? 0) });
  for (const a of valueSales) {
    const r = row(a.k);
    if (byItem) r.name = "Value-based sales (no items)";
    r.sales = r.sales.plus(D(a.amt ?? 0));
    r.cost = r.cost.plus(D(a.cost ?? 0));
  }
  for (const a of adj) {
    const d = fromDate(a.date);
    if (!inScope(a.productId, d)) continue;
    const r = row(keyOf(a.productId, d));
    r.otherInValue = r.otherInValue.plus(D(a.adjValue));
  }
  const openDate = addDays(f.from, -1);
  for (const [pid, p] of before) {
    if (!inScope(pid, openDate) || (p.qty.isZero() && p.value.isZero())) continue;
    const r = row(keyOf(pid, openDate));
    r.openingQty = r.openingQty.plus(p.qty);
    r.openingValue = r.openingValue.plus(p.value);
  }
  const counted = new Set<number>();
  for (const [pid, p] of after) {
    if (!inScope(pid, f.to)) continue;
    const r = row(keyOf(pid, f.to));
    r.closingQty = r.closingQty.plus(p.qty);
    r.closingValue = r.closingValue.plus(p.value);
    if (!p.qty.isZero() || pInfo.get(pid)?.active) (r.items++, counted.add(pid));
  }
  // group stock values also take off value-based sales (and start from a physical count, if any)
  if (gOpen && gClose) {
    for (const r of rows.values())
      if (r.key !== DAY_TOTALS) {
        r.openingValue = ZERO;
        r.closingValue = ZERO;
      }
    for (const [g, x] of gOpen) if ((!f.groupId || g === f.groupId) && !x.value.isZero()) row(g).openingValue = x.value;
    for (const [g, x] of gClose) if ((!f.groupId || g === f.groupId) && !x.value.isZero()) row(g).closingValue = x.value;
  }
  // active items with no history yet still count towards their group
  if (!byItem)
    for (const p of hist.products)
      if (p.active && !counted.has(p.id) && inScope(p.id, f.to) && (!f.groupId || p.groupId === f.groupId) && p.groupId !== null) row(p.groupId).items++;

  // Sales recorded only as day totals (WhatsApp import) have no group: shown on their own row.
  if (dayTotals && dayTotals._sum.sales && !D(dayTotals._sum.sales).isZero()) {
    const r = row(DAY_TOTALS);
    r.name = "Day totals (not split by group)";
    r.sales = D(dayTotals._sum.sales);
    r.cost = r.sales.minus(D(dayTotals._sum.profit ?? 0));
  }
  for (const r of rows.values()) {
    r.profit = r.sales.minus(r.cost);
    r.margin = marginPct(r.profit, r.sales);
    if (byItem) r.items = 1;
  }
  return [...rows.values()]
    .filter((r) => !byItem || !(r.openingQty.isZero() && r.purchaseQty.isZero() && r.soldQty.isZero() && r.closingQty.isZero() && r.otherInValue.isZero() && r.sales.isZero()))
    .sort((a, b) => ((a.key ?? 0) < 0 || a.key === null ? 1 : (b.key ?? 0) < 0 || b.key === null ? -1 : a.name.localeCompare(b.name)));
}

export const DAY_TOTALS = -1;
export const VALUE_SALES = -2;

/** Splits [from, to] into days, months or years. */
export function periods(from: string, to: string, p: Period): { label: string; from: string; to: string }[] {
  if (p === "total") return [{ label: "", from, to }];
  const out: { label: string; from: string; to: string }[] = [];
  let cur = from;
  while (cur <= to && out.length < 400) {
    let end: string;
    if (p === "day") end = cur;
    else if (p === "month") end = addDays((Number(cur.slice(5, 7)) === 12 ? `${Number(cur.slice(0, 4)) + 1}-01` : `${cur.slice(0, 4)}-${String(Number(cur.slice(5, 7)) + 1).padStart(2, "0")}`) + "-01", -1);
    else end = `${cur.slice(0, 4)}-12-31`;
    if (end > to) end = to;
    out.push({ label: p === "day" ? cur : p === "month" ? cur.slice(0, 7) : cur.slice(0, 4), from: cur, to: end });
    cur = addDays(end, 1);
  }
  return out;
}

export const MAX_PERIODS = 62;

export async function groupReport(f: Filter & { period: Period }) {
  const ps = periods(f.from, f.to, f.period);
  if (ps.length > MAX_PERIODS) throw new Error(`Too many ${f.period === "day" ? "days" : "periods"} (${ps.length}). Choose a shorter range or a bigger period.`);
  const byItem = !!f.groupId || !!f.productId;
  const parts = await Promise.all(ps.map((p) => groupSummary({ ...f, from: p.from, to: p.to }, byItem).then((rs) => rs.map((r) => ({ ...r, period: p.label })))));
  return { byItem, rows: parts.reverse().flat() };
}
