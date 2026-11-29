// Reads the import workbook (sheets Items, Parties, Purchases, Sales, Receipts, Payments, Expenses) into records.
// Pure: no database. Sheets are found by name and columns by their heading, so column order and
// extra columns don't matter. Rows that can't be read are returned as errors with the sheet and row number.

import ExcelJS from "exceljs";
import { createHash } from "crypto";

export type XItem = { name: string; group: string; unit: string; code: string | null };
export type XParty = { name: string; type: "CUSTOMER" | "SUPPLIER" | "BOTH"; town: string | null; phone: string | null; openingBalance: number };
export type XPurchase = { row: number; key: string; date: string; supplier: string | null; item: string; group: string | null; qty: number; unit: string | null; amount: number; billNo: string | null; note: string };
export type XSale = { row: number; key: string; date: string; channel: "RETAIL" | "WHOLESALE"; sales: number; profit: number; account: string | null; note: string };
export type XMoney = { row: number; key: string; date: string; type: "RECEIPT" | "PAYMENT"; party: string; amount: number; account: string | null; note: string };
export type XExpense = { row: number; key: string; date: string; category: string; amount: number; account: string | null; note: string };
export type XBook = { items: XItem[]; parties: XParty[]; purchases: XPurchase[]; sales: XSale[]; money: XMoney[]; expenses: XExpense[]; errors: string[]; sheets: string[] };

type Cell = ExcelJS.CellValue;

/** The plain value of a cell: formulas give their result, rich text its text. */
function plain(v: Cell): string | number | Date | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date || typeof v === "number" || typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "object") {
    if ("result" in v) return plain(v.result as Cell);
    if ("richText" in v) return v.richText.map((t) => t.text).join("");
    if ("text" in v) return String(v.text);
  }
  return null;
}

const text = (v: Cell) => {
  const p = plain(v);
  if (p === null) return "";
  if (p instanceof Date) return p.toISOString().slice(0, 10);
  return String(p).replace(/\s+/g, " ").trim();
};

/** 1,78,085 / "48'870/-" / 6021 -> number; blank -> null. */
export function num(v: Cell): number | null {
  const p = plain(v);
  if (p === null || p === "") return null;
  if (typeof p === "number") return Number.isFinite(p) ? p : null;
  if (p instanceof Date) return null;
  const t = p.replace(/\/-|₹|rs\.?|\s/gi, "").replace(/[,']/g, "");
  if (t === "") return null;
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : null;
}

/** A date cell, or "29-11-2026" / "29.11.26" / "2026-11-29" text -> "2026-11-29". */
export function date(v: Cell): string | null {
  const p = plain(v);
  if (p === null) return null;
  let y: number, m: number, d: number;
  if (p instanceof Date) {
    // Excel dates have no time zone; the library returns them at midnight UTC
    [y, m, d] = [p.getUTCFullYear(), p.getUTCMonth() + 1, p.getUTCDate()];
  } else if (typeof p === "number") {
    if (p < 30000 || p > 80000) return null; // Excel serial day number
    const dt = new Date(Math.round((p - 25569) * 86400000));
    [y, m, d] = [dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()];
  } else {
    const s = p.trim();
    let mm = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
    if (mm) [y, m, d] = [Number(mm[1]), Number(mm[2]), Number(mm[3])];
    else if ((mm = /^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2}|\d{4})$/.exec(s))) [d, m, y] = [Number(mm[1]), Number(mm[2]), mm[3].length === 2 ? 2000 + Number(mm[3]) : Number(mm[3])];
    else return null;
  }
  const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const back = new Date(iso + "T00:00:00Z");
  if (isNaN(back.getTime()) || back.getUTCDate() !== d || y < 2000 || y > 2100) return null;
  return iso;
}

const norm = (h: string) => h.toLowerCase().replace(/\(.*?\)/g, "").replace(/[^a-z]/g, "");

/** Rows of a sheet as objects keyed by normalised heading ("Amount (Rs)" -> "amount"). */
function rows(ws: ExcelJS.Worksheet | undefined): { row: number; get: (...names: string[]) => Cell }[] {
  if (!ws) return [];
  const head = new Map<string, number>();
  ws.getRow(1).eachCell((c, col) => {
    const h = norm(text(c.value));
    if (h && !head.has(h)) head.set(h, col);
  });
  const out: { row: number; get: (...names: string[]) => Cell }[] = [];
  ws.eachRow((r, n) => {
    if (n === 1) return;
    const vals = r.values as Cell[];
    if (!vals.some((v) => text(v) !== "")) return;
    out.push({ row: n, get: (...names) => { for (const nm of names) { const c = head.get(norm(nm)); if (c) return vals[c] ?? null; } return null; } });
  });
  return out;
}

const sheetOf = (wb: ExcelJS.Workbook, ...names: string[]) => wb.worksheets.find((w) => names.some((n) => norm(w.name) === norm(n)));
const rowKey = (sheet: string, parts: unknown[]) => "xl:" + createHash("sha256").update(sheet + "|" + JSON.stringify(parts)).digest("hex").slice(0, 40);
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

export async function readWorkbook(buf: ArrayBuffer | Buffer): Promise<XBook> {
  const wb = new ExcelJS.Workbook();
  // exceljs' type wants its own Buffer type; both work at runtime
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  const out: XBook = { items: [], parties: [], purchases: [], sales: [], money: [], expenses: [], errors: [], sheets: wb.worksheets.map((w) => w.name) };
  const err = (sheet: string, row: number, msg: string) => out.errors.push(`${sheet} row ${row}: ${msg}`);
  const key = (r: { get: (...n: string[]) => Cell }, sheet: string, parts: unknown[]) => {
    const k = text(r.get("Key"));
    return /^(wa|xl):[0-9a-f]{40}$/.test(k) ? k : rowKey(sheet, parts);
  };

  for (const r of rows(sheetOf(wb, "Items"))) {
    const name = cut(text(r.get("Item name", "Item", "Name")), 100);
    const group = cut(text(r.get("Group")), 60);
    if (!name) continue;
    if (!group) err("Items", r.row, `"${name}" has no group`);
    else out.items.push({ name, group, unit: cut(text(r.get("Unit")) || "pcs", 10), code: cut(text(r.get("Code")), 30).toUpperCase() || null });
  }

  for (const r of rows(sheetOf(wb, "Parties", "Customers & Suppliers"))) {
    const name = cut(text(r.get("Name")), 120);
    if (!name) continue;
    const t = text(r.get("Type")).toUpperCase();
    const type = t === "CUSTOMER" || t === "SUPPLIER" || t === "BOTH" ? t : null;
    if (!type) {
      err("Parties", r.row, `type of "${name}" must be CUSTOMER, SUPPLIER or BOTH`);
      continue;
    }
    out.parties.push({ name, type, town: cut(text(r.get("Town")), 60) || null, phone: cut(text(r.get("Phone")), 30) || null, openingBalance: num(r.get("Opening balance")) ?? 0 });
  }

  for (const r of rows(sheetOf(wb, "Purchases"))) {
    const d = date(r.get("Date")), item = cut(text(r.get("Item")), 100), qty = num(r.get("Qty", "Quantity")), amount = num(r.get("Amount"));
    if (!d) err("Purchases", r.row, "date is missing or not a date");
    else if (!item) err("Purchases", r.row, "item is missing");
    else if (qty === null || qty <= 0) err("Purchases", r.row, "quantity must be more than 0");
    else if (amount === null || amount <= 0) err("Purchases", r.row, "amount must be more than 0");
    else {
      const detail = text(r.get("Price detail from chat", "Price detail"));
      out.purchases.push({
        row: r.row, key: key(r, "Purchases", [d, item, qty, amount, text(r.get("Supplier"))]), date: d, supplier: cut(text(r.get("Supplier")), 120) || null, item,
        group: cut(text(r.get("Group")), 60) || null, qty, unit: cut(text(r.get("Unit")), 10) || null, amount, billNo: cut(text(r.get("Bill no", "Bill")), 40) || null,
        note: cut([detail && `Price ${detail}`, text(r.get("Note"))].filter(Boolean).join(" · "), 300),
      });
    }
  }

  for (const r of rows(sheetOf(wb, "Sales"))) {
    const d = date(r.get("Date")), ch = text(r.get("Channel")).toUpperCase(), sales = num(r.get("Sales")), profit = num(r.get("Margin", "Profit"));
    if (!d) err("Sales", r.row, "date is missing or not a date");
    else if (ch !== "RETAIL" && ch !== "WHOLESALE") err("Sales", r.row, "channel must be RETAIL or WHOLESALE");
    else if (sales === null || sales <= 0) err("Sales", r.row, "sales must be more than 0");
    else out.sales.push({ row: r.row, key: key(r, "Sales", [d, ch, sales, profit]), date: d, channel: ch, sales, profit: profit ?? 0, account: text(r.get("Account")) || null, note: cut(text(r.get("Note")), 300) });
  }

  for (const [sheet, type, who] of [["Receipts", "RECEIPT", "Customer"], ["Payments", "PAYMENT", "Supplier"]] as const)
    for (const r of rows(sheetOf(wb, sheet))) {
      const d = date(r.get("Date")), party = cut(text(r.get(who, "Party", "Name")), 120), amount = num(r.get("Amount"));
      if (!d) err(sheet, r.row, "date is missing or not a date");
      else if (!party) err(sheet, r.row, `${who.toLowerCase()} is missing`);
      else if (amount === null || amount <= 0) err(sheet, r.row, "amount must be more than 0");
      else out.money.push({ row: r.row, key: key(r, sheet, [d, party, amount]), date: d, type, party, amount, account: text(r.get("Account")) || null, note: cut(text(r.get("Note")), 300) });
    }

  for (const r of rows(sheetOf(wb, "Expenses"))) {
    const d = date(r.get("Date")), category = cut(text(r.get("Category")), 60), amount = num(r.get("Amount"));
    if (!d) err("Expenses", r.row, "date is missing or not a date");
    else if (!category) err("Expenses", r.row, "category is missing");
    else if (amount === null || amount <= 0) err("Expenses", r.row, "amount must be more than 0");
    else out.expenses.push({ row: r.row, key: key(r, "Expenses", [d, category, amount, text(r.get("Note"))]), date: d, category, amount, account: text(r.get("Account")) || null, note: cut(text(r.get("Note")), 300) });
  }

  // purchases need an item with a group: from the Items sheet, the row's own Group, or an item already in the portal (checked later)
  return out;
}
