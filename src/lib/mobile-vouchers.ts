import "server-only";
// Lists, details and saving of sales, purchases, receipts and payments for the Android app.
// Saving goes through the portal's own server actions (saveSale, savePurchase, saveMoney), so stock,
// customer/supplier accounts, cash & bank and reports are updated exactly as when saving in the portal.
import { z } from "zod";
import type { VoucherType } from "@prisma/client";
import { db } from "./db";
import { D, money } from "./num";
import { fromDate, toDate, todayStr } from "./dates";
import { ensureStock, positionsAt } from "./stock";
import { invoiceDues, openInvoices, settledFrom, settledOn } from "./settlements";
import { settleReceipt, saveSale, savePurchase, saveMoney, saveValueSale, saveReturn, setSaleChannel } from "./actions";
import { returnableOf } from "./returns";
import { audit } from "./audit";
import { formatPhone } from "./phone";
import type { CurrentUser } from "./auth";
import { saleTotals } from "./margin";
import { DAY_END_ITEM, dayEndKind, RETAIL_DAY_END_NOTE, wholesaleNote, wholesaleNotes } from "./day-end";
import { ApiError, balancesFor, callAction, clientKeyS, dateS, num, optText, payStatus } from "./mobile-api";

const PAGE = 30;

/** Recent entries of one type, newest first, with search (number, customer/supplier, remarks, bill no.). */
export async function listVouchers(type: VoucherType, url: string) {
  const u = new URL(url);
  const q = (u.searchParams.get("q") ?? "").trim().slice(0, 60);
  const before = parseInt(u.searchParams.get("before") ?? "", 10) || null;
  const rows = await db.voucher.findMany({
    where: {
      type,
      ...(before ? { id: { lt: before } } : {}),
      ...(q
        ? {
            OR: [
              { number: { contains: q, mode: "insensitive" as const } },
              { party: { name: { contains: q, mode: "insensitive" as const } } },
              { note: { contains: q, mode: "insensitive" as const } },
              { billNo: { contains: q, mode: "insensitive" as const } },
            ],
          }
        : {}),
    },
    select: { id: true, number: true, date: true, createdAt: true, amount: true, paidAmount: true, status: true, channel: true, billNo: true, note: true, isReturn: true, partyId: true, returnOf: { select: { number: true } }, party: { select: { name: true } }, account: { select: { name: true } } },
    orderBy: { id: "desc" },
    take: PAGE,
  });
  const against = type === "RECEIPT" ? await settledFrom(db, rows.map((v) => v.id)) : null;
  const dues = type === "SALE" ? new Map((await invoiceDues(db, { ids: rows.map((v) => v.id) })).map((x) => [x.id, x])) : null;
  return {
    // first page only: today's figures for the app's compact summary (read-only; nothing is changed)
    ...(!before && !q ? { today: await todayFigures(type) } : {}),
    rows: rows.map((v) => ({
      id: v.id,
      number: v.number,
      date: fromDate(v.date),
      // when it was entered (shown as the time in the app's lists)
      at: v.createdAt.toISOString(),
      party: v.party?.name ?? null,
      amount: num(v.amount),
      paid: type === "SALE" || type === "PURCHASE" ? num(v.paidAmount) : num(v.amount),
      status: type === "SALE" || type === "PURCHASE" ? saleStatus(v, dues?.get(v.id)) : v.status === "ACTIVE" ? "Saved" : "Cancelled",
      channel: v.channel,
      billNo: v.billNo,
      note: v.note,
      account: v.account?.name ?? null,
      // sales / purchase returns: amount and paid are negative; returnOf is the entry they came from
      isReturn: v.isReturn,
      returnOf: v.returnOf?.number ?? null,
      // receipts: the invoices they were settled against
      ...(against ? { partyId: v.partyId, against: againstRows(against.get(v.id)) } : {}),
    })),
    more: rows.length === PAGE,
  };
}

/**
 * Today's entries of one type, for the summary at the top of the app's Sales / Purchase / Payments lists:
 * total (net of returns, which are saved negative), how many entries (returns not counted) and what is
 * still unpaid on today's sales / purchases. Cancelled entries are left out.
 */
async function todayFigures(type: VoucherType) {
  const today = toDate(todayStr());
  const rows = await db.voucher.findMany({ where: { type, date: today, status: "ACTIVE" }, select: { id: true, amount: true, paidAmount: true, isReturn: true } });
  const settled = type === "SALE" ? new Map((await invoiceDues(db, { from: todayStr(), to: todayStr() })).map((x) => [x.id, x.settled.plus(x.closed)])) : null;
  const bill = type === "SALE" || type === "PURCHASE";
  let total = D(0);
  let pending = D(0);
  let count = 0;
  for (const r of rows) {
    total = total.plus(D(r.amount));
    if (r.isReturn) continue;
    count++;
    const left = D(r.amount).minus(D(r.paidAmount)).minus(settled?.get(r.id) ?? 0);
    if (bill && left.gt(0)) pending = pending.plus(left);
  }
  return { date: todayStr(), total: num(total), count, pending: num(pending) };
}

const againstRows = (a: Awaited<ReturnType<typeof settledFrom>> extends Map<number, infer V> ? V | undefined : never) => (a ?? []).map((x) => ({ saleId: x.saleId, number: x.number, date: x.date, amount: num(x.amount) }));

/** Paid / Part paid / Unpaid, counting receipts settled against the invoice later and what was marked as received. */
function saleStatus(v: { status: string; amount: Parameters<typeof D>[0]; paidAmount: Parameters<typeof D>[0] }, inv?: { due: ReturnType<typeof D>; settled: ReturnType<typeof D>; closed: ReturnType<typeof D> }) {
  const amount = D(v.amount), paid = D(v.paidAmount);
  const later = inv ? inv.settled.plus(inv.closed) : D(0);
  if (!inv || later.isZero()) return payStatus(v.status, amount, paid);
  return payStatus(v.status, amount, inv.due.isZero() ? amount : paid.plus(later));
}

/** One sale or purchase with its lines, for the invoice view. */
export async function voucherDetail(type: VoucherType, id: number) {
  const v = await db.voucher.findFirst({
    where: { id, type },
    include: {
      party: { select: { id: true, name: true, phone: true } },
      account: { select: { name: true } },
      lines: { orderBy: { id: "asc" }, include: { product: { select: { name: true, unit: true } } } },
      valueLines: { orderBy: { id: "asc" }, include: { group: { select: { name: true } } } },
      payments: { include: { account: { select: { name: true } } } },
      returnOf: { select: { id: true, number: true, date: true } },
      returns: { orderBy: { id: "asc" }, select: { id: true, number: true, date: true, amount: true, paidAmount: true, status: true } },
    },
  });
  if (!v) throw new ApiError(404, "Not found. It may have been removed.");
  // goods left to return on it (none on a cancelled entry or on a return itself)
  const left = v.isReturn || v.status !== "ACTIVE" ? null : await returnableOf(db, v.id);
  const canReturn = !!left && (left.items.some((i) => i.leftQty.gt(0)) || left.values.some((x) => x.left.gt(0)));
  const groupIds = [...new Set(v.lines.map((l) => l.groupId).filter((g): g is number => g != null))];
  const groups = new Map((await db.productGroup.findMany({ where: { id: { in: groupIds } }, select: { id: true, name: true } })).map((g) => [g.id, g.name]));
  // stock in hand now, so the app can repeat this entry as a new one (Repeat sale / purchase)
  const productIds = [...new Set(v.lines.map((l) => l.productId))];
  let pos: Awaited<ReturnType<typeof positionsAt>> | null = null;
  if (productIds.length) {
    await ensureStock();
    pos = await positionsAt(todayStr(), db, productIds);
  }
  const amount = D(v.amount);
  const paid = D(v.paidAmount);
  // receipts settled against this invoice later
  const inv = type === "SALE" ? (await invoiceDues(db, { ids: [v.id] }))[0] : undefined;
  const later = inv ? (await settledOn(db, [v.id])).get(v.id) ?? [] : [];
  // Sales: cost and profit only from what was typed at the sale (cost price or margin). Lines without
  // it are Cost pending: never counted as zero cost, and left out of profit and margin %.
  const lineCost = (l: { enteredCost: Parameters<typeof num>[0] }) => (l.enteredCost != null ? num(l.enteredCost) : null);
  const t = type === "SALE" && (v.lines.length || v.valueLines.length)
    ? saleTotals([...v.lines.map((l) => ({ sales: num(l.amount), cost: lineCost(l) })), ...v.valueLines.map((l) => ({ sales: num(l.sales), cost: l.costEntered ? num(l.cost) : null }))])
    : null;
  return {
    id: v.id,
    number: v.number,
    date: fromDate(v.date),
    at: v.createdAt.toISOString(),
    channel: v.channel,
    party: v.party,
    billNo: v.billNo,
    note: v.note,
    status: saleStatus(v, inv),
    discount: num(v.discount),
    // freight / transportation on the bill: part of amount, not of the goods (subtotal)
    freight: num(v.freight),
    subtotal: num(amount.plus(D(v.discount)).minus(D(v.freight))),
    amount: num(amount),
    paid: num(paid),
    // less what was received later against it; due also takes off goods returned on account
    outstanding: num(amount.minus(paid).minus(inv ? inv.settled.plus(inv.closed) : 0)),
    due: inv ? num(inv.due) : null,
    // the last line, with id 0, is what the owner marked as received without a receipt
    settled: [
      ...later.map((x) => ({ id: x.receiptId, number: x.number, date: x.date, amount: num(x.amount), account: x.account })),
      ...(inv?.closedOn ? [{ id: 0, number: "Marked as received", date: inv.closedOn, amount: num(inv.closed), account: "" }] : []),
    ],
    // cost / profit / margin of the lines with a cost entered; null when none has one
    cost: t && t.costedLines ? t.totalCost : null,
    profit: t && t.costedLines ? t.profit : null,
    marginPct: t && t.costedLines ? t.marginPct : null,
    costPending: t ? t.pendingLines > 0 : false,
    pendingSales: t ? t.pendingSales : 0,
    // day-end totals: dayEnd (retail, as before) and dayEndKind (RETAIL / WHOLESALE) with the notes typed
    dayEnd: type === "SALE" && dayEndKind(v.note) !== null,
    dayEndKind: type === "SALE" ? dayEndKind(v.note) : null,
    dayEndNotes: type === "SALE" && dayEndKind(v.note) === "WHOLESALE" ? wholesaleNotes(v.note) : null,
    // returns: isReturn (amounts and quantities are negative) and the sale / purchase it came from.
    // On a sale or purchase: its returns, and whether anything is left to return.
    isReturn: v.isReturn,
    returnOf: v.returnOf ? { id: v.returnOf.id, number: v.returnOf.number, date: fromDate(v.returnOf.date) } : null,
    returns: v.returns.map((r) => ({ id: r.id, number: r.number, date: fromDate(r.date), amount: num(r.amount), refund: num(r.paidAmount), cancelled: r.status !== "ACTIVE" })),
    canReturn,
    lines: [
      ...v.lines.map((l) => ({
        productId: l.productId,
        groupId: l.groupId,
        stock: num(pos?.get(l.productId)?.qty),
        name: l.product.name,
        unit: l.product.unit,
        group: l.groupId ? groups.get(l.groupId) ?? "" : "",
        qty: num(l.qty),
        rate: l.rate != null ? num(l.rate) : num(l.qty) ? Math.round((num(l.amount) / num(l.qty)) * 100) / 100 : 0,
        // quantity × price as typed; an invoice discount is shown once below, not spread over the lines
        amount: l.rate != null ? num(money(D(l.qty).times(D(l.rate)))) : num(l.amount),
        cost: lineCost(l),
      })),
      ...v.valueLines.map((l) => ({ name: l.item || l.narration || "Sales value", unit: l.unit ?? "", group: l.group.name, qty: l.qty != null ? num(l.qty) : null, rate: l.rate != null ? num(l.rate) : null, amount: num(l.sales), cost: l.costEntered ? num(l.cost) : null })),
    ],
    payments: v.payments.length
      ? v.payments.map((p) => ({ account: p.account.name, amount: num(p.amount) }))
      : v.account && !paid.isZero()
        ? [{ account: v.account.name, amount: num(paid) }]
        : [],
  };
}

const lineS = z.object({
  productId: z.number().int().positive(),
  qty: z.number().finite().positive("Quantity must be more than zero").max(1e9),
  rate: z.number().finite().nonnegative("Price can't be negative").max(1e9),
  // sales only, optional: cost of the whole line (qty × cost price) typed in Cost & Margin
  cost: z.number().finite().nonnegative("Cost can't be below zero. Check the margin.").max(1e11).nullable().optional(),
});
const lineAmount = (l: z.infer<typeof lineS>) => money(D(l.qty).times(D(l.rate)));
const amountS = z.number().finite().nonnegative().max(1e11);

/** The entry saved with this key (so a retried or double-tapped save never makes a second one). */
async function savedByKey(clientKey: string) {
  const v = await db.voucher.findUnique({ where: { clientKey }, select: { id: true, number: true, amount: true, paidAmount: true } });
  if (!v) throw new ApiError(500, "Saved, but could not read it back. Please check the list.");
  return { id: v.id, number: v.number, amount: num(v.amount), paid: num(v.paidAmount) };
}

/**
 * Runs the portal's save. If the same entry was already saved (a double tap or a retry after a lost
 * reply reaching the server at the same moment), that one is returned instead of an error.
 */
export async function saveOnce(clientKey: string, run: () => Promise<void>) {
  try {
    await run();
  } catch (e) {
    if (!(await db.voucher.findUnique({ where: { clientKey }, select: { id: true } }))) throw e;
  }
  return savedByKey(clientKey);
}

/** Saves the customer's mobile number on their account if they had none. */
async function rememberPhone(user: CurrentUser, partyId: number, typed: string | null) {
  const phone = formatPhone(typed);
  if (!phone) return;
  const p = await db.party.findUnique({ where: { id: partyId }, select: { phone: true, name: true } });
  if (!p || p.phone) return;
  await db.$transaction(async (tx) => {
    await tx.party.update({ where: { id: partyId }, data: { phone } });
    await audit(tx, user, "party", partyId, "edit", `${p.name}: mobile number added from the app`, { phone: null }, { phone });
  });
}

const saleS = z.object({
  clientKey: clientKeyS,
  date: dateS,
  channel: z.enum(["RETAIL", "WHOLESALE"]).default("RETAIL"),
  partyId: z.number().int().positive().nullable().optional(),
  mobile: optText(20),
  note: optText(),
  discount: amountS.default(0),
  freight: amountS.default(0),
  received: amountS.default(0),
  accountId: z.number().int().positive().nullable().optional(),
  lines: z.array(lineS).min(1, "Add at least one item").max(200),
});

export async function createSale(user: CurrentUser, body: unknown) {
  const d = saleS.parse(body);
  if (d.received > 0 && !d.accountId) throw new ApiError(400, "Choose the payment method (cash or bank).");
  if (d.mobile && !/^[0-9+\-\s]{6,20}$/.test(d.mobile)) throw new ApiError(400, "Mobile number looks wrong.");
  const note = [d.note, !d.partyId && d.mobile ? `Mobile: ${d.mobile}` : null].filter(Boolean).join(" · ") || null;
  const saved = await saveOnce(d.clientKey, () => callAction(saveSale, {
    clientKey: d.clientKey,
    channel: d.channel,
    date: d.date,
    partyId: d.partyId ?? null,
    note,
    discount: d.discount,
    freight: d.freight,
    lines: d.lines.map((l) => ({ productId: l.productId, qty: l.qty, rate: l.rate, amount: lineAmount(l).toNumber(), cost: l.cost ?? null })),
    payments: d.received > 0 ? [{ accountId: d.accountId, amount: d.received }] : [],
  }));
  if (d.partyId) await rememberPhone(user, d.partyId, d.mobile);
  return saved;
}

const dayEndS = z.object({
  clientKey: clientKeyS,
  date: dateS,
  // RETAIL (default, as before) or WHOLESALE
  channel: z.enum(["RETAIL", "WHOLESALE"]).default("RETAIL"),
  groupId: z.number().int().positive({ message: "Choose the group." }),
  sales: z.number().finite().positive("Type the day's sales amount.").max(1e11),
  // margin as an amount (marginAmt), as % of the sales (marginPct), or the cost itself (cost).
  // Retail needs one of them; wholesale may leave all empty (Cost pending).
  marginAmt: amountS.nullable().optional(),
  marginPct: z.number().finite().min(0).max(100, "Margin % must be 100 or less.").nullable().optional(),
  cost: amountS.nullable().optional(),
  notes: optText(300),
  // money received in bank / UPI accounts. Retail: the rest is cash. Wholesale: cash is given too
  // (cashAmt); the rest is collected later through each party's receipts.
  bank: z.array(z.object({ accountId: z.number().int().positive(), amount: amountS })).max(20).default([]),
  cashAmt: amountS.nullable().optional(),
});

/**
 * Day-end total: the whole day's retail or wholesale sales as one value line (qty 1, price = the
 * day's sales) with its margin, saved through the portal's saveValueSale (same rules as the portal's
 * day-end screens). Retail money: bank / UPI as given, the rest cash. Wholesale money: only what was
 * typed; the rest is not in cash or bank.
 */
export async function createDayEndSale(body: unknown) {
  const d = dayEndS.parse(body);
  const wholesale = d.channel === "WHOLESALE";
  const sales = money(D(d.sales));
  const cost = d.cost != null ? money(D(d.cost)) : d.marginAmt != null ? sales.minus(money(D(d.marginAmt))) : d.marginPct != null ? sales.minus(money(sales.times(d.marginPct).div(100))) : null;
  if (cost === null && !wholesale) throw new ApiError(400, "Type the margin.");
  if (cost !== null && cost.lt(0)) throw new ApiError(400, "The margin is more than the day's sales.");
  if (cost !== null && cost.gt(sales)) throw new ApiError(400, "The cost is more than the day's sales.");
  const bank = d.bank.filter((b) => b.amount > 0);
  const inBank = money(bank.reduce((a, b) => a.plus(D(b.amount)), D(0)));
  const inCash = wholesale ? money(D(d.cashAmt ?? 0)) : sales.minus(inBank);
  if (inCash.lt(0) || inBank.plus(wholesale ? inCash : 0).gt(sales)) throw new ApiError(400, "Money received is more than the day's sales.");
  const cash = inCash.gt(0) ? await db.account.findFirst({ where: { active: true, type: "CASH" }, orderBy: { id: "asc" }, select: { id: true } }) : null;
  if (inCash.gt(0) && !cash) throw new ApiError(400, "There is no cash account; put the amount in a bank account.");
  const credit = wholesale ? sales.minus(inBank).minus(inCash) : D(0);
  return saveOnce(d.clientKey, () => callAction(saveValueSale, {
    clientKey: d.clientKey,
    channel: d.channel,
    date: d.date,
    partyId: null,
    note: wholesale ? wholesaleNote(d.notes) : RETAIL_DAY_END_NOTE,
    lines: [{ groupId: d.groupId, item: DAY_END_ITEM, qty: "1", unit: "", rate: sales.toString(), narration: wholesale ? "Full day wholesale sales" : "Full day sales", sales: sales.toString(), cost: cost === null ? null : cost.toString() }],
    payments: [...(cash ? [{ accountId: cash.id, amount: inCash.toString() }] : []), ...bank.map((b) => ({ accountId: b.accountId, amount: money(D(b.amount)).toString() }))],
    credit: credit.toString(),
  }));
}

const purchaseS = z.object({
  clientKey: clientKeyS,
  date: dateS,
  partyId: z.number().int().positive().nullable().optional(),
  billNo: optText(60),
  note: optText(),
  paid: amountS.default(0),
  freight: amountS.default(0),
  accountId: z.number().int().positive().nullable().optional(),
  lines: z.array(lineS).min(1, "Add at least one item").max(200),
});

export async function createPurchase(body: unknown) {
  const d = purchaseS.parse(body);
  if (d.paid > 0 && !d.accountId) throw new ApiError(400, "Choose the payment method (cash or bank).");
  return saveOnce(d.clientKey, () => callAction(savePurchase, {
    clientKey: d.clientKey,
    date: d.date,
    partyId: d.partyId ?? null,
    billNo: d.billNo,
    note: d.note,
    paidAmount: d.paid,
    freight: d.freight,
    accountId: d.paid > 0 ? d.accountId : null,
    lines: d.lines.map((l) => ({ productId: l.productId, qty: l.qty, amount: lineAmount(l).toNumber() })),
  }));
}

const settleS = z.array(z.object({ saleId: z.number().int().positive(), amount: amountS })).max(500);

const moneyS = z.object({
  clientKey: clientKeyS,
  type: z.enum(["RECEIPT", "PAYMENT"]),
  date: dateS,
  partyId: z.number({ message: "Choose the party." }).int().positive(),
  amount: z.number().finite().positive("Amount must be more than zero").max(1e11),
  accountId: z.number({ message: "Choose cash or bank." }).int().positive(),
  reference: optText(60),
  note: optText(),
  // receipts: the invoices this money is for
  settle: settleS.optional(),
});

export async function createMoney(body: unknown) {
  const d = moneyS.parse(body);
  const note = [d.reference ? `Ref: ${d.reference}` : null, d.note].filter(Boolean).join(" · ") || null;
  return saveOnce(d.clientKey, () => callAction(saveMoney, { clientKey: d.clientKey, type: d.type, date: d.date, partyId: d.partyId, accountId: d.accountId, amount: d.amount, note, ...(d.type === "RECEIPT" && d.settle ? { settle: d.settle } : {}) }));
}

/** A party's unpaid invoices, oldest first, for the Receipt screen (?party=; receipt= when changing a saved one). */
export async function unpaidInvoices(url: string) {
  const u = new URL(url).searchParams;
  const partyId = parseInt(u.get("party") ?? "", 10) || 0;
  if (!partyId) throw new ApiError(400, "Choose the party.");
  const rows = await openInvoices(db, partyId, parseInt(u.get("receipt") ?? "", 10) || undefined);
  return { rows: rows.map((r) => ({ id: r.id, number: r.number, date: r.date, channel: r.channel, amount: num(r.amount), due: num(r.due) })) };
}

/** Changes which invoices a saved receipt was for; returns them. */
export async function changeSettlement(id: number, body: unknown) {
  const d = z.object({ settle: settleS }).parse(body);
  await callAction(settleReceipt, { id, settle: d.settle });
  return { against: againstRows((await settledFrom(db, [id])).get(id)) };
}

// ---------- Sales returns and purchase returns ----------

/**
 * What can still be returned from a sale or purchase, for the app's return form: its party (with
 * today's balance), sale type, how it was paid, and each item with the quantity left to return and
 * the price actually charged (after any invoice discount). Value lines (sales entered by value) with
 * the amount left.
 */
export async function returnSource(type: VoucherType, id: number) {
  const r = await returnableOf(db, id);
  const v = r?.voucher;
  if (!r || !v || v.type !== type) throw new ApiError(404, "Not found. It may have been removed.");
  if (v.status !== "ACTIVE") throw new ApiError(400, `${v.number} is cancelled; nothing can be returned from it.`);
  if (v.isReturn) throw new ApiError(400, `${v.number} is itself a return.`);
  const [products, groups, party] = await Promise.all([
    db.product.findMany({ where: { id: { in: r.items.map((i) => i.productId) } }, select: { id: true, name: true, unit: true } }),
    db.productGroup.findMany({ where: { id: { in: [...r.items.map((i) => i.groupId ?? 0), ...r.values.map((x) => x.line.groupId)] } }, select: { id: true, name: true } }),
    v.partyId ? db.party.findUnique({ where: { id: v.partyId }, select: { id: true, name: true, phone: true, town: true } }) : null,
  ]);
  const pn = new Map(products.map((p) => [p.id, p]));
  const gn = new Map(groups.map((g) => [g.id, g.name]));
  const bal = party ? (await balancesFor([party.id])).get(party.id) : undefined;
  return {
    id: v.id,
    number: v.number,
    date: fromDate(v.date),
    channel: v.channel,
    party: party ? { ...party, balance: num(bal) } : null,
    amount: num(v.amount),
    paid: num(v.paidAmount),
    items: r.items.map((i) => ({
      productId: i.productId,
      name: pn.get(i.productId)?.name ?? "Item",
      unit: pn.get(i.productId)?.unit ?? "",
      groupId: i.groupId,
      group: i.groupId ? gn.get(i.groupId) ?? "" : "",
      qty: num(i.qty),
      left: num(i.leftQty),
      // price per unit actually charged
      rate: i.qty.isZero() ? 0 : num(money(i.amount.div(i.qty))),
      leftAmount: num(i.leftAmount),
    })),
    values: r.values.map((x) => ({ lineId: x.line.id, name: x.line.item || x.line.narration || "Sales value", group: gn.get(x.line.groupId) ?? "", sales: num(x.line.sales), left: num(x.left) })),
  };
}

const returnBodyS = z.object({
  clientKey: clientKeyS,
  kind: z.enum(["SALE", "PURCHASE"]),
  returnOfId: z.number().int().positive().nullable().optional(),
  date: dateS,
  channel: z.enum(["RETAIL", "WHOLESALE"]).optional(),
  partyId: z.number().int().positive().nullable().optional(),
  note: optText(),
  lines: z.array(z.object({ productId: z.number().int().positive(), qty: z.number().finite().positive("Quantity must be more than zero").max(1e9), rate: z.number().finite().nonnegative().max(1e9).default(0), cost: z.number().finite().nonnegative().max(1e11).nullable().optional() })).max(200).default([]),
  valueLines: z.array(z.object({ lineId: z.number().int().positive(), amount: z.number().finite().positive().max(1e11) })).max(50).default([]),
  refund: amountS.default(0),
  accountId: z.number().int().positive().nullable().optional(),
});

/** Saves a sales return or purchase return through the portal's saveReturn. */
export async function createReturn(body: unknown) {
  const d = returnBodyS.parse(body);
  if (d.refund > 0 && !d.accountId) throw new ApiError(400, "Choose the payment method (cash or bank).");
  return saveOnce(d.clientKey, () => callAction(saveReturn, { ...d, returnOfId: d.returnOfId ?? null, partyId: d.partyId ?? null, accountId: d.refund > 0 ? d.accountId : null }));
}

/** Changes a sale's type (Retail ↔ Wholesale) through the portal's setSaleChannel; returns the sale's details. */
export async function changeSaleType(id: number, body: unknown) {
  const d = z.object({ channel: z.enum(["RETAIL", "WHOLESALE"]) }).parse(body);
  await callAction(setSaleChannel, { id, channel: d.channel });
  return voucherDetail("SALE", id);
}
