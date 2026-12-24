import { db } from "@/lib/db";
import { partyBalances } from "@/lib/ledger";
import { num, preflight, withUser } from "@/lib/mobile-api";

export const OPTIONS = preflight;

/**
 * Parties list / search (name, mobile, WhatsApp or town) with each one's To receive, To pay and net
 * balance. Roles never restrict entry, so every active party is returned for sales, purchases,
 * receipts and payments alike (the old `kind` parameter is accepted and ignored).
 * ?show=CUSTOMER|SUPPLIER|BOTH|receivable|payable filters the Parties screen.
 */
export const GET = withUser(async (req) => {
  const u = new URL(req.url);
  const q = (u.searchParams.get("q") ?? "").trim().slice(0, 60);
  const show = u.searchParams.get("show") ?? "";
  // the pickers ask for 40; the app's Parties list asks for more
  const take = Math.min(500, Math.max(1, parseInt(u.searchParams.get("limit") ?? "", 10) || 40));
  const role = show === "CUSTOMER" ? { type: { in: ["CUSTOMER", "BOTH"] as ("CUSTOMER" | "BOTH")[] } } : show === "SUPPLIER" ? { type: { in: ["SUPPLIER", "BOTH"] as ("SUPPLIER" | "BOTH")[] } } : show === "BOTH" ? { type: "BOTH" as const } : {};
  const balanceFilter = show === "receivable" || show === "payable";
  // a typed number finds the party however it was saved ("+91 98260-12345", "98260 12345")
  const digits = /^[\d\s+\-()]+$/.test(q) ? q.replace(/\D/g, "").replace(/^0(?=\d{5})/, "") : "";
  const byNumber = digits.length >= 3
    ? (await db.$queryRaw<{ id: number }[]>`SELECT "id" FROM "Party" WHERE regexp_replace(COALESCE("phone", ''), '\\D', '', 'g') LIKE ${`%${digits}%`} OR regexp_replace(COALESCE("whatsapp", ''), '\\D', '', 'g') LIKE ${`%${digits}%`}`).map((r) => r.id)
    : [];
  const parties = await db.party.findMany({
    where: {
      active: true,
      mergedIntoId: null,
      ...role,
      ...(q
        ? { OR: [{ name: { contains: q, mode: "insensitive" as const } }, { id: { in: byNumber } }, { town: { contains: q, mode: "insensitive" as const } }] }
        : {}),
    },
    select: { id: true, name: true, phone: true, town: true, type: true },
    orderBy: { name: "asc" },
    // balance filters need every party's balance; the list stays small for a shop
    ...(balanceFilter ? {} : { take }),
  });
  const bal = new Map((await partyBalances(db, { ids: parties.map((p) => p.id) })).map((b) => [b.party.id, b]));
  let out = parties.map((p) => {
    const b = bal.get(p.id);
    return { ...p, balance: num(b?.balance), receive: num(b?.receive), pay: num(b?.pay) };
  });
  if (show === "receivable") out = out.filter((p) => p.receive > 0).sort((a, b) => b.receive - a.receive);
  if (show === "payable") out = out.filter((p) => p.pay > 0).sort((a, b) => b.pay - a.pay);
  return { parties: out.slice(0, take) };
});
