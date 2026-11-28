import { Prisma } from "@prisma/client";
import { db } from "./db";
import { ensureStock, positionsAt } from "./stock";
import { todayStr } from "./dates";
import type { ProductOpt } from "@/components/product-picker";

/** Only the columns the item picker needs (a few KB even with hundreds of items). */
export async function productOpts(includeId?: number[]): Promise<ProductOpt[]> {
  const ps = await db.product.findMany({
    where: { OR: [{ active: true }, ...(includeId?.length ? [{ id: { in: includeId } }] : [])] },
    select: { id: true, name: true, code: true, unit: true, groupId: true, group: { select: { name: true } } },
    orderBy: { name: "asc" },
  });
  return ps.map((p) => ({ id: p.id, name: p.name, code: p.code, unit: p.unit, groupId: p.groupId, group: p.group?.name ?? null }));
}

/** Items for the sale screen, with last selling price, current average cost and stock. */
export async function saleProductOpts(includeId?: number[]): Promise<ProductOpt[]> {
  await ensureStock();
  const [items, pos, rates] = await Promise.all([
    productOpts(includeId),
    positionsAt(todayStr()),
    db.$queryRaw<{ productId: number; rate: Prisma.Decimal | null; amount: Prisma.Decimal; qty: Prisma.Decimal }[]>`
      SELECT DISTINCT ON (l."productId") l."productId", l."rate", l."amount", l."qty" FROM "VoucherLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
      WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' ORDER BY l."productId", v."date" DESC, l."id" DESC`,
  ]);
  const rate = new Map(rates.map((r) => [r.productId, r.rate ? Number(r.rate) : Number(r.qty) ? Number(r.amount) / Number(r.qty) : 0]));
  return items.map((p) => {
    const ps = pos.get(p.id);
    const cost = ps ? (ps.qty.gt(0) ? ps.value.div(ps.qty).toNumber() : ps.avgCost.toNumber()) : 0;
    return { ...p, rate: Math.round((rate.get(p.id) ?? 0) * 100) / 100, cost: Math.round(cost * 10000) / 10000, stock: ps ? ps.qty.toNumber() : 0 };
  });
}

export async function groupOpts() {
  return db.productGroup.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } });
}

export async function partyOpts(kind: "CUSTOMER" | "SUPPLIER" | "ANY", includeId?: number | null) {
  const types = kind === "ANY" ? ["CUSTOMER", "SUPPLIER", "BOTH"] : [kind, "BOTH"];
  return db.party.findMany({
    where: { OR: [{ active: true, type: { in: types as never } }, ...(includeId ? [{ id: includeId }] : [])] },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
}

export async function accountOpts() {
  return db.account.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { id: "asc" } });
}

export async function ledgerOpts(includeId?: number[]) {
  return db.salesLedger.findMany({ where: { OR: [{ active: true }, ...(includeId?.length ? [{ id: { in: includeId } }] : [])] }, select: { id: true, name: true, channel: true, groupId: true }, orderBy: { name: "asc" } });
}

/** Narration suggestions, most used first. */
export async function narrationOpts() {
  return db.narrationTemplate.findMany({ where: { active: true }, select: { id: true, text: true, channel: true, groupId: true }, orderBy: [{ useCount: "desc" }, { text: "asc" }] });
}
