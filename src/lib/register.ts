// Every sale line in a period, whatever way it was entered: value-based lines, item-wise sales
// (one row per sale and group), old daily closings (one row per day and group) and imported day totals.
import { Prisma } from "@prisma/client";
import { db } from "./db";
import type { Tx } from "./ledger";

export type RegisterRow = {
  date: Date;
  channel: "RETAIL" | "WHOLESALE";
  vid: number; // sale id, 0 when not from a sale entry
  number: string | null;
  customer: string | null;
  gid: number | null;
  grp: string | null;
  ledger: string | null;
  item: string | null;
  qty: Prisma.Decimal | null;
  unit: string | null;
  rate: Prisma.Decimal | null;
  narration: string | null;
  sales: Prisma.Decimal;
  /** cost typed at the sale (see sale-profit.ts); null = Cost pending */
  cost: Prisma.Decimal | null;
  vamount: Prisma.Decimal | null; // the sale's total and amount received, for received / outstanding
  vpaid: Prisma.Decimal | null;
};

export async function salesRegister(from: string, to: string, f: { channel?: "RETAIL" | "WHOLESALE"; groupId?: number } = {}, tx: Tx = db) {
  const ch = f.channel ? Prisma.sql`AND x.channel = ${f.channel}::"Channel"` : Prisma.empty;
  const gf = f.groupId ? Prisma.sql`AND x.gid = ${f.groupId}` : Prisma.empty;
  return tx.$queryRaw<RegisterRow[]>`SELECT * FROM (
      SELECT v."date", v."channel", v."id" AS vid, v."number", pa."name" AS customer, l."groupId" AS gid, g."name" AS grp, sl."name" AS ledger, l."item", l."qty", l."unit", l."rate", COALESCE(NULLIF(l."narration", ''), CASE WHEN l."id" = MIN(l."id") OVER (PARTITION BY l."voucherId") THEN v."note" END) AS narration, l."sales", CASE WHEN l."costEntered" THEN l."cost" END AS cost, v."amount" AS vamount, v."paidAmount" AS vpaid, l."id" AS lid
      FROM "SaleValueLine" l JOIN "Voucher" v ON v."id" = l."voucherId" JOIN "ProductGroup" g ON g."id" = l."groupId"
      LEFT JOIN "Party" pa ON pa."id" = v."partyId" LEFT JOIN "SalesLedger" sl ON sl."id" = l."ledgerId"
      WHERE v."status" = 'ACTIVE' AND v."date" BETWEEN ${from}::date AND ${to}::date
    UNION ALL
      SELECT v."date", v."channel", v."id", v."number", pa."name", l."groupId", g."name", NULL, NULL, NULL, NULL, NULL, 'Item-wise: ' || string_agg(pr."name" || ' ' || trim_scale(l."qty")::text, ', ' ORDER BY l."id"), SUM(l."amount"), CASE WHEN COUNT(l."enteredCost") = COUNT(*) THEN SUM(l."enteredCost") END, v."amount", v."paidAmount", MIN(l."id")
      FROM "VoucherLine" l JOIN "Voucher" v ON v."id" = l."voucherId" JOIN "Product" pr ON pr."id" = l."productId" LEFT JOIN "ProductGroup" g ON g."id" = l."groupId" LEFT JOIN "Party" pa ON pa."id" = v."partyId"
      WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."date" BETWEEN ${from}::date AND ${to}::date
      GROUP BY v."date", v."channel", v."id", v."number", pa."name", l."groupId", g."name"
    UNION ALL
      SELECT d."date", l."channel", 0, NULL, NULL, l."groupId", g."name", NULL, NULL, NULL, NULL, NULL, 'Daily closing', SUM(l."sales"), CASE WHEN bool_and(l."inputMode" <> 'SALES') THEN SUM(l."cost") END, NULL, NULL, MIN(l."id")
      FROM "SaleLine" l JOIN "DayClosing" d ON d."id" = l."dayClosingId" LEFT JOIN "ProductGroup" g ON g."id" = l."groupId"
      WHERE d."date" BETWEEN ${from}::date AND ${to}::date GROUP BY d."date", l."channel", l."groupId", g."name"
    UNION ALL
      SELECT t."date", t."channel", 0, NULL, NULL, NULL, 'Day total (not split by group)', NULL, NULL, NULL, NULL, NULL, COALESCE(NULLIF(t."note", ''), 'From WhatsApp'), t."sales", t."sales" - t."profit", NULL, NULL, t."id"
      FROM "DailySalesTotal" t WHERE t."date" BETWEEN ${from}::date AND ${to}::date
  ) x WHERE true ${ch} ${gf} ORDER BY x."date", x."channel", x.vid, x.lid LIMIT 3000`;
}
