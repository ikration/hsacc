import { describe, it, expect, vi, beforeAll } from "vitest";

// Manual cost & margin on sales, end to end: saving (portal and app), Cost pending, reports,
// dashboard figures, PDFs, and that stock, cash and party balances are not changed by it.
const owner = { id: 1, name: "Owner", username: "owner", role: "OWNER" as const };
vi.mock("@/lib/auth", () => ({
  requireUser: async () => owner,
  requireEditor: async () => {
    if (owner && (owner as { role: string }).role === "VIEWER") throw new Error("View-only access: you can look at everything and download PDFs, but not make changes.");
    return owner;
  },
  requireOwner: async () => owner,
  getUser: async () => owner,
  createSession: async () => {},
  destroySession: async () => {},
  createAppToken: async () => ({ token: "t".repeat(43), expiresAt: new Date() }),
  destroyAppToken: async () => {},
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

import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { db } from "@/lib/db";
import * as A from "@/lib/actions";
import { accountBalances, partyBalances, salesSummary, stockPosition } from "@/lib/ledger";
import { groupStockValues } from "@/lib/group-stock";
import { buildReport } from "@/lib/reports";
import { profitLines, profitTotals, saleCostStatus } from "@/lib/sale-profit";
import { buckets, marginAnalytics, salesByGroup } from "@/lib/dashboard";
import { dailyReport } from "@/lib/daily-report";
import * as P from "@/lib/pdf/documents";
import { BrandedPdf } from "@/lib/pdf/template";
import * as Sales from "@/app/api/mobile/sales/route";
import * as SaleOne from "@/app/api/mobile/sales/[id]/route";
import { resetDb } from "./reset";

const fd = (data: unknown) => {
  const f = new FormData();
  f.set("data", JSON.stringify(data));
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
const post = (body: unknown) => new Request("https://hsacc.test/api/mobile/sales", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: "https://localhost" } });
const get = (path: string) => new Request("https://hsacc.test/api/mobile" + path, { headers: { origin: "https://localhost" } });

const D1 = "2026-11-20", D2 = "2026-11-21";
let cash: number, bags: number, khaad: number, bag: number, net: number, cust: number, cust2: number;
const bal = async (id: number) => (await accountBalances()).find((a) => a.account.id === id)!.balance.toFixed(2);
const owes = async (id: number) => (await partyBalances()).find((p) => p.party.id === id)!.balance.toFixed(2);
const s2 = (v: unknown) => (v === null || v === undefined ? null : Number(String(v)).toFixed(2));

beforeAll(async () => {
  await resetDb();
  await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
  cash = (await db.account.create({ data: { name: "Cash", type: "CASH" } })).id;
  bags = (await db.productGroup.create({ data: { name: "Bags" } })).id;
  khaad = (await db.productGroup.create({ data: { name: "Khaad" } })).id;
  bag = (await db.product.create({ data: { name: "School Bag", unit: "pcs", groupId: bags } })).id;
  net = (await db.product.create({ data: { name: "Net roll", unit: "pcs", groupId: khaad } })).id;
  cust = (await db.party.create({ data: { name: "Village Store", type: "CUSTOMER" } })).id;
  cust2 = (await db.party.create({ data: { name: "Royal Traders", type: "CUSTOMER" } })).id;
  await db.salesLedger.create({ data: { name: "Retail counter sales", channel: "RETAIL" } });
  await db.salesLedger.create({ data: { name: "Wholesale sales", channel: "WHOLESALE" } });
  // purchases: 20 bags at ₹100 and 10 net rolls at ₹30 (stock average cost; not used for profit)
  const sup = (await db.party.create({ data: { name: "Supplier", type: "SUPPLIER" } })).id;
  expect(await run(A.savePurchase(undefined, fd({ date: "2026-11-19", partyId: sup, paidAmount: 0, lines: [{ productId: bag, qty: 20, amount: 2000 }, { productId: net, qty: 10, amount: 300 }] })))).toBeNull();
});

describe("saving sales with and without cost", () => {
  it("value-based sale: a line without cost is saved as Cost pending; stock value and money as before", async () => {
    const before = (await groupStockValues(D1)).get(bags)!.value.toFixed(2);
    expect(
      await run(
        A.saveValueSale(
          undefined,
          fd({
            channel: "RETAIL",
            date: D1,
            lines: [
              { groupId: bags, item: "School Bag", qty: 5, unit: "pcs", rate: 150, sales: 750, cost: 600 }, // cost ₹120 / pc
              { groupId: khaad, narration: "Khaad maal", sales: 250, cost: null }, // no cost typed
            ],
            payments: [{ accountId: cash, amount: 1000 }],
          }),
        ),
      ),
    ).toBeNull();
    const v = await db.voucher.findFirstOrThrow({ where: { channel: "RETAIL" }, include: { valueLines: { orderBy: { id: "asc" } } } });
    expect(v.valueLines.map((l) => [l.costEntered, l.cost.toFixed(2)])).toEqual([[true, "600.00"], [false, "250.00"]]);
    // group stock value goes down by the cost typed (600), exactly as before this change
    const after = (await groupStockValues(D1)).get(bags)!.value.toFixed(2);
    expect(Number(before) - Number(after)).toBe(600);
    expect(await bal(cash)).toBe("1000.00");
  });

  it("leaving the cost out entirely (older screens) is also Cost pending", async () => {
    expect(await run(A.saveValueSale(undefined, fd({ channel: "WHOLESALE", date: D1, partyId: cust2, lines: [{ groupId: khaad, narration: "Net maal", sales: 400 }], payments: [], credit: 400 })))).toBeNull();
    const l = await db.saleValueLine.findFirstOrThrow({ where: { narration: "Net maal" } });
    expect(l.costEntered).toBe(false);
    expect(await owes(cust2)).toBe("400.00");
  });

  it("item-wise sale: cost typed per line is kept apart from the stock average cost", async () => {
    expect(
      await run(
        A.saveSale(
          undefined,
          fd({
            channel: "WHOLESALE",
            date: D1,
            partyId: cust,
            discount: 0,
            lines: [
              { productId: bag, qty: 4, rate: 160, amount: 640, cost: 480 }, // ₹120 / pc typed
              { productId: net, qty: 5, rate: 40, amount: 200 }, // no cost typed
            ],
            payments: [{ accountId: cash, amount: 340 }],
          }),
        ),
      ),
    ).toBeNull();
    const v = await db.voucher.findFirstOrThrow({ where: { channel: "WHOLESALE", partyId: cust }, include: { lines: { orderBy: { id: "asc" } } } });
    expect(v.lines.map((l) => s2(l.enteredCost))).toEqual(["480.00", null]);
    // stock is unchanged by the typed cost: quantity down by 4, valued at the purchase average (₹100)
    const st = (await stockPosition(D1, db, { productIds: [bag] }))[0];
    expect(st.qty.toFixed(0)).toBe("16");
    expect(st.value.toFixed(2)).toBe("1600.00");
    expect(v.lines.map((l) => s2(l.cost))).toEqual(["400.00", "150.00"]);
    expect(await owes(cust)).toBe("500.00");
    expect(await bal(cash)).toBe("1340.00");
  });

  it("refuses a cost below zero and (on value lines) a cost above the sales value", async () => {
    expect(await run(A.saveSale(undefined, fd({ channel: "RETAIL", date: D1, lines: [{ productId: bag, qty: 1, rate: 100, amount: 100, cost: -5 }], payments: [{ accountId: cash, amount: 100 }] })))).toBeTruthy();
    expect(await run(A.saveValueSale(undefined, fd({ channel: "RETAIL", date: D1, lines: [{ groupId: bags, sales: 100, cost: 150 }], payments: [{ accountId: cash, amount: 100 }] })))).toMatch(/more than the sales value/);
  });

  it("the app sends the cost of each item; the invoice view shows profit and what is pending", async () => {
    const r = await Sales.POST(post({ clientKey: "k".repeat(32), date: D2, channel: "RETAIL", received: 1000, accountId: cash, lines: [{ productId: bag, qty: 2, rate: 200, cost: 260 }, { productId: bag, qty: 3, rate: 200 }] }), { params: Promise.resolve({}) } as never);
    const saved = await r.json();
    expect(r.status).toBe(200);
    const lines = await db.voucherLine.findMany({ where: { voucherId: saved.id }, orderBy: { id: "asc" } });
    expect(lines.map((l) => s2(l.enteredCost))).toEqual(["260.00", null]);
    const d = await (await SaleOne.GET(get(`/sales/${saved.id}`), { params: Promise.resolve({ id: String(saved.id) }) } as never)).json();
    expect(d).toMatchObject({ cost: 260, profit: 140, marginPct: 35, costPending: true, pendingSales: 600 });
    expect(d.lines.map((l: { cost: number | null }) => l.cost)).toEqual([260, null]);
  });
});

describe("profit reports", () => {
  it("totals: profit and margin only over sales with cost; pending counted apart", async () => {
    const t = profitTotals(await profitLines(D1, D2));
    // with cost: 750 (cost 600) + 640 (cost 480) + 400 (cost 260) ; pending: 250 + 400 + 200 + 600
    expect(t.totalSales.toFixed(2)).toBe("3240.00");
    expect(t.costedSales.toFixed(2)).toBe("1790.00");
    expect(t.totalCost.toFixed(2)).toBe("1340.00");
    expect(t.grossProfit.toFixed(2)).toBe("450.00");
    expect(t.marginPct!.toFixed(1)).toBe("25.1");
    expect(t.pendingSales.toFixed(2)).toBe("1450.00");
    expect([t.salesWithCost, t.salesPending]).toEqual([0, 4]); // every sale has at least one line pending
    expect(t.complete).toBe(false);
  });

  it("sales-wise, item-wise and party-wise views agree with the totals", async () => {
    const bySale = await buildReport("profit", { from: D1, to: D2, by: "sale" });
    expect(bySale.rows).toHaveLength(4);
    expect(s2(bySale.total!.profit)).toBe("450.00");
    expect(bySale.rows.find((r) => r.party === "Royal Traders")).toMatchObject({ status: "Pending", cost: null, profit: null });
    expect(bySale.summary!.map((x) => x.label)).toEqual(["Total sales", "Total cost entered", "Gross profit", "Gross profit margin", "Sales with cost entered", "Sales pending cost entry"]);
    expect(bySale.note).toMatch(/Profit is incomplete/);

    const byItem = await buildReport("profit", { from: D1, to: D2, by: "item" });
    const sb = byItem.rows.find((r) => r.item === "School Bag")!;
    // 750/600 (value line) + 640/480 + 400/260 costed, 600 pending
    expect([s2(sb.sales), s2(sb.cost), s2(sb.profit), s2(sb.pending), String(sb.qty)]).toEqual(["2390.00", "1340.00", "450.00", "600.00", "14"]);

    const byParty = await buildReport("profit", { from: D1, to: D2, by: "party" });
    expect(byParty.rows.map((r) => r.party)).toEqual(["Walk-in / counter", "Village Store", "Royal Traders"]);
    expect(byParty.rows.find((r) => r.party === "Village Store")).toMatchObject({ n: 1 });
    expect(s2(byParty.rows.find((r) => r.party === "Village Store")!.profit)).toBe("160.00");
  });

  it("filters by party, item, type and cost-entry status", async () => {
    const p = profitTotals(await profitLines(D1, D2, { partyId: cust }));
    expect([p.totalSales.toFixed(2), p.grossProfit.toFixed(2)]).toEqual(["840.00", "160.00"]);
    expect(profitTotals(await profitLines(D1, D2, { item: "net" })).totalSales.toFixed(2)).toBe("600.00"); // Net roll + Net maal
    expect(profitTotals(await profitLines(D1, D2, { channel: "WHOLESALE" })).totalSales.toFixed(2)).toBe("1240.00");
    const entered = profitTotals(await profitLines(D1, D2, { cost: "entered" }));
    expect([entered.totalSales.toFixed(2), entered.pendingSales.toFixed(2), entered.complete]).toEqual(["1790.00", "0.00", true]);
    const pending = profitTotals(await profitLines(D1, D2, { cost: "pending" }));
    expect([pending.totalSales.toFixed(2), pending.costedSales.toFixed(2), pending.marginPct]).toEqual(["1450.00", "0.00", null]);
  });

  it("daily and monthly summaries, party-wise wholesale profit and the register leave pending sales out of profit", async () => {
    const s = await salesSummary(D1, D1);
    expect([s.total.toFixed(2), s.costedSales.toFixed(2), s.cost.toFixed(2), s.profit.toFixed(2), s.pendingSales.toFixed(2)]).toEqual(["2240.00", "1390.00", "1080.00", "310.00", "850.00"]);
    const daily = await buildReport("daily", { from: D1, to: D1 });
    expect(String(daily.rows[0].margin)).toBe("22.3"); // 310 / 1390
    expect(s2(daily.rows[0].pendingSales)).toBe("850.00");
    const cust = await buildReport("customers", { from: D1, to: D1 });
    expect(s2(cust.total!.profit)).toBe("160.00");
    expect(s2(cust.total!.pending)).toBe("600.00");
    const reg = await buildReport("register", { from: D1, to: D1 });
    expect(s2(reg.total!.profit)).toBe("310.00"); // 750 − 600 and the Bags row of the item-wise sale (640 − 480); Khaad rows pending
    const day = await dailyReport(D1);
    expect([s2(day.retail.total.profit), s2(day.retail.total.pendingSales)]).toEqual(["150.00", "250.00"]);
  });

  it("sale list status and dashboard analytics", async () => {
    const v = await db.voucher.findFirstOrThrow({ where: { channel: "WHOLESALE", partyId: cust } });
    const st = (await saleCostStatus([v.id])).get(v.id)!;
    expect([st.profit.toFixed(2), st.pendingSales.toFixed(2), st.pendingLines, st.lines]).toEqual(["160.00", "200.00", 1, 2]);
    const m = await marginAnalytics(buckets(D2, 7));
    expect(m.totals.grossProfit.toFixed(2)).toBe("450.00");
    const p = m.points.find((x) => x.to === D1)!;
    expect([p.sales.toFixed(2), p.cost.toFixed(2), p.profit.toFixed(2), p.pendingSales.toFixed(2)]).toEqual(["2240.00", "1080.00", "310.00", "850.00"]);
    const g = await salesByGroup(D1, D2);
    expect(g.find((x) => x.name === "Bags")!.profit.toFixed(2)).toBe("450.00");
    expect(g.find((x) => x.name === "Khaad")!.costedSales.toFixed(2)).toBe("0.00");
  });

  it("editing a sale to add the cost completes its profit", async () => {
    const v = await db.voucher.findFirstOrThrow({ where: { channel: "WHOLESALE", partyId: cust2 } });
    expect(await run(A.saveValueSale(undefined, fd({ id: v.id, channel: "WHOLESALE", date: D1, partyId: cust2, lines: [{ groupId: khaad, narration: "Net maal", sales: 400, cost: 300 }], payments: [], credit: 400 })))).toBeNull();
    const t = profitTotals(await profitLines(D1, D1, { partyId: cust2 }));
    expect([t.grossProfit.toFixed(2), t.complete]).toEqual(["100.00", true]);
    expect(await owes(cust2)).toBe("400.00");
  });
});

describe("PDFs", () => {
  it("customer invoice never shows cost, profit or margin; the internal profit report does", async () => {
    const said: string[] = [];
    const orig = BrandedPdf.prototype.text;
    BrandedPdf.prototype.text = function (s: string, ...rest: unknown[]) {
      said.push(s);
      return (orig as (...a: unknown[]) => unknown).call(this, s, ...rest) as never;
    } as typeof orig;
    try {
      for (const v of await db.voucher.findMany({ where: { type: "SALE" } })) await P.voucherPdf(v.id);
      const invoiceText = said.join(" | ");
      expect(invoiceText).toMatch(/School Bag/);
      expect(invoiceText).not.toMatch(/cost|profit|margin|pending/i);
      said.length = 0;
      const rep = await P.reportPdf({ report: "profit", from: D1, to: D2, by: "item" });
      expect(rep.filename).toMatch(/SalesProfitReport/);
      expect(await (await PDFDocument.load(rep.bytes)).getPageCount()).toBeGreaterThan(0);
      const repText = said.join(" | ");
      expect(repText).toMatch(/Gross profit/);
      expect(repText).toMatch(/Cost pending/);
      expect(repText).toMatch(/Contains cost/);
    } finally {
      BrandedPdf.prototype.text = orig;
    }
  });
});

describe("migration", () => {
  it("marks old lines saved without a margin (cost = sales) as Cost pending, keeps day-end totals and stored values", async () => {
    const v = await db.voucher.create({ data: { number: "S-OLD1", type: "SALE", channel: "RETAIL", date: new Date("2026-11-10T00:00:00Z"), amount: 900, createdById: 1, valueLines: { create: [{ groupId: bags, narration: "old, no margin", sales: 500, cost: 500 }, { groupId: bags, narration: "old, with margin", sales: 400, cost: 300 }] } } });
    const de = await db.voucher.create({ data: { number: "S-OLD2", type: "SALE", channel: "RETAIL", note: "Day-end retail total", date: new Date("2026-11-11T00:00:00Z"), amount: 700, createdById: 1, valueLines: { create: [{ groupId: bags, narration: "Full day sales", sales: 700, cost: 700 }] } } });
    const sql = readFileSync("prisma/migrations/20261130150000_manual_sale_cost/migration.sql", "utf8");
    const update = sql.slice(sql.indexOf("UPDATE"), sql.indexOf(";", sql.indexOf("UPDATE")) + 1);
    await db.$executeRawUnsafe(update);
    const lines = await db.saleValueLine.findMany({ where: { voucherId: { in: [v.id, de.id] } }, orderBy: { id: "asc" } });
    expect(lines.map((l) => [l.narration, l.costEntered, l.sales.toFixed(2), l.cost.toFixed(2)])).toEqual([
      ["old, no margin", false, "500.00", "500.00"],
      ["old, with margin", true, "400.00", "300.00"],
      ["Full day sales", true, "700.00", "700.00"],
    ]);
  });
});
