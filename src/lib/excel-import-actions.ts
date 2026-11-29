"use server";

// Excel import: the owner uploads the import workbook (Items, Parties, Purchases, Sales, Receipts,
// Payments, Expenses), checks the preview and imports. Each row is imported once: rows taken from
// WhatsApp carry the same fingerprint as the WhatsApp import, so the two never double up.
// The whole import is one batch that can be undone from Settings → Import.

import { z } from "zod";
import { db } from "./db";
import { requireOwner } from "./auth";
import { audit } from "./audit";
import { nextNumber, lastClosedDate } from "./ledger";
import { refreshStock, ensureStock } from "./stock";
import { readWorkbook, type XBook } from "./excel-sheet";
import { toDate } from "./dates";

const MAX = 5_000_000;

export type ExcelPreview = {
  file: string;
  sheets: string[];
  counts: { items: number; newItems: number; groups: number; newGroups: number; parties: number; newParties: number; purchases: number; purchaseTotal: number; retail: number; retailTotal: number; wholesale: number; wholesaleTotal: number; receipts: number; receiptTotal: number; payments: number; paymentTotal: number; expenses: number; expenseTotal: number; already: number };
  range: { from: string; to: string } | null;
  errors: string[];
  accounts: { id: number; name: string; type: string }[];
  defaultAccountId: number | null;
  closedUpTo: string | null;
};

async function load(fd: FormData): Promise<{ name: string; book: XBook }> {
  const f = fd.get("file");
  if (!(f instanceof Blob) || f.size === 0) throw new Error("Choose the Excel file first.");
  if (f.size > MAX) throw new Error("The file is too big (over 5 MB).");
  const name = (f as File).name ?? "import.xlsx";
  if (!/\.xlsx$/i.test(name)) throw new Error("Choose an Excel .xlsx file.");
  try {
    return { name, book: await readWorkbook(Buffer.from(await f.arrayBuffer())) };
  } catch {
    throw new Error("Could not read this file as an Excel workbook.");
  }
}

/** Errors that stop the import: unreadable rows, and purchase items with no group anywhere. */
async function blockers(book: XBook) {
  const errors = [...book.errors];
  const sheetItems = new Map(book.items.map((i) => [i.name.toLowerCase(), i]));
  const existing = new Map((await db.product.findMany({ select: { name: true, groupId: true } })).map((p) => [p.name.toLowerCase(), p]));
  for (const p of book.purchases) {
    const ex = existing.get(p.item.toLowerCase());
    if (ex) {
      if (!ex.groupId) errors.push(`Purchases row ${p.row}: "${p.item}" is in the portal without a group. Set its group in Stock first.`);
    } else if (!sheetItems.get(p.item.toLowerCase())?.group && !p.group) errors.push(`Purchases row ${p.row}: "${p.item}" has no group (add it to the Items sheet).`);
  }
  return errors;
}

export async function previewExcelImport(fd: FormData): Promise<{ error?: string; preview?: ExcelPreview }> {
  try {
    await requireOwner();
    const { name, book } = await load(fd);
    const vKeys = [...book.purchases, ...book.money, ...book.expenses].map((r) => r.key);
    const [products, groups, parties, accounts, doneV, doneT, closed] = await Promise.all([
      db.product.findMany({ select: { name: true } }),
      db.productGroup.findMany({ select: { name: true } }),
      db.party.findMany({ select: { name: true } }),
      db.account.findMany({ where: { active: true }, select: { id: true, name: true, type: true }, orderBy: { id: "asc" } }),
      db.voucher.findMany({ where: { clientKey: { in: vKeys } }, select: { clientKey: true } }),
      db.dailySalesTotal.findMany({ where: { sourceKey: { in: book.sales.map((r) => r.key) } }, select: { sourceKey: true } }),
      lastClosedDate(),
    ]);
    const has = (list: { name: string }[]) => {
      const s = new Set(list.map((x) => x.name.toLowerCase()));
      return (n: string) => s.has(n.toLowerCase());
    };
    const hasP = has(products), hasG = has(groups), hasParty = has(parties);
    const itemNames = new Set([...book.items.map((i) => i.name), ...book.purchases.map((p) => p.item)].map((n) => n.toLowerCase()));
    const groupNames = new Set([...book.items.map((i) => i.group), ...book.purchases.flatMap((p) => (p.group ? [p.group] : []))].map((n) => n.toLowerCase()));
    const partyNames = new Set([...book.parties.map((p) => p.name), ...book.money.map((m) => m.party), ...book.purchases.flatMap((p) => (p.supplier ? [p.supplier] : []))].map((n) => n.toLowerCase()));
    const done = new Set([...doneV.map((v) => v.clientKey), ...doneT.map((t) => t.sourceKey)]);
    const sum = (xs: { amount: number }[]) => xs.reduce((a, x) => a + x.amount, 0);
    const rec = book.money.filter((m) => m.type === "RECEIPT"), pay = book.money.filter((m) => m.type === "PAYMENT");
    const retail = book.sales.filter((s) => s.channel === "RETAIL"), wholesale = book.sales.filter((s) => s.channel === "WHOLESALE");
    const dates = [...book.purchases, ...book.sales, ...book.money, ...book.expenses].map((r) => r.date).sort();
    return {
      preview: {
        file: name,
        sheets: book.sheets,
        counts: {
          items: itemNames.size, newItems: [...itemNames].filter((n) => !hasP(n)).length,
          groups: groupNames.size, newGroups: [...groupNames].filter((n) => !hasG(n)).length,
          parties: partyNames.size, newParties: [...partyNames].filter((n) => !hasParty(n)).length,
          purchases: book.purchases.length, purchaseTotal: sum(book.purchases),
          retail: retail.length, retailTotal: retail.reduce((a, s) => a + s.sales, 0),
          wholesale: wholesale.length, wholesaleTotal: wholesale.reduce((a, s) => a + s.sales, 0),
          receipts: rec.length, receiptTotal: sum(rec), payments: pay.length, paymentTotal: sum(pay),
          expenses: book.expenses.length, expenseTotal: sum(book.expenses),
          already: [...book.purchases, ...book.money, ...book.expenses, ...book.sales].filter((r) => done.has(r.key)).length,
        },
        range: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
        errors: await blockers(book),
        accounts,
        defaultAccountId: accounts.find((a) => a.type === "CASH")?.id ?? accounts[0]?.id ?? null,
        closedUpTo: closed,
      },
    };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not read the file" };
  }
}

export type ExcelImportResult = { error?: string; ok?: string; skipped?: string[]; added?: Record<string, number> };

export async function runExcelImport(fd: FormData): Promise<ExcelImportResult> {
  try {
    const user = await requireOwner();
    const { name, book } = await load(fd);
    const defaultAccountId = z.coerce.number().int().positive("Choose the default cash/bank account").parse(fd.get("accountId"));
    // Day sales totals change a cash/bank balance only when the owner asks for it (same as the WhatsApp import)
    const postSales = fd.get("postSales") === "1";
    const errors = await blockers(book);
    if (errors.length) throw new Error(`Fix these rows first: ${errors.slice(0, 5).join("; ")}${errors.length > 5 ? ` (and ${errors.length - 5} more)` : ""}`);
    await ensureStock();
    const lastClosed = await lastClosedDate();
    const skipped: string[] = [];
    const added = { purchases: 0, sales: 0, receipts: 0, payments: 0, expenses: 0, items: 0, parties: 0, groups: 0, categories: 0 };
    const inr = (n: number) => "₹" + n.toLocaleString("en-IN");

    const batchId = await db.$transaction(
      async (tx) => {
        const batch = await tx.importBatch.create({ data: { source: `Excel: ${name}`.slice(0, 500), summary: {}, userId: user.id } });
        const [doneV, doneT] = await Promise.all([
          tx.voucher.findMany({ where: { clientKey: { in: [...book.purchases, ...book.money, ...book.expenses].map((r) => r.key) } }, select: { clientKey: true } }),
          tx.dailySalesTotal.findMany({ where: { sourceKey: { in: book.sales.map((r) => r.key) } }, select: { sourceKey: true } }),
        ]);
        const done = new Set([...doneV.map((v) => v.clientKey), ...doneT.map((t) => t.sourceKey)]);

        // accounts by name ("Cash"); anything else goes to the default account
        const accounts = new Map((await tx.account.findMany({ where: { active: true }, select: { id: true, name: true } })).map((a) => [a.name.toLowerCase(), a.id]));
        const accountFor = (n: string | null) => (n && accounts.get(n.toLowerCase())) || defaultAccountId;

        // groups and items
        const groups = new Map((await tx.productGroup.findMany()).map((g) => [g.name.toLowerCase(), g.id]));
        const groupFor = async (g: string) => {
          let id = groups.get(g.toLowerCase());
          if (!id) {
            id = (await tx.productGroup.create({ data: { name: g } })).id;
            groups.set(g.toLowerCase(), id);
            added.groups++;
          }
          return id;
        };
        const products = new Map((await tx.product.findMany({ select: { id: true, name: true, groupId: true, code: true } })).map((x) => [x.name.toLowerCase(), x]));
        const codes = new Set([...products.values()].flatMap((p) => (p.code ? [p.code.toLowerCase()] : [])));
        const sheetItems = new Map(book.items.map((i) => [i.name.toLowerCase(), i]));
        const productFor = async (item: string, group: string | null, unit: string | null) => {
          const ex = products.get(item.toLowerCase());
          if (ex) return ex;
          const si = sheetItems.get(item.toLowerCase());
          const gid = await groupFor((si?.group || group)!);
          const code = si?.code && !codes.has(si.code.toLowerCase()) ? si.code : null;
          const created = await tx.product.create({ data: { name: si?.name ?? item, code, groupId: gid, unit: si?.unit || unit || "pcs" }, select: { id: true, name: true, groupId: true, code: true } });
          if (code) codes.add(code.toLowerCase());
          products.set(item.toLowerCase(), created);
          added.items++;
          return created;
        };
        for (const i of book.items) await productFor(i.name, i.group, i.unit);

        // parties: the Parties sheet first, then any name used in the entries
        const parties = new Map((await tx.party.findMany({ select: { id: true, name: true, type: true } })).map((x) => [x.name.toLowerCase(), x]));
        const sheetParties = new Map(book.parties.map((p) => [p.name.toLowerCase(), p]));
        const partyFor = async (n: string, need: "CUSTOMER" | "SUPPLIER" | "BOTH") => {
          const ex = parties.get(n.toLowerCase());
          if (ex) {
            if (ex.type !== need && ex.type !== "BOTH") {
              await tx.party.update({ where: { id: ex.id }, data: { type: "BOTH" } });
              ex.type = "BOTH";
            }
            return ex.id;
          }
          const sp = sheetParties.get(n.toLowerCase());
          const type = sp && sp.type !== need && sp.type !== "BOTH" ? "BOTH" : sp?.type ?? need;
          const created = await tx.party.create({ data: { name: sp?.name ?? n, type, town: sp?.town ?? null, phone: sp?.phone ?? null, openingBalance: sp?.openingBalance ?? 0 }, select: { id: true, name: true, type: true } });
          parties.set(n.toLowerCase(), created);
          added.parties++;
          return created.id;
        };
        for (const p of book.parties) await partyFor(p.name, p.type);

        const touched: number[] = [];
        let minDate = "9999-12-31";
        for (const r of book.purchases) {
          if (done.has(r.key)) continue;
          if (lastClosed && r.date <= lastClosed) {
            skipped.push(`Purchase ${r.date} ${r.item} ${inr(r.amount)}: that date is in a closed day`);
            continue;
          }
          const prod = await productFor(r.item, r.group, r.unit);
          const partyId = r.supplier ? await partyFor(r.supplier, "SUPPLIER") : null;
          const dup = await tx.voucher.findFirst({ where: { type: "PURCHASE", status: "ACTIVE", date: toDate(r.date), amount: r.amount, importBatchId: null, lines: { some: { productId: prod.id } } }, select: { number: true } });
          if (dup) {
            skipped.push(`Purchase ${r.date} ${prod.name} ${inr(r.amount)}: looks already entered as ${dup.number}`);
            continue;
          }
          await tx.voucher.create({
            data: {
              number: await nextNumber(tx, "PURCHASE"), type: "PURCHASE", date: toDate(r.date), partyId, billNo: r.billNo,
              // With a supplier the bill is on credit and the Payments sheet settles it; without one it is treated as paid
              // (its payment is in the Payments sheet but not linked to a supplier's bill).
              amount: r.amount, paidAmount: partyId ? 0 : r.amount, accountId: null, clientKey: r.key, importBatchId: batch.id, createdById: user.id,
              note: [`From Excel (${name}, row ${r.row})`, partyId ? "" : "Payment is in the Payments records, not linked to this bill.", r.note].filter(Boolean).join(" · ").slice(0, 500),
              lines: { create: [{ productId: prod.id, groupId: prod.groupId, qty: r.qty, amount: r.amount }] },
            },
          });
          touched.push(prod.id);
          if (r.date < minDate) minDate = r.date;
          added.purchases++;
        }

        for (const r of book.money) {
          if (done.has(r.key)) continue;
          const partyId = await partyFor(r.party, r.type === "RECEIPT" ? "CUSTOMER" : "SUPPLIER");
          const dup = await tx.voucher.findFirst({ where: { type: r.type, status: "ACTIVE", date: toDate(r.date), amount: r.amount, partyId, importBatchId: null }, select: { number: true } });
          if (dup) {
            skipped.push(`${r.type === "RECEIPT" ? "Receipt" : "Payment"} ${r.date} ${r.party} ${inr(r.amount)}: looks already entered as ${dup.number}`);
            continue;
          }
          await tx.voucher.create({
            data: { number: await nextNumber(tx, r.type), type: r.type, date: toDate(r.date), partyId, accountId: accountFor(r.account), amount: r.amount, clientKey: r.key, importBatchId: batch.id, createdById: user.id, note: [r.note, `From Excel (${name}, row ${r.row})`].filter(Boolean).join(" · ").slice(0, 500) },
          });
          if (r.type === "RECEIPT") added.receipts++;
          else added.payments++;
        }

        const cats = new Map((await tx.expenseCategory.findMany()).map((c) => [c.name.toLowerCase(), c.id]));
        for (const r of book.expenses) {
          if (done.has(r.key)) continue;
          let cid = cats.get(r.category.toLowerCase());
          if (!cid) {
            cid = (await tx.expenseCategory.create({ data: { name: r.category } })).id;
            cats.set(r.category.toLowerCase(), cid);
            added.categories++;
          }
          const dup = await tx.voucher.findFirst({ where: { type: "EXPENSE", status: "ACTIVE", date: toDate(r.date), amount: r.amount, expenseCategoryId: cid, importBatchId: null }, select: { number: true } });
          if (dup) {
            skipped.push(`Expense ${r.date} ${r.category} ${inr(r.amount)}: looks already entered as ${dup.number}`);
            continue;
          }
          await tx.voucher.create({
            data: { number: await nextNumber(tx, "EXPENSE"), type: "EXPENSE", date: toDate(r.date), expenseCategoryId: cid, accountId: accountFor(r.account), amount: r.amount, clientKey: r.key, importBatchId: batch.id, createdById: user.id, note: [r.note, `From Excel (${name}, row ${r.row})`].filter(Boolean).join(" · ").slice(0, 500) },
          });
          added.expenses++;
        }

        for (const r of book.sales) {
          if (done.has(r.key)) continue;
          const existing = await tx.dailySalesTotal.findFirst({ where: { date: toDate(r.date), channel: r.channel }, select: { id: true } });
          if (existing) {
            skipped.push(`${r.channel === "RETAIL" ? "Retail" : "Wholesale"} total ${r.date}: a day total for that date already exists`);
            continue;
          }
          await tx.dailySalesTotal.create({
            data: { date: toDate(r.date), channel: r.channel, sales: r.sales, profit: r.profit, accountId: postSales ? accountFor(r.account) : null, note: [r.note, `From Excel (${name}, row ${r.row})`].filter(Boolean).join(" · ").slice(0, 500), sourceKey: r.key, importBatchId: batch.id },
          });
          added.sales++;
        }

        if (touched.length) await refreshStock(tx, touched, minDate);
        const summary = { added, skipped };
        await tx.importBatch.update({ where: { id: batch.id }, data: { summary } });
        await audit(tx, user, "import", batch.id, "create", `Excel import (${name}): ${added.purchases} purchases, ${added.sales} sales day totals, ${added.receipts} receipts, ${added.payments} payments, ${added.expenses} expenses`, undefined, summary);
        return batch.id;
      },
      { timeout: 180000, maxWait: 20000 },
    );
    const total = added.purchases + added.sales + added.receipts + added.payments + added.expenses;
    return {
      ok: total || added.items || added.parties
        ? `Imported ${added.purchases} purchases, ${added.sales} daily sales totals, ${added.receipts} receipts, ${added.payments} payments and ${added.expenses} expenses (import #${batchId}). Added ${added.items} items, ${added.groups} groups and ${added.parties} customers/suppliers.`
        : "Nothing new to import: these rows were imported before.",
      skipped,
      added,
    };
  } catch (e) {
    return { error: e instanceof z.ZodError ? e.issues[0]?.message : e instanceof Error ? e.message : "Import failed" };
  }
}
