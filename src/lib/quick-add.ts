import "server-only";
// "+ Add" from any dropdown: creates an item, group, customer, supplier, narration, sales ledger,
// expense category or cash/bank account in one small step, without leaving the entry screen.
// Used by the portal (lib/quick-actions.ts) and the Android app (/api/mobile/quick-add).
//
// Duplicates: the same name (ignoring case, spaces and punctuation) is never created twice; the
// existing record is returned so the screen simply selects it. Names that are only similar
// ("Urea Bag" vs "Urea Bags") are listed first, and saved only when the user confirms.
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { db } from "./db";
import { audit } from "./audit";
import { D, money } from "./num";
import type { CurrentUser } from "./auth";
import { VIEW_ONLY } from "./roles";
import { formatPhone } from "./phone";

export const QUICK_KINDS = ["item", "group", "customer", "supplier", "narration", "ledger", "category", "account"] as const;
export type QuickKind = (typeof QUICK_KINDS)[number];
/** Kinds that only the owner may add (same rules as the Settings screens). */
export const OWNER_ONLY: QuickKind[] = ["narration", "ledger", "category", "account"];

export type QuickRecord = {
  id: number;
  name: string;
  // item
  code?: string | null;
  unit?: string;
  groupId?: number | null;
  group?: string | null;
  purchasePrice?: number | null;
  salePrice?: number | null;
  // customer / supplier
  phone?: string | null;
  balance?: number;
  // narration / ledger
  channel?: "RETAIL" | "WHOLESALE" | null;
  // account
  type?: string;
};
export type QuickResult =
  | { ok: true; record: QuickRecord; existed?: string }
  | { ok: false; similar: { id: number; name: string; note?: string }[] }
  | { ok: false; error: string };

// ---------- name matching ----------

/** Lowercase letters and digits only: "Urea  Bag." and "urea bag" are the same name. */
export const nameKey = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "");
export const cleanName = (s: string) => s.replace(/\s+/g, " ").trim();

function editDistance(a: string, b: string, max: number) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** True when two names are probably the same thing typed differently (plural, a typo, a word added). */
export function isSimilar(a: string, b: string) {
  const x = nameKey(a);
  const y = nameKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  if (s.length >= 4 && l.startsWith(s)) return true; // "urea" vs "ureabag"
  if (s.length >= 5 && l.includes(s)) return true;
  const max = l.length <= 3 ? 0 : l.length <= 8 ? 1 : 2;
  return max > 0 && editDistance(x, y, max) <= max;
}

/** Splits existing names into the exact match (if any) and similar ones (at most 5). */
export function matchNames<T extends { name: string }>(name: string, rows: T[]) {
  const k = nameKey(name);
  const exact = rows.find((r) => nameKey(r.name) === k) ?? null;
  const similar = exact ? [] : rows.filter((r) => isSimilar(name, r.name)).slice(0, 5);
  return { exact, similar };
}

// ---------- input ----------

const optNum = z.preprocess(
  (v) => (v === "" || v === null || v === undefined ? null : typeof v === "string" ? v.replace(/,/g, "") : v),
  z.coerce.number().finite().nonnegative("Price can't be below zero").max(1e10).nullable(),
);
const optText = (max: number) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(max).nullable().optional());
const channelS = z.preprocess((v) => (v === "" || v === undefined ? null : v), z.enum(["RETAIL", "WHOLESALE"]).nullable());
const optId = z.preprocess((v) => (v === "" || v === null || v === undefined || v === 0 ? null : v), z.coerce.number().int().positive().nullable());

const inputS = z.object({
  kind: z.enum(QUICK_KINDS),
  name: z.string().trim().min(1, "Type the name").max(200),
  force: z.boolean().optional(), // save even though similar names exist
  groupId: optId.optional(),
  unit: optText(10),
  code: optText(30),
  purchasePrice: optNum.optional(),
  salePrice: optNum.optional(),
  phone: optText(30),
  town: optText(60),
  openingBalance: optNum.optional(),
  openingSide: z.enum(["THEY_OWE", "WE_OWE"]).optional(),
  channel: channelS.optional(),
  accountType: z.enum(["CASH", "BANK", "UPI"]).optional(),
});
export type QuickInput = z.input<typeof inputS>;

const maxLen: Record<QuickKind, number> = { item: 100, group: 60, customer: 120, supplier: 120, narration: 200, ledger: 80, category: 60, account: 60 };
const label: Record<QuickKind, string> = { item: "item", group: "group", customer: "party", supplier: "party", narration: "narration", ledger: "sales ledger", category: "expense category", account: "cash/bank account" };

const dec = (v: Prisma.Decimal | null | undefined) => (v == null ? null : Number(v.toString()));

export async function quickCreate(user: CurrentUser, raw: unknown): Promise<QuickResult> {
  const parsed = inputS.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the form" };
  const d = parsed.data;
  const kind = d.kind;
  const name = cleanName(d.name);
  if (name.length > maxLen[kind]) return { ok: false, error: `The name can be at most ${maxLen[kind]} letters.` };
  if (!nameKey(name)) return { ok: false, error: "Type a name with letters or numbers." };
  if (user.role === "VIEWER") return { ok: false, error: VIEW_ONLY };
  if (OWNER_ONLY.includes(kind) && user.role !== "OWNER") return { ok: false, error: `Only the owner can add a new ${label[kind]}. Ask the owner, or pick one from the list.` };

  try {
    switch (kind) {
      case "group":
        return await addGroup(user, name, !!d.force);
      case "item":
        return await addItem(user, name, d, !!d.force);
      case "customer":
      case "supplier":
        return await addParty(user, kind, name, d, !!d.force);
      case "narration":
        return await addNarration(user, name, d, !!d.force);
      case "ledger":
        return await addLedger(user, name, d, !!d.force);
      case "category":
        return await addCategory(user, name, !!d.force);
      case "account":
        return await addAccount(user, name, d, !!d.force);
    }
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { ok: false, error: `That ${label[kind]} already exists. Search for it in the list.` };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Please check the form" };
    if (e instanceof Error) return { ok: false, error: e.message };
    return { ok: false, error: "Something went wrong" };
  }
}

type QIn = z.infer<typeof inputS>;

async function addGroup(user: CurrentUser, name: string, force: boolean): Promise<QuickResult> {
  return db.$transaction(async (tx) => {
    const rows = await tx.productGroup.findMany({ select: { id: true, name: true, active: true } });
    const { exact, similar } = matchNames(name, rows);
    if (exact) {
      if (!exact.active) {
        await tx.productGroup.update({ where: { id: exact.id }, data: { active: true } });
        await audit(tx, user, "group", exact.id, "edit", `Group ${exact.name} made active again (added from a dropdown)`);
      }
      return { ok: true, record: { id: exact.id, name: exact.name }, existed: `Group "${exact.name}" already exists, so it was selected.` };
    }
    if (similar.length && !force) return { ok: false, similar: similar.map(({ id, name }) => ({ id, name })) };
    const g = await tx.productGroup.create({ data: { name } });
    await audit(tx, user, "group", g.id, "create", `Group ${name} added`);
    return { ok: true, record: { id: g.id, name } };
  });
}

async function addItem(user: CurrentUser, name: string, d: QIn, force: boolean): Promise<QuickResult> {
  if (!d.groupId) return { ok: false, error: "Choose the item's group." };
  const code = d.code ? d.code.toUpperCase() : null;
  const unit = d.unit?.trim() || "pcs";
  return db.$transaction(async (tx) => {
    const group = await tx.productGroup.findUnique({ where: { id: d.groupId! } });
    if (!group) throw new Error("That group no longer exists.");
    const rows = await tx.product.findMany({ select: { id: true, name: true, active: true, code: true, unit: true, groupId: true, purchasePrice: true, salePrice: true, group: { select: { name: true } } } });
    const { exact, similar } = matchNames(name, rows);
    const rec = (p: (typeof rows)[number]): QuickRecord => ({ id: p.id, name: p.name, code: p.code, unit: p.unit, groupId: p.groupId, group: p.group?.name ?? null, purchasePrice: dec(p.purchasePrice), salePrice: dec(p.salePrice) });
    if (exact) {
      if (!exact.groupId) throw new Error(`An item called "${exact.name}" already exists but has no group. Set its group in Stock first.`);
      if (!exact.active) {
        await tx.product.update({ where: { id: exact.id }, data: { active: true } });
        await audit(tx, user, "product", exact.id, "edit", `Item ${exact.name} made active again (added from a dropdown)`);
      }
      return { ok: true, record: rec(exact), existed: `"${exact.name}" already exists${exact.groupId !== group.id ? ` in group ${exact.group?.name}` : ""}, so it was selected.` };
    }
    if (code && rows.some((r) => r.code && r.code.toLowerCase() === code.toLowerCase())) throw new Error(`Code ${code} is already used by another item.`);
    if (similar.length && !force) return { ok: false, similar: similar.map(({ id, name }) => ({ id, name })) };
    const data = {
      name,
      code,
      unit,
      groupId: group.id,
      purchasePrice: d.purchasePrice != null ? money(D(d.purchasePrice)).toString() : null,
      salePrice: d.salePrice != null ? money(D(d.salePrice)).toString() : null,
    };
    const p = await tx.product.create({ data });
    await audit(tx, user, "product", p.id, "create", `Item ${name} added to ${group.name}`, undefined, data);
    return { ok: true, record: { id: p.id, name, code, unit, groupId: group.id, group: group.name, purchasePrice: dec(p.purchasePrice), salePrice: dec(p.salePrice) } };
  });
}

async function addParty(user: CurrentUser, kind: "customer" | "supplier", name: string, d: QIn, force: boolean): Promise<QuickResult> {
  const type = kind === "customer" ? "CUSTOMER" : "SUPPLIER";
  const side = d.openingSide ?? (kind === "customer" ? "THEY_OWE" : "WE_OWE");
  const ob = money(D(d.openingBalance ?? 0).times(side === "WE_OWE" ? -1 : 1));
  if (d.phone && !/^[0-9+\-\s()]{5,20}$/.test(d.phone)) return { ok: false, error: "Enter a valid mobile number (digits only)." };
  return db.$transaction(async (tx) => {
    const all = await tx.party.findMany({ select: { id: true, name: true, type: true, active: true, phone: true, openingBalance: true, mergedIntoId: true } });
    const merged = all.find((r) => r.mergedIntoId && nameKey(r.name) === nameKey(name));
    if (merged) {
      const target = await tx.party.findUniqueOrThrow({ where: { id: merged.mergedIntoId! }, select: { id: true, name: true, phone: true } });
      return { ok: true, record: target, existed: `"${merged.name}" was merged into "${target.name}", so that party was selected.` };
    }
    const rows = all.filter((r) => !r.mergedIntoId);
    const { exact, similar } = matchNames(name, rows);
    if (exact) {
      const fits = exact.type === type || exact.type === "BOTH";
      if (!fits || !exact.active) {
        await tx.party.update({ where: { id: exact.id }, data: { active: true, ...(fits ? {} : { type: "BOTH" as const }) } });
        await audit(tx, user, "party", exact.id, "edit", `Party ${exact.name}${fits ? " made active again" : ` is now a customer and supplier`} (added from a dropdown)`);
      }
      const note = fits ? "is already in Parties, so it was selected" : `is already in Parties (was a ${exact.type === "CUSTOMER" ? "customer" : "supplier"}; now marked as both), so it was selected`;
      return { ok: true, record: { id: exact.id, name: exact.name, phone: exact.phone }, existed: `"${exact.name}" ${note}.` };
    }
    if (d.phone) {
      const digits = d.phone.replace(/\D/g, "");
      const samePhone = digits.length >= 6 ? rows.find((r) => r.phone && r.phone.replace(/\D/g, "").endsWith(digits.slice(-10))) : undefined;
      if (samePhone && !force) return { ok: false, similar: [{ id: samePhone.id, name: samePhone.name, note: `same mobile ${samePhone.phone}` }, ...similar.filter((s) => s.id !== samePhone.id).map(({ id, name }) => ({ id, name }))].slice(0, 5) };
    }
    if (similar.length && !force) return { ok: false, similar: similar.map(({ id, name }) => ({ id, name })) };
    const data = { name, type: type as "CUSTOMER" | "SUPPLIER", phone: formatPhone(d.phone), town: d.town ?? null, openingBalance: ob.toString() };
    const p = await tx.party.create({ data });
    await audit(tx, user, "party", p.id, "create", `Party ${name} added (${kind === "customer" ? "customer" : "supplier"})`, undefined, data);
    return { ok: true, record: { id: p.id, name, phone: data.phone, balance: ob.toNumber() } };
  });
}

async function addNarration(user: CurrentUser, text: string, d: QIn, force: boolean): Promise<QuickResult> {
  return db.$transaction(async (tx) => {
    const rows = (await tx.narrationTemplate.findMany({ select: { id: true, text: true, active: true, channel: true, groupId: true } })).map((r) => ({ ...r, name: r.text }));
    const { exact, similar } = matchNames(text, rows);
    if (exact) {
      if (!exact.active) await tx.narrationTemplate.update({ where: { id: exact.id }, data: { active: true } });
      return { ok: true, record: { id: exact.id, name: exact.text, channel: exact.channel, groupId: exact.groupId }, existed: `"${exact.text}" is already saved, so it was used.` };
    }
    if (similar.length && !force) return { ok: false, similar: similar.map(({ id, name }) => ({ id, name })) };
    const data = { text, channel: d.channel ?? null, groupId: d.groupId ?? null };
    const n = await tx.narrationTemplate.create({ data });
    await audit(tx, user, "narration", n.id, "create", `Narration "${text}" added`, undefined, data);
    return { ok: true, record: { id: n.id, name: text, channel: data.channel, groupId: data.groupId } };
  });
}

async function addLedger(user: CurrentUser, name: string, d: QIn, force: boolean): Promise<QuickResult> {
  return db.$transaction(async (tx) => {
    const rows = await tx.salesLedger.findMany({ select: { id: true, name: true, active: true, channel: true, groupId: true } });
    const { exact, similar } = matchNames(name, rows);
    if (exact) {
      if (!exact.active) await tx.salesLedger.update({ where: { id: exact.id }, data: { active: true } });
      return { ok: true, record: { id: exact.id, name: exact.name, channel: exact.channel, groupId: exact.groupId }, existed: `Ledger "${exact.name}" already exists, so it was selected.` };
    }
    if (similar.length && !force) return { ok: false, similar: similar.map(({ id, name }) => ({ id, name })) };
    const data = { name, channel: d.channel ?? null, groupId: d.groupId ?? null };
    const l = await tx.salesLedger.create({ data });
    await audit(tx, user, "ledger", l.id, "create", `Sales ledger "${name}" added`, undefined, data);
    return { ok: true, record: { id: l.id, name, channel: data.channel, groupId: data.groupId } };
  });
}

async function addCategory(user: CurrentUser, name: string, force: boolean): Promise<QuickResult> {
  return db.$transaction(async (tx) => {
    const rows = await tx.expenseCategory.findMany({ select: { id: true, name: true } });
    const { exact, similar } = matchNames(name, rows);
    if (exact) return { ok: true, record: exact, existed: `Category "${exact.name}" already exists, so it was selected.` };
    if (similar.length && !force) return { ok: false, similar };
    const c = await tx.expenseCategory.create({ data: { name } });
    await audit(tx, user, "category", c.id, "create", `Expense category ${name} added`);
    return { ok: true, record: { id: c.id, name } };
  });
}

async function addAccount(user: CurrentUser, name: string, d: QIn, force: boolean): Promise<QuickResult> {
  const type = d.accountType ?? "BANK";
  return db.$transaction(async (tx) => {
    const rows = await tx.account.findMany({ select: { id: true, name: true, type: true, active: true } });
    const { exact, similar } = matchNames(name, rows);
    if (exact) {
      if (!exact.active) await tx.account.update({ where: { id: exact.id }, data: { active: true } });
      return { ok: true, record: { id: exact.id, name: exact.name, type: exact.type }, existed: `"${exact.name}" already exists, so it was selected.` };
    }
    if (similar.length && !force) return { ok: false, similar: similar.map(({ id, name }) => ({ id, name })) };
    const data = { name, type, openingBalance: "0" };
    const a = await tx.account.create({ data });
    await audit(tx, user, "account", a.id, "create", `Account ${name} added`, undefined, data);
    return { ok: true, record: { id: a.id, name, type } };
  });
}
