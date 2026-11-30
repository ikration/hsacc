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
vi.mock("next/navigation", () => ({ redirect: () => { throw new Error("redirect"); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import ExcelJS from "exceljs";
import { db } from "@/lib/db";
import { previewExcelImport, runExcelImport } from "@/lib/excel-import-actions";
import { undoImport } from "@/lib/import-actions";
import { readWorkbook, date, num } from "@/lib/excel-sheet";
import { accountBalances, partyBalances, stockPosition } from "@/lib/ledger";
import { parseChats } from "@/lib/whatsapp";
import { resetDb } from "./reset";

let cash: number, upi: number;
const bal = async (id: number) => (await accountBalances()).find((a) => a.account.id === id)!.balance.toFixed(2);
const partyBal = async (name: string) => (await partyBalances()).find((p) => p.party.name === name)!.balance.toFixed(2);

// One purchase message from the WhatsApp chat, so the Excel row can carry its fingerprint
const purchaseChat = ["20/11/2026, 10:00 am - Shop: Date : 20.11.26", "Item : khaad maal", "Qty: 10 dzn", "Price 110/-", "Total : 1,100/-"].join("\n");
const waKey = parseChats([{ name: "Purchase.txt", text: purchaseChat }]).purchases[0].key;

async function workbook(opts: { badRow?: boolean } = {}) {
  const wb = new ExcelJS.Workbook();
  const add = (name: string, head: string[], rows: unknown[][]) => {
    const ws = wb.addWorksheet(name);
    ws.addRow(head);
    rows.forEach((r) => ws.addRow(r));
  };
  const d = (s: string) => new Date(s + "T00:00:00Z");
  add("Read Me", ["Anything"], [["is ignored"]]);
  add("Items", ["Item name", "Group", "Unit", "Code", "Check"], [["Khaad", "Khaad", "dzn", "", ""], ["Duffle", "Bags", "pcs", "DF-1", "note"]]);
  add("Parties", ["Name", "Type", "Town", "Phone", "Opening balance (+ they owe, - we owe)"], [["Asif Bhai", "SUPPLIER", "Bhedugarh", "", ""], ["Khozema Kirana", "CUSTOMER", "Dewas", "", 500]]);
  add("Purchases", ["Ref", "Date", "Supplier", "Item", "Group", "Qty", "Unit", "Rate (Rs)", "Amount (Rs)", "Price detail from chat", "Key"], [
    ["P001", d("2026-11-20"), "Asif Bhai", "Khaad", "Khaad", 10, "dzn", 110, 1100, "110/-", waKey],
    ["P002", "21-11-2026", "", "Duffle", "Bags", 5, "pcs", 200, "1,000", "", ""],
    ...(opts.badRow ? [["P003", "", "", "Mystery", "", 1, "pcs", 1, 1, "", ""]] : []),
  ]);
  add("Sales", ["Date", "Channel", "Sales (Rs)", "Margin (Rs)", "Account", "Note"], [[d("2026-11-20"), "RETAIL", 5000, 1200, "Cash", ""], [d("2026-11-20"), "WHOLESALE", 2000, 300, "Cash", "week"]]);
  add("Receipts", ["Date", "Customer", "Amount (Rs)", "Account", "Note"], [[d("2026-11-21"), "Khozema Kirana", 400, "UPI", ""]]);
  add("Payments", ["Date", "Supplier", "Amount (Rs)", "Account", "Note"], [[d("2026-11-21"), "Asif Bhai", 1100, "Cash", "khaad"], [d("2026-11-22"), "New Supplier", 300, "", ""]]);
  add("Expenses", ["Date", "Category", "Amount (Rs)", "Account", "Note"], [[d("2026-11-22"), "Tea", 50, "Cash", ""]]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const fdOf = (buf: Buffer, extra: Record<string, string> = {}) => {
  const f = new FormData();
  f.set("file", new File([new Uint8Array(buf)], "import.xlsx"));
  for (const [k, v] of Object.entries(extra)) f.set(k, v);
  return f;
};

beforeAll(async () => {
  await resetDb();
  await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
  cash = (await db.account.create({ data: { name: "Cash", type: "CASH", openingBalance: 10000 } })).id;
  upi = (await db.account.create({ data: { name: "UPI", type: "UPI", openingBalance: 0 } })).id;
});

describe("Excel import", () => {
  it("reads dates and amounts written in different ways", () => {
    expect(date("29-11-2026")).toBe("2026-11-29");
    expect(date("29.11.26")).toBe("2026-11-29");
    expect(date(new Date("2026-11-29T00:00:00Z"))).toBe("2026-11-29");
    expect(date("31-02-2026")).toBeNull();
    expect(num("1,78,085/-")).toBe(178085);
    expect(num("abc")).toBeNull();
  });

  it("reads the sheets by heading and reports bad rows", async () => {
    const book = await readWorkbook(await workbook({ badRow: true }));
    expect(book.items.map((i) => i.name)).toEqual(["Khaad", "Duffle"]);
    expect(book.purchases).toHaveLength(2);
    expect(book.purchases[0].key).toBe(waKey);
    expect(book.purchases[1].amount).toBe(1000);
    expect(book.errors).toEqual(["Purchases row 4: date is missing or not a date"]);
    const pv = (await previewExcelImport(fdOf(await workbook({ badRow: true })))).preview!;
    expect(pv.errors.length).toBe(1);
    const r = await runExcelImport(fdOf(await workbook({ badRow: true }), { accountId: String(cash) }));
    expect(r.error).toMatch(/Fix these rows first/);
    expect(await db.voucher.count()).toBe(0);
  });

  let batch: number;
  it("imports everything once, with balances and stock right", async () => {
    const pv = (await previewExcelImport(fdOf(await workbook()))).preview!;
    expect(pv.counts).toMatchObject({ purchases: 2, purchaseTotal: 2100, retail: 1, wholesale: 1, receipts: 1, payments: 2, expenses: 1, newItems: 2, newParties: 3, already: 0 });
    const r = await runExcelImport(fdOf(await workbook(), { accountId: String(cash) }));
    expect(r.error).toBeUndefined();
    expect(r.added).toMatchObject({ purchases: 2, sales: 2, receipts: 1, payments: 2, expenses: 1, items: 2, groups: 2, parties: 3 });
    batch = (await db.importBatch.findFirstOrThrow({ orderBy: { id: "desc" } })).id;
    // cash: 10000 - 1100 - 300 (no account -> default) - 50; day sales not posted; UPI +400
    expect(await bal(cash)).toBe("8550.00");
    expect(await bal(upi)).toBe("400.00");
    // supplier bill on credit, settled by the payment; customer opening 500 less 400 received
    expect(await partyBal("Asif Bhai")).toBe("0.00");
    expect(await partyBal("Khozema Kirana")).toBe("100.00");
    const duffle = await db.product.findUniqueOrThrow({ where: { name: "Duffle" }, include: { group: true } });
    expect(duffle.code).toBe("DF-1");
    expect(duffle.group!.name).toBe("Bags");
    const st = (await stockPosition("2026-11-30")).find((s) => s.product.id === duffle.id)!;
    expect(Number(st.qty)).toBe(5);
    expect(await db.dailySalesTotal.count({ where: { importBatchId: batch, accountId: null } })).toBe(2);

    const again = await runExcelImport(fdOf(await workbook(), { accountId: String(cash) }));
    expect(again.ok).toMatch(/Nothing new/);
    expect((await previewExcelImport(fdOf(await workbook()))).preview!.counts.already).toBe(8);
  });

  it("is recognised by the WhatsApp import, and can be undone", async () => {
    const pv = await import("@/lib/import-actions").then((m) => m.previewImport({ files: [{ name: "WhatsApp Chat with HS - Purchase.txt", text: purchaseChat }] }));
    expect(pv.preview!.counts.already).toBe(1);
    const f = new FormData();
    f.set("id", String(batch));
    expect((await undoImport(undefined, f)).ok).toBeTruthy();
    expect(await db.voucher.count({ where: { importBatchId: batch } })).toBe(0);
    expect(await db.dailySalesTotal.count()).toBe(0);
    expect(await bal(cash)).toBe("10000.00");
  });
});
