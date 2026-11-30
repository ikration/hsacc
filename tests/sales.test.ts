import { describe, it, expect, vi, beforeAll } from "vitest";

const currentUser = { id: 1, name: "Owner", username: "owner", role: "OWNER" as const };
vi.mock("@/lib/auth", () => ({
  requireUser: async () => currentUser,
  requireEditor: async () => {
    if (currentUser && (currentUser as { role: string }).role === "VIEWER") throw new Error("View-only access: you can look at everything and download PDFs, but not make changes.");
    return currentUser;
  },
  requireOwner: async () => currentUser,
  getUser: async () => currentUser,
  createSession: async () => {},
  destroySession: async () => {},
  verifyLogin: async () => null,
  hashPassword: async (p: string) => "hash:" + p,
}));
class Redirect extends Error {
  constructor(public url: string) {
    super("NEXT_REDIRECT " + url);
  }
}
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Redirect(u); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { PDFDocument } from "pdf-lib";
import { db } from "@/lib/db";
import * as A from "@/lib/actions";
import { previewImport, runImport, undoImport } from "@/lib/import-actions";
import { parseChats, parseDate, parseAmount } from "@/lib/whatsapp";
import { accountBalances, partyBalances, stockPosition, salesSummary } from "@/lib/ledger";
import { groupSummary, DAY_TOTALS } from "@/lib/group-reports";
import { dailyReport } from "@/lib/daily-report";
import { dailyReportPdf } from "@/lib/daily-report-pdf";
import { resetDb } from "./reset";

const fd = (data: unknown) => {
  const f = new FormData();
  f.set("data", JSON.stringify(data));
  return f;
};
const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
async function run(p: Promise<A.FormState>) {
  try {
    const r = await p;
    return r?.error ?? null;
  } catch (e) {
    if (e instanceof Redirect) return null;
    throw e;
  }
}
const bal = async (id: number) => (await accountBalances()).find((a) => a.account.id === id)!.balance.toFixed(2);
const party = async (id: number) => (await partyBalances()).find((p) => p.party.id === id)!.balance.toFixed(2);
const stockOf = async (date: string, id: number) => (await stockPosition(date)).find((s) => s.product.id === id)!;

let cash: number, upi: number, bags: number, nets: number, bagA: number, netA: number, sup: number, cust: number;
const D1 = "2026-11-20", D2 = "2026-11-21";

beforeAll(async () => {
  await resetDb();
  await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
  cash = (await db.account.create({ data: { name: "Cash", type: "CASH", openingBalance: 1000 } })).id;
  upi = (await db.account.create({ data: { name: "UPI", type: "UPI", openingBalance: 500 } })).id;
  bags = (await db.productGroup.create({ data: { name: "Bags" } })).id;
  nets = (await db.productGroup.create({ data: { name: "Net" } })).id;
  bagA = (await db.product.create({ data: { name: "School Bag", unit: "pcs", groupId: bags } })).id;
  netA = (await db.product.create({ data: { name: "Mosquito Net", unit: "pcs", groupId: nets } })).id;
  sup = (await db.party.create({ data: { name: "Bag Supplier", type: "SUPPLIER" } })).id;
  cust = (await db.party.create({ data: { name: "Village Store", type: "CUSTOMER" } })).id;
  // 10 bags at 100 and 20 nets at 50, bought on credit
  expect(await run(A.savePurchase(undefined, fd({ date: "2026-11-19", partyId: sup, paidAmount: 0, lines: [{ productId: bagA, qty: 10, amount: 1000 }, { productId: netA, qty: 20, amount: 1000 }] })))).toBeNull();
});

describe("retail and wholesale sales", () => {
  let retailId: number, wholesaleId: number;

  it("retail sale with split payment reduces stock once and works out profit", async () => {
    expect(await run(A.saveSale(undefined, fd({ channel: "RETAIL", date: D1, lines: [{ productId: bagA, qty: 2, rate: 150, amount: 300 }, { productId: netA, qty: 4, rate: 80, amount: 320 }], payments: [{ accountId: cash, amount: 420 }, { accountId: upi, amount: 200 }] })))).toBeNull();
    const v = await db.voucher.findFirstOrThrow({ where: { type: "SALE" }, include: { lines: true } });
    retailId = v.id;
    expect(v.number).toMatch(/^S/);
    expect(v.channel).toBe("RETAIL");
    expect(v.amount.toFixed(2)).toBe("620.00");
    expect(v.lines.map((l) => l.groupId).sort()).toEqual([bags, nets].sort());
    expect(v.lines.find((l) => l.productId === bagA)!.cost!.toFixed(2)).toBe("200.00");
    expect((await stockOf(D1, bagA)).qty.toString()).toBe("8");
    expect((await stockOf(D1, netA)).qty.toString()).toBe("16");
    expect(await bal(cash)).toBe("1420.00");
    expect(await bal(upi)).toBe("700.00");
  });

  it("credit needs a customer; wholesale needs a customer; money can't exceed the total", async () => {
    expect(await run(A.saveSale(undefined, fd({ channel: "RETAIL", date: D1, lines: [{ productId: bagA, qty: 1, amount: 150 }], payments: [] })))).toMatch(/credit/);
    expect(await run(A.saveSale(undefined, fd({ channel: "WHOLESALE", date: D1, lines: [{ productId: bagA, qty: 1, amount: 150 }], payments: [{ accountId: cash, amount: 150 }] })))).toMatch(/party/);
    expect(await run(A.saveSale(undefined, fd({ channel: "RETAIL", date: D1, lines: [{ productId: bagA, qty: 1, amount: 150 }], payments: [{ accountId: cash, amount: 200 }] })))).toMatch(/more than/);
    expect(await db.voucher.count({ where: { type: "SALE" } })).toBe(1);
  });

  it("wholesale invoice with discount and part payment puts the rest on the customer", async () => {
    expect(await run(A.saveSale(undefined, fd({ channel: "WHOLESALE", date: D1, partyId: cust, discount: 100, lines: [{ productId: bagA, qty: 4, rate: 130, amount: 520 }, { productId: netA, qty: 10, rate: 58, amount: 580 }], payments: [{ accountId: cash, amount: 400 }] })))).toBeNull();
    const v = await db.voucher.findFirstOrThrow({ where: { type: "SALE", channel: "WHOLESALE" }, include: { lines: true } });
    wholesaleId = v.id;
    expect(v.amount.toFixed(2)).toBe("1000.00");
    expect(v.lines.reduce((a, l) => a + Number(l.amount), 0)).toBe(1000);
    expect(await party(cust)).toBe("600.00");
    expect(await bal(cash)).toBe("1820.00");
  });

  it("sales summary keeps retail and wholesale apart and splits cash, bank and credit", async () => {
    const s = await salesSummary(D1, D1);
    expect(s.retail.toFixed(2)).toBe("620.00");
    expect(s.wholesale.toFixed(2)).toBe("1000.00");
    expect(s.cash.toFixed(2)).toBe("820.00");
    expect(s.bank.toFixed(2)).toBe("200.00");
    expect(s.credit.toFixed(2)).toBe("600.00");
    // Profit comes only from cost typed at the sale (Cost & Margin). These item-wise sales had none, so
    // they are Cost pending: no profit is assumed (the stock average cost from purchases isn't used).
    expect(s.profit.toFixed(2)).toBe("0.00");
    expect(s.costedSales.toFixed(2)).toBe("0.00");
    expect(s.pendingSales.toFixed(2)).toBe("1620.00");
  });

  it("a receipt reduces the customer balance without adding sales", async () => {
    expect(await run(A.saveMoney(undefined, fd({ type: "RECEIPT", date: D2, partyId: cust, accountId: upi, amount: 250 })))).toBeNull();
    expect(await party(cust)).toBe("350.00");
    expect((await salesSummary(D1, D2)).total.toFixed(2)).toBe("1620.00");
  });

  it("editing a sale replaces its stock, money and customer effects", async () => {
    expect(await run(A.saveSale(undefined, fd({ id: wholesaleId, channel: "WHOLESALE", date: D1, partyId: cust, lines: [{ productId: bagA, qty: 1, rate: 130, amount: 130 }], payments: [{ accountId: cash, amount: 130 }] })))).toBeNull();
    expect((await stockOf(D1, bagA)).qty.toString()).toBe("7");
    expect((await stockOf(D1, netA)).qty.toString()).toBe("16");
    expect(await party(cust)).toBe("-250.00"); // paid 250 earlier, now owes nothing
    expect(await bal(cash)).toBe("1550.00");
  });

  it("cancelling a sale reverses stock and money", async () => {
    expect(await run(A.cancelVoucher(undefined, form({ id: String(retailId), reason: "entered twice" })))).toBeNull();
    expect((await stockOf(D1, bagA)).qty.toString()).toBe("9");
    expect((await stockOf(D1, netA)).qty.toString()).toBe("20");
    expect(await bal(cash)).toBe("1130.00");
    expect(await bal(upi)).toBe("750.00");
  });

  it("group-wise report counts sale invoices by the group saved on the line", async () => {
    const rows = await groupSummary({ from: D1, to: D1, channel: "WHOLESALE" }, false);
    const b = rows.find((r) => r.key === bags)!;
    expect(b.sales.toFixed(2)).toBe("130.00");
    expect(b.profit.toFixed(2)).toBe("30.00");
    expect(rows.find((r) => r.key === nets)?.sales.toFixed(2) ?? "0.00").toBe("0.00");
  });
});

// ---------- WhatsApp import (synthetic messages in the same layout as the shop's chats) ----------

const purchaseChat = [
  "15/11/2026, 10:15 am - Shop: Date: 15.11.26",
  "Item: Test Khaad",
  "Qty: 10 pcs",
  "Total: 1,000/-",
  "15/11/2026, 11:00 am - Shop: Date: 15.11.26 to 16.11.26",
  "Item: Something",
  "Qty: 5 pcs",
  "Total: 500/-",
].join("\n");
const salesChat = [
  "16/11/2026, 9:00 pm - Shop: Date - 16.11.26",
  "*Retail*",
  "Sales: 5,000/-",
  "Margin: 1,000/-",
  "*Wholesale*",
  "Sales: 2,000",
  "Margin: 300",
  "Total sales: 7,000",
].join("\n");
const moneyChat = [
  "17/11/2026, 6:00 pm - Shop: Receipt",
  "From: Test Customer",
  "Amount: 400/-",
  "Comment: nil",
  "17/11/2026, 6:02 pm - Shop: Receipt",
  "From: Test Customer bhai",
  "Amount: 100",
  "17/11/2026, 6:05 pm - Shop: Payment",
  "To: all",
  "Amount: 900",
].join("\n");
const files = [
  { name: "WhatsApp Chat with HS - Purchase.txt", text: purchaseChat },
  { name: "WhatsApp Chat with HS - Sales.txt", text: salesChat },
  { name: "WhatsApp Chat with HS - Receipts & Payments.txt", text: moneyChat },
];

describe("WhatsApp import", () => {
  it("parses clear records and flags unclear ones instead of guessing", () => {
    expect(parseDate("22.9.26", "2026-09-25")).toBe("2026-09-22");
    expect(parseDate("1.10.26 to 5.10.26", "2026-10-05")).toBeNull();
    expect(parseDate("30.11.26", "2026-11-01")).toBeNull(); // after the message was sent
    expect(parseAmount("1,78,085/-")).toBe(178085);
    expect(parseAmount("abc")).toBeNull();
    const p = parseChats(files);
    expect(p.purchases).toHaveLength(1);
    expect(p.sales.map((s) => [s.channel, s.sales, s.profit])).toEqual([["RETAIL", 5000, 1000], ["WHOLESALE", 2000, 300]]);
    expect(p.money).toHaveLength(2);
    expect(p.flags.map((f) => f.reason).join(" | ")).toMatch(/not one clear date.*No single supplier/);
  });

  let batch: number;
  it("imports once, and a second import of the same chats adds nothing", async () => {
    const pv = (await previewImport({ files })).preview!;
    expect(pv.items[0].group).toBe("Khaad");
    expect(pv.parties.map((x) => x.name)).toEqual(["Test Customer", "Test Customer"]); // same person, suggested as one
    const input = {
      files,
      items: Object.fromEntries(pv.items.map((i) => [i.chatName, { name: i.name, group: i.group, unit: i.unit }])),
      parties: Object.fromEntries(pv.parties.map((x) => [x.detected, x.name])),
      moneyAccountId: cash,
      retailAccountId: null,
      wholesaleAccountId: null,
      include: { purchases: true, sales: true, money: true },
    };
    const before = await bal(cash);
    const r = await runImport(input);
    expect(r.error).toBeUndefined();
    batch = (await db.importBatch.findFirstOrThrow({ orderBy: { id: "desc" } })).id;
    expect(await db.voucher.count({ where: { importBatchId: batch } })).toBe(3);
    expect(await db.party.count({ where: { name: { startsWith: "Test Customer" } } })).toBe(1);
    expect(await db.dailySalesTotal.count({ where: { importBatchId: batch } })).toBe(2);
    expect(await bal(cash)).toBe((Number(before) + 500).toFixed(2)); // receipt only; day sales not posted
    const s = await salesSummary("2026-11-16", "2026-11-16");
    expect(s.retail.toFixed(2)).toBe("5000.00");
    expect(s.unlinked.toFixed(2)).toBe("7000.00");

    await runImport(input);
    expect(await db.voucher.count({ where: { importBatchId: { not: null } } })).toBe(3);
    expect(await db.dailySalesTotal.count()).toBe(2);
    expect((await previewImport({ files })).preview!.counts.already).toBe(5);
  });

  it("day totals show in group-wise reports as their own row", async () => {
    const rows = await groupSummary({ from: "2026-11-16", to: "2026-11-16" }, false);
    expect(rows.find((r) => r.key === DAY_TOTALS)!.sales.toFixed(2)).toBe("7000.00");
  });

  it("undo removes only that import's entries", async () => {
    const res = await undoImport(undefined, form({ id: String(batch) }));
    expect(res.error).toBeUndefined();
    expect(await db.voucher.count({ where: { importBatchId: batch } })).toBe(0);
    expect(await db.dailySalesTotal.count()).toBe(0);
    expect(await db.voucher.count({ where: { type: "SALE" } })).toBe(2); // manual sales untouched
  });
});

describe("daily report", () => {
  it("has exactly 4 pages and cash/bank reconcile", async () => {
    // a day with every kind of money movement
    const D = "2026-11-22";
    await run(A.saveSale(undefined, fd({ channel: "RETAIL", date: D, lines: [{ productId: bagA, qty: 1, amount: 160 }], payments: [{ accountId: cash, amount: 100 }, { accountId: upi, amount: 60 }] })));
    await run(A.saveSale(undefined, fd({ channel: "WHOLESALE", date: D, partyId: cust, lines: [{ productId: netA, qty: 5, amount: 300 }], payments: [{ accountId: upi, amount: 100 }] })));
    await run(A.saveMoney(undefined, fd({ type: "RECEIPT", date: D, partyId: cust, accountId: cash, amount: 50 })));
    await run(A.saveMoney(undefined, fd({ type: "PAYMENT", date: D, partyId: sup, accountId: cash, amount: 500 })));
    await run(A.saveMoney(undefined, fd({ type: "TRANSFER", date: D, accountId: upi, toAccountId: cash, amount: 200 })));
    const r = await dailyReport(D);
    expect(r.retail.total.sales.toFixed(2)).toBe("160.00");
    expect(r.wholesale.total.sales.toFixed(2)).toBe("300.00");
    expect(r.wholesale.rows[0].group).toBe("Net");
    expect(r.receipts).toHaveLength(1);
    expect(r.receiptTotals.cash.toFixed(2)).toBe("50.00");
    expect(r.flow.cash.inRetail.toFixed(2)).toBe("100.00");
    expect(r.flow.bank.inWholesale.toFixed(2)).toBe("100.00");
    expect(r.flow.cash.outSupplier.toFixed(2)).toBe("500.00");
    expect(r.flow.cash.transferIn.toFixed(2)).toBe("200.00");
    expect(r.flow.bank.transferOut.toFixed(2)).toBe("200.00");
    expect(r.reconciled).toBe(true);
    expect(r.flow.cash.closing.minus(r.flow.cash.opening).toFixed(2)).toBe("-150.00"); // 100 + 50 + 200 - 500
    const pdf = await PDFDocument.load(await dailyReportPdf(r));
    expect(pdf.getPageCount()).toBe(4);
  });

  it("an empty day still gives 4 pages", async () => {
    const pdf = await PDFDocument.load(await dailyReportPdf(await dailyReport("2026-11-01")));
    expect(pdf.getPageCount()).toBe(4);
  });
});
