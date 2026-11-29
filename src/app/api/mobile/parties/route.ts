import { db } from "@/lib/db";
import { balancesFor, num, preflight, withUser } from "@/lib/mobile-api";

export const OPTIONS = preflight;

/** Customer or supplier list / search (name, phone or town), with each one's current balance. */
export const GET = withUser(async (req) => {
  const u = new URL(req.url);
  const kind = u.searchParams.get("kind") === "SUPPLIER" ? "SUPPLIER" : "CUSTOMER";
  const q = (u.searchParams.get("q") ?? "").trim().slice(0, 60);
  // the pickers ask for 40; the app's Customers / Suppliers list asks for more
  const take = Math.min(500, Math.max(1, parseInt(u.searchParams.get("limit") ?? "", 10) || 40));
  const parties = await db.party.findMany({
    where: {
      active: true,
      type: { in: [kind, "BOTH"] },
      ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" as const } }, { phone: { contains: q } }, { town: { contains: q, mode: "insensitive" as const } }] } : {}),
    },
    select: { id: true, name: true, phone: true, town: true },
    orderBy: { name: "asc" },
    take,
  });
  const bal = await balancesFor(parties.map((p) => p.id));
  return { parties: parties.map((p) => ({ ...p, balance: num(bal.get(p.id)) })) };
});
