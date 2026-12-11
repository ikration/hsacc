import { db } from "@/lib/db";
import { todayStr } from "@/lib/dates";
import { stockPosition } from "@/lib/ledger";
import { num, preflight, withUser } from "@/lib/mobile-api";

export const OPTIONS = preflight;

/**
 * The app's Inventory screen: stock in hand today for every item (active items, plus inactive ones that
 * still hold stock), in one answer, so searching and filtering on the phone is instant. The same figures
 * as the portal's Stock page: low = at or under the item's low-stock level, short = below zero.
 */
export const GET = withUser(async () => {
  const date = todayStr();
  const [all, groups] = await Promise.all([stockPosition(date, db), db.productGroup.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } })]);
  const items = all
    .filter((r) => r.product.active || !r.qty.isZero())
    .map((r) => ({
      id: r.product.id,
      name: r.product.name,
      code: r.product.code,
      unit: r.product.unit,
      groupId: r.product.groupId,
      group: r.product.group?.name ?? "",
      stock: num(r.qty),
      lowAt: num(r.product.lowStockQty),
      value: Math.round(num(r.value) * 100) / 100,
      low: r.low,
      active: r.product.active,
    }));
  return { date, groups, items };
});
