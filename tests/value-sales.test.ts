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
import { accountBalances, partyBalances, salesSummary, stockPosition } from "@/lib/ledger";
import { groupSummary } from "@/lib/group-reports";
import { groupStockValues } from "@/lib/group-stock";
import { buildReport } from "@/lib/reports";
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

let cash: number, bank: number, bags: number, khaad: number, bagItem: number, cust: number, retailLedger: number, wholesaleLedger: number;
const D1 = "2026-11-20";

beforeAll(async () => {
  await resetDb();
  await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
  cash = (await db.account.create({ data: { name: "Cash", type: "CASH", openingBalance: 1000 } })).id;
  bank = (await db.account.create({ data: { name: "Bank", type: "BANK" } })).id;
  bags = (await db.productGroup.create({ data: { name: "Bags" } })).id;
  khaad = (await db.productGroup.create({ data: { name: "Khaad" } })).id;
  bagItem = (await db.product.create({ data: { name: "School Bag", unit: "pcs", groupId: bags } })).id;
  cust = (await db.party.create({ data: { name: "Village Store", type: "CUSTOMER" } })).id;
  const sup = (await db.party.create({ data: { name: "Bag Supplier", type: "SUPPLIER" } })).id;
  retailLedger = (await db.salesLedger.create({ data: { name: "Retail counter sales", channel: "RETAIL" } })).id;
  wholesaleLedger = (await db.salesLedger.create({ data: { name: "Wholesale sales", channel: "WHOLESALE" } })).id;
  await db.narrationTemplate.create({ data: { text: "Khaad maal", groupId: khaad } });
  // 10 bags at 100 = 1,000 of Bags stock
  expect(await run(A.savePurchase(undefined, fd({ date: "2026-11-19", partyId: sup, paidAmount: 0, lines: [{ productId: bagItem, qty: 10, amount: 1000 }] })))).toBeNull();
});

describe("value-based retail day entry", () => {
  let id: number;
  it("needs a group on every line and cash + bank + credit equal to the sales value", async () => {
    const base = { channel: "RETAIL", date: D1, lines: [{ groupId: bags, narration: "Daily counter sales", sales: 500, cost: 400 }] };
    expect(await run(A.saveValueSale(undefined, fd({ ...base, lines: [{ narration: "x", sales: 500, cost: 400 }], payments: [{ accountId: cash, amount: 500 }] })))).toMatch(/group/);
    expect(await run(A.saveValueSale(undefined, fd({ ...base, payments: [{ accountId: cash, amount: 400 }] })))).toMatch(/must equal.*Difference 100/);
    expect(await run(A.saveValueSale(undefined, fd({ ...base, payments: [{ accountId: cash, amount: 400 }], credit: 100 })))).toMatch(/party/);
    expect(await run(A.saveValueSale(undefined, fd({ ...base, lines: [{ groupId: bags, sales: 500, cost: 600 }], payments: [{ accountId: cash, amount: 500 }] })))).toMatch(/more than the sales value/);
    expect(await run(A.saveValueSale(undefined, fd({ ...base, lines: [{ groupId: bags, item: "School Bag", qty: 10, rate: 40, sales: 500, cost: 400 }], payments: [{ accountId: cash, amount: 500 }] })))).toMatch(/quantity × price/);
    expect(await db.voucher.count({ where: { type: "SALE" } })).toBe(0);
  });

  it("saves several group lines with a payment breakup; money, profit and reports follow", async () => {
    expect(
      await run(
        A.saveValueSale(
          undefined,
          fd({
            channel: "RETAIL",
            date: D1,
            partyId: cust,
            lines: [
              { groupId: bags, item: "School Bag", qty: 10, unit: "pcs", rate: 50, narration: "Daily counter sales", sales: 500, cost: 400, saveTemplate: true },
              { groupId: khaad, narration: "Khaad maal", sales: 300, cost: 255 },
            ],
            payments: [{ accountId: cash, amount: 500 }, { accountId: bank, amount: 200 }],
            credit: 100,
          }),
        ),
      ),
    ).toBeNull();
    const v = await db.voucher.findFirstOrThrow({ where: { type: "SALE" }, include: { valueLines: true } });
    id = v.id;
    expect(v.amount.toFixed(2)).toBe("800.00");
    expect(v.valueLines).toHaveLength(2);
    // ledger is set from Retail by itself; item, qty, unit and price are kept
    expect(v.valueLines.map((l) => l.ledgerId)).toEqual([retailLedger, retailLedger]);
    expect([v.valueLines[0].item, v.valueLines[0].qty?.toFixed(0), v.valueLines[0].unit, v.valueLines[0].rate?.toFixed(2)]).toEqual(["School Bag", "10", "pcs", "50.00"]);
    expect(v.valueLines[1].item).toBeNull();
    expect(await bal(cash)).toBe("1500.00");
    expect(await bal(bank)).toBe("200.00");
    expect(await party(cust)).toBe("100.00");
    const s = await salesSummary(D1, D1);
    expect([s.retail.toFixed(2), s.profit.toFixed(2), s.cash.toFixed(2), s.bank.toFixed(2), s.credit.toFixed(2)]).toEqual(["800.00", "145.00", "500.00", "200.00", "100.00"]);
    // narrations: new one saved, existing one counted
    expect((await db.narrationTemplate.findUniqueOrThrow({ where: { text: "Daily counter sales" } })).groupId).toBe(bags);
    expect((await db.narrationTemplate.findUniqueOrThrow({ where: { text: "Khaad maal" } })).useCount).toBe(1);
    const g = await groupSummary({ from: D1, to: D1, channel: "RETAIL" }, false);
    expect(g.find((r) => r.key === khaad)!.profit.toFixed(2)).toBe("45.00");
  });

  it("reduces group stock value by the cost, but not item quantities", async () => {
    expect((await stockPosition(D1)).find((x) => x.product.id === bagItem)!.qty.toString()).toBe("10");
    const gs = await groupStockValues(D1);
    expect(gs.get(bags)!.value.toFixed(2)).toBe("600.00"); // 1,000 bought − 400 cost sold
    expect(gs.get(khaad)!.value.toFixed(2)).toBe("-255.00"); // sold with no stock entered: shows as minus
    const rows = await groupSummary({ from: D1, to: D1 }, false);
    expect(rows.find((r) => r.key === bags)!.closingValue.toFixed(2)).toBe("600.00");
  });

  it("a group stock count becomes the starting point", async () => {
    expect(await run(A.saveGroupCount(undefined, form({ groupId: String(khaad), date: D1, value: "2000" })))).toBeNull();
    expect((await groupStockValues(D1)).get(khaad)!.value.toFixed(2)).toBe("2000.00");
    expect((await groupStockValues("2026-11-21")).get(khaad)!.count!.date).toBe(D1);
  });

  it("editing replaces the figures; cancelling removes them", async () => {
    expect(await run(A.saveValueSale(undefined, fd({ id, channel: "RETAIL", date: D1, lines: [{ groupId: bags, narration: "Daily counter sales", sales: 300, cost: 240 }], payments: [{ accountId: cash, amount: 300 }] })))).toBeNull();
    expect(await bal(cash)).toBe("1300.00");
    expect(await bal(bank)).toBe("0.00");
    expect(await party(cust)).toBe("0.00");
    expect((await groupStockValues(D1)).get(bags)!.value.toFixed(2)).toBe("760.00");
    expect(await run(A.cancelVoucher(undefined, form({ id: String(id), reason: "wrong day" })))).toBeNull();
    expect(await bal(cash)).toBe("1000.00");
    expect((await groupStockValues(D1)).get(bags)!.value.toFixed(2)).toBe("1000.00");
    expect((await salesSummary(D1, D1)).total.toFixed(2)).toBe("0.00");
  });
});

describe("value-based wholesale", () => {
  it("one customer, several narration lines, part paid; outstanding goes on the customer", async () => {
    expect(await run(A.saveValueSale(undefined, fd({ channel: "WHOLESALE", date: D1, lines: [{ groupId: bags, sales: 100, cost: 85 }], payments: [{ accountId: cash, amount: 100 }] })))).toMatch(/party/);
    expect(
      await run(
        A.saveValueSale(
          undefined,
          fd({
            channel: "WHOLESALE",
            date: D1,
            partyId: cust,
            lines: [
              { groupId: khaad, narration: "Khaad maal", sales: 100, cost: 85 },
              { groupId: bags, item: "School Bag", qty: 4, unit: "pcs", rate: 50, narration: "Bags maal", sales: 200, cost: 170 },
              { groupId: bags, narration: "Other goods", sales: 500, cost: 425 },
            ],
            payments: [{ accountId: bank, amount: 300 }],
            credit: 500,
          }),
        ),
      ),
    ).toBeNull();
    expect(await party(cust)).toBe("500.00");
    const w = await db.voucher.findFirstOrThrow({ where: { type: "SALE", channel: "WHOLESALE" }, include: { valueLines: true } });
    expect(w.valueLines.every((l) => l.ledgerId === wholesaleLedger)).toBe(true);
    // a receipt reduces the outstanding and is not a sale
    expect(await run(A.saveMoney(undefined, fd({ type: "RECEIPT", date: D1, partyId: cust, accountId: cash, amount: 200 })))).toBeNull();
    expect(await party(cust)).toBe("300.00");
    expect((await salesSummary(D1, D1)).wholesale.toFixed(2)).toBe("800.00");

    const rep = await buildReport("customers", { from: D1, to: D1 });
    expect(rep.rows[0]).toMatchObject({ customer: "Village Store", invoices: 1 });
    expect(String(rep.total!.profit)).toBe("120");
    const reg = await buildReport("register", { from: D1, to: D1, channel: "WHOLESALE" });
    expect(reg.rows.map((r) => r.narration)).toEqual(["Khaad maal", "Bags maal", "Other goods"]);
  });

  it("daily report lists the lines with received and outstanding once per sale, still 4 pages", async () => {
    const r = await dailyReport(D1);
    expect(r.retail.rows).toHaveLength(0); // the retail entry was cancelled
    expect(r.wholesale.rows).toHaveLength(3);
    expect(r.wholesale.rows[0].customer).toBe("Village Store");
    expect(r.wholesale.rows[0].received!.toFixed(2)).toBe("300.00");
    expect(r.wholesale.rows[0].outstanding!.toFixed(2)).toBe("500.00");
    expect(r.wholesale.rows[1].received).toBeNull();
    expect([r.wholesale.rows[1].item, r.wholesale.rows[1].qtyPrice]).toEqual(["School Bag", "4 pcs × 50"]);
    expect(r.wholesale.total.profit!.toFixed(2)).toBe("120.00");
    expect(r.flow.bank.inWholesale.toFixed(2)).toBe("300.00");
    expect(r.reconciled).toBe(true);
    const pdf = await PDFDocument.load(await dailyReportPdf(r));
    expect(pdf.getPageCount()).toBe(4);
  });

  it("one narration for the whole entry shows once, on the first line; it can be saved for next time", async () => {
    const D2 = "2026-11-21";
    expect(
      await run(
        A.saveValueSale(
          undefined,
          fd({
            channel: "RETAIL",
            date: D2,
            note: "Saify Mhow maal",
            saveNarration: true,
            lines: [
              { groupId: bags, item: "School Bag", qty: 2, unit: "pcs", rate: 100, sales: 200, cost: 160 },
              { groupId: khaad, sales: 100, cost: 80 },
            ],
            payments: [{ accountId: cash, amount: 300 }],
          }),
        ),
      ),
    ).toBeNull();
    const reg = await buildReport("register", { from: D2, to: D2 });
    expect(reg.rows.map((r) => r.narration)).toEqual(["Saify Mhow maal", ""]);
    const r = await dailyReport(D2);
    expect(r.retail.rows.map((x) => x.narration)).toEqual(["Saify Mhow maal", ""]);
    expect((await db.narrationTemplate.findUniqueOrThrow({ where: { text: "Saify Mhow maal" } })).channel).toBe("RETAIL");
  });
});
