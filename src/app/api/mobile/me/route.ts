import { db } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import { todayStr } from "@/lib/dates";
import { preflight, withUser } from "@/lib/mobile-api";

export const OPTIONS = preflight;

/** Everything the app needs once after login: who is signed in, shop settings, groups and cash/bank accounts. */
export const GET = withUser(async (_req, user) => {
  const [settings, groups, accounts] = await Promise.all([
    getSettings(),
    db.productGroup.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    db.account.findMany({ where: { active: true }, select: { id: true, name: true, type: true }, orderBy: { id: "asc" } }),
  ]);
  return { user, shopName: settings.shopName, currency: settings.currency, today: todayStr(), groups, accounts };
});
