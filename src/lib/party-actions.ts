"use server";
// Party master: add / edit, and the owner's confirmed merge of two records that are the same business.
// A merge never deletes anything: the entries of one record are pointed to the other, the record is
// kept (inactive, marked "merged into"), and the PartyMerge log lists every moved entry so Undo puts
// everything back exactly.
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { db } from "./db";
import { requireEditor, requireOwner } from "./auth";
import { audit } from "./audit";
import { D, money } from "./num";
import { cleanName } from "./quick-add";
import { findLookalikes } from "./parties";
import { formatPhone, samePhone } from "./phone";
import type { FormState } from "./actions";

const optText = (max: number) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(max).nullable().optional());
const phoneS = z.preprocess(
  (v) => (typeof v === "string" && v.trim() === "" ? null : v),
  z.string().trim().regex(/^[0-9+\-\s()]{5,20}$/, "Enter a valid mobile number (digits only).").nullable().optional(),
);
const msg = (e: unknown) =>
  e instanceof z.ZodError
    ? e.issues[0]?.message ?? "Please check the form"
    : e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002"
      ? "A party with that name already exists."
      : e instanceof Error
        ? e.message
        : "Something went wrong";

const partyS = z.object({
  id: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable()),
  name: z.string().trim().min(1, "Party name is required").max(120),
  type: z.enum(["CUSTOMER", "SUPPLIER", "BOTH"]),
  contactPerson: optText(120),
  phone: phoneS,
  whatsapp: phoneS,
  email: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().email("Enter a valid email").max(120).nullable().optional()),
  address: optText(300),
  town: optText(60),
  category: optText(60),
  notes: optText(1000),
  openingBalance: z.preprocess((v) => (v === "" || v == null ? 0 : typeof v === "string" ? v.replace(/,/g, "") : v), z.coerce.number().finite().nonnegative("Opening balance can't be below zero").max(1e11)),
  openingSide: z.enum(["THEY_OWE", "WE_OWE"]),
  active: z.preprocess((v) => v === "on" || v === "true" || v === true, z.boolean()),
  confirmDuplicate: z.preprocess((v) => v === "on" || v === "true" || v === true, z.boolean()),
});

export async function saveParty(_: FormState, fd: FormData): Promise<FormState> {
  let id: number;
  try {
    const user = await requireEditor();
    const d = partyS.parse(Object.fromEntries(fd));
    const name = cleanName(d.name);
    const ob = money(D(d.openingBalance).times(d.openingSide === "WE_OWE" ? -1 : 1));
    const data = {
      name,
      type: d.type,
      contactPerson: d.contactPerson ?? null,
      phone: formatPhone(d.phone),
      whatsapp: formatPhone(d.whatsapp),
      email: d.email ?? null,
      address: d.address ?? null,
      town: d.town ?? null,
      category: d.category ?? null,
      notes: d.notes ?? null,
      openingBalance: ob.toString(),
      active: d.active,
    };
    id = await db.$transaction(async (tx) => {
      const rows = await tx.party.findMany({ where: { mergedIntoId: null }, select: { id: true, name: true, phone: true, whatsapp: true, type: true, active: true } });
      const look = findLookalikes(name, [d.phone, d.whatsapp], rows, d.id);
      const exact = look.find((l) => l.exact);
      if (exact) throw new Error(`"${exact.name}" is already in Parties. Open it and edit it instead of adding it again.`);
      // when editing, ask only if the name or a number was changed
      const self = d.id ? rows.find((r) => r.id === d.id) : undefined;
      const changed = !self || self.name !== name || !samePhone(self.phone, d.phone) || !samePhone(self.whatsapp, d.whatsapp);
      if (look.length && changed && !d.confirmDuplicate) {
        throw new Error(`This may already be in Parties: ${look.map((l) => `${l.name} (${l.why})`).join(", ")}. If it is a different business, tick "It's a different party" and save again.`);
      }
      if (d.id) {
        const before = await tx.party.findUniqueOrThrow({ where: { id: d.id } });
        if (before.mergedIntoId) throw new Error("This record was merged into another party. Edit that party instead.");
        if (!D(before.openingBalance).eq(ob) && user.role !== "OWNER") throw new Error("Only the owner can change an opening balance.");
        await tx.party.update({ where: { id: d.id }, data });
        await audit(tx, user, "party", d.id, "edit", `Party ${name} updated`, before, data);
        return d.id;
      }
      const p = await tx.party.create({ data });
      await audit(tx, user, "party", p.id, "create", `Party ${name} added`, undefined, data);
      return p.id;
    });
  } catch (e) {
    return { error: msg(e) };
  }
  return { goto: `/parties/${id}` };
}

/** Owner confirms that `from` is the same business as `into`: all of `from`'s entries move to `into`. */
export async function mergeParties(_: FormState, fd: FormData): Promise<FormState> {
  let into: number;
  try {
    const user = await requireOwner();
    const d = z.object({ from: z.coerce.number().int().positive(), into: z.coerce.number().int().positive(), confirm: z.literal("on", { message: "Tick the box to confirm they are the same business." }) }).parse(Object.fromEntries(fd));
    if (d.from === d.into) throw new Error("Choose two different parties.");
    into = d.into;
    await db.$transaction(async (tx) => {
      const [a, b] = await Promise.all([tx.party.findUniqueOrThrow({ where: { id: d.from } }), tx.party.findUniqueOrThrow({ where: { id: d.into } })]);
      if (a.mergedIntoId || b.mergedIntoId) throw new Error("One of these was already merged. Refresh the page.");
      const [vs, cs] = await Promise.all([tx.voucher.findMany({ where: { partyId: a.id }, select: { id: true } }), tx.dayCredit.findMany({ where: { partyId: a.id }, select: { id: true } })]);
      const voucherIds = vs.map((v) => v.id), dayCreditIds = cs.map((c) => c.id);
      if (voucherIds.length) await tx.voucher.updateMany({ where: { id: { in: voucherIds } }, data: { partyId: b.id } });
      if (dayCreditIds.length) await tx.dayCredit.updateMany({ where: { id: { in: dayCreditIds } }, data: { partyId: b.id } });
      const type = a.type === b.type ? b.type : "BOTH";
      const opening = money(D(b.openingBalance).plus(D(a.openingBalance)));
      await tx.party.update({ where: { id: b.id }, data: { type, openingBalance: opening.toString(), phone: b.phone ?? a.phone, active: true } });
      // kept, never deleted: inactive, pointing to the party it was merged into
      await tx.party.update({ where: { id: a.id }, data: { mergedIntoId: b.id, active: false, openingBalance: "0" } });
      const log = await tx.partyMerge.create({
        data: { fromPartyId: a.id, intoPartyId: b.id, voucherIds, dayCreditIds, fromOpening: a.openingBalance, intoOpeningBefore: b.openingBalance, fromTypeBefore: a.type, intoTypeBefore: b.type, userId: user.id },
      });
      const summary = `${a.name} merged into ${b.name} (${voucherIds.length} entries${dayCreditIds.length ? `, ${dayCreditIds.length} day-end credits` : ""} moved)`;
      await audit(tx, user, "party", b.id, "edit", summary, { into: b, from: a }, { mergeId: log.id, voucherIds, dayCreditIds, type, openingBalance: opening.toString(), phoneBefore: b.phone });
      await audit(tx, user, "party", a.id, "edit", summary, a, { mergedIntoId: b.id, mergeId: log.id });
    });
  } catch (e) {
    return { error: msg(e) };
  }
  return { goto: `/parties/${into}?merged=1` };
}

/** Puts a merge back exactly: the moved entries return to the original record, and its details are restored. */
export async function undoMerge(_: FormState, fd: FormData): Promise<FormState> {
  let from: number;
  try {
    const user = await requireOwner();
    const id = z.coerce.number().int().positive().parse(fd.get("id"));
    from = await db.$transaction(async (tx) => {
      const m = await tx.partyMerge.findUniqueOrThrow({ where: { id } });
      if (m.undoneAt) throw new Error("This merge was already undone.");
      const [a, b] = await Promise.all([tx.party.findUniqueOrThrow({ where: { id: m.fromPartyId } }), tx.party.findUniqueOrThrow({ where: { id: m.intoPartyId } })]);
      if (b.mergedIntoId) throw new Error(`${b.name} was itself merged into another party later. Undo that merge first.`);
      // entries that were moved and still sit on the merged party go back
      await tx.voucher.updateMany({ where: { id: { in: m.voucherIds }, partyId: b.id }, data: { partyId: a.id } });
      await tx.dayCredit.updateMany({ where: { id: { in: m.dayCreditIds }, partyId: b.id }, data: { partyId: a.id } });
      // money of one party can't stay settled against an invoice that is now the other party's
      await tx.$executeRaw`DELETE FROM "Settlement" s USING "Voucher" r, "Voucher" v WHERE r."id" = s."receiptId" AND v."id" = s."saleId" AND r."partyId" IS DISTINCT FROM v."partyId"`;
      const phoneAudit = await tx.auditLog.findFirst({ where: { entity: "party", entityId: b.id, summary: { contains: "merged into" }, after: { path: ["mergeId"], equals: m.id } }, select: { after: true } });
      const phoneBefore = (phoneAudit?.after as { phoneBefore?: string | null } | null)?.phoneBefore;
      await tx.party.update({
        where: { id: b.id },
        data: { openingBalance: money(D(b.openingBalance).minus(D(m.fromOpening))).toString(), type: m.intoTypeBefore, ...(phoneBefore === null && b.phone === a.phone ? { phone: null } : {}) },
      });
      await tx.party.update({ where: { id: a.id }, data: { mergedIntoId: null, active: true, openingBalance: m.fromOpening, type: m.fromTypeBefore } });
      await tx.partyMerge.update({ where: { id }, data: { undoneAt: new Date() } });
      const summary = `Merge undone: ${a.name} separated from ${b.name}`;
      await audit(tx, user, "party", a.id, "edit", summary, undefined, { mergeId: id });
      await audit(tx, user, "party", b.id, "edit", summary, undefined, { mergeId: id });
      return a.id;
    });
  } catch (e) {
    return { error: msg(e) };
  }
  return { goto: `/parties/${from}` };
}
