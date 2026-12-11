// Stored stock calculation (StockDay) and how it is kept up to date.
//
// Weighted average cost depends on every earlier day, so calculating it from all history on every page
// was the main reason the portal got slow. Now each save recalculates only the products it touched,
// only from the changed date onwards, and stores the result. Screens and reports read the stored rows.
// The rows are derived data: `rebuildAllStock` can always recreate them from the entries.

import { Prisma } from "@prisma/client";
import { db } from "./db";
import { D, ZERO } from "./num";
import { runProduct, type StartState, type StockEvent, type InputModeT } from "./costing";
import { fromDate, toDate } from "./dates";

type Tx = Prisma.TransactionClient;
type AnyTx = Tx | typeof db;

const STOCK_LOCK = 4821;
const CALC_VERSION = "3"; // 2: sale invoices and retail sale entries. 3: pieces sold before buying cost the next purchase rate

/** Purchases, opening stock, adjustments and sale lines per product, optionally from a date on. */
export async function loadStockEvents(tx: AnyTx = db, productIds?: number[], from?: string | null) {
  const pf = productIds ? { productId: { in: productIds } } : {};
  const df = from ? { gte: toDate(from) } : undefined;
  const [lines, sales] = await Promise.all([
    tx.voucherLine.findMany({
      where: { ...pf, voucher: { status: "ACTIVE", type: { in: ["PURCHASE", "OPENING_STOCK", "ADJUSTMENT", "SALE"] }, date: df } },
      select: { id: true, productId: true, qty: true, amount: true, voucher: { select: { type: true, date: true } } },
    }),
    tx.saleLine.findMany({
      where: { ...pf, dayClosing: { date: df } },
      select: { id: true, productId: true, qty: true, inputMode: true, inputValue: true, dayClosing: { select: { date: true } } },
    }),
  ]);
  const byProduct = new Map<number, StockEvent[]>();
  const push = (pid: number, e: StockEvent) => {
    const l = byProduct.get(pid);
    if (l) l.push(e);
    else byProduct.set(pid, [e]);
  };
  for (const l of lines) {
    const date = fromDate(l.voucher.date);
    if (l.voucher.type === "ADJUSTMENT") push(l.productId, { date, kind: "ADJ", qty: D(l.qty) });
    else if (l.voucher.type === "SALE") push(l.productId, { date, kind: "SALE", qty: D(l.qty), lineId: l.id, src: "V", mode: "SALES", input: D(l.amount) });
    else push(l.productId, { date, kind: "IN", qty: D(l.qty), value: D(l.amount) });
  }
  for (const s of sales)
    push(s.productId, { date: fromDate(s.dayClosing.date), kind: "SALE", qty: D(s.qty), lineId: s.id, src: "S", mode: s.inputMode as InputModeT, input: D(s.inputValue) });
  return byProduct;
}

/**
 * Recalculates stored stock for these products from `from` (inclusive) to the end of history.
 * Must run inside the same transaction as the change that caused it.
 */
export async function refreshStock(tx: Tx, productIds: number[] | "all", from: string | null) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${STOCK_LOCK})`;
  let ids = productIds === "all" ? (await tx.product.findMany({ select: { id: true } })).map((p) => p.id) : [...new Set(productIds)];
  if (!ids.length) return;

  // Stock below zero with no cost known yet is waiting for a purchase to price it, and that purchase
  // corrects the earlier sales too: those products are recalculated from the start of their history.
  if (from) {
    const waiting = await tx.$queryRaw<{ productId: number }[]>`
      SELECT p."productId" FROM (
        SELECT DISTINCT ON ("productId") "productId", "closingQty" FROM "StockDay"
        WHERE "productId" = ANY(${ids}::int[]) AND "date" < ${from}::date ORDER BY "productId", "date" DESC
      ) p
      WHERE p."closingQty" < 0 AND NOT EXISTS (
        SELECT 1 FROM "StockDay" s WHERE s."productId" = p."productId" AND s."date" < ${from}::date AND s."avgCost" <> 0
      )`;
    if (waiting.length) {
      const full = new Set(waiting.map((w) => w.productId));
      await refreshStockFrom(tx, [...full], null);
      ids = ids.filter((id) => !full.has(id));
      if (!ids.length) return;
    }
  }
  await refreshStockFrom(tx, ids, from);
}

async function refreshStockFrom(tx: Tx, ids: number[], from: string | null) {

  const start = new Map<number, StartState>();
  if (from) {
    const [prev, avgs] = await Promise.all([
      tx.$queryRaw<{ productId: number; closingQty: Prisma.Decimal; closingValue: Prisma.Decimal }[]>`
        SELECT DISTINCT ON ("productId") "productId", "closingQty", "closingValue" FROM "StockDay"
        WHERE "productId" = ANY(${ids}::int[]) AND "date" < ${from}::date ORDER BY "productId", "date" DESC`,
      tx.$queryRaw<{ productId: number; avgCost: Prisma.Decimal }[]>`
        SELECT DISTINCT ON ("productId") "productId", "avgCost" FROM "StockDay"
        WHERE "productId" = ANY(${ids}::int[]) AND "date" < ${from}::date AND "avgCost" <> 0 ORDER BY "productId", "date" DESC`,
    ]);
    const avg = new Map(avgs.map((a) => [a.productId, D(a.avgCost)]));
    for (const p of prev) start.set(p.productId, { qty: D(p.closingQty), value: D(p.closingValue), lastAvg: avg.get(p.productId) ?? ZERO });
    for (const [pid, a] of avg) if (!start.has(pid)) start.set(pid, { qty: ZERO, value: ZERO, lastAvg: a });
  }

  const events = await loadStockEvents(tx, ids, from);
  await tx.stockDay.deleteMany({ where: { productId: { in: ids }, ...(from ? { date: { gte: toDate(from) } } : {}) } });

  const rows: Prisma.StockDayCreateManyInput[] = [];
  const lineVals: Prisma.Sql[] = [];
  const vLineVals: Prisma.Sql[] = [];
  for (const pid of ids) {
    const evs = events.get(pid);
    if (!evs?.length) continue;
    for (const d of runProduct(evs, start.get(pid))) {
      rows.push({
        productId: pid,
        date: toDate(d.date),
        openingQty: d.openingQty.toString(),
        openingValue: d.openingValue.toFixed(2),
        inQty: d.inQty.toString(),
        inValue: d.inValue.toFixed(2),
        avgCost: d.avgCost.toFixed(4),
        adjQty: d.adjQty.toString(),
        adjValue: d.adjValue.toFixed(2),
        soldQty: d.soldQty.toString(),
        costOfSales: d.costOfSales.toFixed(2),
        sales: d.sales.toFixed(2),
        closingQty: d.closingQty.toString(),
        closingValue: d.closingValue.toFixed(2),
      });
      for (const l of d.saleLines) {
        if (l.src === "V") vLineVals.push(Prisma.sql`(${l.lineId}::int, ${l.cost.toFixed(2)}::numeric)`);
        else lineVals.push(Prisma.sql`(${l.lineId}::int, ${l.cost.toFixed(2)}::numeric, ${l.sales.toFixed(2)}::numeric)`);
      }
    }
  }
  for (let i = 0; i < rows.length; i += 2000) await tx.stockDay.createMany({ data: rows.slice(i, i + 2000) });
  for (let i = 0; i < lineVals.length; i += 5000)
    await tx.$executeRaw`UPDATE "SaleLine" AS s SET "cost" = v.c, "sales" = v.s FROM (VALUES ${Prisma.join(lineVals.slice(i, i + 5000))}) AS v(id, c, s) WHERE s."id" = v.id`;
  for (let i = 0; i < vLineVals.length; i += 5000)
    await tx.$executeRaw`UPDATE "VoucherLine" AS l SET "cost" = v.c FROM (VALUES ${Prisma.join(vLineVals.slice(i, i + 5000))}) AS v(id, c) WHERE l."id" = v.id`;
}

export async function rebuildAllStock() {
  await db.$transaction(
    async (tx) => {
      await tx.$executeRaw`DELETE FROM "StockDay"`;
      await refreshStock(tx, "all", null);
      await tx.setting.upsert({ where: { key: "stockCalcVersion" }, create: { key: "stockCalcVersion", value: CALC_VERSION }, update: { value: CALC_VERSION } });
    },
    { timeout: 120000, maxWait: 20000 },
  );
}

const g = globalThis as unknown as { stockReady?: Promise<void> };

/** Fills the stored stock the first time a new version starts (after the upgrade). Cheap afterwards. */
export function ensureStock(): Promise<void> {
  if (!g.stockReady)
    g.stockReady = (async () => {
      const s = await db.setting.findUnique({ where: { key: "stockCalcVersion" } });
      if (s?.value !== CALC_VERSION) await rebuildAllStock();
    })().catch((e) => {
      g.stockReady = undefined;
      throw e;
    });
  return g.stockReady;
}

/** For tests: forget that the check ran (e.g. after the test database is wiped). */
export function resetStockCheck() {
  g.stockReady = undefined;
}

/** Latest stored position on or before `date` for each product (one row per product with history). */
export async function positionsAt(date: string, tx: AnyTx = db, productIds?: number[], strictlyBefore = false) {
  const cmp = strictlyBefore ? Prisma.sql`"date" < ${date}::date` : Prisma.sql`"date" <= ${date}::date`;
  const pf = productIds ? Prisma.sql`AND "productId" = ANY(${productIds}::int[])` : Prisma.empty;
  const rows = await tx.$queryRaw<{ productId: number; closingQty: Prisma.Decimal; closingValue: Prisma.Decimal; avgCost: Prisma.Decimal }[]>`
    SELECT DISTINCT ON ("productId") "productId", "closingQty", "closingValue", "avgCost" FROM "StockDay"
    WHERE ${cmp} ${pf} ORDER BY "productId", "date" DESC`;
  return new Map(rows.map((r) => [r.productId, { qty: D(r.closingQty), value: D(r.closingValue), avgCost: D(r.avgCost) }]));
}
