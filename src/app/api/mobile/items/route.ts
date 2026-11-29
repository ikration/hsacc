import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { todayStr } from "@/lib/dates";
import { ensureStock, positionsAt } from "@/lib/stock";
import { num, preflight, withUser } from "@/lib/mobile-api";

export const OPTIONS = preflight;

/**
 * Item search for the Add Item sheet. Searches on the server (name or code) and returns at most 50 items,
 * with stock in hand and the last price used, so the phone never downloads the whole item list.
 */
export const GET = withUser(async (req) => {
  const u = new URL(req.url);
  const q = (u.searchParams.get("q") ?? "").trim().slice(0, 60);
  const groupId = parseInt(u.searchParams.get("groupId") ?? "", 10) || null;
  const forType = u.searchParams.get("for") === "purchase" ? "PURCHASE" : "SALE";
  const words = q.split(/\s+/).filter(Boolean).slice(0, 5);
  const items = await db.product.findMany({
    where: {
      active: true,
      groupId: groupId ?? { not: null },
      AND: words.map((w) => ({ OR: [{ name: { contains: w, mode: "insensitive" as const } }, { code: { contains: w, mode: "insensitive" as const } }] })),
    },
    select: { id: true, name: true, code: true, unit: true, groupId: true, purchasePrice: true, salePrice: true, group: { select: { name: true } } },
    orderBy: { name: "asc" },
    take: 50,
  });
  const ids = items.map((i) => i.id);
  if (!ids.length) return { items: [] };
  await ensureStock();
  const [pos, rates] = await Promise.all([
    positionsAt(todayStr(), db, ids),
    db.$queryRaw<{ productId: number; rate: Prisma.Decimal | null; amount: Prisma.Decimal; qty: Prisma.Decimal }[]>`
      SELECT DISTINCT ON (l."productId") l."productId", l."rate", l."amount", l."qty" FROM "VoucherLine" l JOIN "Voucher" v ON v."id" = l."voucherId"
      WHERE v."type" = ${forType}::"VoucherType" AND v."status" = 'ACTIVE' AND l."productId" = ANY(${ids}::int[])
      ORDER BY l."productId", v."date" DESC, l."id" DESC`,
  ]);
  const rate = new Map(rates.map((r) => [r.productId, r.rate != null ? num(r.rate) : num(r.qty) ? num(r.amount) / num(r.qty) : 0]));
  return {
    items: items.map((p) => {
      const ps = pos.get(p.id);
      return {
        id: p.id,
        name: p.name,
        code: p.code,
        unit: p.unit,
        groupId: p.groupId!,
        group: p.group?.name ?? "",
        stock: ps ? num(ps.qty) : 0,
        // last price used, or the price typed when the item was added
        lastRate: Math.round((rate.get(p.id) || num(forType === "SALE" ? p.salePrice : p.purchasePrice)) * 100) / 100,
      };
    }),
  };
});
