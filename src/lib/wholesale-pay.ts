// How wholesale was sold: in cash, in bank / UPI or on credit, day by day. Read-only.
//
// Only what was paid with the sale itself counts as cash or bank. The rest of the bill is credit, and
// stays credit here even after the customer pays: that later money is a receipt, not a cash sale.
// Freight is part of the bill, so cash + bank + credit + unknown = sales + freight. Returns net off.
import { Prisma } from "@prisma/client";
import { db } from "./db";
import type { Tx } from "./ledger";
import { fromDate } from "./dates";
import { D, ZERO, type Decimal } from "./num";

export type WholesalePay = {
  sales: Decimal;
  freight: Decimal;
  /** sales + freight */
  billed: Decimal;
  cash: Decimal;
  bank: Decimal;
  credit: Decimal;
  /** old daily closings (only the credit part is known) and imported day totals with no account */
  unknown: Decimal;
};
export type WholesalePayDay = WholesalePay & { date: string };

const KEYS = ["sales", "freight", "billed", "cash", "bank", "credit", "unknown"] as const;
export const noWholesalePay = (): WholesalePay => ({ sales: ZERO, freight: ZERO, billed: ZERO, cash: ZERO, bank: ZERO, credit: ZERO, unknown: ZERO });

/** Days with wholesale from `from` to `to`, latest first, and the period's total. */
export async function wholesalePayments(from: string, to: string, tx: Tx = db): Promise<{ rows: WholesalePayDay[]; total: WholesalePay }> {
  type Row = { date: Date; sales: Prisma.Decimal; freight: Prisma.Decimal; cash: Prisma.Decimal; bank: Prisma.Decimal; credit: Prisma.Decimal; unknown: Prisma.Decimal };
  const raw = await tx.$queryRaw<Row[]>`
    SELECT x."date", SUM(x.sales) AS sales, SUM(x.freight) AS freight, SUM(x.cash) AS cash, SUM(x.bank) AS bank, SUM(x.credit) AS credit, SUM(x.unknown) AS unknown FROM (
      SELECT v."date", v."amount" - v."freight" AS sales, v."freight" AS freight, COALESCE(p.cash, 0) AS cash, COALESCE(p.bank, 0) AS bank, v."amount" - COALESCE(p.cash, 0) - COALESCE(p.bank, 0) AS credit, 0::numeric AS unknown
      FROM "Voucher" v LEFT JOIN LATERAL (
        SELECT SUM(vp."amount") FILTER (WHERE a."type" = 'CASH') AS cash, SUM(vp."amount") FILTER (WHERE a."type" <> 'CASH') AS bank
        FROM "VoucherPayment" vp JOIN "Account" a ON a."id" = vp."accountId" WHERE vp."voucherId" = v."id"
      ) p ON true
      WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."channel" = 'WHOLESALE' AND v."date" BETWEEN ${from}::date AND ${to}::date
    UNION ALL
      SELECT d."date", l.sales, 0, 0, 0, COALESCE(c.credit, 0), l.sales - COALESCE(c.credit, 0)
      FROM "DayClosing" d
      JOIN (SELECT "dayClosingId", COALESCE(SUM("sales"), 0) AS sales FROM "SaleLine" WHERE "channel" = 'WHOLESALE' GROUP BY 1) l ON l."dayClosingId" = d."id"
      LEFT JOIN (SELECT "dayClosingId", SUM("amount") AS credit FROM "DayCredit" GROUP BY 1) c ON c."dayClosingId" = d."id"
      WHERE d."date" BETWEEN ${from}::date AND ${to}::date
    UNION ALL
      SELECT t."date", t."sales", 0, CASE WHEN a."type" = 'CASH' THEN t."sales" ELSE 0 END, CASE WHEN a."type" <> 'CASH' THEN t."sales" ELSE 0 END, 0, CASE WHEN a."id" IS NULL THEN t."sales" ELSE 0 END
      FROM "DailySalesTotal" t LEFT JOIN "Account" a ON a."id" = t."accountId"
      WHERE t."channel" = 'WHOLESALE' AND t."date" BETWEEN ${from}::date AND ${to}::date
    ) x GROUP BY x."date" ORDER BY x."date" DESC`;
  const rows = raw
    .map((r) => {
      const sales = D(r.sales), freight = D(r.freight);
      return { date: fromDate(r.date), sales, freight, billed: sales.plus(freight), cash: D(r.cash), bank: D(r.bank), credit: D(r.credit), unknown: D(r.unknown) };
    })
    .filter((r) => KEYS.some((k) => !r[k].isZero()));
  const total = noWholesalePay();
  for (const r of rows) for (const k of KEYS) total[k] = total[k].plus(r[k]);
  return { rows, total };
}

/** The ways a wholesale bill can be sold, as shown and as used in links (?pay=). */
export const PAY_WAYS = { cash: "Cash", bank: "Bank / UPI", credit: "Credit" } as const;
export type PayWay = keyof typeof PAY_WAYS;
export const parsePayWay = (v: unknown): PayWay | undefined => (typeof v === "string" && Object.hasOwn(PAY_WAYS, v) ? (v as PayWay) : undefined);

type Parts = Pick<WholesalePay, "cash" | "bank" | "credit" | "unknown">;
/** One bill (id = the sale), or a day total / old daily closing (id null). */
export type WholesaleBill = Parts & { id: number | null; number: string; date: string; billed: Decimal; isReturn: boolean };
/** id null: day totals and sales saved without a party. */
export type WholesaleParty = Parts & { id: number | null; name: string; phone: string | null; billed: Decimal; bills: WholesaleBill[] };

/**
 * Who bought wholesale in cash, in bank / UPI and on credit from `from` to `to`, each with their bills
 * (latest first). Same sources and rules as wholesalePayments, so each column adds up to its total.
 */
export async function wholesaleByParty(from: string, to: string, tx: Tx = db): Promise<WholesaleParty[]> {
  type Row = { vid: number | null; number: string; date: Date; pid: number | null; name: string | null; phone: string | null; isReturn: boolean; billed: Prisma.Decimal; cash: Prisma.Decimal; bank: Prisma.Decimal; credit: Prisma.Decimal; unknown: Prisma.Decimal };
  const raw = await tx.$queryRaw<Row[]>`
    SELECT x.*, pa."name", pa."phone" FROM (
      SELECT v."id" AS vid, v."number", v."date", v."partyId" AS pid, v."isReturn", v."amount" AS billed, COALESCE(p.cash, 0) AS cash, COALESCE(p.bank, 0) AS bank, v."amount" - COALESCE(p.cash, 0) - COALESCE(p.bank, 0) AS credit, 0::numeric AS unknown
      FROM "Voucher" v LEFT JOIN LATERAL (
        SELECT SUM(vp."amount") FILTER (WHERE a."type" = 'CASH') AS cash, SUM(vp."amount") FILTER (WHERE a."type" <> 'CASH') AS bank
        FROM "VoucherPayment" vp JOIN "Account" a ON a."id" = vp."accountId" WHERE vp."voucherId" = v."id"
      ) p ON true
      WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."channel" = 'WHOLESALE' AND v."date" BETWEEN ${from}::date AND ${to}::date
    UNION ALL
      SELECT NULL, 'Daily closing', d."date", c."partyId", false, c."amount", 0, 0, c."amount", 0
      FROM "DayCredit" c JOIN "DayClosing" d ON d."id" = c."dayClosingId"
      WHERE d."date" BETWEEN ${from}::date AND ${to}::date AND EXISTS (SELECT 1 FROM "SaleLine" l WHERE l."dayClosingId" = d."id" AND l."channel" = 'WHOLESALE')
    UNION ALL
      SELECT NULL, 'Daily closing', d."date", NULL, false, l.sales - COALESCE(c.credit, 0), 0, 0, 0, l.sales - COALESCE(c.credit, 0)
      FROM "DayClosing" d
      JOIN (SELECT "dayClosingId", COALESCE(SUM("sales"), 0) AS sales FROM "SaleLine" WHERE "channel" = 'WHOLESALE' GROUP BY 1) l ON l."dayClosingId" = d."id"
      LEFT JOIN (SELECT "dayClosingId", SUM("amount") AS credit FROM "DayCredit" GROUP BY 1) c ON c."dayClosingId" = d."id"
      WHERE d."date" BETWEEN ${from}::date AND ${to}::date
    UNION ALL
      SELECT NULL, 'Day total', t."date", NULL, false, t."sales", CASE WHEN a."type" = 'CASH' THEN t."sales" ELSE 0 END, CASE WHEN a."type" <> 'CASH' THEN t."sales" ELSE 0 END, 0, CASE WHEN a."id" IS NULL THEN t."sales" ELSE 0 END
      FROM "DailySalesTotal" t LEFT JOIN "Account" a ON a."id" = t."accountId"
      WHERE t."channel" = 'WHOLESALE' AND t."date" BETWEEN ${from}::date AND ${to}::date
    ) x LEFT JOIN "Party" pa ON pa."id" = x.pid ORDER BY x."date" DESC, x.vid DESC NULLS LAST`;
  const by = new Map<number | null, WholesaleParty>();
  for (const r of raw) {
    const b = { id: r.vid, number: r.number, date: fromDate(r.date), isReturn: r.isReturn, billed: D(r.billed), cash: D(r.cash), bank: D(r.bank), credit: D(r.credit), unknown: D(r.unknown) };
    if (b.billed.isZero() && b.cash.isZero() && b.bank.isZero() && b.credit.isZero()) continue;
    let p = by.get(r.pid);
    if (!p) by.set(r.pid, (p = { id: r.pid, name: r.name ?? "No party recorded", phone: r.phone, billed: ZERO, cash: ZERO, bank: ZERO, credit: ZERO, unknown: ZERO, bills: [] }));
    for (const k of ["billed", "cash", "bank", "credit", "unknown"] as const) p[k] = p[k].plus(b[k]);
    p.bills.push(b);
  }
  return [...by.values()].sort((a, b) => b.billed.cmp(a.billed));
}
