"use server";

// Every write goes through here: validated with zod, checked against closing locks and roles,
// run in one transaction, and written to the audit history.

import { z } from "zod";
import { redirect } from "next/navigation";
import { Prisma, type VoucherType } from "@prisma/client";
import { db } from "./db";
import { requireEditor, requireOwner, createSession, destroySession, verifyLogin, hashPassword, type CurrentUser } from "./auth";
import { audit } from "./audit";
import { ROLE_LABEL } from "./roles";
import { dayEndKind, WHOLESALE_DAY_END_NOTE } from "./day-end";
import { nextNumber, isDateLocked, closingView, snapshotOf } from "./ledger";
import { D, money, type Decimal } from "./num";
import { isDateStr, toDate, fromDate, todayStr, addDays } from "./dates";
import { getSettings } from "./settings";
import { refreshStock, ensureStock } from "./stock";
import { returnableOf } from "./returns";
import { closeInvoices, refitInvoice, reopenInvoices, settleOldestFirst, setSettlements } from "./settlements";

// goto: where the browser should go after a successful save (done on the client; a server-side
// redirect from an action sometimes left the form stuck on "Saving…").
export type FormState = { error?: string; ok?: string; goto?: string } | undefined;

const dateS = z.string().refine(isDateStr, "Enter a valid date");
const amountS = z.coerce.number().finite().nonnegative().max(1e11);
const posAmountS = z.coerce.number().finite().positive("Amount must be more than zero").max(1e11);
const qtyS = z.coerce.number().finite().max(1e9);
const idS = z.coerce.number().int().positive();
const optId = z.preprocess((v) => (v === "" || v === null || v === undefined ? null : v), idS.nullable());
/** Optional price: blank means not set. */
const priceS = z.preprocess((v) => (v === undefined || v === null || (typeof v === "string" && v.trim() === "") ? null : typeof v === "string" ? v.replace(/,/g, "") : v), z.coerce.number().finite().nonnegative("Price can't be below zero").max(1e10).nullable());
const optStr = z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(500).nullable().optional());

function parseJson(fd: FormData) {
  const raw = fd.get("data");
  if (typeof raw !== "string") throw new Error("Missing form data");
  return JSON.parse(raw);
}
const msg = (e: unknown) =>
  e instanceof z.ZodError
    ? e.issues[0]?.message ?? "Please check the form"
    : e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002"
      ? "That name or entry already exists."
      : e instanceof Error
        ? e.message
        : "Something went wrong";

// Pages are all dynamic, so nothing is cached on the server. The form shows fresh figures by calling
// router.refresh() after a successful save (FormMessage); revalidating inside the action response
// sometimes left the form stuck on "Saving…".
function refresh() {}

async function assertUnlocked(date: string, what = "This date") {
  if (await isDateLocked(date)) throw new Error(`${what} (${date}) is in a closed day. Ask the owner to reopen that day first.`);
}

async function assertEditable(user: CurrentUser, date: string) {
  if (user.role === "OWNER") return;
  const days = parseInt((await getSettings()).staffEditDays, 10) || 7;
  if (date < addDays(todayStr(), -days)) throw new Error(`Staff can change entries from the last ${days} days only. Ask the owner.`);
}

type TxC = Prisma.TransactionClient;

/**
 * Every bought, sold or adjusted item must belong to a group, and the group chosen on screen must match.
 * Returns each line's group, which is stored on the line so later group changes don't rewrite history.
 */
async function classify(tx: TxC | typeof db, lines: { productId: number; groupId?: number | null }[]) {
  const ids = [...new Set(lines.map((l) => l.productId))];
  const ps = await tx.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, groupId: true, group: { select: { name: true } } } });
  const by = new Map(ps.map((p) => [p.id, p]));
  return lines.map((l) => {
    const p = by.get(l.productId);
    if (!p) throw new Error("An item on this entry no longer exists.");
    if (!p.groupId) throw new Error(`"${p.name}" has no group. Set its group in Stock → Items first.`);
    if (l.groupId && l.groupId !== p.groupId) throw new Error(`"${p.name}" belongs to group ${p.group?.name}, not the group chosen.`);
    return p.groupId;
  });
}

const minDate = (...ds: string[]) => ds.sort()[0];

type ChannelT = "RETAIL" | "WHOLESALE";
const channelLabel = (c: ChannelT | null | undefined) => (c === "WHOLESALE" ? "Wholesale" : "Retail");

/**
 * After a sale's type (Retail / Wholesale) changes, its returns follow it, and value lines (the sale's
 * own when asked, and its returns') move to the sales ledger of the new type, the way a new sale
 * would be saved. Nothing else changes: amounts, stock, the party's account and cash / bank don't
 * depend on the type. Returns how many returns were updated.
 */
async function followChannel(tx: TxC, saleId: number, channel: ChannelT, ownLines: boolean) {
  const rets = (await tx.voucher.findMany({ where: { returnOfId: saleId, channel: { not: channel } }, select: { id: true } })).map((r) => r.id);
  if (rets.length) await tx.voucher.updateMany({ where: { id: { in: rets } }, data: { channel } });
  const ids = ownLines ? [saleId, ...rets] : rets;
  if (ids.length) {
    const ledger = await tx.salesLedger.findFirst({ where: { active: true, channel, groupId: null }, orderBy: { id: "asc" }, select: { id: true } });
    await tx.saleValueLine.updateMany({ where: { voucherId: { in: ids } }, data: { ledgerId: ledger?.id ?? null } });
  }
  return rets.length;
}
const typeNote = (from: ChannelT | null | undefined, to: ChannelT) => ((from ?? "RETAIL") === to ? "" : `, ${channelLabel(from)} → ${channelLabel(to)}`);

// ---------- Auth ----------

export async function loginAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await verifyLogin(String(fd.get("username") ?? ""), String(fd.get("password") ?? ""));
  if (!user) return { error: "Wrong username or password." };
  await createSession(user.id);
  redirect("/");
}

export async function logoutAction() {
  await destroySession();
  redirect("/login");
}

export async function setupOwnerAction(_: FormState, fd: FormData): Promise<FormState> {
  try {
    if ((await db.user.count()) > 0) return { error: "Setup is already done. Please log in." };
    const d = z
      .object({ name: z.string().trim().min(1), username: z.string().trim().toLowerCase().min(3), password: z.string().min(8, "Password needs at least 8 characters") })
      .parse(Object.fromEntries(fd));
    const u = await db.user.create({ data: { name: d.name, username: d.username, passwordHash: await hashPassword(d.password), role: "OWNER" } });
    await db.$transaction([
      db.account.createMany({ data: [{ name: "Cash", type: "CASH" }], skipDuplicates: true }),
      db.expenseCategory.createMany({
        data: ["Rent", "Salary", "Electricity", "Transport", "Tea & food", "Miscellaneous"].map((name) => ({ name })),
        skipDuplicates: true,
      }),
    ]);
    await createSession(u.id);
  } catch (e) {
    return { error: msg(e) };
  }
  redirect("/settings");
}

// ---------- Masters ----------

export async function saveProduct(_: FormState, fd: FormData): Promise<FormState> {
  let id: number;
  try {
    const user = await requireEditor();
    const d = z
      .object({
        id: optId,
        name: z.string().trim().min(1, "Name is required").max(100),
        code: optStr,
        groupId: z.preprocess((v) => (v === "" ? undefined : v), idS.optional()),
        unit: z.string().trim().min(1).max(10),
        lowStockQty: qtyS.nonnegative(),
        purchasePrice: priceS,
        salePrice: priceS,
        active: z.preprocess((v) => v === "on" || v === "true", z.boolean()),
      })
      .parse(Object.fromEntries(fd));
    if (!d.groupId) throw new Error("Choose the item's group.");
    const name = d.name.replace(/\s+/g, " ");
    const code = d.code ? d.code.toUpperCase() : null;
    id = await db.$transaction(async (tx) => {
      const group = await tx.productGroup.findUnique({ where: { id: d.groupId } });
      if (!group) throw new Error("That group no longer exists.");
      const dup = await tx.product.findFirst({
        where: { id: d.id ? { not: d.id } : undefined, OR: [{ name: { equals: name, mode: "insensitive" } }, ...(code ? [{ code: { equals: code, mode: "insensitive" as const } }] : [])] },
        select: { name: true, code: true },
      });
      if (dup) throw new Error(dup.name.toLowerCase() === name.toLowerCase() ? `An item called "${dup.name}" already exists.` : `Code ${code} is already used by "${dup.name}".`);
      const data = { name, code, unit: d.unit, lowStockQty: d.lowStockQty, purchasePrice: d.purchasePrice, salePrice: d.salePrice, active: d.active, groupId: group.id };
      if (d.id) {
        const before = await tx.product.findUniqueOrThrow({ where: { id: d.id } });
        await tx.product.update({ where: { id: d.id }, data });
        if (before.groupId !== group.id) {
          // Old entries keep the group they were saved with; this row records when the item moved.
          await tx.productGroupChange.create({ data: { productId: d.id, fromGroupId: before.groupId, toGroupId: group.id, effectiveDate: toDate(todayStr()), userId: user.id } });
        }
        await audit(tx, user, "product", d.id, "edit", `Item ${name} updated${before.groupId !== group.id ? ` (group → ${group.name})` : ""}`, before, data);
        return d.id;
      }
      const p = await tx.product.create({ data });
      await audit(tx, user, "product", p.id, "create", `Item ${name} added to ${group.name}`, undefined, data);
      return p.id;
    });
  } catch (e) {
    return { error: msg(e) };
  }
  return { goto: `/stock/products/${id}?saved=1` };
}

export async function saveGroup(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireEditor();
    const d = z
      .object({ id: optId, name: z.string().trim().min(1, "Group name is required").max(60), active: z.preprocess((v) => v === undefined || v === "on" || v === "true", z.boolean()) })
      .parse(Object.fromEntries(fd));
    const name = d.name.replace(/\s+/g, " ");
    await db.$transaction(async (tx) => {
      const dup = await tx.productGroup.findFirst({ where: { name: { equals: name, mode: "insensitive" }, id: d.id ? { not: d.id } : undefined } });
      if (dup) throw new Error(`Group "${dup.name}" already exists.`);
      if (d.id) {
        const before = await tx.productGroup.findUniqueOrThrow({ where: { id: d.id } });
        if (!d.active && (await tx.product.count({ where: { groupId: d.id, active: true } })) > 0) throw new Error("Move or deactivate this group's active items first.");
        await tx.productGroup.update({ where: { id: d.id }, data: { name, active: d.active } });
        await audit(tx, user, "group", d.id, "edit", `Group ${before.name} updated${before.name !== name ? ` → ${name}` : ""}`, before, { name, active: d.active });
      } else {
        const g = await tx.productGroup.create({ data: { name } });
        await audit(tx, user, "group", g.id, "create", `Group ${name} added`);
      }
    });
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  return { ok: "Group saved." };
}

/** Sets the group of several items at once (used to fix items that have no group). */
export async function assignGroups(_: FormState, fd: FormData): Promise<FormState> {
  let n = 0;
  try {
    const user = await requireEditor();
    const rows = z.array(z.object({ productId: idS, groupId: idS })).parse(parseJson(fd));
    if (!rows.length) throw new Error("Choose a group for at least one item.");
    await db.$transaction(async (tx) => {
      const groups = new Map((await tx.productGroup.findMany({ select: { id: true, name: true } })).map((g) => [g.id, g.name]));
      for (const r of rows) {
        if (!groups.has(r.groupId)) throw new Error("A chosen group no longer exists.");
        const before = await tx.product.findUniqueOrThrow({ where: { id: r.productId }, select: { id: true, name: true, groupId: true } });
        if (before.groupId === r.groupId) continue;
        await tx.product.update({ where: { id: r.productId }, data: { groupId: r.groupId } });
        await tx.productGroupChange.create({ data: { productId: r.productId, fromGroupId: before.groupId, toGroupId: r.groupId, effectiveDate: toDate(todayStr()), userId: user.id } });
        // Entries saved while the item had no group get this group, since they had none to keep.
        await tx.voucherLine.updateMany({ where: { productId: r.productId, groupId: null }, data: { groupId: r.groupId } });
        await tx.saleLine.updateMany({ where: { productId: r.productId, groupId: null }, data: { groupId: r.groupId } });
        await audit(tx, user, "product", r.productId, "edit", `Item ${before.name} put in group ${groups.get(r.groupId)}`, before, r);
        n++;
      }
    });
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  return { ok: `${n} item${n === 1 ? "" : "s"} updated.` };
}

/** Adds many items at once from rows pasted from Excel: name, group, unit, code. Existing names are skipped. */
export async function importItems(_: FormState, fd: FormData): Promise<FormState> {
  let added = 0;
  const skipped: string[] = [];
  try {
    const user = await requireOwner();
    const text = z.string().max(200000).parse(fd.get("rows") ?? "");
    const rows = text
      .split(/\r?\n/)
      .map((l) => l.split(/\t|,|;/).map((c) => c.trim()))
      .filter((c) => c[0] && !/^item|^name/i.test(c[0]));
    if (!rows.length) throw new Error("Paste at least one row: item name, group, unit, code.");
    if (rows.length > 2000) throw new Error("Import at most 2,000 items at a time.");
    for (const r of rows) if (!r[1]) throw new Error(`"${r[0]}" has no group. Every item needs a group.`);
    await db.$transaction(
      async (tx) => {
        const groups = new Map((await tx.productGroup.findMany()).map((g) => [g.name.toLowerCase(), g.id]));
        const names = new Set((await tx.product.findMany({ select: { name: true } })).map((p) => p.name.toLowerCase()));
        const codes = new Set((await tx.product.findMany({ where: { code: { not: null } }, select: { code: true } })).map((p) => p.code!.toLowerCase()));
        for (const [rawName, rawGroup, unit, rawCode] of rows) {
          const name = rawName.replace(/\s+/g, " ").slice(0, 100);
          const code = rawCode ? rawCode.toUpperCase().slice(0, 30) : null;
          if (names.has(name.toLowerCase()) || (code && codes.has(code.toLowerCase()))) {
            skipped.push(name);
            continue;
          }
          const gName = rawGroup.replace(/\s+/g, " ").slice(0, 60);
          let gid = groups.get(gName.toLowerCase());
          if (!gid) {
            gid = (await tx.productGroup.create({ data: { name: gName } })).id;
            groups.set(gName.toLowerCase(), gid);
          }
          await tx.product.create({ data: { name, code, groupId: gid, unit: (unit || "pcs").slice(0, 10) } });
          names.add(name.toLowerCase());
          if (code) codes.add(code.toLowerCase());
          added++;
        }
        await audit(tx, user, "product", 0, "create", `${added} items imported${skipped.length ? `, ${skipped.length} already existed` : ""}`);
      },
      { timeout: 60000 },
    );
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  return { ok: `${added} item${added === 1 ? "" : "s"} added.` + (skipped.length ? ` Skipped (already exist): ${skipped.slice(0, 10).join(", ")}${skipped.length > 10 ? "…" : ""}` : "") };
}

// saveParty, mergeParties and undoMerge are in party-actions.ts.

export async function saveAccount(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    const d = z
      .object({
        id: optId,
        name: z.string().trim().min(1).max(60),
        type: z.enum(["CASH", "BANK", "UPI"]),
        openingBalance: z.coerce.number().finite(),
        active: z.preprocess((v) => v === "on" || v === "true", z.boolean()),
      })
      .parse(Object.fromEntries(fd));
    const data = { name: d.name, type: d.type, openingBalance: money(D(d.openingBalance)).toString(), active: d.active };
    await db.$transaction(async (tx) => {
      if (d.id) {
        const before = await tx.account.findUniqueOrThrow({ where: { id: d.id } });
        await tx.account.update({ where: { id: d.id }, data });
        await audit(tx, user, "account", d.id, "edit", `Account ${d.name} updated`, before, data);
      } else {
        const a = await tx.account.create({ data });
        await audit(tx, user, "account", a.id, "create", `Account ${d.name} added`, undefined, data);
      }
    });
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  return { ok: "Saved." };
}

export async function saveCategory(_: FormState, fd: FormData): Promise<FormState> {
  try {
    await requireOwner();
    const name = z.string().trim().min(1).max(60).parse(fd.get("name"));
    await db.expenseCategory.create({ data: { name } });
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  return { ok: "Category added." };
}

export async function saveUser(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const owner = await requireOwner();
    const d = z
      .object({
        id: optId,
        name: z.string().trim().min(1),
        username: z.string().trim().toLowerCase().min(3),
        password: z.string().optional(),
        role: z.enum(["OWNER", "STAFF", "VIEWER"]),
        active: z.preprocess((v) => v === "on" || v === "true", z.boolean()),
      })
      .parse(Object.fromEntries(fd));
    if (d.id === owner.id && (!d.active || d.role !== "OWNER")) throw new Error("You can't remove your own owner access.");
    const pw = d.password && d.password.length > 0 ? d.password : null;
    if (pw && pw.length < 8) throw new Error("Password needs at least 8 characters.");
    if (!d.id && !pw) throw new Error("Set a password for the new user.");
    const data = { name: d.name, username: d.username, role: d.role, active: d.active, ...(pw ? { passwordHash: await hashPassword(pw) } : {}) };
    await db.$transaction(async (tx) => {
      if (d.id) {
        await tx.user.update({ where: { id: d.id }, data });
        if (!d.active || pw) await tx.session.deleteMany({ where: { userId: d.id } });
        await audit(tx, owner, "user", d.id, "edit", `User ${d.username} updated (${ROLE_LABEL[d.role]})${pw ? " (password reset)" : ""}`);
      } else {
        const u = await tx.user.create({ data: data as Prisma.UserCreateInput });
        await audit(tx, owner, "user", u.id, "create", `User ${d.username} added as ${ROLE_LABEL[d.role]}`);
      }
    });
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  return { ok: "User saved." };
}

export async function saveSettings(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    const d = z
      .object({
        shopName: z.string().trim().min(1).max(80),
        currency: z.enum(["INR", "AED"]),
        defaultInputMode: z.enum(["SALES", "PROFIT", "MARGIN_PCT", "MARKUP_PCT"]),
        staffEditDays: z.coerce.number().int().min(0).max(365),
        payFastDays: z.coerce.number().int().min(0).max(365).default(7),
        payOnTimeDays: z.coerce.number().int().min(1).max(365).default(30),
      })
      .refine((x) => x.payFastDays <= x.payOnTimeDays, { message: "The days for paying fast can't be more than the days for paying on time." })
      .parse(Object.fromEntries(fd));
    await db.$transaction(async (tx) => {
      for (const [key, value] of Object.entries(d))
        await tx.setting.upsert({ where: { key }, create: { key, value: String(value) }, update: { value: String(value) } });
      await audit(tx, user, "settings", 0, "edit", "Shop settings updated", undefined, d);
    });
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  return { ok: "Settings saved." };
}

// ---------- Vouchers ----------

const lineS = z.object({ productId: idS, groupId: optId.optional(), qty: qtyS, amount: amountS.optional().default(0), reason: optStr });

const purchaseS = z.object({
  id: optId,
  clientKey: z.string().min(8).max(64).optional(),
  date: dateS,
  partyId: optId,
  billNo: optStr,
  note: optStr,
  paidAmount: amountS,
  accountId: optId,
  freight: amountS.optional().default(0),
  lines: z.array(lineS.extend({ qty: qtyS.positive("Quantity must be more than zero") })).min(1, "Add at least one product"),
});

export async function savePurchase(_: FormState, fd: FormData): Promise<FormState> {
  let id: number;
  try {
    const user = await requireEditor();
    const d = purchaseS.parse(parseJson(fd));
    const freight = money(D(d.freight));
    const total = money(d.lines.reduce((a, l) => a.plus(D(l.amount)), D(0))).plus(freight);
    const paid = money(D(d.paidAmount));
    if (paid.gt(total)) throw new Error("Paid now can't be more than the total.");
    if (paid.gt(0) && !d.accountId) throw new Error("Choose where the money was paid from.");
    if (paid.lt(total) && !d.partyId) throw new Error("An unpaid purchase needs a party, so it can go on their account.");
    await assertUnlocked(d.date, "The purchase date");
    await ensureStock();
    const data = {
      type: "PURCHASE" as VoucherType,
      date: toDate(d.date),
      partyId: d.partyId,
      accountId: paid.gt(0) ? d.accountId : null,
      amount: total.toString(),
      paidAmount: paid.toString(),
      freight: freight.toString(),
      billNo: d.billNo ?? null,
      note: d.note ?? null,
    };
    const groupIds = await classify(db, d.lines);
    const lines = d.lines.map((l, i) => ({ productId: l.productId, groupId: groupIds[i], qty: String(l.qty), amount: money(D(l.amount)).toString() }));

    id = await db.$transaction(async (tx) => {
      if (d.id) {
        const before = await tx.voucher.findUniqueOrThrow({ where: { id: d.id }, include: { lines: true } });
        if (before.type !== "PURCHASE" || before.status !== "ACTIVE") throw new Error("This purchase can't be edited.");
        if (before.isReturn) throw new Error("A purchase return can't be edited. Cancel it and enter the return again.");
        await assertUnlocked(fromDate(before.date), "The original purchase date");
        await assertEditable(user, fromDate(before.date));
        await tx.voucherLine.deleteMany({ where: { voucherId: d.id } });
        await tx.voucher.update({ where: { id: d.id }, data: { ...data, updatedById: user.id, lines: { create: lines } } });
        await refreshStock(tx, [...before.lines.map((l) => l.productId), ...lines.map((l) => l.productId)], minDate(fromDate(before.date), d.date));
        await audit(tx, user, "voucher", d.id, "edit", `${before.number} purchase edited`, before, { ...data, lines });
        return d.id;
      }
      if (d.clientKey) {
        const dup = await tx.voucher.findUnique({ where: { clientKey: d.clientKey } });
        if (dup) return dup.id;
      }
      const number = await nextNumber(tx, "PURCHASE");
      const v = await tx.voucher.create({ data: { ...data, number, clientKey: d.clientKey, createdById: user.id, lines: { create: lines } } });
      await refreshStock(tx, lines.map((l) => l.productId), d.date);
      await audit(tx, user, "voucher", v.id, "create", `${number} purchase ${total.toFixed(2)}`, undefined, { ...data, lines });
      return v.id;
    });
  } catch (e) {
    return { error: msg(e) };
  }
  return { goto: `/purchases/${id}?saved=1` };
}

const saleS = z.object({
  id: optId,
  clientKey: z.string().min(8).max(64).optional(),
  channel: z.enum(["RETAIL", "WHOLESALE"]),
  date: dateS,
  partyId: optId,
  note: optStr,
  discount: amountS.optional().default(0),
  freight: amountS.optional().default(0),
  lines: z
    .array(
      z.object({
        productId: idS,
        groupId: optId.optional(),
        qty: qtyS.positive("Quantity must be more than zero"),
        rate: z.coerce.number().finite().nonnegative().nullable().optional(),
        amount: amountS,
        // cost of the whole line typed at the sale (qty × cost price); null or left out = Cost pending
        cost: z.preprocess((v) => (v === "" || v === undefined ? null : v), amountS.nullable()).optional(),
      }),
    )
    .min(1, "Add at least one item"),
  payments: z.array(z.object({ accountId: idS, amount: amountS })).default([]),
});

/** Splits an invoice discount over the lines in proportion to their amounts (last line takes the rounding). */
function allocateDiscount(amounts: Decimal[], discount: Decimal) {
  const gross = amounts.reduce((a, x) => a.plus(x), D(0));
  if (discount.isZero() || gross.isZero()) return amounts.map((a) => money(a));
  let left = discount;
  return amounts.map((a, i) => {
    const cut = i === amounts.length - 1 ? left : money(discount.times(a).div(gross));
    left = left.minus(cut);
    return money(a.minus(cut));
  });
}

/** Retail sale (one sale or the whole day's sales item-wise) or wholesale invoice, with split payment. */
export async function saveSale(_: FormState, fd: FormData): Promise<FormState> {
  let id: number;
  try {
    const user = await requireEditor();
    const d = saleS.parse(parseJson(fd));
    const gross = money(d.lines.reduce((a, l) => a.plus(D(l.amount)), D(0)));
    const discount = money(D(d.discount));
    if (discount.gt(gross)) throw new Error("Discount can't be more than the total.");
    const freight = money(D(d.freight));
    const total = gross.minus(discount).plus(freight);
    const pays = d.payments.filter((p) => p.amount > 0);
    const paid = money(pays.reduce((a, p) => a.plus(D(p.amount)), D(0)));
    if (paid.gt(total)) throw new Error(`Money received (${paid.toFixed(2)}) is more than the sale total (${total.toFixed(2)}).`);
    if (new Set(pays.map((p) => p.accountId)).size !== pays.length) throw new Error("Each account can appear only once in the payment.");
    if (d.channel === "WHOLESALE" && !d.partyId) throw new Error("Choose the party for a wholesale sale.");
    if (paid.lt(total) && !d.partyId) throw new Error(`₹${total.minus(paid).toFixed(2)} is on credit, so choose the party it goes on.`);
    await assertUnlocked(d.date, "The sale date");
    await ensureStock();
    const groupIds = await classify(db, d.lines);
    const net = allocateDiscount(d.lines.map((l) => D(l.amount)), discount);
    const lines = d.lines.map((l, i) => ({ productId: l.productId, groupId: groupIds[i], qty: String(l.qty), rate: l.rate != null ? String(l.rate) : null, amount: net[i].toString(), enteredCost: l.cost != null ? money(D(l.cost)).toString() : null }));
    const payments = pays.map((p) => ({ accountId: p.accountId, amount: money(D(p.amount)).toString() }));
    const data = {
      type: "SALE" as VoucherType,
      channel: d.channel,
      date: toDate(d.date),
      partyId: d.partyId,
      accountId: null,
      amount: total.toString(),
      paidAmount: paid.toString(),
      discount: discount.toString(),
      freight: freight.toString(),
      note: d.note ?? null,
    };
    id = await db.$transaction(async (tx) => {
      if (d.id) {
        const before = await tx.voucher.findUniqueOrThrow({ where: { id: d.id }, include: { lines: true, payments: true } });
        if (before.type !== "SALE" || before.status !== "ACTIVE") throw new Error("This sale can't be edited.");
        if (before.isReturn) throw new Error("A sales return can't be edited. Cancel it and enter the return again.");
        await assertUnlocked(fromDate(before.date), "The original sale date");
        await assertEditable(user, fromDate(before.date));
        await tx.voucherLine.deleteMany({ where: { voucherId: d.id } });
        await tx.voucherPayment.deleteMany({ where: { voucherId: d.id } });
        await tx.voucher.update({ where: { id: d.id }, data: { ...data, updatedById: user.id, lines: { create: lines }, payments: { create: payments } } });
        await refreshStock(tx, [...before.lines.map((l) => l.productId), ...lines.map((l) => l.productId)], minDate(fromDate(before.date), d.date));
        if ((before.channel ?? "RETAIL") !== d.channel) await followChannel(tx, d.id, d.channel, false);
        await refitInvoice(tx, user, d.id);
        await audit(tx, user, "voucher", d.id, "edit", `${before.number} sale edited (${total.toFixed(2)})${typeNote(before.channel, d.channel)}`, before, { ...data, lines, payments });
        return d.id;
      }
      if (d.clientKey) {
        const dup = await tx.voucher.findUnique({ where: { clientKey: d.clientKey } });
        if (dup) return dup.id;
      }
      const number = await nextNumber(tx, "SALE");
      const v = await tx.voucher.create({ data: { ...data, number, clientKey: d.clientKey, createdById: user.id, lines: { create: lines }, payments: { create: payments } } });
      await refreshStock(tx, lines.map((l) => l.productId), d.date);
      await audit(tx, user, "voucher", v.id, "create", `${number} ${d.channel === "RETAIL" ? "retail" : "wholesale"} sale ${total.toFixed(2)}`, undefined, { ...data, lines, payments });
      return v.id;
    });
  } catch (e) {
    return { error: msg(e) };
  }
  return { goto: `/sales/${id}?saved=1` };
}

const valueSaleS = z.object({
  id: optId,
  clientKey: z.string().min(8).max(64).optional(),
  channel: z.enum(["RETAIL", "WHOLESALE"]),
  date: dateS,
  partyId: optId,
  saveNarration: z.boolean().optional(),
  note: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(2000, "Narration is too long (2,000 letters at most)").nullable().optional()),
  lines: z
    .array(
      z.object({
        groupId: z.preprocess((v) => (v === "" ? undefined : v), idS.optional()),
        narration: z.string().trim().max(200).default(""),
        item: optStr,
        qty: z.preprocess((v) => (v === "" || v === null || v === undefined ? null : v), qtyS.positive("Quantity must be more than zero").nullable()).optional(),
        unit: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(20).nullable()).optional(),
        rate: z.preprocess((v) => (v === "" || v === null || v === undefined ? null : v), amountS.nullable()).optional(),
        sales: posAmountS,
        // null or left out: no cost or margin typed (Cost pending)
        cost: z.preprocess((v) => (v === "" || v === undefined ? null : v), amountS.nullable()),
        saveTemplate: z.boolean().optional(),
      }),
    )
    .min(1, "Add at least one line"),
  payments: z.array(z.object({ accountId: idS, amount: amountS })).default([]),
  credit: amountS.default(0),
  freight: amountS.default(0),
});

/**
 * Value-based sale: one or more lines of group + narration + sales value + cost (no items or quantities).
 * Retail is usually the whole day's counter sales; wholesale is one customer's goods.
 * Money received goes to the accounts; credit goes on the customer's account.
 */
export async function saveValueSale(_: FormState, fd: FormData): Promise<FormState> {
  let id: number;
  try {
    const user = await requireEditor();
    const d = valueSaleS.parse(parseJson(fd));
    d.lines.forEach((l, i) => {
      if (!l.groupId) throw new Error(`Line ${i + 1}: choose the inventory group.`);
      if (l.cost != null && D(l.cost).gt(D(l.sales))) throw new Error(`Line ${i + 1}: cost (${l.cost}) is more than the sales value (${l.sales}). Check the margin.`);
      if (l.qty != null && l.rate != null && !money(D(l.qty).times(D(l.rate))).eq(money(D(l.sales))))
        throw new Error(`Line ${i + 1}: quantity × price (${money(D(l.qty).times(D(l.rate))).toFixed(2)}) doesn't match the total (${money(D(l.sales)).toFixed(2)}).`);
    });
    const freight = money(D(d.freight));
    const total = money(d.lines.reduce((a, l) => a.plus(D(l.sales)), D(0))).plus(freight);
    const pays = d.payments.filter((p) => p.amount > 0);
    if (new Set(pays.map((p) => p.accountId)).size !== pays.length) throw new Error("Each account can appear only once in the payment.");
    const paid = money(pays.reduce((a, p) => a.plus(D(p.amount)), D(0)));
    const credit = money(D(d.credit));
    const diff = total.minus(paid).minus(credit);
    if (!diff.isZero()) throw new Error(`Cash + bank + credit (${paid.plus(credit).toFixed(2)}) must equal the ${freight.isZero() ? "sales value" : "total with freight"} (${total.toFixed(2)}). Difference ${diff.toFixed(2)}.`);
    // A wholesale day-end total is the day's wholesale sales of all parties together: no party, and
    // what wasn't received with it is collected through each party's receipts.
    const wholesaleDayEnd = d.channel === "WHOLESALE" && dayEndKind(d.note) === "WHOLESALE";
    if (d.channel === "WHOLESALE" && !d.partyId && !wholesaleDayEnd) throw new Error("Choose the party for a wholesale sale.");
    if (credit.gt(0) && !d.partyId && !wholesaleDayEnd) throw new Error(`₹${credit.toFixed(2)} is on credit, so choose the party it goes on.`);
    if (wholesaleDayEnd) {
      if (d.partyId) throw new Error("A wholesale day-end total is for all parties together; leave the party empty.");
      if (d.lines.length !== 1) throw new Error("A wholesale day-end total has one line.");
      // one per date, so the day's wholesale sales are never counted twice
      const same = await db.voucher.findFirst({ where: { type: "SALE", status: "ACTIVE", channel: "WHOLESALE", date: toDate(d.date), note: { startsWith: WHOLESALE_DAY_END_NOTE }, ...(d.id ? { id: { not: d.id } } : {}), ...(d.clientKey ? { NOT: { clientKey: d.clientKey } } : {}) }, select: { number: true } });
      if (same) throw new Error(`The wholesale day-end total for ${d.date} is already saved (${same.number}). Open it and edit it instead of adding a second one.`);
    }
    await assertUnlocked(d.date, "The sale date");
    const groups = new Set((await db.productGroup.findMany({ where: { id: { in: d.lines.map((l) => l.groupId!) } }, select: { id: true } })).map((g) => g.id));
    if (d.lines.some((l) => !groups.has(l.groupId!))) throw new Error("A chosen group no longer exists.");
    // the ledger follows Retail / Wholesale; it isn't chosen on screen
    const ledger = await db.salesLedger.findFirst({ where: { active: true, channel: d.channel, groupId: null }, orderBy: { id: "asc" }, select: { id: true } });
    const lines = d.lines.map((l) => ({
      groupId: l.groupId!,
      ledgerId: ledger?.id ?? null,
      narration: l.narration,
      item: l.item ?? null,
      qty: l.qty != null ? String(l.qty) : null,
      unit: l.unit ?? null,
      rate: l.rate != null ? String(l.rate) : null,
      sales: money(D(l.sales)).toString(),
      // Without a cost the group's stock value goes down by the sales value, as it always has; the line
      // is marked so that profit reports show it as Cost pending instead of a made-up profit.
      cost: money(D(l.cost ?? l.sales)).toString(),
      costEntered: l.cost != null,
    }));
    const payments = pays.map((p) => ({ accountId: p.accountId, amount: money(D(p.amount)).toString() }));
    const data = {
      type: "SALE" as VoucherType,
      channel: d.channel,
      date: toDate(d.date),
      partyId: d.partyId,
      accountId: null,
      amount: total.toString(),
      paidAmount: paid.toString(),
      discount: "0",
      freight: freight.toString(),
      note: d.note ?? null,
    };
    id = await db.$transaction(async (tx) => {
      // narrations: count uses of saved ones (most used come first), save new ones when asked
      const texts = [...new Set(d.lines.map((l) => l.narration).filter(Boolean))];
      if (texts.length) {
        const known = await tx.narrationTemplate.findMany({ where: { text: { in: texts, mode: "insensitive" } }, select: { id: true, text: true } });
        if (known.length) await tx.narrationTemplate.updateMany({ where: { id: { in: known.map((k) => k.id) } }, data: { useCount: { increment: 1 } } });
        const knownT = new Set(known.map((k) => k.text.toLowerCase()));
        for (const l of d.lines)
          if (l.saveTemplate && l.narration && !knownT.has(l.narration.toLowerCase())) {
            await tx.narrationTemplate.create({ data: { text: l.narration, groupId: l.groupId, useCount: 1 } });
            knownT.add(l.narration.toLowerCase());
          }
      }
      // the narration box of the whole sale: count a saved one, or save it when asked
      if (d.note && d.note.length <= 200) {
        const t = await tx.narrationTemplate.findFirst({ where: { text: { equals: d.note, mode: "insensitive" } }, select: { id: true } });
        if (t) await tx.narrationTemplate.update({ where: { id: t.id }, data: { useCount: { increment: 1 } } });
        else if (d.saveNarration) await tx.narrationTemplate.create({ data: { text: d.note, channel: d.channel, useCount: 1 } });
      }
      if (d.id) {
        const before = await tx.voucher.findUniqueOrThrow({ where: { id: d.id }, include: { valueLines: true, lines: true, payments: true } });
        if (before.type !== "SALE" || before.status !== "ACTIVE") throw new Error("This sale can't be edited.");
        if (before.isReturn) throw new Error("A sales return can't be edited. Cancel it and enter the return again.");
        if (before.lines.length) throw new Error("This sale was entered item by item; edit it on the item-wise screen.");
        if (dayEndKind(before.note) && (before.channel ?? "RETAIL") !== d.channel) throw new Error("A day-end total keeps its sale type. Enter it again as the other type and cancel this one.");
        await assertUnlocked(fromDate(before.date), "The original sale date");
        await assertEditable(user, fromDate(before.date));
        await tx.saleValueLine.deleteMany({ where: { voucherId: d.id } });
        await tx.voucherPayment.deleteMany({ where: { voucherId: d.id } });
        await tx.voucher.update({ where: { id: d.id }, data: { ...data, updatedById: user.id, valueLines: { create: lines }, payments: { create: payments } } });
        if ((before.channel ?? "RETAIL") !== d.channel) await followChannel(tx, d.id, d.channel, false);
        await refitInvoice(tx, user, d.id);
        await audit(tx, user, "voucher", d.id, "edit", `${before.number} sale edited (${total.toFixed(2)})${typeNote(before.channel, d.channel)}`, before, { ...data, valueLines: lines, payments });
        return d.id;
      }
      if (d.clientKey) {
        const dup = await tx.voucher.findUnique({ where: { clientKey: d.clientKey } });
        if (dup) return dup.id;
      }
      const number = await nextNumber(tx, "SALE");
      const v = await tx.voucher.create({ data: { ...data, number, clientKey: d.clientKey, createdById: user.id, valueLines: { create: lines }, payments: { create: payments } } });
      await audit(tx, user, "voucher", v.id, "create", `${number} ${d.channel === "RETAIL" ? "retail" : "wholesale"} sale ${total.toFixed(2)}`, undefined, { ...data, valueLines: lines, payments });
      return v.id;
    });
  } catch (e) {
    return { error: msg(e) };
  }
  return { goto: `/sales/${id}?saved=1` };
}

/**
 * Changes only a sale's type, Retail ↔ Wholesale (the app's "Change sale type"; the portal's Edit
 * sale screen has the same choice). Everything else on the sale stays as it is.
 */
export async function setSaleChannel(_: FormState, fd: FormData): Promise<FormState> {
  let label = "";
  try {
    const user = await requireEditor();
    const d = z.object({ id: idS, channel: z.enum(["RETAIL", "WHOLESALE"]) }).parse(parseJson(fd));
    label = channelLabel(d.channel);
    await db.$transaction(async (tx) => {
      const v = await tx.voucher.findUnique({ where: { id: d.id }, select: { id: true, number: true, type: true, status: true, isReturn: true, channel: true, partyId: true, date: true, note: true } });
      if (!v || v.type !== "SALE") throw new Error("That sale was not found.");
      if (v.status !== "ACTIVE") throw new Error(`${v.number} is cancelled; its type can't be changed.`);
      if (v.isReturn) throw new Error("A sales return takes its type from its sale. Change the type on the sale.");
      if (dayEndKind(v.note)) throw new Error("A day-end total keeps its sale type. Enter it again as the other type and cancel this one.");
      if ((v.channel ?? "RETAIL") === d.channel) return;
      if (d.channel === "WHOLESALE" && !v.partyId) throw new Error("A wholesale sale needs a party. Edit the sale in the web portal, choose the party and change the type there.");
      await assertUnlocked(fromDate(v.date), "The sale date");
      await assertEditable(user, fromDate(v.date));
      await tx.voucher.update({ where: { id: v.id }, data: { channel: d.channel, updatedById: user.id } });
      const returns = await followChannel(tx, v.id, d.channel, true);
      await audit(tx, user, "voucher", v.id, "edit", `${v.number} sale type changed${typeNote(v.channel, d.channel)}`, { channel: v.channel ?? "RETAIL" }, { channel: d.channel, ...(returns ? { returnsUpdated: returns } : {}) });
    });
  } catch (e) {
    return { error: msg(e) };
  }
  return { ok: `Sale type is now ${label}.` };
}

// ---------- Sales returns and purchase returns ----------
//
// A return is saved as a SALE or PURCHASE with every quantity and amount negative (numbered SR- / PR-,
// isReturn = true). Stock, the party's account, cash & bank, day totals and every report add entries
// up, so a return nets off by itself:
//   sales return:    goods come back into stock, sales and profit go down, the customer owes less;
//                    money refunded is a negative receipt at the sale (cash / bank goes down)
//   purchase return: goods go back out of stock at the price bought, we owe the supplier less;
//                    money refunded by the supplier is a negative payment (cash / bank goes up)
// A return made from a sale or purchase (returnOfId) takes its party, sale type and prices from it,
// and can't return more than is left on it after earlier returns.

const returnS = z.object({
  clientKey: z.string().min(8).max(64).optional(),
  kind: z.enum(["SALE", "PURCHASE"]),
  returnOfId: optId.optional(),
  date: dateS,
  channel: z.enum(["RETAIL", "WHOLESALE"]).optional(),
  partyId: optId.optional(),
  note: optStr,
  // item lines: quantity returned (positive) and the price per unit. Prices on a linked return come
  // from the original lines and anything typed is ignored.
  lines: z
    .array(
      z.object({
        productId: idS,
        qty: qtyS.positive("Quantity returned must be more than zero"),
        rate: z.coerce.number().finite().nonnegative().optional().default(0),
        // sales returns made without a sale: cost of the goods returned (optional, as on a sale)
        cost: z.preprocess((v) => (v === "" || v === undefined ? null : v), amountS.nullable()).optional(),
      }),
    )
    .default([]),
  // sales returns from a sale entered by value: amount returned on each of its value lines
  valueLines: z.array(z.object({ lineId: idS, amount: posAmountS })).default([]),
  // money given back now (sales return) or received back now (purchase return); the rest is taken
  // off the party's account
  refund: amountS.default(0),
  accountId: optId.optional(),
});

export async function saveReturn(_: FormState, fd: FormData): Promise<FormState> {
  let id: number;
  let sale = true;
  try {
    const user = await requireEditor();
    const d = returnS.parse(parseJson(fd));
    sale = d.kind === "SALE";
    const what = sale ? "sales return" : "purchase return";
    if (!d.lines.length && !d.valueLines.length) throw new Error("Add at least one item to return.");
    if (!sale && d.valueLines.length) throw new Error("A purchase return lists items only.");
    if (new Set(d.lines.map((l) => l.productId)).size !== d.lines.length) throw new Error("Each item can be listed only once on a return.");
    await assertUnlocked(d.date, "The return date");
    await ensureStock();

    let partyId = d.partyId ?? null;
    let channel: "RETAIL" | "WHOLESALE" | null = sale ? d.channel ?? "RETAIL" : null;
    type ILine = { productId: number; groupId: number | null; qty: string; rate: string | null; amount: string; enteredCost: string | null };
    type VLine = { groupId: number; ledgerId: number | null; narration: string; item: string | null; returnOfLineId: number; qty: string | null; unit: string | null; rate: string | null; sales: string; cost: string; costEntered: boolean };
    let lines: ILine[] = [];
    let valueLines: VLine[] = [];
    let of: { id: number; number: string } | null = null;

    if (d.returnOfId) {
      const r = await returnableOf(db, d.returnOfId);
      const o = r?.voucher;
      if (!r || !o || o.type !== d.kind) throw new Error(`The ${sale ? "sale" : "purchase"} to return from was not found.`);
      if (o.status !== "ACTIVE") throw new Error(`${o.number} is cancelled; nothing can be returned from it.`);
      if (o.isReturn) throw new Error(`${o.number} is itself a return.`);
      if (d.date < fromDate(o.date)) throw new Error(`The return date can't be before ${o.number}'s date (${fromDate(o.date)}).`);
      of = { id: o.id, number: o.number };
      partyId = o.partyId;
      channel = sale ? o.channel ?? "RETAIL" : null;
      const by = new Map(r.items.map((it) => [it.productId, it]));
      const names = new Map((await db.product.findMany({ where: { id: { in: d.lines.map((l) => l.productId) } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
      lines = d.lines.map((l) => {
        const it = by.get(l.productId);
        const name = names.get(l.productId) ?? "An item";
        if (!it) throw new Error(`${name} is not on ${o.number}.`);
        const q = D(l.qty);
        if (q.gt(it.leftQty)) throw new Error(it.leftQty.isZero() ? `${name} on ${o.number} has already been returned in full.` : `Only ${it.leftQty.toString()} of ${name} is left to return on ${o.number}.`);
        // the price actually charged (after any invoice discount); the last of a line takes what is left, so no paisa is lost
        const amount = q.eq(it.leftQty) ? money(it.leftAmount) : money(it.amount.times(q).div(it.qty));
        const cost = it.cost == null ? null : money(it.cost.times(q).div(it.qty));
        return { productId: l.productId, groupId: it.groupId, qty: q.neg().toString(), rate: money(amount.div(q)).toString(), amount: amount.neg().toString(), enteredCost: cost == null ? null : cost.neg().toString() };
      });
      const vby = new Map(r.values.map((x) => [x.line.id, x]));
      valueLines = d.valueLines.map((v) => {
        const x = vby.get(v.lineId);
        if (!x) throw new Error(`That line is not on ${o.number}.`);
        const amt = money(D(v.amount));
        if (amt.gt(x.left)) throw new Error(`Only ${x.left.toFixed(2)} is left to return on "${x.line.item || x.line.narration}".`);
        const share = D(x.line.sales).isZero() ? D(0) : amt.div(D(x.line.sales));
        const qty = x.line.qty != null && x.line.rate != null && D(x.line.rate).gt(0) ? amt.div(D(x.line.rate)).toDecimalPlaces(3) : null;
        return {
          groupId: x.line.groupId,
          ledgerId: x.line.ledgerId,
          narration: x.line.narration,
          item: x.line.item,
          returnOfLineId: x.line.id,
          qty: qty ? qty.neg().toString() : null,
          unit: x.line.unit,
          rate: qty ? x.line.rate!.toString() : null,
          sales: amt.neg().toString(),
          cost: money(D(x.line.cost).times(share)).neg().toString(),
          costEntered: x.line.costEntered,
        };
      });
    } else {
      if (d.valueLines.length) throw new Error("Value lines can be returned only from their sale.");
      const groupIds = await classify(db, d.lines);
      lines = d.lines.map((l, i) => {
        const amount = money(D(l.qty).times(D(l.rate)));
        if (sale && l.cost != null && D(l.cost).lt(0)) throw new Error("Cost can't be below zero.");
        return { productId: l.productId, groupId: groupIds[i], qty: D(l.qty).neg().toString(), rate: String(l.rate), amount: amount.neg().toString(), enteredCost: sale && l.cost != null ? money(D(l.cost)).neg().toString() : null };
      });
    }

    const total = money([...lines.map((l) => D(l.amount)), ...valueLines.map((l) => D(l.sales))].reduce((a, x) => a.plus(x), D(0))).neg();
    const refund = money(D(d.refund));
    if (total.lte(0)) throw new Error("The return total must be more than zero.");
    if (refund.gt(total)) throw new Error(`The refund (${refund.toFixed(2)}) can't be more than the return total (${total.toFixed(2)}).`);
    if (refund.gt(0) && !d.accountId) throw new Error(sale ? "Choose where the refund is paid from (cash or bank)." : "Choose where the refund was received (cash or bank).");
    if (refund.lt(total) && !partyId) throw new Error(`₹${total.minus(refund).toFixed(2)} is not refunded, so choose the party whose account it comes off. Without a party, refund it in full.`);
    if (partyId) {
      const p = await db.party.findUnique({ where: { id: partyId }, select: { id: true } });
      if (!p) throw new Error("That party no longer exists.");
    }

    const data = {
      type: d.kind as VoucherType,
      isReturn: true,
      returnOfId: of?.id ?? null,
      channel,
      date: toDate(d.date),
      partyId,
      // sales: refunds are on VoucherPayment; purchases: on the voucher's own account
      accountId: !sale && refund.gt(0) ? d.accountId! : null,
      amount: total.neg().toString(),
      paidAmount: refund.neg().toString(),
      discount: "0",
      note: d.note ?? null,
    };
    const payments = sale && refund.gt(0) ? [{ accountId: d.accountId!, amount: refund.neg().toString() }] : [];

    id = await db.$transaction(async (tx) => {
      if (d.clientKey) {
        const dup = await tx.voucher.findUnique({ where: { clientKey: d.clientKey } });
        if (dup) return dup.id;
      }
      if (of) {
        // a second return saved at the same moment must not take back more than was sold
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${7300000 + of.id})`;
        const again = await returnableOf(tx, of.id);
        for (const l of lines) {
          const it = again?.items.find((x) => x.productId === l.productId);
          if (!it || D(l.qty).neg().gt(it.leftQty)) throw new Error(`Some of these items were returned meanwhile on ${of.number}. Open it again.`);
        }
      }
      const number = await nextNumber(tx, d.kind, true);
      const v = await tx.voucher.create({ data: { ...data, number, clientKey: d.clientKey, createdById: user.id, lines: { create: lines }, valueLines: { create: valueLines }, payments: { create: payments } } });
      if (lines.length) await refreshStock(tx, lines.map((l) => l.productId), d.date);
      if (of && sale) await refitInvoice(tx, user, of.id);
      await audit(tx, user, "voucher", v.id, "create", `${number} ${what} ${total.toFixed(2)}${of ? ` against ${of.number}` : ""}`, undefined, { ...data, lines, valueLines, payments });
      return v.id;
    });
  } catch (e) {
    return { error: msg(e) };
  }
  return { goto: `/${sale ? "sales" : "purchases"}/${id}?saved=1` };
}

// ---------- Narrations, sales ledgers, group stock counts (Settings / Stock) ----------

const channelOpt = z.preprocess((v) => (v === "" || v === null || v === undefined ? null : v), z.enum(["RETAIL", "WHOLESALE"]).nullable());

export async function saveNarration(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    const d = z.object({ id: optId, text: z.string().trim().min(1, "Type the narration").max(200), groupId: optId, channel: channelOpt, active: z.boolean() }).parse({
      id: fd.get("id"),
      text: fd.get("text"),
      groupId: fd.get("groupId"),
      channel: fd.get("channel"),
      active: fd.get("hasActive") ? fd.get("active") === "on" : true,
    });
    await db.$transaction(async (tx) => {
      const data = { text: d.text, groupId: d.groupId, channel: d.channel, active: d.active };
      if (d.id) {
        const before = await tx.narrationTemplate.findUniqueOrThrow({ where: { id: d.id } });
        await tx.narrationTemplate.update({ where: { id: d.id }, data });
        await audit(tx, user, "narration", d.id, "edit", `Narration "${d.text}" changed`, before, data);
      } else {
        const n = await tx.narrationTemplate.create({ data });
        await audit(tx, user, "narration", n.id, "create", `Narration "${d.text}" added`, undefined, data);
      }
    });
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  return { ok: "Saved." };
}

export async function saveLedger(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    const d = z.object({ id: optId, name: z.string().trim().min(1, "Type the ledger name").max(80), groupId: optId, channel: channelOpt, active: z.boolean() }).parse({
      id: fd.get("id"),
      name: fd.get("name"),
      groupId: fd.get("groupId"),
      channel: fd.get("channel"),
      active: fd.get("hasActive") ? fd.get("active") === "on" : true,
    });
    await db.$transaction(async (tx) => {
      const data = { name: d.name, groupId: d.groupId, channel: d.channel, active: d.active };
      if (d.id) {
        const before = await tx.salesLedger.findUniqueOrThrow({ where: { id: d.id } });
        await tx.salesLedger.update({ where: { id: d.id }, data });
        await audit(tx, user, "ledger", d.id, "edit", `Sales ledger "${d.name}" changed`, before, data);
      } else {
        const n = await tx.salesLedger.create({ data });
        await audit(tx, user, "ledger", n.id, "create", `Sales ledger "${d.name}" added`, undefined, data);
      }
    });
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  return { ok: "Saved." };
}

/** Physically counted stock value of a group on a date. Later stock values start from this figure. */
export async function saveGroupCount(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireEditor();
    const d = z.object({ groupId: idS, date: dateS, value: amountS, note: optStr }).parse({ groupId: fd.get("groupId"), date: fd.get("date"), value: fd.get("value"), note: fd.get("note") });
    if (d.date > todayStr()) throw new Error("The count date can't be in the future.");
    await db.$transaction(async (tx) => {
      const g = await tx.productGroup.findUniqueOrThrow({ where: { id: d.groupId } });
      const c = await tx.groupStockCount.create({ data: { groupId: d.groupId, date: toDate(d.date), value: money(D(d.value)).toString(), note: d.note ?? null, createdById: user.id } });
      await audit(tx, user, "stockcount", c.id, "create", `Stock count ${g.name} on ${d.date}: ${money(D(d.value)).toFixed(2)}`, undefined, d);
    });
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  return { ok: "Stock count saved." };
}

export async function deleteGroupCount(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    const id = idS.parse(fd.get("id"));
    await db.$transaction(async (tx) => {
      const c = await tx.groupStockCount.findUniqueOrThrow({ where: { id }, include: { group: { select: { name: true } } } });
      await tx.groupStockCount.delete({ where: { id } });
      await audit(tx, user, "stockcount", id, "delete", `Stock count ${c.group.name} on ${fromDate(c.date)} removed`, c);
    });
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  return { ok: "Removed." };
}

const settleS = z.array(z.object({ saleId: idS, amount: amountS })).max(500);

const moneyS = z.object({
  id: optId,
  clientKey: z.string().min(8).max(64).optional(),
  type: z.enum(["RECEIPT", "PAYMENT", "EXPENSE", "TRANSFER"]),
  date: dateS,
  partyId: optId,
  accountId: idS,
  toAccountId: optId,
  expenseCategoryId: optId,
  amount: posAmountS,
  note: optStr,
  // receipts: the invoices this money is for. Left out: nothing on a new receipt, unchanged on an edit.
  settle: settleS.optional(),
});

export async function saveMoney(_: FormState, fd: FormData): Promise<FormState> {
  let path: string;
  try {
    const user = await requireEditor();
    const d = moneyS.parse(parseJson(fd));
    if ((d.type === "RECEIPT" || d.type === "PAYMENT") && !d.partyId) throw new Error("Choose the party.");
    if (d.type === "EXPENSE" && !d.expenseCategoryId) throw new Error("Choose an expense category.");
    if (d.type === "TRANSFER" && (!d.toAccountId || d.toAccountId === d.accountId)) throw new Error("Choose two different accounts.");
    await assertEditable(user, d.date);
    const data = {
      type: d.type as VoucherType,
      date: toDate(d.date),
      partyId: d.type === "RECEIPT" || d.type === "PAYMENT" ? d.partyId : null,
      accountId: d.accountId,
      toAccountId: d.type === "TRANSFER" ? d.toAccountId : null,
      expenseCategoryId: d.type === "EXPENSE" ? d.expenseCategoryId : null,
      amount: money(D(d.amount)).toString(),
      note: d.note ?? null,
    };
    const id = await db.$transaction(async (tx) => {
      if (d.id) {
        const before = await tx.voucher.findUniqueOrThrow({ where: { id: d.id } });
        if (before.type !== d.type || before.status !== "ACTIVE") throw new Error("This entry can't be edited.");
        await assertEditable(user, fromDate(before.date));
        await tx.voucher.update({ where: { id: d.id }, data: { ...data, updatedById: user.id } });
        await audit(tx, user, "voucher", d.id, "edit", `${before.number} edited`, before, data);
        if (d.type === "RECEIPT") await setSettlements(tx, user, d.id, d.settle ?? (before.partyId === d.partyId ? undefined : []));
        return d.id;
      }
      if (d.clientKey) {
        const dup = await tx.voucher.findUnique({ where: { clientKey: d.clientKey } });
        if (dup) return dup.id;
      }
      const number = await nextNumber(tx, d.type);
      const v = await tx.voucher.create({ data: { ...data, number, clientKey: d.clientKey, createdById: user.id } });
      await audit(tx, user, "voucher", v.id, "create", `${number} ${d.type.toLowerCase()} ${data.amount}`, undefined, data);
      if (d.type === "RECEIPT" && d.settle?.length) await setSettlements(tx, user, v.id, d.settle);
      return v.id;
    });
    path = d.type === "EXPENSE" ? `/expenses/${id}` : d.type === "TRANSFER" ? `/accounts/transfer/${id}` : `/money/${id}`;
  } catch (e) {
    return { error: msg(e) };
  }
  return { goto: path + "?saved=1" };
}

/**
 * Changes only which invoices a receipt was for (the receipt's page, portal and app). No money moves,
 * so it is allowed on older receipts too; every change is in the History.
 */
export async function settleReceipt(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireEditor();
    const d = z.object({ id: idS, settle: settleS }).parse(parseJson(fd));
    await db.$transaction((tx) => setSettlements(tx, user, d.id, d.settle));
  } catch (e) {
    return { error: msg(e) };
  }
  return { ok: "Invoices saved." };
}

/** Matches money already received to unpaid invoices, oldest first: one party, or (owner) every party. */
export async function matchReceipts(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireEditor();
    const partyId = optId.parse(fd.get("partyId"));
    if (!partyId && user.role !== "OWNER") throw new Error("Only the owner can do this for every party.");
    const r = await db.$transaction((tx) => settleOldestFirst(tx, user, partyId), { timeout: 60000 });
    if (!r.receipts) return { ok: "Nothing to match: no receipt has money left for an unpaid invoice." };
    return { ok: `${r.amount.toFixed(2)} from ${r.receipts} receipt${r.receipts === 1 ? "" : "s"} matched to ${r.invoices} invoice${r.invoices === 1 ? "" : "s"}.` };
  } catch (e) {
    return { error: msg(e) };
  }
}

/**
 * Old invoices whose money came before invoice-wise settlement: the owner marks them as received, or due
 * again (data: { ids, reopen }). Nothing is written in receipts, cash, bank or the party's account.
 */
export async function markInvoicesReceived(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    const d = z.object({ ids: z.array(idS).min(1, "Tick at least one invoice.").max(20000), reopen: z.boolean().default(false) }).parse(parseJson(fd));
    const many = (n: number) => `${n} invoice${n === 1 ? "" : "s"}`;
    if (d.reopen) {
      const r = await db.$transaction((tx) => reopenInvoices(tx, user, d.ids), { timeout: 60000 });
      return { ok: `${many(r.invoices)} reopened.` };
    }
    const r = await db.$transaction((tx) => closeInvoices(tx, user, d.ids), { timeout: 60000 });
    return { ok: r.invoices ? `${many(r.invoices)} closed as received (${r.amount.toFixed(2)}).` : "Nothing to close: they are already paid." };
  } catch (e) {
    return { error: msg(e) };
  }
}

const adjS = z.object({
  id: optId,
  clientKey: z.string().min(8).max(64).optional(),
  type: z.enum(["ADJUSTMENT", "OPENING_STOCK"]),
  date: dateS,
  note: optStr,
  lines: z.array(lineS).min(1, "Add at least one product"),
});

export async function saveAdjustment(_: FormState, fd: FormData): Promise<FormState> {
  let id: number;
  try {
    const user = await requireEditor();
    const d = adjS.parse(parseJson(fd));
    if (d.type === "OPENING_STOCK" && user.role !== "OWNER") throw new Error("Only the owner can enter opening stock.");
    for (const l of d.lines) {
      if (D(l.qty).isZero()) throw new Error("Quantity can't be zero.");
      if (d.type === "ADJUSTMENT" && !l.reason) throw new Error("Give a reason for each adjustment.");
      if (d.type === "OPENING_STOCK" && D(l.qty).isNegative()) throw new Error("Opening quantity must be positive.");
    }
    await assertUnlocked(d.date, "The adjustment date");
    await ensureStock();
    const groupIds = await classify(db, d.lines);
    const lines = d.lines.map((l, i) => ({
      productId: l.productId,
      groupId: groupIds[i],
      qty: String(l.qty),
      amount: d.type === "OPENING_STOCK" ? money(D(l.amount)).toString() : "0",
      reason: l.reason ?? null,
    }));
    const data = { type: d.type as VoucherType, date: toDate(d.date), note: d.note ?? null };
    id = await db.$transaction(async (tx) => {
      if (d.id) {
        const before = await tx.voucher.findUniqueOrThrow({ where: { id: d.id }, include: { lines: true } });
        if (before.status !== "ACTIVE") throw new Error("This entry can't be edited.");
        await assertUnlocked(fromDate(before.date), "The original date");
        await assertEditable(user, fromDate(before.date));
        await tx.voucherLine.deleteMany({ where: { voucherId: d.id } });
        await tx.voucher.update({ where: { id: d.id }, data: { ...data, updatedById: user.id, lines: { create: lines } } });
        await refreshStock(tx, [...before.lines.map((l) => l.productId), ...lines.map((l) => l.productId)], minDate(fromDate(before.date), d.date));
        await audit(tx, user, "voucher", d.id, "edit", `${before.number} edited`, before, { ...data, lines });
        return d.id;
      }
      if (d.clientKey) {
        const dup = await tx.voucher.findUnique({ where: { clientKey: d.clientKey } });
        if (dup) return dup.id;
      }
      const number = await nextNumber(tx, d.type);
      const v = await tx.voucher.create({ data: { ...data, number, clientKey: d.clientKey, createdById: user.id, lines: { create: lines } } });
      await refreshStock(tx, lines.map((l) => l.productId), d.date);
      await audit(tx, user, "voucher", v.id, "create", `${number} ${d.type === "OPENING_STOCK" ? "opening stock" : "stock adjustment"}`, undefined, { ...data, lines });
      return v.id;
    });
  } catch (e) {
    return { error: msg(e) };
  }
  return { goto: `/stock/adjust/${id}?saved=1` };
}

export async function cancelVoucher(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireEditor();
    const id = idS.parse(fd.get("id"));
    const reason = z.string().trim().min(3, "Give a reason for cancelling").max(300).parse(fd.get("reason"));
    await ensureStock();
    await db.$transaction(async (tx) => {
      const v = await tx.voucher.findUniqueOrThrow({ where: { id }, include: { lines: { select: { productId: true } } } });
      if (v.status === "CANCELLED") throw new Error("Already cancelled.");
      const rets = await tx.voucher.findMany({ where: { returnOfId: id, status: "ACTIVE" }, select: { number: true } });
      if (rets.length) throw new Error(`Goods were returned from this entry (${rets.map((r) => r.number).join(", ")}). Cancel ${rets.length === 1 ? "that return" : "those returns"} first.`);
      if (user.role !== "OWNER") throw new Error("Only the owner can cancel entries.");
      if (["SALE", "PURCHASE", "ADJUSTMENT", "OPENING_STOCK"].includes(v.type)) await assertUnlocked(fromDate(v.date), "This entry's date");
      await tx.voucher.update({ where: { id }, data: { status: "CANCELLED", cancelReason: reason, updatedById: user.id } });
      if (v.lines.length) await refreshStock(tx, v.lines.map((l) => l.productId), fromDate(v.date));
      await audit(tx, user, "voucher", id, "cancel", `${v.number} cancelled: ${reason}`, v);
      if (v.type === "SALE" && !v.isReturn) await refitInvoice(tx, user, id);
    });
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  return { ok: "Cancelled. Balances and stock no longer include this entry." };
}

// ---------- Daily closing ----------

const closingS = z.object({
  date: dateS,
  holiday: z.boolean().default(false),
  note: optStr,
  lines: z.array(
    z.object({
      productId: idS,
      groupId: optId.optional(),
      channel: z.enum(["RETAIL", "WHOLESALE"]),
      qty: qtyS.positive("Sold qty must be more than zero"),
      inputMode: z.enum(["SALES", "PROFIT", "MARGIN_PCT", "MARKUP_PCT"]),
      inputValue: z.coerce.number().finite(),
    }),
  ),
  receipts: z.array(z.object({ accountId: idS, amount: amountS })),
  credits: z.array(z.object({ partyId: idS, amount: posAmountS })),
});

async function writeClosing(user: CurrentUser, d: z.infer<typeof closingS>) {
  for (const l of d.lines) {
    if (l.inputMode === "MARGIN_PCT" && l.inputValue >= 100) throw new Error("Margin % must be below 100.");
    if (l.inputMode === "SALES" && l.inputValue < 0) throw new Error("Sales amount can't be negative.");
  }
  await ensureStock();
  const groupIds = await classify(db, d.lines);
  await db.$transaction(async (tx) => {
    let c = await tx.dayClosing.findUnique({ where: { date: toDate(d.date) } });
    if (c?.status === "CLOSED") throw new Error("This day is closed. The owner must reopen it to make changes.");
    if (!c) {
      if (await isDateLocked(d.date, tx)) throw new Error("A later day is already closed. The owner must reopen this date first.");
      c = await tx.dayClosing.create({ data: { date: toDate(d.date) } });
    }
    const before = await tx.dayClosing.findUnique({ where: { id: c.id }, include: { saleLines: true, receipts: true, credits: true } });
    await tx.saleLine.deleteMany({ where: { dayClosingId: c.id } });
    await tx.dayReceipt.deleteMany({ where: { dayClosingId: c.id } });
    await tx.dayCredit.deleteMany({ where: { dayClosingId: c.id } });
    await tx.dayClosing.update({
      where: { id: c.id },
      data: {
        holiday: d.holiday,
        note: d.note ?? null,
        saleLines: {
          create: d.lines.map((l, i) => ({ productId: l.productId, groupId: groupIds[i], channel: l.channel, qty: String(l.qty), inputMode: l.inputMode, inputValue: String(l.inputValue) })),
        },
        receipts: { create: d.receipts.filter((r) => r.amount > 0).map((r) => ({ accountId: r.accountId, amount: money(D(r.amount)).toString() })) },
        credits: { create: d.credits.map((r) => ({ partyId: r.partyId, amount: money(D(r.amount)).toString() })) },
      },
    });
    await refreshStock(tx, [...(before?.saleLines ?? []).map((l) => l.productId), ...d.lines.map((l) => l.productId)], d.date);
    await audit(tx, user, "day", c.id, "edit", `Day ${d.date} saved (${d.lines.length} sale lines)`, before, d);
  });
}

export async function saveClosing(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireEditor();
    const d = closingS.parse(parseJson(fd));
    await writeClosing(user, d);
    const close = fd.get("intent") === "close";
    if (close) {
      const changes = await closeDayInternal(user, d.date);
      refresh();
      return { ok: `Day ${d.date} closed.` + (changes.length ? " Later days recalculated: " + changes.join("; ") : "") };
    }
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  return { ok: "Saved. The day is still open." };
}

async function closeDayInternal(user: CurrentUser, date: string) {
  const changes: string[] = [];
  await db.$transaction(
    async (tx) => {
      const c = await tx.dayClosing.findUniqueOrThrow({ where: { date: toDate(date) } });
      if (c.status === "CLOSED") throw new Error("Already closed.");
      const openBefore = await tx.dayClosing.findFirst({ where: { date: { lt: toDate(date) }, status: "OPEN" }, orderBy: { date: "asc" } });
      if (openBefore) throw new Error(`Close ${fromDate(openBefore.date)} first. Days are closed in order.`);
      const view = await closingView(date, tx);
      if (!view.unsettled.isZero())
        throw new Error(
          `Money received (${view.received.toFixed(2)}) plus customer credit (${view.credit.toFixed(2)}) must equal sales (${view.totals.all.sales.toFixed(2)}). Difference: ${view.unsettled.toFixed(2)}.`,
        );
      await tx.dayClosing.update({ where: { id: c.id }, data: { status: "CLOSED", closedById: user.id, closedAt: new Date(), snapshot: snapshotOf(view) } });
      await audit(tx, user, "day", c.id, "close", `Day ${date} closed: sales ${view.totals.all.sales.toFixed(2)}, profit ${view.totals.all.profit.toFixed(2)}`);

      // A corrected day changes the figures of every later closed day: refresh and record the differences.
      const later = await tx.dayClosing.findMany({ where: { date: { gt: toDate(date) }, status: "CLOSED" }, orderBy: { date: "asc" } });
      for (const l of later) {
        const ld = fromDate(l.date);
        const nv = snapshotOf(await closingView(ld, tx));
        const old = (l.snapshot ?? {}) as Partial<ReturnType<typeof snapshotOf>>;
        const diffs: string[] = [];
        if (old.profit !== nv.profit) diffs.push(`profit ${old.profit ?? "-"} → ${nv.profit}`);
        if (old.stockValue !== nv.stockValue) diffs.push(`stock value ${old.stockValue ?? "-"} → ${nv.stockValue}`);
        if (diffs.length) {
          changes.push(`${ld}: ${diffs.join(", ")}`);
          await tx.dayClosing.update({ where: { id: l.id }, data: { snapshot: nv } });
          await audit(tx, user, "day", l.id, "edit", `Day ${ld} recalculated after correcting ${date}: ${diffs.join(", ")}`, old, nv);
        }
      }
    },
    { timeout: 30000 },
  );
  return changes;
}

export async function reopenDay(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    const date = dateS.parse(fd.get("date"));
    const reason = z.string().trim().min(3, "Give a reason for reopening").parse(fd.get("reason"));
    await db.$transaction(async (tx) => {
      const c = await tx.dayClosing.findUnique({ where: { date: toDate(date) } });
      if (c && c.status === "OPEN") throw new Error("This day is already open.");
      const row = c
        ? await tx.dayClosing.update({ where: { id: c.id }, data: { status: "OPEN" } })
        : await tx.dayClosing.create({ data: { date: toDate(date), status: "OPEN" } });
      await audit(tx, user, "day", row.id, "reopen", `Day ${date} reopened: ${reason}`);
    });
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  return { ok: "Day reopened. Make your corrections, then close it again." };
}

// ---------- Shop profile (business details and logo on every PDF) ----------

export async function saveShopProfile(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    const { PROFILE_FIELDS } = await import("./pdf/profile");
    const text = (max: number) => z.string().trim().max(max).default("");
    const d = z
      .object({
        shopName: z.string().trim().min(1, "Enter the shop name").max(80),
        shopAddress: text(300),
        shopPhone: text(40),
        shopWhatsapp: text(40),
        shopEmail: z.union([z.literal(""), z.string().trim().email("Enter a valid email address").max(120)]).default(""),
        shopWebsite: text(120),
        shopGst: text(20),
        shopOther: text(300),
        shopFooter: text(1000),
      })
      .parse(Object.fromEntries([...fd].filter(([k]) => k === "shopName" || k in PROFILE_FIELDS).map(([k, v]) => [k, typeof v === "string" ? v.trim() : ""])));
    await db.$transaction(async (tx) => {
      for (const [key, value] of Object.entries(d)) await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
      await audit(tx, user, "settings", 0, "edit", "Shop profile updated", undefined, d);
    });
  } catch (e) {
    return { error: msg(e) };
  }
  return { ok: "Shop profile saved. New PDFs will use these details." };
}

export async function saveShopLogo(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    const { LOGO_KEY, LOGO_MAX_BYTES, imageType } = await import("./pdf/profile");
    if (fd.get("remove") === "1") {
      await db.$transaction(async (tx) => {
        await tx.setting.deleteMany({ where: { key: LOGO_KEY } });
        await audit(tx, user, "settings", 0, "edit", "Shop logo removed (PDFs use the default logo)");
      });
      return { ok: "Logo removed. PDFs will use the default Husaini Shop logo." };
    }
    const file = fd.get("logo");
    if (!(file instanceof File) || file.size === 0) throw new Error("Choose a logo image (PNG or JPG).");
    if (file.size > LOGO_MAX_BYTES) throw new Error("The logo must be 1 MB or smaller.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const type = imageType(bytes);
    if (!type) throw new Error("The logo must be a PNG or JPG image.");
    const value = `data:image/${type === "png" ? "png" : "jpeg"};base64,${Buffer.from(bytes).toString("base64")}`;
    await db.$transaction(async (tx) => {
      await tx.setting.upsert({ where: { key: LOGO_KEY }, create: { key: LOGO_KEY, value }, update: { value } });
      await audit(tx, user, "settings", 0, "edit", `Shop logo uploaded (${Math.round(file.size / 1024)} KB)`);
    });
  } catch (e) {
    return { error: msg(e) };
  }
  return { ok: "Logo saved. New PDFs will use it." };
}

/**
 * Settings → Payment details on sales invoices: bank details and the payment QR, each shown or
 * hidden on its own. Values are saved exactly as typed (only surrounding spaces are removed).
 */
export async function savePaymentDetails(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    const { PAYMENT_FIELDS, BANK_SHOW_KEY, PAYQR_SHOW_KEY, PAYQR_KEY, LOGO_MAX_BYTES, imageType } = await import("./pdf/profile");
    if (fd.get("op") === "reset-qr") {
      await db.$transaction(async (tx) => {
        await tx.setting.deleteMany({ where: { key: PAYQR_KEY } });
        await audit(tx, user, "settings", 0, "edit", "Payment QR set back to the shop's PhonePe QR");
      });
      return { ok: "Payment QR set back to the shop's PhonePe QR." };
    }
    const values: Record<string, string> = {};
    for (const [k, f] of Object.entries(PAYMENT_FIELDS)) {
      const v = String(fd.get(k) ?? "").trim();
      if (v.length > f.max) throw new Error(`${f.label}: keep it under ${f.max} characters.`);
      values[k] = v;
    }
    values[BANK_SHOW_KEY] = fd.get("bankShow") === "on" ? "1" : "0";
    values[PAYQR_SHOW_KEY] = fd.get("qrShow") === "on" ? "1" : "0";
    const file = fd.get("qr");
    let kb = 0;
    if (file instanceof File && file.size > 0) {
      if (file.size > LOGO_MAX_BYTES) throw new Error("The QR image must be 1 MB or smaller.");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const type = imageType(bytes);
      if (!type) throw new Error("The QR image must be a PNG or JPG.");
      values[PAYQR_KEY] = `data:image/${type === "png" ? "png" : "jpeg"};base64,${Buffer.from(bytes).toString("base64")}`;
      kb = Math.round(file.size / 1024);
    }
    await db.$transaction(async (tx) => {
      for (const [key, value] of Object.entries(values)) await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
      const logged = Object.fromEntries(Object.entries(values).filter(([k]) => k !== PAYQR_KEY));
      await audit(tx, user, "settings", 0, "edit", `Payment details updated${kb ? ` (new QR image, ${kb} KB)` : ""}`, undefined, logged);
    });
  } catch (e) {
    return { error: msg(e) };
  }
  return { ok: "Payment details saved. New sales invoice PDFs will use them." };
}
