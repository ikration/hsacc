// Stock value by group. Item stock comes from purchases, adjustments and item-wise sales (StockDay).
// Value-based sales have no items, so their cost is taken off the group's value instead. A physical
// group count, when entered, replaces the calculated figure from its date on.
import { Prisma } from "@prisma/client";
import { db } from "./db";
import { positionsAt, ensureStock } from "./stock";
import { groupHistory } from "./group-reports";
import { D, ZERO, Decimal } from "./num";
import { fromDate } from "./dates";
import type { Tx } from "./ledger";

export type GroupStock = {
  groupId: number | null;
  value: Decimal; // estimated (or verified, if counted on that very date)
  itemValue: Decimal; // from items only
  valueSalesCost: Decimal; // cost of value-based sales taken off (since the count, if any)
  count: { date: string; value: Decimal } | null;
};

export async function groupStockValues(date: string, tx: Tx = db): Promise<Map<number | null, GroupStock>> {
  await ensureStock();
  const [hist, pos, counts, sold] = await Promise.all([
    groupHistory(),
    positionsAt(date, tx),
    tx.$queryRaw<{ groupId: number; date: Date; value: Prisma.Decimal }[]>`
      SELECT DISTINCT ON ("groupId") "groupId", "date", "value" FROM "GroupStockCount" WHERE "date" <= ${date}::date ORDER BY "groupId", "date" DESC, "id" DESC`,
    tx.$queryRaw<{ groupId: number; date: Date; cost: Prisma.Decimal }[]>`
      SELECT l."groupId", v."date", SUM(l."cost") AS cost FROM "SaleValueLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
      WHERE v."status" = 'ACTIVE' AND v."date" <= ${date}::date GROUP BY 1, 2`,
  ]);
  const out = new Map<number | null, GroupStock>();
  const get = (g: number | null) => {
    let r = out.get(g);
    if (!r) out.set(g, (r = { groupId: g, value: ZERO, itemValue: ZERO, valueSalesCost: ZERO, count: null }));
    return r;
  };
  const itemValueAt = (p: typeof pos, d: string) => {
    const m = new Map<number | null, Decimal>();
    for (const [pid, x] of p) {
      const g = hist.groupAt(pid, d);
      m.set(g, (m.get(g) ?? ZERO).plus(x.value));
    }
    return m;
  };
  for (const [g, v] of itemValueAt(pos, date)) get(g).itemValue = v;
  const countOf = new Map(counts.map((c) => [c.groupId, { date: fromDate(c.date), value: D(c.value) }]));
  for (const s of sold) {
    const c = countOf.get(s.groupId);
    if (c && fromDate(s.date) <= c.date) continue;
    const r = get(s.groupId);
    r.valueSalesCost = r.valueSalesCost.plus(D(s.cost));
  }
  // item value on each count date, to add only the item movements after the count
  const byDate = new Map<string, number[]>();
  for (const [g, c] of countOf) byDate.set(c.date, [...(byDate.get(c.date) ?? []), g]);
  const atCount = new Map<number, Decimal>();
  await Promise.all(
    [...byDate].map(async ([d, gs]) => {
      const m = itemValueAt(await positionsAt(d, tx), d);
      for (const g of gs) atCount.set(g, m.get(g) ?? ZERO);
    }),
  );
  for (const [g, c] of countOf) get(g).count = c;
  for (const r of out.values()) {
    r.value = r.count ? r.count.value.plus(r.itemValue.minus(atCount.get(r.groupId as number) ?? ZERO)).minus(r.valueSalesCost) : r.itemValue.minus(r.valueSalesCost);
  }
  return out;
}

export const totalStockValue = (m: Map<number | null, GroupStock>) => [...m.values()].reduce((a, r) => a.plus(r.value), ZERO);
