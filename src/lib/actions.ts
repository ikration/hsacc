"use server";

// Every write goes through here: validated with zod, checked against closing locks and roles,
// run in one transaction, and written to the audit history.

import { z } from "zod";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { Prisma, type VoucherType } from "@prisma/client";
import { db } from "./db";
import { requireUser, requireOwner, createSession, destroySession, verifyLogin, hashPassword, type CurrentUser } from "./auth";
import { audit } from "./audit";
import { nextNumber, isDateLocked, closingView, snapshotOf } from "./ledger";
import { D, money } from "./num";
import { isDateStr, toDate, fromDate, todayStr, addDays } from "./dates";
import { getSettings } from "./settings";

export type FormState = { error?: string; ok?: string } | undefined;

const dateS = z.string().refine(isDateStr, "Enter a valid date");
const amountS = z.coerce.number().finite().nonnegative().max(1e11);
const posAmountS = z.coerce.number().finite().positive("Amount must be more than zero").max(1e11);
const qtyS = z.coerce.number().finite().max(1e9);
const idS = z.coerce.number().int().positive();
const optId = z.preprocess((v) => (v === "" || v === null || v === undefined ? null : v), idS.nullable());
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

function refresh() {
  revalidatePath("/", "layout");
}

async function assertUnlocked(date: string, what = "This date") {
  if (await isDateLocked(date)) throw new Error(`${what} (${date}) is in a closed day. Ask the owner to reopen that day first.`);
}

async function assertEditable(user: CurrentUser, date: string) {
  if (user.role === "OWNER") return;
  const days = parseInt((await getSettings()).staffEditDays, 10) || 7;
  if (date < addDays(todayStr(), -days)) throw new Error(`Staff can change entries from the last ${days} days only. Ask the owner.`);
}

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
  try {
    const user = await requireUser();
    const d = z
      .object({
        id: optId,
        name: z.string().trim().min(1, "Name is required").max(100),
        groupName: optStr,
        unit: z.string().trim().min(1).max(10),
        lowStockQty: qtyS.nonnegative(),
        active: z.preprocess((v) => v === "on" || v === "true", z.boolean()),
      })
      .parse(Object.fromEntries(fd));
    const group = d.groupName ? await db.productGroup.upsert({ where: { name: d.groupName }, create: { name: d.groupName }, update: {} }) : null;
    const data = { name: d.name, unit: d.unit, lowStockQty: d.lowStockQty, active: d.active, groupId: group?.id ?? null };
    await db.$transaction(async (tx) => {
      if (d.id) {
        const before = await tx.product.findUniqueOrThrow({ where: { id: d.id } });
        await tx.product.update({ where: { id: d.id }, data });
        await audit(tx, user, "product", d.id, "edit", `Product ${d.name} updated`, before, data);
      } else {
        const p = await tx.product.create({ data });
        await audit(tx, user, "product", p.id, "create", `Product ${d.name} added`, undefined, data);
      }
    });
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  redirect("/stock");
}

export async function saveParty(_: FormState, fd: FormData): Promise<FormState> {
  let id: number;
  try {
    const user = await requireUser();
    const d = z
      .object({
        id: optId,
        name: z.string().trim().min(1, "Name is required").max(120),
        type: z.enum(["CUSTOMER", "SUPPLIER", "BOTH"]),
        phone: optStr,
        town: optStr,
        openingBalance: z.coerce.number().finite(),
        openingSide: z.enum(["THEY_OWE", "WE_OWE"]),
        active: z.preprocess((v) => v === "on" || v === "true", z.boolean()),
      })
      .parse(Object.fromEntries(fd));
    const ob = money(D(Math.abs(d.openingBalance)).times(d.openingSide === "WE_OWE" ? -1 : 1));
    const data = { name: d.name, type: d.type, phone: d.phone ?? null, town: d.town ?? null, openingBalance: ob.toString(), active: d.active };
    id = await db.$transaction(async (tx) => {
      if (d.id) {
        const before = await tx.party.findUniqueOrThrow({ where: { id: d.id } });
        if (!D(before.openingBalance).eq(ob) && user.role !== "OWNER") throw new Error("Only the owner can change an opening balance.");
        await tx.party.update({ where: { id: d.id }, data });
        await audit(tx, user, "party", d.id, "edit", `Party ${d.name} updated`, before, data);
        return d.id;
      }
      const p = await tx.party.create({ data });
      await audit(tx, user, "party", p.id, "create", `Party ${d.name} added`, undefined, data);
      return p.id;
    });
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  redirect(`/parties/${id}`);
}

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
        role: z.enum(["OWNER", "STAFF"]),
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
        await audit(tx, owner, "user", d.id, "edit", `User ${d.username} updated${pw ? " (password reset)" : ""}`);
      } else {
        const u = await tx.user.create({ data: data as Prisma.UserCreateInput });
        await audit(tx, owner, "user", u.id, "create", `User ${d.username} added as ${d.role}`);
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
      })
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

const lineS = z.object({ productId: idS, qty: qtyS, amount: amountS.optional().default(0), reason: optStr });

const purchaseS = z.object({
  id: optId,
  clientKey: z.string().min(8).max(64).optional(),
  date: dateS,
  partyId: optId,
  billNo: optStr,
  note: optStr,
  paidAmount: amountS,
  accountId: optId,
  lines: z.array(lineS.extend({ qty: qtyS.positive("Quantity must be more than zero") })).min(1, "Add at least one product"),
});

export async function savePurchase(_: FormState, fd: FormData): Promise<FormState> {
  let id: number;
  try {
    const user = await requireUser();
    const d = purchaseS.parse(parseJson(fd));
    const total = money(d.lines.reduce((a, l) => a.plus(D(l.amount)), D(0)));
    const paid = money(D(d.paidAmount));
    if (paid.gt(total)) throw new Error("Paid now can't be more than the total.");
    if (paid.gt(0) && !d.accountId) throw new Error("Choose where the money was paid from.");
    if (paid.lt(total) && !d.partyId) throw new Error("An unpaid purchase needs a supplier, so it can go on their account.");
    await assertUnlocked(d.date, "The purchase date");
    const data = {
      type: "PURCHASE" as VoucherType,
      date: toDate(d.date),
      partyId: d.partyId,
      accountId: paid.gt(0) ? d.accountId : null,
      amount: total.toString(),
      paidAmount: paid.toString(),
      billNo: d.billNo ?? null,
      note: d.note ?? null,
    };
    const lines = d.lines.map((l) => ({ productId: l.productId, qty: String(l.qty), amount: money(D(l.amount)).toString() }));

    id = await db.$transaction(async (tx) => {
      if (d.id) {
        const before = await tx.voucher.findUniqueOrThrow({ where: { id: d.id }, include: { lines: true } });
        if (before.type !== "PURCHASE" || before.status !== "ACTIVE") throw new Error("This purchase can't be edited.");
        await assertUnlocked(fromDate(before.date), "The original purchase date");
        await assertEditable(user, fromDate(before.date));
        await tx.voucherLine.deleteMany({ where: { voucherId: d.id } });
        await tx.voucher.update({ where: { id: d.id }, data: { ...data, updatedById: user.id, lines: { create: lines } } });
        await audit(tx, user, "voucher", d.id, "edit", `${before.number} purchase edited`, before, { ...data, lines });
        return d.id;
      }
      if (d.clientKey) {
        const dup = await tx.voucher.findUnique({ where: { clientKey: d.clientKey } });
        if (dup) return dup.id;
      }
      const number = await nextNumber(tx, "PURCHASE");
      const v = await tx.voucher.create({ data: { ...data, number, clientKey: d.clientKey, createdById: user.id, lines: { create: lines } } });
      await audit(tx, user, "voucher", v.id, "create", `${number} purchase ${total.toFixed(2)}`, undefined, { ...data, lines });
      return v.id;
    });
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  redirect(`/purchases/${id}?saved=1`);
}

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
});

export async function saveMoney(_: FormState, fd: FormData): Promise<FormState> {
  let path: string;
  try {
    const user = await requireUser();
    const d = moneyS.parse(parseJson(fd));
    if ((d.type === "RECEIPT" || d.type === "PAYMENT") && !d.partyId) throw new Error("Choose the customer or supplier.");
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
        return d.id;
      }
      if (d.clientKey) {
        const dup = await tx.voucher.findUnique({ where: { clientKey: d.clientKey } });
        if (dup) return dup.id;
      }
      const number = await nextNumber(tx, d.type);
      const v = await tx.voucher.create({ data: { ...data, number, clientKey: d.clientKey, createdById: user.id } });
      await audit(tx, user, "voucher", v.id, "create", `${number} ${d.type.toLowerCase()} ${data.amount}`, undefined, data);
      return v.id;
    });
    path = d.type === "EXPENSE" ? `/expenses/${id}` : d.type === "TRANSFER" ? `/accounts/transfer/${id}` : `/money/${id}`;
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  redirect(path + "?saved=1");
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
    const user = await requireUser();
    const d = adjS.parse(parseJson(fd));
    if (d.type === "OPENING_STOCK" && user.role !== "OWNER") throw new Error("Only the owner can enter opening stock.");
    for (const l of d.lines) {
      if (D(l.qty).isZero()) throw new Error("Quantity can't be zero.");
      if (d.type === "ADJUSTMENT" && !l.reason) throw new Error("Give a reason for each adjustment.");
      if (d.type === "OPENING_STOCK" && D(l.qty).isNegative()) throw new Error("Opening quantity must be positive.");
    }
    await assertUnlocked(d.date, "The adjustment date");
    const lines = d.lines.map((l) => ({
      productId: l.productId,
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
        await audit(tx, user, "voucher", d.id, "edit", `${before.number} edited`, before, { ...data, lines });
        return d.id;
      }
      if (d.clientKey) {
        const dup = await tx.voucher.findUnique({ where: { clientKey: d.clientKey } });
        if (dup) return dup.id;
      }
      const number = await nextNumber(tx, d.type);
      const v = await tx.voucher.create({ data: { ...data, number, clientKey: d.clientKey, createdById: user.id, lines: { create: lines } } });
      await audit(tx, user, "voucher", v.id, "create", `${number} ${d.type === "OPENING_STOCK" ? "opening stock" : "stock adjustment"}`, undefined, { ...data, lines });
      return v.id;
    });
  } catch (e) {
    return { error: msg(e) };
  }
  refresh();
  redirect(`/stock/adjust/${id}?saved=1`);
}

export async function cancelVoucher(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireUser();
    const id = idS.parse(fd.get("id"));
    const reason = z.string().trim().min(3, "Give a reason for cancelling").max(300).parse(fd.get("reason"));
    await db.$transaction(async (tx) => {
      const v = await tx.voucher.findUniqueOrThrow({ where: { id } });
      if (v.status === "CANCELLED") throw new Error("Already cancelled.");
      if (user.role !== "OWNER") throw new Error("Only the owner can cancel entries.");
      if (["PURCHASE", "ADJUSTMENT", "OPENING_STOCK"].includes(v.type)) await assertUnlocked(fromDate(v.date), "This entry's date");
      await tx.voucher.update({ where: { id }, data: { status: "CANCELLED", cancelReason: reason, updatedById: user.id } });
      await audit(tx, user, "voucher", id, "cancel", `${v.number} cancelled: ${reason}`, v);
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
          create: d.lines.map((l) => ({ productId: l.productId, channel: l.channel, qty: String(l.qty), inputMode: l.inputMode, inputValue: String(l.inputValue) })),
        },
        receipts: { create: d.receipts.filter((r) => r.amount > 0).map((r) => ({ accountId: r.accountId, amount: money(D(r.amount)).toString() })) },
        credits: { create: d.credits.map((r) => ({ partyId: r.partyId, amount: money(D(r.amount)).toString() })) },
      },
    });
    await audit(tx, user, "day", c.id, "edit", `Day ${d.date} saved (${d.lines.length} sale lines)`, before, d);
  });
}

export async function saveClosing(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireUser();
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
