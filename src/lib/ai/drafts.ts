import "server-only";
// Entries the AI assistant prepares, and saving them after the user confirms.
//
// Stage 1 (prepare): the model's arguments are checked here against the database (ids exist, items
// have a group, amounts are positive, the day is open, the user may do it). Totals are worked out
// here with decimal arithmetic, never taken from the model. The result is stored as an AiDraft and
// shown to the user. Nothing in the books changes.
//
// Stage 2 (confirm): only when the user taps Confirm (or clearly says yes to a non-sensitive entry),
// the stored draft (not anything the model says afterwards) is saved through the app's own save
// functions: the same ones the portal and the Android app use. The draft's clientKey goes with it,
// so a double tap, a retry or two devices confirming at once can never save it twice.
import crypto from "crypto";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { audit } from "../audit";
import type { CurrentUser } from "../auth";
import { canEdit, VIEW_ONLY } from "../roles";
import { D, money, ZERO, type Decimal } from "../num";
import { addDays, isDateStr, todayStr } from "../dates";
import { isDateLocked, partyBalances } from "../ledger";
import { saveAdjustment, saveMoney, cancelVoucher } from "../actions";
import { saveParty } from "../party-actions";
import { quickCreate } from "../quick-add";
import { callAction } from "../mobile-api";
import { createDayEndSale, createMoney, createPurchase, createReturn, createSale, returnSource, saveOnce } from "../mobile-vouchers";
import { findLookalikes } from "../parties";
import { ToolError } from "./data";

export const DRAFT_MINUTES = 30;

export type Preview = {
  title: string;
  /** label / value rows: party, date, payment, ... */
  fields: [string, string][];
  lines?: { name: string; qty: string; rate: string; amount: string }[];
  /** totals under the lines */
  totals?: [string, string][];
  /** things to check (stock going below zero, a similar name, ...) */
  notes?: string[];
};

const inr = (d: Decimal | number) =>
  "₹" + new Intl.NumberFormat("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(Number(money(D(d)).toString()));
const qtyText = (q: Decimal | number, unit: string) => `${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 }).format(Number(q))} ${unit}`.trim();
const dateText = (s: string) => {
  const t = todayStr();
  const [y, m, d] = s.split("-");
  return `${d}-${m}-${y}${s === t ? " (today)" : s === addDays(t, -1) ? " (yesterday)" : ""}`;
};

type Ctx = { user: CurrentUser; conversationId: string };

// ---------- shared checks ----------

function needEditor(user: CurrentUser) {
  if (!canEdit(user.role)) throw new ToolError(VIEW_ONLY);
}

async function entryDate(v: unknown, what: string) {
  const today = todayStr();
  const date = v === undefined || v === null || v === "" ? today : String(v);
  if (!isDateStr(date)) throw new ToolError("The date must be YYYY-MM-DD.");
  if (date > today) throw new ToolError("The date is in the future. Ask the user for the right date.");
  if (await isDateLocked(date)) throw new ToolError(`${what} date ${date} is in a closed day. The owner must reopen that day first, or use another date.`);
  return date;
}

const amt = (v: unknown, what: string, opts: { positive?: boolean } = {}) => {
  const x = typeof v === "string" ? Number(v.replace(/[,₹\s]/g, "")) : Number(v ?? 0);
  if (!Number.isFinite(x) || x < 0 || x > 1e11) throw new ToolError(`${what} must be a number of rupees.`);
  if (opts.positive && x <= 0) throw new ToolError(`${what} must be more than zero.`);
  return money(D(x));
};

async function partyOf(id: unknown, required: boolean, what = "party") {
  if (id === undefined || id === null || id === "" || id === 0) {
    if (required) throw new ToolError(`The ${what} is needed. Find them with find_parties, or ask the user.`);
    return null;
  }
  const p = await db.party.findUnique({ where: { id: Number(id) }, select: { id: true, name: true, active: true, mergedIntoId: true } });
  if (!p || p.mergedIntoId) throw new ToolError(`No ${what} with id ${String(id)}. Use find_parties.`);
  return p;
}

async function accountOf(id: unknown, what = "account") {
  const a = await db.account.findUnique({ where: { id: Number(id) || 0 }, select: { id: true, name: true, type: true, active: true } });
  if (!a || !a.active) throw new ToolError(`Choose the ${what} from the shop's accounts list (cash, bank or UPI).`);
  return a;
}

type LineIn = { productId?: unknown; qty?: unknown; rate?: unknown };
/** Item lines: every item exists, is active and has a group; quantity and price as said (price is never guessed). */
async function itemLines(raw: unknown, opts: { needRate: boolean }) {
  if (!Array.isArray(raw) || !raw.length) throw new ToolError("Add at least one item.");
  if (raw.length > 50) throw new ToolError("Too many items for one entry.");
  const ids = raw.map((l: LineIn) => Number(l.productId));
  const ps = await db.product.findMany({ where: { id: { in: ids.filter((x) => Number.isInteger(x) && x > 0) } }, select: { id: true, name: true, unit: true, active: true, groupId: true } });
  const by = new Map(ps.map((p) => [p.id, p]));
  if (new Set(ids).size !== ids.length) throw new ToolError("The same item is listed twice; add the quantities together.");
  return raw.map((l: LineIn, i) => {
    const p = by.get(ids[i]);
    if (!p) throw new ToolError(`Item id ${String(l.productId)} not found. Use find_items.`);
    if (!p.active) throw new ToolError(`"${p.name}" is inactive.`);
    if (!p.groupId) throw new ToolError(`"${p.name}" has no group; set its group in Stock first.`);
    const qty = Number(l.qty);
    if (!Number.isFinite(qty) || qty <= 0 || qty > 1e9) throw new ToolError(`Quantity of ${p.name} must be more than zero.`);
    if (opts.needRate && (l.rate === undefined || l.rate === null || l.rate === "")) throw new ToolError(`The price of ${p.name} was not given. Ask the user; do not guess.`);
    const rate = amt(l.rate ?? 0, `Price of ${p.name}`);
    return { productId: p.id, name: p.name, unit: p.unit, qty: D(qty), rate, amount: money(D(qty).times(rate)) };
  });
}

/** How much was paid / received now, from "full", "none" or "partial" + amount. Never assumed. */
function paidNow(mode: unknown, amount: unknown, total: Decimal) {
  if (mode === "full") return total;
  if (mode === "none") return ZERO;
  if (mode === "partial") {
    const a = amt(amount, "The amount paid now", { positive: true });
    if (a.gt(total)) throw new ToolError(`The amount paid now (${inr(a)}) is more than the total (${inr(total)}).`);
    return a;
  }
  throw new ToolError("Payment was not said. Ask the user how it was paid (cash, bank/UPI, or on credit); never assume it was paid.");
}

const payStatusText = (paid: Decimal, total: Decimal) => (paid.gte(total) ? "Paid" : paid.gt(0) ? "Part paid" : "Not paid (on credit)");

// ---------- prepare ----------

export type Prepared = { draftId: number; kind: string; preview: Preview; sensitive: boolean };

async function store(ctx: Ctx, kind: string, payload: unknown, preview: Preview, sensitive = false): Promise<Prepared> {
  // a corrected entry replaces the one shown before it in this conversation
  await db.aiDraft.updateMany({ where: { userId: ctx.user.id, conversationId: ctx.conversationId, status: "PREPARED" }, data: { status: "SUPERSEDED", finishedAt: new Date() } });
  const d = await db.aiDraft.create({
    data: { userId: ctx.user.id, conversationId: ctx.conversationId, kind, payload: payload as Prisma.InputJsonValue, preview: preview as unknown as Prisma.InputJsonValue, sensitive, clientKey: "ai-" + crypto.randomBytes(12).toString("hex") },
  });
  return { draftId: d.id, kind, preview, sensitive };
}

async function stockNotes(lines: { productId: number; name: string; unit: string; qty: Decimal }[]) {
  const { positionsAt, ensureStock } = await import("../stock");
  await ensureStock();
  const pos = await positionsAt(todayStr(), db, lines.map((l) => l.productId));
  return lines
    .filter((l) => (pos.get(l.productId)?.qty ?? ZERO).lt(l.qty))
    .map((l) => `Stock of ${l.name} is ${qtyText(pos.get(l.productId)?.qty ?? 0, l.unit)}; this sale takes it below zero.`);
}

export async function prepareSale(ctx: Ctx, a: Record<string, unknown>) {
  needEditor(ctx.user);
  const date = await entryDate(a.date, "The sale");
  const party = await partyOf(a.partyId, false);
  const channel = a.channel === "WHOLESALE" ? "WHOLESALE" : "RETAIL";
  if (channel === "WHOLESALE" && !party) throw new ToolError("A wholesale sale needs the customer.");
  const lines = await itemLines(a.lines, { needRate: true });
  const gross = lines.reduce((t, l) => t.plus(l.amount), ZERO);
  const discount = amt(a.discount ?? 0, "Discount");
  if (discount.gt(gross)) throw new ToolError("The discount is more than the bill.");
  const freight = amt(a.freight ?? 0, "Freight");
  const total = gross.minus(discount).plus(freight);
  const received = paidNow(a.payment, a.received, total);
  const account = received.gt(0) ? await accountOf(a.accountId, "account the money went into") : null;
  if (received.lt(total) && !party) throw new ToolError(`${inr(total.minus(received))} would be on credit, so the customer is needed (a walk-in sale must be paid in full).`);
  const note = a.note ? String(a.note).slice(0, 200) : null;
  const payload = { date, channel, partyId: party?.id ?? null, note, discount: Number(discount), freight: Number(freight), received: Number(received), accountId: account?.id ?? null, lines: lines.map((l) => ({ productId: l.productId, qty: Number(l.qty), rate: Number(l.rate) })) };
  const notes = await stockNotes(lines);
  if (party && !party.active) notes.push(`${party.name} is marked inactive.`);
  const preview: Preview = {
    title: channel === "WHOLESALE" ? "Wholesale sale" : "Sale",
    fields: [["Customer", party?.name ?? "Walk-in"], ["Date", dateText(date)]],
    lines: lines.map((l) => ({ name: l.name, qty: qtyText(l.qty, l.unit), rate: inr(l.rate), amount: inr(l.amount) })),
    totals: [
      ...(discount.gt(0) || freight.gt(0) ? [["Items", inr(gross)] as [string, string]] : []),
      ...(discount.gt(0) ? [["Discount", "− " + inr(discount)] as [string, string]] : []),
      ...(freight.gt(0) ? [["Freight", inr(freight)] as [string, string]] : []),
      ["Total", inr(total)],
      ["Received", received.gt(0) ? `${inr(received)} in ${account!.name}` : "Nothing yet"],
      ...(total.gt(received) ? [["On credit", inr(total.minus(received))] as [string, string]] : []),
      ["Status", payStatusText(received, total)],
    ],
    notes,
  };
  return store(ctx, "sale", payload, preview);
}

export async function preparePurchase(ctx: Ctx, a: Record<string, unknown>) {
  needEditor(ctx.user);
  const date = await entryDate(a.date, "The purchase");
  const party = await partyOf(a.partyId, false, "supplier");
  const lines = await itemLines(a.lines, { needRate: true });
  const gross = lines.reduce((t, l) => t.plus(l.amount), ZERO);
  const freight = amt(a.freight ?? 0, "Freight");
  const total = gross.plus(freight);
  const paid = paidNow(a.payment, a.paid, total);
  const account = paid.gt(0) ? await accountOf(a.accountId, "account the money was paid from") : null;
  if (paid.lt(total) && !party) throw new ToolError("An unpaid purchase needs the supplier, so it goes on their account.");
  const billNo = a.billNo ? String(a.billNo).slice(0, 60) : null;
  const payload = { date, partyId: party?.id ?? null, billNo, note: a.note ? String(a.note).slice(0, 200) : null, paid: Number(paid), freight: Number(freight), accountId: account?.id ?? null, lines: lines.map((l) => ({ productId: l.productId, qty: Number(l.qty), rate: Number(l.rate) })) };
  const preview: Preview = {
    title: "Purchase",
    fields: [["Supplier", party?.name ?? "No supplier (cash purchase)"], ["Date", dateText(date)], ...(billNo ? [["Bill no.", billNo] as [string, string]] : [])],
    lines: lines.map((l) => ({ name: l.name, qty: qtyText(l.qty, l.unit), rate: inr(l.rate), amount: inr(l.amount) })),
    totals: [
      ...(freight.gt(0) ? [["Items", inr(gross)] as [string, string], ["Freight", inr(freight)] as [string, string]] : []),
      ["Total", inr(total)],
      ["Paid now", paid.gt(0) ? `${inr(paid)} from ${account!.name}` : "Nothing yet"],
      ...(total.gt(paid) ? [["Payable (Out) on credit", inr(total.minus(paid))] as [string, string]] : []),
      ["Status", payStatusText(paid, total)],
    ],
  };
  return store(ctx, "purchase", payload, preview);
}

export async function prepareMoney(ctx: Ctx, a: Record<string, unknown>) {
  needEditor(ctx.user);
  const type = a.type === "PAYMENT" ? "PAYMENT" : a.type === "RECEIPT" ? "RECEIPT" : null;
  if (!type) throw new ToolError("type must be RECEIPT (money received from a party) or PAYMENT (money paid to a party).");
  const date = await entryDate(a.date, "The");
  const party = (await partyOf(a.partyId, true))!;
  const amount = amt(a.amount, "Amount", { positive: true });
  const account = await accountOf(a.accountId);
  const [b] = await partyBalances(db, { ids: [party.id] });
  const reference = a.reference ? String(a.reference).slice(0, 60) : null;
  const notes: string[] = [];
  const due = type === "RECEIPT" ? b.receive : b.pay;
  if (amount.gt(due)) notes.push(`${party.name}: ${type === "RECEIPT" ? "receivable (In)" : "payable (Out)"} is only ${inr(due)}; the extra ${inr(amount.minus(due))} becomes an advance.`);
  const payload = { type, date, partyId: party.id, amount: Number(amount), accountId: account.id, reference, note: a.note ? String(a.note).slice(0, 200) : null };
  const preview: Preview = {
    title: type === "RECEIPT" ? "Money received (receipt)" : "Money paid (payment)",
    fields: [
      [type === "RECEIPT" ? "From" : "To", party.name],
      ["Date", dateText(date)],
      ["Amount", inr(amount)],
      [type === "RECEIPT" ? "Into" : "From account", account.name],
      ...(reference ? [["Reference", reference] as [string, string]] : []),
      [type === "RECEIPT" ? "Receivable (In) now" : "Payable (Out) now", inr(due)],
      [type === "RECEIPT" ? "Receivable (In) after" : "Payable (Out) after", inr(due.gt(amount) ? due.minus(amount) : 0)],
    ],
    notes,
  };
  return store(ctx, type === "RECEIPT" ? "receipt" : "payment", payload, preview);
}

export async function prepareExpense(ctx: Ctx, a: Record<string, unknown>) {
  needEditor(ctx.user);
  const date = await entryDate(a.date, "The expense");
  const cat = await db.expenseCategory.findUnique({ where: { id: Number(a.categoryId) || 0 } });
  if (!cat) throw new ToolError("Choose the expense category from the list in the instructions.");
  const amount = amt(a.amount, "Amount", { positive: true });
  const account = await accountOf(a.accountId, "account it was paid from");
  const note = a.note ? String(a.note).slice(0, 200) : null;
  const payload = { type: "EXPENSE", date, expenseCategoryId: cat.id, amount: Number(amount), accountId: account.id, note };
  return store(ctx, "expense", payload, { title: "Expense", fields: [["Category", cat.name], ["Date", dateText(date)], ["Amount", inr(amount)], ["Paid from", account.name], ...(note ? [["Note", note] as [string, string]] : [])] });
}

export async function prepareTransfer(ctx: Ctx, a: Record<string, unknown>) {
  needEditor(ctx.user);
  const date = await entryDate(a.date, "The transfer");
  const from = await accountOf(a.fromAccountId, "account the money leaves");
  const to = await accountOf(a.toAccountId, "account the money goes into");
  if (from.id === to.id) throw new ToolError("The two accounts must be different.");
  const amount = amt(a.amount, "Amount", { positive: true });
  const note = a.note ? String(a.note).slice(0, 200) : null;
  const payload = { type: "TRANSFER", date, accountId: from.id, toAccountId: to.id, amount: Number(amount), note };
  return store(ctx, "transfer", payload, { title: "Cash / bank transfer", fields: [["From", from.name], ["To", to.name], ["Date", dateText(date)], ["Amount", inr(amount)]] });
}

export async function prepareDayEnd(ctx: Ctx, a: Record<string, unknown>) {
  needEditor(ctx.user);
  const date = await entryDate(a.date, "The day-end");
  const group = await db.productGroup.findUnique({ where: { id: Number(a.groupId) || 0 }, select: { id: true, name: true } });
  if (!group) throw new ToolError("Choose the group from the groups list in the instructions.");
  const sales = amt(a.sales, "The day's sales", { positive: true });
  const hasPct = a.marginPct !== undefined && a.marginPct !== null && a.marginPct !== "";
  const hasAmt = a.marginAmount !== undefined && a.marginAmount !== null && a.marginAmount !== "";
  if (!hasPct && !hasAmt) throw new ToolError("The margin was not given (as % or rupees). Ask the user.");
  const marginPct = hasPct ? Number(a.marginPct) : null;
  if (marginPct !== null && (!Number.isFinite(marginPct) || marginPct < 0 || marginPct > 100)) throw new ToolError("Margin % must be between 0 and 100.");
  const marginAmt = hasAmt ? amt(a.marginAmount, "Margin") : null;
  const profit = marginAmt ?? money(sales.times(marginPct!).div(100));
  if (profit.gt(sales)) throw new ToolError("The margin is more than the day's sales.");
  const bankAmt = amt(a.bankAmount ?? 0, "Bank / UPI amount");
  if (bankAmt.gt(sales)) throw new ToolError("Bank / UPI received is more than the day's sales.");
  const bank = bankAmt.gt(0) ? await accountOf(a.bankAccountId, "bank / UPI account") : null;
  if (bank && bank.type === "CASH") throw new ToolError("Choose a bank or UPI account for the bank amount.");
  const cash = sales.minus(bankAmt);
  if (cash.gt(0) && !(await db.account.findFirst({ where: { active: true, type: "CASH" } }))) throw new ToolError("There is no cash account.");
  const payload = { date, channel: "RETAIL", groupId: group.id, sales: Number(sales), ...(marginAmt !== null ? { marginAmt: Number(marginAmt) } : { marginPct }), bank: bank ? [{ accountId: bank.id, amount: Number(bankAmt) }] : [] };
  return store(ctx, "dayend", payload, {
    title: "Day-end retail total",
    fields: [["Date", dateText(date)], ["Group", group.name], ["Day's sales", inr(sales)], ["Margin", `${inr(profit)}${marginPct !== null ? ` (${marginPct}%)` : ""}`], ["Cash", inr(cash)], ...(bank ? [[`Bank / UPI (${bank.name})`, inr(bankAmt)] as [string, string]] : [])],
  });
}

export async function prepareParty(ctx: Ctx, a: Record<string, unknown>) {
  needEditor(ctx.user);
  const s = (k: string, max: number) => (typeof a[k] === "string" && (a[k] as string).trim() ? (a[k] as string).trim().slice(0, max) : undefined);
  const phone = s("phone", 20);
  if (phone && !/^[0-9+\-\s()]{5,20}$/.test(phone)) throw new ToolError("The mobile number looks wrong (digits only).");
  const role = a.role === "SUPPLIER" ? "SUPPLIER" : a.role === "BOTH" ? "BOTH" : a.role === "CUSTOMER" ? "CUSTOMER" : undefined;
  const hasOpening = a.openingBalance !== undefined && a.openingBalance !== null && a.openingBalance !== "";
  if (hasOpening && ctx.user.role !== "OWNER") throw new ToolError("Only the owner can set or change an opening balance.");
  const opening = hasOpening ? amt(a.openingBalance, "Opening balance") : null;
  const openingSide = a.openingSide === "WE_OWE" ? "WE_OWE" : "THEY_OWE";
  const fields = { contactPerson: s("contactPerson", 120), phone, whatsapp: s("whatsapp", 20), address: s("address", 300), town: s("town", 60), notes: s("notes", 500) };
  const label: Record<string, string> = { contactPerson: "Contact person", phone: "Mobile", whatsapp: "WhatsApp", address: "Address", town: "Town", notes: "Notes" };
  const shown = Object.entries(fields).filter(([, v]) => v).map(([k, v]) => [label[k], v!] as [string, string]);
  const roleText = { CUSTOMER: "Customer", SUPPLIER: "Supplier", BOTH: "Customer & supplier" };
  if (a.partyId) {
    const p = await db.party.findUnique({ where: { id: Number(a.partyId) } });
    if (!p || p.mergedIntoId) throw new ToolError("No party with that id.");
    const name = s("name", 120);
    const payload = { partyId: p.id, name: name ?? null, role: role ?? null, ...fields, opening: opening !== null ? Number(opening) : null, openingSide };
    const changes: [string, string][] = [...(name && name !== p.name ? [["Name", `${p.name} → ${name}`] as [string, string]] : []), ...(role && role !== p.type ? [["Role", roleText[role]] as [string, string]] : []), ...shown, ...(opening !== null ? [["Opening balance", `${inr(opening)} (${openingSide === "WE_OWE" ? "Payable (Out)" : "Receivable (In)"})`] as [string, string]] : [])];
    if (!changes.length) throw new ToolError("Nothing to change was given.");
    return store(ctx, "party-update", payload, { title: `Update ${p.name}`, fields: changes, notes: opening !== null ? ["Changing an opening balance changes this party's balance and every statement."] : [] }, opening !== null);
  }
  const name = s("name", 120);
  if (!name) throw new ToolError("The new party's name is needed.");
  const rows = await db.party.findMany({ where: { mergedIntoId: null }, select: { id: true, name: true, phone: true, whatsapp: true, type: true, active: true } });
  const look = findLookalikes(name, [phone, fields.whatsapp], rows);
  const exact = look.find((l) => l.exact);
  if (exact) throw new ToolError(`"${exact.name}" is already in Parties (partyId ${exact.id}). Use it instead of adding it again.`);
  const payload = { name, role: role ?? "CUSTOMER", ...fields, opening: opening !== null ? Number(opening) : 0, openingSide };
  return store(ctx, "party-new", payload, {
    title: "New party",
    fields: [["Name", name], ["Role", roleText[role ?? "CUSTOMER"]], ...shown, ...(opening !== null && opening.gt(0) ? [["Opening balance", `${inr(opening)} (${openingSide === "WE_OWE" ? "Payable (Out)" : "Receivable (In)"})`] as [string, string]] : [])],
    notes: look.map((l) => `Similar to existing party ${l.name} (${l.why}). Make sure this is a different business.`),
  }, opening !== null && opening.gt(0));
}

export async function prepareItem(ctx: Ctx, a: Record<string, unknown>) {
  needEditor(ctx.user);
  const name = String(a.name ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
  if (!name) throw new ToolError("The item name is needed.");
  const group = await db.productGroup.findUnique({ where: { id: Number(a.groupId) || 0 }, select: { id: true, name: true } });
  if (!group) throw new ToolError("Choose the item's group from the groups list in the instructions (ask the user if unsure).");
  const unit = String(a.unit ?? "pcs").trim().slice(0, 10) || "pcs";
  const salePrice = a.salePrice != null && a.salePrice !== "" ? amt(a.salePrice, "Sale price") : null;
  const purchasePrice = a.purchasePrice != null && a.purchasePrice !== "" ? amt(a.purchasePrice, "Purchase price") : null;
  const existing = await db.product.findMany({ select: { id: true, name: true } });
  const { matchNames } = await import("../quick-add");
  const m = matchNames(name, existing);
  if (m.exact) throw new ToolError(`"${m.exact.name}" already exists (productId ${m.exact.id}). Use it.`);
  const payload = { name, groupId: group.id, unit, salePrice: salePrice ? Number(salePrice) : null, purchasePrice: purchasePrice ? Number(purchasePrice) : null };
  return store(ctx, "item", payload, {
    title: "New item",
    fields: [["Name", name], ["Group", group.name], ["Unit", unit], ...(salePrice ? [["Sale price", inr(salePrice)] as [string, string]] : []), ...(purchasePrice ? [["Purchase price", inr(purchasePrice)] as [string, string]] : [])],
    notes: m.similar.map((x) => `Similar item already exists: ${x.name}.`),
  });
}

export async function prepareAdjustment(ctx: Ctx, a: Record<string, unknown>) {
  needEditor(ctx.user);
  const date = await entryDate(a.date, "The adjustment");
  if (!Array.isArray(a.lines) || !a.lines.length) throw new ToolError("Add at least one item.");
  const raw = a.lines as { productId?: unknown; qty?: unknown; reason?: unknown }[];
  const ps = await db.product.findMany({ where: { id: { in: raw.map((l) => Number(l.productId) || 0) } }, select: { id: true, name: true, unit: true, groupId: true } });
  const lines = raw.map((l) => {
    const p = ps.find((x) => x.id === Number(l.productId));
    if (!p) throw new ToolError("Item not found. Use find_items.");
    if (!p.groupId) throw new ToolError(`"${p.name}" has no group.`);
    const qty = Number(l.qty);
    if (!Number.isFinite(qty) || qty === 0 || Math.abs(qty) > 1e9) throw new ToolError(`Quantity for ${p.name} must be + (found / added) or − (damaged / missing), not zero.`);
    const reason = String(l.reason ?? "").trim().slice(0, 200);
    if (!reason) throw new ToolError(`Ask the user for the reason for adjusting ${p.name}.`);
    return { productId: p.id, name: p.name, unit: p.unit, qty, reason };
  });
  const payload = { date, note: a.note ? String(a.note).slice(0, 200) : null, lines: lines.map(({ productId, qty, reason }) => ({ productId, qty, reason })) };
  return store(ctx, "adjustment", payload, {
    title: "Stock adjustment",
    fields: [["Date", dateText(date)]],
    lines: lines.map((l) => ({ name: `${l.name} (${l.reason})`, qty: (l.qty > 0 ? "+" : "") + qtyText(l.qty, l.unit), rate: "", amount: "" })),
    notes: ["A stock adjustment changes item quantities and stock value."],
  }, true);
}

export async function prepareReturn(ctx: Ctx, a: Record<string, unknown>) {
  needEditor(ctx.user);
  const kind = a.kind === "PURCHASE" ? "PURCHASE" : "SALE";
  const date = await entryDate(a.date, "The return");
  const billNo = String(a.billNumber ?? "").trim().toUpperCase();
  if (!billNo) throw new ToolError("Ask for the bill number of the sale / purchase the goods came from.");
  const bill = await db.voucher.findFirst({ where: { number: { equals: billNo, mode: "insensitive" }, type: kind, isReturn: false }, select: { id: true, number: true } });
  if (!bill) throw new ToolError(`No ${kind === "SALE" ? "sale" : "purchase"} numbered ${billNo}.`);
  let src: Awaited<ReturnType<typeof returnSource>>;
  try {
    src = await returnSource(kind, bill.id);
  } catch (e) {
    throw new ToolError((e as Error).message);
  }
  const want = Array.isArray(a.items) && a.items.length ? (a.items as { productId?: unknown; qty?: unknown }[]) : src.items.filter((i) => i.left > 0).map((i) => ({ productId: i.productId, qty: i.left }));
  const lines = want.map((w) => {
    const it = src.items.find((i) => i.productId === Number(w.productId));
    if (!it) throw new ToolError(`That item is not on ${src.number}.`);
    const qty = Number(w.qty);
    if (!Number.isFinite(qty) || qty <= 0) throw new ToolError("Return quantity must be more than zero.");
    if (qty > it.left) throw new ToolError(`Only ${it.left} ${it.unit} of ${it.name} is left to return on ${src.number}.`);
    return { productId: it.productId, name: it.name, unit: it.unit, qty, rate: it.rate, amount: money(D(qty).times(it.rate)) };
  });
  if (!lines.length) throw new ToolError(`Nothing is left to return on ${src.number}.`);
  const value = lines.reduce((t, l) => t.plus(l.amount), ZERO);
  const refundMode = a.refund === "cash" ? "cash" : a.refund === "account" ? "account" : null;
  if (!refundMode) throw new ToolError("Ask whether the money is refunded now (cash / bank) or adjusted in the party's account.");
  if (refundMode === "account" && !src.party) throw new ToolError("A walk-in return must be refunded in full.");
  const acc = refundMode === "cash" ? await accountOf(a.accountId, "account the refund is paid from / into") : null;
  const payload = { kind, returnOfId: src.id, date, channel: src.channel ?? undefined, partyId: src.party?.id ?? null, note: a.note ? String(a.note).slice(0, 200) : null, lines: lines.map((l) => ({ productId: l.productId, qty: l.qty, rate: l.rate })), refund: acc ? Number(value) : 0, accountId: acc?.id ?? null };
  return store(ctx, "return", payload, {
    title: kind === "SALE" ? "Sales return" : "Purchase return",
    fields: [["Against", `${src.number} (${src.date})`], [kind === "SALE" ? "Customer" : "Supplier", src.party?.name ?? "Walk-in"], ["Date", dateText(date)]],
    lines: lines.map((l) => ({ name: l.name, qty: qtyText(l.qty, l.unit), rate: inr(l.rate), amount: inr(l.amount) })),
    totals: [["Return value", inr(value)], ["Refund", acc ? `${inr(value)} ${kind === "SALE" ? "paid from" : "received into"} ${acc.name}` : "Adjusted in the party's account"]],
  });
}

export async function prepareCancel(ctx: Ctx, a: Record<string, unknown>) {
  if (ctx.user.role !== "OWNER") throw new ToolError("Only the owner can cancel entries.");
  const num = String(a.number ?? "").trim().toUpperCase();
  const reason = String(a.reason ?? "").trim().slice(0, 300);
  if (reason.length < 3) throw new ToolError("Ask the owner for the reason for cancelling.");
  const v = await db.voucher.findFirst({ where: { number: { equals: num, mode: "insensitive" } }, select: { id: true, number: true, type: true, date: true, amount: true, status: true, party: { select: { name: true } } } });
  if (!v) throw new ToolError(`No entry numbered ${num}.`);
  if (v.status === "CANCELLED") throw new ToolError(`${v.number} is already cancelled.`);
  const payload = { voucherId: v.id, number: v.number, reason };
  return store(ctx, "cancel", payload, {
    title: `Cancel ${v.number}`,
    fields: [["Entry", `${v.number} · ${v.type.toLowerCase()}`], ["Party", v.party?.name ?? "–"], ["Amount", inr(v.amount)], ["Date", dateText(v.date.toISOString().slice(0, 10))], ["Reason", reason]],
    notes: ["Cancelling removes this entry from every balance, stock figure and report. It stays in History."],
  }, true);
}

// ---------- confirm / cancel ----------

export type DraftResult = { draftId: number; status: string; reference: string | null; voucherId: number | null; message: string };

const SAVED_TEXT: Record<string, string> = { sale: "Sale saved", purchase: "Purchase saved", receipt: "Receipt saved", payment: "Payment saved", expense: "Expense saved", transfer: "Transfer saved", dayend: "Day-end total saved", return: "Return saved", adjustment: "Stock adjustment saved", cancel: "Entry cancelled", "party-new": "Party added", "party-update": "Party updated", item: "Item added" };

/** Runs the app's own save for a draft. Returns the saved entry's id and number (or the record's). */
async function execute(user: CurrentUser, kind: string, p: Record<string, unknown>, clientKey: string): Promise<{ id: number | null; reference: string }> {
  const asVoucher = (v: { id: number; number: string }) => ({ id: v.id, reference: v.number });
  switch (kind) {
    case "sale":
      return asVoucher(await createSale(user, { ...p, clientKey }));
    case "purchase":
      return asVoucher(await createPurchase({ ...p, clientKey }));
    case "receipt":
    case "payment":
      return asVoucher(await createMoney({ ...p, clientKey }));
    case "dayend":
      return asVoucher(await createDayEndSale({ ...p, clientKey }));
    case "return":
      return asVoucher(await createReturn({ ...p, clientKey }));
    case "expense":
    case "transfer":
      return asVoucher(await saveOnce(clientKey, () => callAction(saveMoney, { ...p, clientKey })));
    case "adjustment":
      return asVoucher(await saveOnce(clientKey, () => callAction(saveAdjustment, { ...p, type: "ADJUSTMENT", clientKey })));
    case "cancel": {
      const fd = new FormData();
      fd.set("id", String(p.voucherId));
      fd.set("reason", String(p.reason));
      const r = await cancelVoucher(undefined, fd);
      if (r?.error) {
        // a retry after the cancel went through: report it as done
        const v = await db.voucher.findUnique({ where: { id: Number(p.voucherId) }, select: { status: true } });
        if (v?.status !== "CANCELLED") throw new Error(r.error);
      }
      return { id: Number(p.voucherId), reference: String(p.number) };
    }
    case "party-new":
    case "party-update": {
      const before = p.partyId ? await db.party.findUnique({ where: { id: Number(p.partyId) } }) : null;
      if (p.partyId && !before) throw new Error("That party no longer exists.");
      const ob = before ? D(before.openingBalance) : ZERO;
      const keep = (k: keyof NonNullable<typeof before>, v: unknown) => (v === undefined || v === null ? (before?.[k] as string | null) ?? "" : String(v));
      const fd = new FormData();
      const fields: Record<string, string> = {
        id: before ? String(before.id) : "",
        name: keep("name", p.name),
        type: keep("type", p.role),
        contactPerson: keep("contactPerson", p.contactPerson),
        phone: keep("phone", p.phone),
        whatsapp: keep("whatsapp", p.whatsapp),
        email: before?.email ?? "",
        address: keep("address", p.address),
        town: keep("town", p.town),
        category: before?.category ?? "",
        notes: keep("notes", p.notes),
        openingBalance: p.opening !== null && p.opening !== undefined ? String(p.opening) : ob.abs().toString(),
        openingSide: p.opening !== null && p.opening !== undefined ? String(p.openingSide) : ob.lt(0) ? "WE_OWE" : "THEY_OWE",
        active: before ? String(before.active) : "true",
        // similar names were shown on the preview and the user confirmed it is a different party
        confirmDuplicate: "true",
      };
      for (const [k, v] of Object.entries(fields)) fd.set(k, v);
      const r = await saveParty(undefined, fd);
      if (r?.error) throw new Error(r.error);
      const id = before?.id ?? Number(/\/parties\/(\d+)/.exec(r?.goto ?? "")?.[1]);
      return { id: id || null, reference: fields.name };
    }
    case "item": {
      const r = await quickCreate(user, { kind: "item", name: p.name, groupId: p.groupId, unit: p.unit, salePrice: p.salePrice, purchasePrice: p.purchasePrice, force: true });
      if (!r.ok) throw new Error("error" in r ? r.error : "A similar item exists.");
      return { id: r.record.id, reference: r.record.name };
    }
  }
  throw new Error("Unknown entry type.");
}

/**
 * Saves a prepared draft. Only its owner can confirm it, only once, only while it is fresh, and only
 * with the right permissions (checked again by the save itself). Sensitive drafts need a tap.
 */
export async function confirmDraft(user: CurrentUser, draftId: number, via: "tap" | "voice"): Promise<DraftResult> {
  const d = await db.aiDraft.findUnique({ where: { id: draftId } });
  if (!d || d.userId !== user.id) throw new ToolError("That entry was not found.");
  const done = (status: string, message: string): DraftResult => ({ draftId: d.id, status, reference: d.reference, voucherId: d.voucherId, message });
  if (d.status === "SAVED") return done("SAVED", `Already saved as ${d.reference}.`);
  if (d.status === "SAVING") return done("SAVING", "It is being saved. Please wait a moment.");
  if (d.status === "CANCELLED") throw new ToolError("This entry was cancelled.");
  if (d.status === "SUPERSEDED") throw new ToolError("This entry was replaced by a corrected one. Confirm the latest one.");
  if (d.status !== "PREPARED" && d.status !== "FAILED") throw new ToolError("This entry is too old to save. Please ask again.");
  if (!canEdit(user.role)) throw new ToolError(VIEW_ONLY);
  if (d.sensitive && via !== "tap") throw new ToolError("This one needs the Confirm button to be tapped; a spoken yes is not enough.");
  if (Date.now() - d.createdAt.getTime() > DRAFT_MINUTES * 60000) {
    await db.aiDraft.updateMany({ where: { id: d.id, status: { in: ["PREPARED", "FAILED"] } }, data: { status: "EXPIRED", finishedAt: new Date() } });
    throw new ToolError("This entry is too old to save (30 minutes). Please ask again.");
  }
  // claim it: of two taps (or two devices) only one gets here; the other sees SAVING / SAVED
  const claimed = await db.aiDraft.updateMany({ where: { id: d.id, status: { in: ["PREPARED", "FAILED"] } }, data: { status: "SAVING", confirmedAt: new Date(), confirmedBy: via, error: null } });
  if (!claimed.count) return confirmDraft(user, draftId, via);
  try {
    const r = await execute(user, d.kind, d.payload as Record<string, unknown>, d.clientKey);
    await db.$transaction(async (tx) => {
      await tx.aiDraft.update({ where: { id: d.id }, data: { status: "SAVED", voucherId: r.id, reference: r.reference, finishedAt: new Date() } });
      await audit(tx, user, "ai-draft", d.id, "create", `AI assistant: ${SAVED_TEXT[d.kind] ?? d.kind} (${r.reference}), confirmed by ${via === "tap" ? "tap" : "voice"}`, undefined, { kind: d.kind, payload: d.payload, reference: r.reference, voucherId: r.id });
    });
    return { draftId: d.id, status: "SAVED", reference: r.reference, voucherId: r.id, message: `${SAVED_TEXT[d.kind] ?? "Saved"}: ${r.reference}.` };
  } catch (e) {
    const message = e instanceof z.ZodError ? e.issues[0]?.message ?? "Please check the entry" : e instanceof Error ? e.message : "Could not save.";
    await db.aiDraft.update({ where: { id: d.id }, data: { status: "FAILED", error: message.slice(0, 500) } });
    return { draftId: d.id, status: "FAILED", reference: null, voucherId: null, message: `Not saved: ${message}` };
  }
}

export async function cancelDraft(user: CurrentUser, draftId: number): Promise<DraftResult> {
  const d = await db.aiDraft.findUnique({ where: { id: draftId } });
  if (!d || d.userId !== user.id) throw new ToolError("That entry was not found.");
  if (d.status === "SAVED" || d.status === "SAVING") return { draftId: d.id, status: d.status, reference: d.reference, voucherId: d.voucherId, message: d.status === "SAVED" ? `Already saved as ${d.reference}; it can't be discarded here.` : "It is being saved." };
  await db.aiDraft.update({ where: { id: d.id }, data: { status: "CANCELLED", finishedAt: new Date() } });
  return { draftId: d.id, status: "CANCELLED", reference: null, voucherId: null, message: "Discarded. Nothing was saved." };
}

/** The entry waiting for confirmation in this conversation, if any (for the model's context). */
export async function pendingDraft(user: CurrentUser, conversationId: string) {
  return db.aiDraft.findFirst({ where: { userId: user.id, conversationId, status: { in: ["PREPARED", "FAILED"] }, createdAt: { gt: new Date(Date.now() - DRAFT_MINUTES * 60000) } }, orderBy: { id: "desc" } });
}
