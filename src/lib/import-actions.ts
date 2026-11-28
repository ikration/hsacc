"use server";

// WhatsApp import: the owner uploads the chat exports, checks the suggested groups and names,
// and imports. Each message is imported once (its fingerprint is stored), so importing the same
// chat again only adds new messages. A whole import can be undone if nothing in it was edited.

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { db } from "./db";
import { requireOwner } from "./auth";
import { audit } from "./audit";
import { nextNumber, lastClosedDate } from "./ledger";
import { refreshStock, ensureStock } from "./stock";
import { parseChats, cleanItem, suggestGroup, cleanParty, partyKey, type Flag } from "./whatsapp";
import { toDate, fromDate } from "./dates";

const filesS = z.array(z.object({ name: z.string().max(200), text: z.string().max(5_000_000) })).min(1, "Choose the chat files first").max(10);

export type Preview = {
  chats: string[];
  items: { chatName: string; name: string; group: string; unit: string; count: number; total: number; existing: boolean }[];
  parties: { detected: string; name: string; type: "CUSTOMER" | "SUPPLIER"; count: number; total: number; existing: boolean }[];
  counts: { purchases: number; purchaseTotal: number; salesDays: number; retail: number; wholesale: number; receipts: number; receiptTotal: number; payments: number; paymentTotal: number; already: number };
  range: { from: string; to: string } | null;
  flags: Flag[];
  info: string[];
  groups: string[];
  accounts: { id: number; name: string; type: string }[];
};

export async function previewImport(input: { files: { name: string; text: string }[] }): Promise<{ error?: string; preview?: Preview }> {
  try {
    await requireOwner();
    const files = filesS.parse(input.files);
    const p = parseChats(files);
    const [products, parties, groups, accounts, doneV, doneT] = await Promise.all([
      db.product.findMany({ select: { name: true, unit: true, group: { select: { name: true } } } }),
      db.party.findMany({ select: { name: true } }),
      db.productGroup.findMany({ where: { active: true }, select: { name: true }, orderBy: { name: "asc" } }),
      db.account.findMany({ where: { active: true }, select: { id: true, name: true, type: true }, orderBy: { id: "asc" } }),
      db.voucher.findMany({ where: { clientKey: { in: [...p.purchases, ...p.money].map((r) => r.key) } }, select: { clientKey: true } }),
      db.dailySalesTotal.findMany({ where: { sourceKey: { in: p.sales.map((r) => r.key) } }, select: { sourceKey: true } }),
    ]);
    const prodBy = new Map(products.map((x) => [x.name.toLowerCase(), x]));
    const items = new Map<string, Preview["items"][number]>();
    for (const r of p.purchases) {
      const name = cleanItem(r.item);
      const ex = prodBy.get(name.toLowerCase());
      const it = items.get(name) ?? { chatName: name, name: ex ? products.find((x) => x.name.toLowerCase() === name.toLowerCase())!.name : name, group: ex?.group?.name ?? suggestGroup(name), unit: ex?.unit ?? r.unit, count: 0, total: 0, existing: !!ex };
      it.count++;
      it.total += r.amount;
      items.set(name, it);
    }
    // Parties: names that only differ in "bhai", spacing or spelling endings are suggested as one.
    const existingByKey = new Map(parties.map((x) => [partyKey(x.name), x.name]));
    const det = new Map<string, Preview["parties"][number]>();
    for (const r of p.money) {
      const detected = cleanParty(r.party);
      const d = det.get(detected) ?? { detected, name: detected, type: r.type === "RECEIPT" ? "CUSTOMER" : "SUPPLIER", count: 0, total: 0, existing: false };
      d.count++;
      d.total += r.amount;
      det.set(detected, d);
    }
    const list = [...det.values()];
    for (const d of list) {
      const k = partyKey(d.detected);
      const ex = existingByKey.get(k) ?? [...existingByKey.entries()].find(([ek]) => ek.length >= 6 && (k.startsWith(ek) || ek.startsWith(k)))?.[1];
      if (ex) {
        d.name = ex;
        d.existing = true;
        continue;
      }
      // same person written differently: suggest the most used spelling (ties: alphabetical)
      const same = list.filter((o) => o.type === d.type && (partyKey(o.detected) === k || (Math.min(k.length, partyKey(o.detected).length) >= 6 && (k.startsWith(partyKey(o.detected)) || partyKey(o.detected).startsWith(k)))));
      const best = same.sort((a, b) => b.count - a.count || a.detected.localeCompare(b.detected))[0];
      if (best && best !== d) d.name = best.detected;
    }
    const done = new Set([...doneV.map((v) => v.clientKey), ...doneT.map((t) => t.sourceKey)]);
    const dates = [...p.purchases, ...p.money, ...p.sales].map((r) => r.date).sort();
    const sum = (xs: { amount: number }[]) => xs.reduce((a, x) => a + x.amount, 0);
    const receipts = p.money.filter((m) => m.type === "RECEIPT"), payments = p.money.filter((m) => m.type === "PAYMENT");
    return {
      preview: {
        chats: p.chats,
        items: [...items.values()].sort((a, b) => a.name.localeCompare(b.name)),
        parties: list.sort((a, b) => a.type.localeCompare(b.type) || a.detected.localeCompare(b.detected)),
        counts: {
          purchases: p.purchases.length,
          purchaseTotal: sum(p.purchases),
          salesDays: new Set(p.sales.map((s) => s.date)).size,
          retail: p.sales.filter((s) => s.channel === "RETAIL").reduce((a, s) => a + s.sales, 0),
          wholesale: p.sales.filter((s) => s.channel === "WHOLESALE").reduce((a, s) => a + s.sales, 0),
          receipts: receipts.length,
          receiptTotal: sum(receipts),
          payments: payments.length,
          paymentTotal: sum(payments),
          already: [...p.purchases, ...p.money, ...p.sales].filter((r) => done.has(r.key)).length,
        },
        range: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
        flags: p.flags,
        info: p.info,
        groups: groups.map((g) => g.name),
        accounts,
      },
    };
  } catch (e) {
    return { error: e instanceof z.ZodError ? e.issues[0]?.message : e instanceof Error ? e.message : "Could not read the files" };
  }
}

const runS = z.object({
  files: filesS,
  items: z.record(z.string(), z.object({ name: z.string().trim().min(1).max(100), group: z.string().trim().max(60), unit: z.string().trim().min(1).max(10) })),
  parties: z.record(z.string(), z.string().trim().min(1).max(120)),
  moneyAccountId: z.coerce.number().int().positive("Choose the account for receipts and payments"),
  retailAccountId: z.coerce.number().int().positive().nullable(),
  wholesaleAccountId: z.coerce.number().int().positive().nullable(),
  include: z.object({ purchases: z.boolean(), sales: z.boolean(), money: z.boolean() }),
});

export type ImportResult = { error?: string; ok?: string; skipped?: string[] };

export async function runImport(input: unknown): Promise<ImportResult> {
  try {
    const user = await requireOwner();
    const d = runS.parse(input);
    const p = parseChats(d.files);
    if (d.include.purchases)
      for (const r of p.purchases) {
        const it = d.items[cleanItem(r.item)];
        if (!it?.group) throw new Error(`Choose a group for "${cleanItem(r.item)}" (or untick purchases).`);
      }
    await ensureStock();
    const lastClosed = await lastClosedDate();
    const skipped: string[] = [];
    const added = { purchases: 0, sales: 0, receipts: 0, payments: 0, items: 0, parties: 0, groups: 0 };

    const batchId = await db.$transaction(
      async (tx) => {
        const batch = await tx.importBatch.create({ data: { source: d.files.map((f) => f.name).join(", ").slice(0, 500), summary: {}, userId: user.id } });
        const [doneV, doneT] = await Promise.all([
          tx.voucher.findMany({ where: { clientKey: { in: [...p.purchases, ...p.money].map((r) => r.key) } }, select: { clientKey: true } }),
          tx.dailySalesTotal.findMany({ where: { sourceKey: { in: p.sales.map((r) => r.key) } }, select: { sourceKey: true } }),
        ]);
        const done = new Set([...doneV.map((v) => v.clientKey), ...doneT.map((t) => t.sourceKey)]);

        // groups and items
        const groups = new Map((await tx.productGroup.findMany()).map((g) => [g.name.toLowerCase(), g.id]));
        const products = new Map((await tx.product.findMany({ select: { id: true, name: true, groupId: true } })).map((x) => [x.name.toLowerCase(), x]));
        const productFor = async (chatItem: string) => {
          const it = d.items[cleanItem(chatItem)];
          const ex = products.get(it.name.toLowerCase());
          if (ex) {
            if (!ex.groupId) throw new Error(`"${ex.name}" has no group. Set it in Stock first.`);
            return ex;
          }
          let gid = groups.get(it.group.toLowerCase());
          if (!gid) {
            gid = (await tx.productGroup.create({ data: { name: it.group } })).id;
            groups.set(it.group.toLowerCase(), gid);
            added.groups++;
          }
          const created = await tx.product.create({ data: { name: it.name, groupId: gid, unit: it.unit }, select: { id: true, name: true, groupId: true } });
          products.set(it.name.toLowerCase(), created);
          added.items++;
          return created;
        };

        // parties
        const parties = new Map((await tx.party.findMany({ select: { id: true, name: true, type: true } })).map((x) => [x.name.toLowerCase(), x]));
        const partyFor = async (detected: string, type: "CUSTOMER" | "SUPPLIER") => {
          const name = d.parties[cleanParty(detected)] ?? cleanParty(detected);
          const ex = parties.get(name.toLowerCase());
          if (ex) {
            if (ex.type !== type && ex.type !== "BOTH") {
              await tx.party.update({ where: { id: ex.id }, data: { type: "BOTH" } });
              ex.type = "BOTH";
            }
            return ex.id;
          }
          const created = await tx.party.create({ data: { name, type }, select: { id: true, name: true, type: true } });
          parties.set(name.toLowerCase(), created);
          added.parties++;
          return created.id;
        };

        const touched: number[] = [];
        let minDate = "9999-12-31";
        if (d.include.purchases)
          for (const r of p.purchases) {
            if (done.has(r.key)) continue;
            if (lastClosed && r.date <= lastClosed) {
              skipped.push(`Purchase ${r.date} ${r.item} ₹${r.amount}: that date is in a closed day`);
              continue;
            }
            const prod = await productFor(r.item);
            const dup = await tx.voucher.findFirst({ where: { type: "PURCHASE", status: "ACTIVE", date: toDate(r.date), amount: r.amount, importBatchId: null, lines: { some: { productId: prod.id } } }, select: { number: true } });
            if (dup) {
              skipped.push(`Purchase ${r.date} ${prod.name} ₹${r.amount}: looks already entered as ${dup.number}`);
              continue;
            }
            const number = await nextNumber(tx, "PURCHASE");
            await tx.voucher.create({
              data: {
                number, type: "PURCHASE", date: toDate(r.date), amount: r.amount, paidAmount: r.amount, accountId: null, clientKey: r.key, importBatchId: batch.id, createdById: user.id,
                note: `From WhatsApp (${r.at}). Payment is in the Receipts & Payments records, not linked to this bill.${r.detail ? " " + r.detail : ""}`.slice(0, 500),
                lines: { create: [{ productId: prod.id, groupId: prod.groupId, qty: r.qty, amount: r.amount }] },
              },
            });
            touched.push(prod.id);
            if (r.date < minDate) minDate = r.date;
            added.purchases++;
          }
        if (d.include.money)
          for (const r of p.money) {
            if (done.has(r.key)) continue;
            const partyId = await partyFor(r.party, r.type === "RECEIPT" ? "CUSTOMER" : "SUPPLIER");
            const dup = await tx.voucher.findFirst({ where: { type: r.type, status: "ACTIVE", date: toDate(r.date), amount: r.amount, partyId, importBatchId: null }, select: { number: true } });
            if (dup) {
              skipped.push(`${r.type === "RECEIPT" ? "Receipt" : "Payment"} ${r.date} ${cleanParty(r.party)} ₹${r.amount}: looks already entered as ${dup.number}`);
              continue;
            }
            const number = await nextNumber(tx, r.type);
            await tx.voucher.create({
              data: { number, type: r.type, date: toDate(r.date), partyId, accountId: d.moneyAccountId, amount: r.amount, clientKey: r.key, importBatchId: batch.id, createdById: user.id, note: [r.note, `From WhatsApp (${r.at})`].filter(Boolean).join(" · ").slice(0, 500) },
            });
            if (r.type === "RECEIPT") added.receipts++;
            else added.payments++;
          }
        if (d.include.sales)
          for (const r of p.sales) {
            if (done.has(r.key)) continue;
            const existing = await tx.dailySalesTotal.findFirst({ where: { date: toDate(r.date), channel: r.channel }, select: { id: true } });
            if (existing) {
              skipped.push(`${r.channel === "RETAIL" ? "Retail" : "Wholesale"} total ${r.date}: a day total for that date already exists`);
              continue;
            }
            await tx.dailySalesTotal.create({
              data: { date: toDate(r.date), channel: r.channel, sales: r.sales, profit: r.profit, accountId: r.channel === "RETAIL" ? d.retailAccountId : d.wholesaleAccountId, note: [r.note, `From WhatsApp (${r.at})`].filter(Boolean).join(" · "), sourceKey: r.key, importBatchId: batch.id },
            });
            added.sales++;
          }
        if (touched.length) await refreshStock(tx, touched, minDate);
        const summary = { added, skipped, flags: p.flags.length, info: p.info };
        await tx.importBatch.update({ where: { id: batch.id }, data: { summary } });
        await audit(tx, user, "import", batch.id, "create", `WhatsApp import: ${added.purchases} purchases, ${added.sales} sales day totals, ${added.receipts} receipts, ${added.payments} payments`, undefined, summary);
        return batch.id;
      },
      { timeout: 120000, maxWait: 20000 },
    );
    revalidatePath("/", "layout");
    const total = added.purchases + added.sales + added.receipts + added.payments;
    return {
      ok: total
        ? `Imported ${added.purchases} purchases, ${added.sales} daily sales totals, ${added.receipts} receipts and ${added.payments} payments (import #${batchId}). Added ${added.items} items, ${added.parties} customers/suppliers, ${added.groups} groups.`
        : "Nothing new to import: these messages were imported before.",
      skipped,
    };
  } catch (e) {
    return { error: e instanceof z.ZodError ? e.issues[0]?.message : e instanceof Error ? e.message : "Import failed" };
  }
}

/** Removes everything one import added (entries only; items and parties stay). Refused if any entry was edited since. */
export async function undoImport(_: unknown, fd: FormData): Promise<{ error?: string; ok?: string }> {
  try {
    const user = await requireOwner();
    const id = z.coerce.number().int().positive().parse(fd.get("id"));
    await ensureStock();
    await db.$transaction(
      async (tx) => {
        const b = await tx.importBatch.findUniqueOrThrow({ where: { id } });
        if (b.undoneAt) throw new Error("This import was already undone.");
        const vs = await tx.voucher.findMany({ where: { importBatchId: id }, select: { id: true, number: true, date: true, updatedById: true, lines: { select: { productId: true } } } });
        const edited = vs.filter((v) => v.updatedById !== null);
        if (edited.length) throw new Error(`Some imported entries were edited since (${edited.slice(0, 5).map((v) => v.number).join(", ")}). Cancel those one by one instead.`);
        const last = await lastClosedDate(tx);
        const stockV = vs.filter((v) => v.lines.length);
        if (last && stockV.some((v) => fromDate(v.date) <= last)) throw new Error("Some imported purchases are in closed days. Reopen those days first.");
        await tx.voucher.deleteMany({ where: { importBatchId: id } });
        const t = await tx.dailySalesTotal.deleteMany({ where: { importBatchId: id } });
        const pids = stockV.flatMap((v) => v.lines.map((l) => l.productId));
        if (pids.length) await refreshStock(tx, pids, stockV.map((v) => fromDate(v.date)).sort()[0]);
        await tx.importBatch.update({ where: { id }, data: { undoneAt: new Date() } });
        await audit(tx, user, "import", id, "delete", `WhatsApp import #${id} undone: ${vs.length} entries and ${t.count} day totals removed`);
      },
      { timeout: 60000 },
    );
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Undo failed" };
  }
  revalidatePath("/", "layout");
  return { ok: "Import undone." };
}
