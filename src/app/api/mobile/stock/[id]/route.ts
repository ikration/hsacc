import { db } from "@/lib/db";
import { todayStr, fromDate } from "@/lib/dates";
import { stockPosition } from "@/lib/ledger";
import { ApiError, num, preflight, withUser } from "@/lib/mobile-api";

export const OPTIONS = preflight;

const KIND = { SALE: "Sale", PURCHASE: "Purchase", ADJUSTMENT: "Adjustment", OPENING_STOCK: "Opening stock" } as const;

/**
 * One item for the app's Inventory screen: stock now, value and average cost, its low-stock level,
 * the last purchase and sale prices, and its latest entries (purchases, sales, returns, adjustments).
 */
export const GET = withUser(async (_req, _user, ctx: { params: Promise<{ id: string }> }) => {
  const id = parseInt((await ctx.params).id, 10) || 0;
  const [pos] = await stockPosition(todayStr(), db, { productIds: [id] });
  if (!pos) throw new ApiError(404, "Item not found");
  const p = pos.product;
  const lines = await db.voucherLine.findMany({
    where: { productId: id, voucher: { status: "ACTIVE", type: { in: ["SALE", "PURCHASE", "ADJUSTMENT", "OPENING_STOCK"] } } },
    select: { id: true, qty: true, amount: true, rate: true, voucher: { select: { id: true, number: true, type: true, date: true, party: { select: { name: true } } } } },
    orderBy: [{ voucher: { date: "desc" } }, { id: "desc" }],
    take: 30,
  });
  const rateOf = (l: (typeof lines)[number]) => (l.rate != null ? num(l.rate) : num(l.qty) ? Math.abs(num(l.amount) / num(l.qty)) : 0);
  const lastOf = (type: "SALE" | "PURCHASE") => {
    const l = lines.find((x) => x.voucher.type === type && num(x.qty) > 0);
    return l ? { rate: Math.round(rateOf(l) * 100) / 100, date: fromDate(l.voucher.date), party: l.voucher.party?.name ?? null } : null;
  };
  const qty = num(pos.qty);
  return {
    id: p.id,
    name: p.name,
    code: p.code,
    unit: p.unit,
    group: p.group?.name ?? "",
    active: p.active,
    stock: qty,
    value: Math.round(num(pos.value) * 100) / 100,
    avgCost: Math.round(num(pos.avgCost) * 100) / 100,
    lowAt: num(p.lowStockQty),
    low: pos.low,
    lastPurchase: lastOf("PURCHASE"),
    lastSale: lastOf("SALE"),
    entries: lines.map((l) => {
      const t = l.voucher.type as keyof typeof KIND;
      const q = num(l.qty);
      // sales take stock out; a sales return (negative qty) puts it back. Purchases the other way round.
      const change = t === "SALE" ? -q : q;
      return {
        id: l.voucher.id,
        number: l.voucher.number,
        type: t,
        label: (t === "SALE" || t === "PURCHASE") && q < 0 ? KIND[t] + " return" : KIND[t],
        date: fromDate(l.voucher.date),
        party: l.voucher.party?.name ?? null,
        change,
        rate: t === "SALE" || t === "PURCHASE" ? Math.round(rateOf(l) * 100) / 100 : null,
      };
    }),
  };
});
