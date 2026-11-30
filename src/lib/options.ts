import { Prisma } from "@prisma/client";
import { db } from "./db";
import { ensureStock, positionsAt } from "./stock";
import { todayStr } from "./dates";
import type { ProductOpt } from "@/components/product-picker";

/** Only the columns the item picker needs (a few KB even with hundreds of items). */
export async function productOpts(includeId?: number[]): Promise<ProductOpt[]> {
  const ps = await db.product.findMany({
    where: { OR: [{ active: true }, ...(includeId?.length ? [{ id: { in: includeId } }] : [])] },
    select: { id: true, name: true, code: true, unit: true, groupId: true, purchasePrice: true, salePrice: true, group: { select: { name: true } } },
    orderBy: { name: "asc" },
  });
  const n = (v: Prisma.Decimal | null) => (v == null ? null : Number(v));
  return ps.map((p) => ({ id: p.id, name: p.name, code: p.code, unit: p.unit, groupId: p.groupId, group: p.group?.name ?? null, purchasePrice: n(p.purchasePrice), salePrice: n(p.salePrice) }));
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
    const cost = ps ? (ps.qty.gt(0) ? ps.value.div(ps.qty).toNumber() : ps.avgCost.toNumber()) : (p.purchasePrice ?? 0);
    return { ...p, rate: Math.round((rate.get(p.id) || p.salePrice || 0) * 100) / 100, cost: Math.round(cost * 10000) / 10000, stock: ps ? ps.qty.toNumber() : 0 };
  });
}

export async function groupOpts() {
  return db.productGroup.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } });
}

/**
 * Parties for a picker. Roles never restrict entry: every active party is offered on sales,
 * purchases, receipts and payments. The hint (mobile number, town) lets you search by phone too.
 * `kind` only puts the usual parties for that screen first.
 */
export async function partyOpts(kind: "CUSTOMER" | "SUPPLIER" | "ANY" = "ANY", includeId?: number | null) {
  const rows = await db.party.findMany({
    where: { OR: [{ active: true, mergedIntoId: null }, ...(includeId ? [{ id: includeId }] : [])] },
    select: { id: true, name: true, phone: true, town: true, type: true },
    orderBy: { name: "asc" },
  });
  const usual = (t: string) => kind === "ANY" || t === kind || t === "BOTH";
  return rows
    .map((p) => ({ id: p.id, name: p.name, hint: [p.phone, p.town].filter(Boolean).join(" · ") || undefined, usual: usual(p.type) }))
    .sort((a, b) => Number(b.usual) - Number(a.usual) || a.name.localeCompare(b.name))
    .map((o) => ({ id: o.id, name: o.name, hint: o.hint }));
}

/** Party categories already typed, for the suggestions on the party form. */
export async function partyCategories() {
  const rows = await db.party.findMany({ where: { category: { not: null } }, distinct: ["category"], select: { category: true }, orderBy: { category: "asc" } });
  return rows.map((r) => r.category!).filter(Boolean);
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

/** Item names for the value-based sale lines: stock items plus names typed on earlier sales, with the last price. */
export async function valueItemOpts() {
  const [products, typed] = await Promise.all([
    db.product.findMany({ where: { active: true }, select: { name: true, unit: true, groupId: true, salePrice: true }, orderBy: { name: "asc" } }),
    db.$queryRaw<{ item: string; unit: string | null; groupId: number; rate: Prisma.Decimal | null }[]>`
      SELECT DISTINCT ON (lower(l."item")) l."item", l."unit", l."groupId", l."rate" FROM "SaleValueLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
      WHERE l."item" IS NOT NULL AND v."status" = 'ACTIVE' ORDER BY lower(l."item"), v."date" DESC, l."id" DESC LIMIT 2000`,
  ]);
  const last = new Map(typed.map((t) => [t.item.toLowerCase(), t]));
  const out = products.map((p) => ({ name: p.name, unit: last.get(p.name.toLowerCase())?.unit ?? p.unit, groupId: p.groupId, rate: last.get(p.name.toLowerCase())?.rate ? Number(last.get(p.name.toLowerCase())!.rate) : p.salePrice != null ? Number(p.salePrice) : null }));
  const have = new Set(out.map((o) => o.name.toLowerCase()));
  for (const t of typed) if (!have.has(t.item.toLowerCase())) out.push({ name: t.item, unit: t.unit ?? "", groupId: t.groupId, rate: t.rate ? Number(t.rate) : null });
  return out;
}
