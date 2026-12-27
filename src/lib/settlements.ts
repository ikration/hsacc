import "server-only";
// Invoice-wise settlement: which invoices the money of a receipt was for.
//
// A settlement never changes a balance, cash / bank or a sale's own figures. It only links part of a
// receipt to a sale of the same party. What is not linked is "on account" (old balance or advance).
//   due on an invoice = total − received at the sale − credit from its returns − receipts settled on it
//     − what the owner marked as received without a receipt (closeInvoices, for bills from before this)
import { Prisma } from "@prisma/client";
import { db } from "./db";
import { audit, auditMany } from "./audit";
import type { CurrentUser } from "./auth";
import { D, money, sum, ZERO, type Decimal } from "./num";
import { fromDate, todayStr } from "./dates";

type TxC = Prisma.TransactionClient;
type Tx = TxC | typeof db;

export type InvoiceDue = {
  id: number;
  number: string;
  date: string;
  partyId: number | null;
  party: string | null;
  channel: "RETAIL" | "WHOLESALE";
  amount: Decimal;
  /** received with the sale itself */
  atSale: Decimal;
  /** taken off by returns that were not refunded */
  returned: Decimal;
  /** from receipts entered later */
  settled: Decimal;
  /** marked as received by the owner, without a receipt */
  closed: Decimal;
  /** the day it was marked */
  closedOn: string | null;
  due: Decimal;
};

/** Sales with what is still due on them, oldest first. Cancelled sales and returns are left out. */
export async function invoiceDues(tx: Tx, f: { ids?: number[]; partyId?: number; from?: string; to?: string; openOnly?: boolean; exceptReceipt?: number }): Promise<InvoiceDue[]> {
  if (f.ids && !f.ids.length) return [];
  const w = [Prisma.sql`v."type" = 'SALE' AND v."status" = 'ACTIVE' AND NOT v."isReturn"`];
  if (f.ids) w.push(Prisma.sql`v."id" = ANY(${f.ids}::int[])`);
  if (f.partyId) w.push(Prisma.sql`v."partyId" = ${f.partyId}`);
  if (f.from) w.push(Prisma.sql`v."date" >= ${f.from}::date`);
  if (f.to) w.push(Prisma.sql`v."date" <= ${f.to}::date`);
  const rows = await tx.$queryRaw<{ id: number; number: string; date: Date; partyId: number | null; party: string | null; channel: "RETAIL" | "WHOLESALE" | null; amount: Prisma.Decimal; paid: Prisma.Decimal; returned: Prisma.Decimal; settled: Prisma.Decimal; closed: Prisma.Decimal; closedAt: Date | null }[]>`
    SELECT v."id", v."number", v."date", v."partyId", p."name" AS party, v."channel", v."amount", v."paidAmount" AS paid, v."closedAmount" AS closed, v."closedAt",
      COALESCE((SELECT SUM(r."paidAmount" - r."amount") FROM "Voucher" r WHERE r."returnOfId" = v."id" AND r."status" = 'ACTIVE'), 0) AS returned,
      COALESCE((SELECT SUM(s."amount") FROM "Settlement" s JOIN "Voucher" c ON c."id" = s."receiptId" WHERE s."saleId" = v."id" AND c."status" = 'ACTIVE' AND c."id" <> ${f.exceptReceipt ?? 0}), 0) AS settled
    FROM "Voucher" v LEFT JOIN "Party" p ON p."id" = v."partyId"
    WHERE ${Prisma.join(w, " AND ")} ORDER BY v."date", v."id"`;
  const out = rows.map((r) => {
    const amount = D(r.amount), atSale = D(r.paid), returned = D(r.returned), settled = D(r.settled);
    const rest = amount.minus(atSale).minus(returned).minus(settled);
    const left = rest.gt(0) ? rest : ZERO;
    const closed = D(r.closed).lt(left) ? D(r.closed) : left;
    return { id: r.id, number: r.number, date: fromDate(r.date), partyId: r.partyId, party: r.party, channel: r.channel ?? ("RETAIL" as const), amount, atSale, returned, settled, closed, closedOn: closed.gt(0) && r.closedAt ? todayStr(r.closedAt) : null, due: left.minus(closed) };
  });
  return f.openOnly ? out.filter((r) => r.due.gt(0)) : out;
}

/** A party's unpaid invoices, oldest first. exceptReceipt: as if that receipt were not settled yet (to edit it). */
export const openInvoices = (tx: Tx, partyId: number, exceptReceipt?: number) => invoiceDues(tx, { partyId, openOnly: true, exceptReceipt });

export type Against = { saleId: number; number: string; date: string; amount: Decimal };
/** The invoices each receipt was settled against. */
export async function settledFrom(tx: Tx, receiptIds: number[]): Promise<Map<number, Against[]>> {
  const out = new Map<number, Against[]>();
  if (!receiptIds.length) return out;
  const rows = await tx.settlement.findMany({ where: { receiptId: { in: receiptIds } }, include: { sale: { select: { number: true, date: true } } }, orderBy: [{ sale: { date: "asc" } }, { saleId: "asc" }] });
  for (const r of rows) out.set(r.receiptId, [...(out.get(r.receiptId) ?? []), { saleId: r.saleId, number: r.sale.number, date: fromDate(r.sale.date), amount: D(r.amount) }]);
  return out;
}

export type SettledBy = { receiptId: number; number: string; date: string; amount: Decimal; account: string; cash: boolean };
/** The (active) receipts settled against each invoice. */
export async function settledOn(tx: Tx, saleIds: number[]): Promise<Map<number, SettledBy[]>> {
  const out = new Map<number, SettledBy[]>();
  if (!saleIds.length) return out;
  const rows = await tx.settlement.findMany({ where: { saleId: { in: saleIds }, receipt: { status: "ACTIVE" } }, include: { receipt: { select: { number: true, date: true, account: { select: { name: true, type: true } } } } }, orderBy: [{ receipt: { date: "asc" } }, { receiptId: "asc" }] });
  for (const r of rows) out.set(r.saleId, [...(out.get(r.saleId) ?? []), { receiptId: r.receiptId, number: r.receipt.number, date: fromDate(r.receipt.date), amount: D(r.amount), account: r.receipt.account?.name ?? "", cash: r.receipt.account?.type === "CASH" }]);
  return out;
}

/** "S-0007, S-0009" */
export const againstText = (a: { number: string }[] | undefined) => (a ?? []).map((x) => x.number).join(", ");
/** A receipt's remark with its invoices in front: "Against S-0007, S-0009 · UPI ref 12" */
export const withAgainst = (a: { number: string }[] | undefined, note: string | null | undefined) => [a?.length ? `Against ${againstText(a)}` : "", note ?? ""].filter(Boolean).join(" · ");

/** One change at a time, so two receipts saved together can't both settle the same invoice. */
const lock = (tx: TxC) => tx.$executeRaw`SELECT pg_advisory_xact_lock(7400000)`;

/**
 * Sets the invoices of a receipt (replacing what was there). `list` undefined keeps the ones it has, but
 * still checks they fit the receipt.
 */
export async function setSettlements(tx: TxC, user: CurrentUser, receiptId: number, list: { saleId: number; amount: number | string }[] | undefined) {
  await lock(tx);
  const r = await tx.voucher.findUnique({ where: { id: receiptId }, include: { settles: true } });
  if (!r || r.type !== "RECEIPT") throw new Error("That receipt was not found.");
  if (r.status !== "ACTIVE") throw new Error(`${r.number} is cancelled; it can't be settled against invoices.`);
  const want = (list ?? r.settles.map((s) => ({ saleId: s.saleId, amount: s.amount.toString() }))).map((x) => ({ saleId: x.saleId, amount: money(D(x.amount)) })).filter((x) => x.amount.gt(0));
  if (new Set(want.map((x) => x.saleId)).size !== want.length) throw new Error("Each invoice can be chosen only once.");
  const total = sum(want.map((x) => x.amount));
  if (total.gt(D(r.amount))) throw new Error(`The invoices add up to ${total.toFixed(2)}, more than the ${D(r.amount).toFixed(2)} received.`);
  const dues = new Map((await invoiceDues(tx, { ids: want.map((x) => x.saleId), exceptReceipt: receiptId })).map((x) => [x.id, x]));
  for (const x of want) {
    const inv = dues.get(x.saleId);
    if (!inv) throw new Error("One of the invoices was cancelled or removed. Choose the invoices again.");
    if (inv.partyId === null || inv.partyId !== r.partyId) throw new Error(`${inv.number} belongs to another party.`);
    if (x.amount.gt(inv.due)) throw new Error(inv.due.isZero() ? `${inv.number} is already fully paid.` : `Only ${inv.due.toFixed(2)} is due on ${inv.number}.`);
  }
  const key = (xs: { saleId: number; amount: { toString(): string } }[]) => xs.map((x) => `${x.saleId}:${D(x.amount).toFixed(2)}`).sort().join();
  if (key(want) === key(r.settles)) return;
  await tx.settlement.deleteMany({ where: { receiptId } });
  if (want.length) await tx.settlement.createMany({ data: want.map((x) => ({ receiptId, saleId: x.saleId, amount: x.amount.toString() })) });
  const words = want.map((x) => `${dues.get(x.saleId)!.number} (${x.amount.toFixed(2)})`).join(", ");
  await audit(tx, user, "voucher", receiptId, "edit", want.length ? `${r.number} settled against ${words}` : `${r.number} no longer settled against invoices`, { settles: r.settles }, { settles: want.map((x) => ({ saleId: x.saleId, amount: x.amount.toFixed(2) })) });
}

/**
 * After an invoice was edited, returned from or cancelled: if more is settled on it than it can take (or
 * its party changed), the extra is released, newest receipt first, and goes back on the party's account.
 */
export async function refitInvoice(tx: TxC, user: CurrentUser, saleId: number) {
  await lock(tx);
  const rows = await tx.settlement.findMany({ where: { saleId, receipt: { status: "ACTIVE" } }, include: { receipt: { select: { number: true, partyId: true } } }, orderBy: { receiptId: "asc" } });
  if (!rows.length) return;
  const sale = await tx.voucher.findUniqueOrThrow({ where: { id: saleId }, select: { number: true } });
  const inv = (await invoiceDues(tx, { ids: [saleId] }))[0];
  let room = inv ? inv.amount.minus(inv.atSale).minus(inv.returned) : ZERO;
  for (const s of rows) {
    const had = D(s.amount);
    const keep = inv && s.receipt.partyId === inv.partyId ? (room.gt(had) ? had : room.gt(0) ? room : ZERO) : ZERO;
    room = room.minus(keep);
    if (keep.eq(had)) continue;
    if (keep.isZero()) await tx.settlement.delete({ where: { id: s.id } });
    else await tx.settlement.update({ where: { id: s.id }, data: { amount: keep.toString() } });
    await audit(tx, user, "voucher", s.receiptId, "edit", `${s.receipt.number}: ${had.minus(keep).toFixed(2)} released from ${sale.number} (invoice changed), now on account`, { saleId, amount: had.toFixed(2) }, { saleId, amount: keep.toFixed(2) });
  }
}

/** Active receipts with what is left on account, oldest first. */
export async function unsettledReceipts(tx: Tx, partyId?: number | null) {
  const rows = await tx.voucher.findMany({ where: { type: "RECEIPT", status: "ACTIVE", partyId: partyId ?? { not: null } }, select: { id: true, number: true, date: true, amount: true, partyId: true, settles: { select: { amount: true } } }, orderBy: [{ date: "asc" }, { id: "asc" }] });
  return rows.map((r) => ({ id: r.id, number: r.number, date: fromDate(r.date), partyId: r.partyId!, left: D(r.amount).minus(sum(r.settles.map((s) => D(s.amount)))) })).filter((r) => r.left.gt(0));
}

/** Money (in the order given) against what is owed, oldest first. Shared by the matching below and the payment record. */
export function allocateOldest<O extends { date: string; left: Decimal }, M extends { left: Decimal }>(owed: O[], moneyIn: M[]): { owed: O; money: M; amount: Decimal }[] {
  const queue = owed.map((o) => ({ o, left: o.left })).sort((a, b) => (a.o.date < b.o.date ? -1 : a.o.date > b.o.date ? 1 : 0));
  const out: { owed: O; money: M; amount: Decimal }[] = [];
  let k = 0;
  for (const m of moneyIn) {
    let left = m.left;
    while (left.gt(0) && k < queue.length) {
      const q = queue[k];
      const take = left.lt(q.left) ? left : q.left;
      if (take.gt(0)) out.push({ owed: q.o, money: m, amount: take });
      left = left.minus(take);
      q.left = q.left.minus(take);
      if (q.left.lte(0)) k++;
    }
  }
  return out;
}

/**
 * Matches what receipts have left to unpaid invoices, oldest first, for one party or all. An opening
 * balance they owed us and old day-closing credit have no invoice, so they take their share of the money
 * in date order first; that part stays on account. So do invoices marked as received: old money on
 * account was for them, not for newer invoices. Settlements already made are not touched.
 */
export async function settleOldestFirst(tx: TxC, user: CurrentUser, partyId: number | null) {
  await lock(tx);
  const receipts = await unsettledReceipts(tx, partyId);
  const ids = [...new Set(receipts.map((r) => r.partyId))];
  const [parties, credits, invoices] = await Promise.all([
    tx.party.findMany({ where: { id: { in: ids } }, select: { id: true, openingBalance: true } }),
    tx.dayCredit.findMany({ where: { partyId: { in: ids } }, include: { dayClosing: { select: { date: true } } } }),
    invoiceDues(tx, partyId ? { partyId } : {}),
  ]);
  const names = new Map(invoices.map((i) => [i.id, i.number]));
  const add = parties.flatMap((p) => {
    const owed = [
      ...(D(p.openingBalance).gt(0) ? [{ date: "", saleId: null, left: D(p.openingBalance) }] : []),
      ...credits.filter((c) => c.partyId === p.id).map((c) => ({ date: fromDate(c.dayClosing.date), saleId: null, left: D(c.amount) })),
      ...invoices.filter((i) => i.partyId === p.id).flatMap((i) => [{ date: i.date, saleId: null, left: i.closed }, { date: i.date, saleId: i.id, left: i.due }].filter((x) => x.left.gt(0))),
    ];
    return allocateOldest(owed, receipts.filter((r) => r.partyId === p.id)).flatMap((x) => (x.owed.saleId ? [{ receiptId: x.money.id, saleId: x.owed.saleId, amount: x.amount }] : []));
  });
  const by = new Map<number, typeof add>();
  for (const a of add) by.set(a.receiptId, [...(by.get(a.receiptId) ?? []), a]);
  for (const a of add)
    await tx.settlement.upsert({ where: { receiptId_saleId: { receiptId: a.receiptId, saleId: a.saleId } }, create: { receiptId: a.receiptId, saleId: a.saleId, amount: a.amount.toString() }, update: { amount: { increment: a.amount.toString() } } });
  for (const [rid, xs] of by) {
    const r = receipts.find((x) => x.id === rid)!;
    await audit(tx, user, "voucher", rid, "edit", `${r.number} matched oldest first: ${xs.map((x) => `${names.get(x.saleId)} (${x.amount.toFixed(2)})`).join(", ")}`, undefined, { settles: xs.map((x) => ({ saleId: x.saleId, amount: x.amount.toFixed(2) })) });
  }
  return { receipts: by.size, invoices: new Set(add.map((a) => a.saleId)).size, amount: sum(add.map((a) => a.amount)) };
}

/**
 * Marks invoices as received: what is still due on them now was received before, so they stop showing as
 * unpaid. No receipt is made and no balance, cash / bank or sale figure changes. Paid and cancelled ones
 * are skipped.
 */
export async function closeInvoices(tx: TxC, user: CurrentUser, ids: number[]) {
  await lock(tx);
  const list = await invoiceDues(tx, { ids, openOnly: true });
  if (list.length) {
    const saleIds = list.map((i) => i.id), totals = list.map((i) => i.closed.plus(i.due).toFixed(2));
    await tx.$executeRaw`UPDATE "Voucher" v SET "closedAmount" = x.amount::numeric, "closedAt" = now() AT TIME ZONE 'UTC' FROM unnest(${saleIds}::int[], ${totals}::text[]) AS x(id, amount) WHERE v."id" = x.id`;
    await auditMany(tx, user, "voucher", list.map((i) => ({ entityId: i.id, action: "edit", summary: `${i.number} marked as received (${i.due.toFixed(2)}), no receipt made` })));
  }
  return { invoices: list.length, amount: sum(list.map((i) => i.due)) };
}

/** Undoes closeInvoices: they are due again. */
export async function reopenInvoices(tx: TxC, user: CurrentUser, ids: number[]) {
  await lock(tx);
  const list = await tx.voucher.findMany({ where: { id: { in: ids }, type: "SALE", closedAt: { not: null } }, select: { id: true, number: true, closedAmount: true } });
  if (list.length) {
    await tx.voucher.updateMany({ where: { id: { in: list.map((v) => v.id) } }, data: { closedAmount: 0, closedAt: null } });
    await auditMany(tx, user, "voucher", list.map((v) => ({ entityId: v.id, action: "edit", summary: `${v.number} no longer marked as received (${D(v.closedAmount).toFixed(2)})` })));
  }
  return { invoices: list.length };
}
