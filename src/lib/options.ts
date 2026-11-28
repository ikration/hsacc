import { db } from "./db";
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
