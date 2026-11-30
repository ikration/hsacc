// Sales profit from the cost typed at the sale (manual cost price or margin). One row per sale line,
// whatever way it was entered; a line without a typed cost has cost = null ("Cost pending") and is
// left out of cost, profit and margin %. Read-only: nothing here changes stock, cash or balances.
//
// Where each line's cost comes from:
//   value-based sale lines   cost typed (or worked out from the margin) when costEntered, else pending
//   item-wise sale lines     enteredCost typed in Cost & Margin, else pending (the stock average cost
//                            from purchases is not used for profit: purchases aren't complete)
//   imported day totals      sales − the profit given in the WhatsApp chat
//   old daily closings       cost when a profit / margin was typed, else pending
import { Prisma } from "@prisma/client";
import { db } from "./db";
import { D, Decimal, ZERO } from "./num";
import type { Tx } from "./ledger";
import { fromDate } from "./dates";

export type CostFilter = "entered" | "pending";
export const COST_FILTERS: Record<CostFilter, string> = { entered: "Cost entered", pending: "Cost pending" };
export const parseCostFilter = (v: unknown): CostFilter | undefined => (v === "entered" || v === "pending" ? v : undefined);

export type ProfitFilters = { channel?: "RETAIL" | "WHOLESALE"; partyId?: number; groupId?: number; item?: string; cost?: CostFilter };

export type ProfitLine = {
  /** sale id; 0 for day totals and old closings */
  vid: number;
  /** one key per sale entry (or per day total / closing day) */
  sale: string;
  number: string | null;
  date: string;
  channel: "RETAIL" | "WHOLESALE";
  partyId: number | null;
  party: string | null;
  group: string | null;
  item: string;
  qty: Decimal | null;
  unit: string | null;
  sales: Decimal;
  cost: Decimal | null;
};

type Raw = { vid: number; skey: string; number: string | null; date: Date; channel: "RETAIL" | "WHOLESALE"; pid: number | null; party: string | null; grp: string | null; item: string | null; qty: Prisma.Decimal | null; unit: string | null; sales: Prisma.Decimal; cost: Prisma.Decimal | null };

const LIMIT = 50000;

export async function profitLines(from: string, to: string, f: ProfitFilters = {}, tx: Tx = db): Promise<ProfitLine[]> {
  const where = [
    f.channel ? Prisma.sql`x.channel = ${f.channel}::"Channel"` : null,
    f.partyId ? Prisma.sql`x.pid = ${f.partyId}` : null,
    f.groupId ? Prisma.sql`x.gid = ${f.groupId}` : null,
    f.item?.trim() ? Prisma.sql`x.item ILIKE ${"%" + f.item.trim().replace(/[\\%_]/g, (c) => "\\" + c) + "%"}` : null,
    f.cost === "entered" ? Prisma.sql`x.cost IS NOT NULL` : f.cost === "pending" ? Prisma.sql`x.cost IS NULL` : null,
  ].filter((w): w is Prisma.Sql => w !== null);
  const rows = await tx.$queryRaw<Raw[]>`SELECT x.* FROM (
      SELECT v."id" AS vid, 'V' || v."id" AS skey, v."number", v."date", v."channel", v."partyId" AS pid, pa."name" AS party, l."groupId" AS gid, g."name" AS grp,
        COALESCE(NULLIF(l."item", ''), NULLIF(l."narration", ''), g."name") AS item, l."qty", l."unit", l."sales",
        CASE WHEN l."costEntered" THEN l."cost" END AS cost, l."id" AS lid, 1 AS src
      FROM "SaleValueLine" l JOIN "Voucher" v ON v."id" = l."voucherId" JOIN "ProductGroup" g ON g."id" = l."groupId" LEFT JOIN "Party" pa ON pa."id" = v."partyId"
      WHERE v."status" = 'ACTIVE' AND v."date" BETWEEN ${from}::date AND ${to}::date
    UNION ALL
      SELECT v."id", 'V' || v."id", v."number", v."date", v."channel", v."partyId", pa."name", l."groupId", g."name",
        pr."name", l."qty", pr."unit", l."amount", l."enteredCost", l."id", 2
      FROM "VoucherLine" l JOIN "Voucher" v ON v."id" = l."voucherId" JOIN "Product" pr ON pr."id" = l."productId" LEFT JOIN "ProductGroup" g ON g."id" = l."groupId" LEFT JOIN "Party" pa ON pa."id" = v."partyId"
      WHERE v."type" = 'SALE' AND v."status" = 'ACTIVE' AND v."date" BETWEEN ${from}::date AND ${to}::date
    UNION ALL
      SELECT 0, 'T' || t."id", NULL, t."date", t."channel", NULL, NULL, NULL, NULL, 'Day total (WhatsApp)', NULL, NULL, t."sales", t."sales" - t."profit", t."id", 3
      FROM "DailySalesTotal" t WHERE t."date" BETWEEN ${from}::date AND ${to}::date
    UNION ALL
      SELECT 0, 'C' || d."id" || s."channel", NULL, d."date", s."channel", NULL, NULL, s."groupId", g."name", pr."name", s."qty", pr."unit", COALESCE(s."sales", 0),
        CASE WHEN s."inputMode" <> 'SALES' THEN s."cost" END, s."id", 4
      FROM "SaleLine" s JOIN "DayClosing" d ON d."id" = s."dayClosingId" JOIN "Product" pr ON pr."id" = s."productId" LEFT JOIN "ProductGroup" g ON g."id" = s."groupId"
      WHERE d."date" BETWEEN ${from}::date AND ${to}::date
  ) x ${where.length ? Prisma.sql`WHERE ${Prisma.join(where, " AND ")}` : Prisma.empty}
  ORDER BY x."date", x.vid, x.src, x.lid LIMIT ${LIMIT}`;
  return rows.map((r) => ({
    vid: r.vid,
    sale: r.skey,
    number: r.number,
    date: fromDate(r.date),
    channel: r.channel,
    partyId: r.pid,
    party: r.party,
    group: r.grp,
    item: r.item ?? "",
    qty: r.qty === null ? null : D(r.qty),
    unit: r.unit,
    sales: D(r.sales),
    cost: r.cost === null ? null : D(r.cost),
  }));
}

export type ProfitTotals = {
  totalSales: Decimal;
  /** sales of the lines with a cost entered */
  costedSales: Decimal;
  totalCost: Decimal;
  grossProfit: Decimal;
  /** gross profit ÷ costed sales × 100; null when no line has a cost */
  marginPct: Decimal | null;
  pendingSales: Decimal;
  lines: number;
  pendingLines: number;
  /** sale entries: every line costed / at least one line pending */
  salesWithCost: number;
  salesPending: number;
  /** false when some sales have no cost: the profit is incomplete */
  complete: boolean;
};

export function profitTotals(rows: ProfitLine[]): ProfitTotals {
  let totalSales = ZERO, costedSales = ZERO, totalCost = ZERO, pendingSales = ZERO, pendingLines = 0;
  const pendingBySale = new Map<string, boolean>();
  for (const r of rows) {
    totalSales = totalSales.plus(r.sales);
    const pending = r.cost === null;
    if (pending) {
      pendingSales = pendingSales.plus(r.sales);
      pendingLines++;
    } else {
      costedSales = costedSales.plus(r.sales);
      totalCost = totalCost.plus(r.cost!);
    }
    pendingBySale.set(r.sale, (pendingBySale.get(r.sale) ?? false) || pending);
  }
  const grossProfit = costedSales.minus(totalCost);
  const salesPending = [...pendingBySale.values()].filter(Boolean).length;
  return {
    totalSales,
    costedSales,
    totalCost,
    grossProfit,
    marginPct: costedSales.isZero() ? null : grossProfit.div(costedSales).times(100),
    pendingSales,
    lines: rows.length,
    pendingLines,
    salesWithCost: pendingBySale.size - salesPending,
    salesPending,
    complete: pendingLines === 0,
  };
}

export type ProfitGroupRow = ProfitTotals & { key: string; label: string; extra: Record<string, string | number | Decimal | null> };

function groupBy(rows: ProfitLine[], keyOf: (r: ProfitLine) => string, info: (first: ProfitLine, rows: ProfitLine[]) => { label: string; extra?: ProfitGroupRow["extra"] }): ProfitGroupRow[] {
  const m = new Map<string, ProfitLine[]>();
  for (const r of rows) {
    const k = keyOf(r);
    const list = m.get(k);
    if (list) list.push(r);
    else m.set(k, [r]);
  }
  return [...m.entries()].map(([key, list]) => {
    const i = info(list[0], list);
    return { key, label: i.label, extra: i.extra ?? {}, ...profitTotals(list) };
  });
}

/** One row per sale entry (day totals and old closings: one per day). */
export const profitBySale = (rows: ProfitLine[]) =>
  groupBy(rows, (r) => r.sale, (r, list) => ({
    label: r.number ?? (r.sale.startsWith("T") ? "Day total" : "Daily closing"),
    extra: { date: r.date, vid: r.vid, channel: r.channel === "WHOLESALE" ? "Wholesale" : "Retail", party: r.party ?? (r.vid ? "Walk-in" : "–"), items: [...new Set(list.map((l) => l.item))].join(", ") },
  }));

/** One row per item name (value-based lines without an item use their narration or group). */
export const profitByItem = (rows: ProfitLine[]) =>
  groupBy(rows, (r) => `${r.item.trim().toLowerCase()}|${r.group ?? ""}`, (r, list) => {
    const q = list.every((l) => l.qty !== null) ? list.reduce((a, l) => a.plus(l.qty!), ZERO) : null;
    return { label: r.item || "–", extra: { group: r.group ?? "", qty: q, unit: q !== null ? r.unit ?? "" : "" } };
  }).sort((a, b) => b.grossProfit.comparedTo(a.grossProfit) || b.totalSales.comparedTo(a.totalSales));

/** One row per party; walk-in counter sales and day totals together as "Walk-in / counter". */
export const profitByParty = (rows: ProfitLine[]) =>
  groupBy(rows, (r) => (r.partyId ? `P${r.partyId}` : "walkin"), (r) => ({ label: r.partyId ? r.party ?? "–" : "Walk-in / counter", extra: { partyId: r.partyId } }))
    .sort((a, b) => b.totalSales.comparedTo(a.totalSales));

export type ProfitPoint = { from: string; to: string; label: string; sales: Decimal; costedSales: Decimal; cost: Decimal; profit: Decimal; pendingSales: Decimal };

/** Sales, cost entered, profit and cost-pending sales per date bucket (dashboard trend). */
export function profitTrend(rows: ProfitLine[], buckets: { from: string; to: string; label: string }[]): ProfitPoint[] {
  const pts = buckets.map((b) => ({ ...b, sales: ZERO, costedSales: ZERO, cost: ZERO, profit: ZERO, pendingSales: ZERO }));
  for (const r of rows) {
    const p = pts.find((b) => r.date >= b.from && r.date <= b.to);
    if (!p) continue;
    p.sales = p.sales.plus(r.sales);
    if (r.cost === null) p.pendingSales = p.pendingSales.plus(r.sales);
    else {
      p.costedSales = p.costedSales.plus(r.sales);
      p.cost = p.cost.plus(r.cost);
      p.profit = p.profit.plus(r.sales.minus(r.cost));
    }
  }
  return pts;
}

export type SaleCost = { costedSales: Decimal; cost: Decimal; profit: Decimal; pendingSales: Decimal; pendingLines: number; lines: number };

/** Cost status of each listed sale: profit on the lines with cost entered, and what is still pending. */
export async function saleCostStatus(ids: number[], tx: Tx = db): Promise<Map<number, SaleCost>> {
  if (!ids.length) return new Map();
  const rows = await tx.$queryRaw<{ vid: number; costed: Prisma.Decimal | null; cost: Prisma.Decimal | null; pending: Prisma.Decimal | null; npend: bigint; n: bigint }[]>`
    SELECT x.vid, SUM(CASE WHEN x.cost IS NOT NULL THEN x.sales END) AS costed, SUM(x.cost) AS cost, SUM(CASE WHEN x.cost IS NULL THEN x.sales END) AS pending,
      COUNT(*) FILTER (WHERE x.cost IS NULL) AS npend, COUNT(*) AS n
    FROM (
      SELECT l."voucherId" AS vid, l."sales", CASE WHEN l."costEntered" THEN l."cost" END AS cost FROM "SaleValueLine" l WHERE l."voucherId" IN (${Prisma.join(ids)})
      UNION ALL
      SELECT l."voucherId", l."amount", l."enteredCost" FROM "VoucherLine" l WHERE l."voucherId" IN (${Prisma.join(ids)})
    ) x GROUP BY x.vid`;
  return new Map(
    rows.map((r) => {
      const costedSales = D(r.costed ?? 0), cost = D(r.cost ?? 0);
      return [r.vid, { costedSales, cost, profit: costedSales.minus(cost), pendingSales: D(r.pending ?? 0), pendingLines: Number(r.npend), lines: Number(r.n) }];
    }),
  );
}
