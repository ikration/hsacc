import { db } from "./db";
import type { ProductOpt } from "@/components/product-picker";

export async function productOpts(includeId?: number[]): Promise<ProductOpt[]> {
  const ps = await db.product.findMany({
    where: { OR: [{ active: true }, ...(includeId?.length ? [{ id: { in: includeId } }] : [])] },
    include: { group: true },
    orderBy: [{ group: { name: "asc" } }, { name: "asc" }],
  });
  return ps.map((p) => ({ id: p.id, name: p.name, unit: p.unit, group: p.group?.name ?? null }));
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
