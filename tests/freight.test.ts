import { describe, it, expect, vi, beforeAll } from "vitest";

// Freight / transportation charges on sales and purchases: added to the bill total (party balance,
// payment, statement, invoice PDF) but never to the goods (stock value, sales, cost and profit).
const owner = { id: 1, name: "Owner", username: "owner", role: "OWNER" as const };
vi.mock("@/lib/auth", () => ({
  requireUser: async () => owner,
  requireEditor: async () => owner,
  requireOwner: async () => owner,
  getUser: async () => owner,
  createSession: async () => {},
  destroySession: async () => {},
  createAppToken: async () => ({ token: "t".repeat(43), expiresAt: new Date() }),
  destroyAppToken: async () => {},
  verifyLogin: async () => null,
  hashPassword: async (p: string) => "hash:" + p,
}));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error("redirect " + u); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { PDFDocument } from "pdf-lib";
import { db } from "@/lib/db";
import * as A from "@/lib/actions";
import { accountBalances, partyBalances, stockPosition, salesSummary, partyStatement } from "@/lib/ledger";
import { saleCostStatus } from "@/lib/sale-profit";
import { voucherPdf } from "@/lib/pdf/documents";
import { getShopProfile } from "@/lib/pdf/profile";
import { todayStr } from "@/lib/dates";
import { resetDb } from "./reset";
import * as Sales from "@/app/api/mobile/sales/route";
import * as SaleOne from "@/app/api/mobile/sales/[id]/route";
import * as Purchases from "@/app/api/mobile/purchases/route";
import * as PurchaseOne from "@/app/api/mobile/purchases/[id]/route";

const base = "https://hsacc.test/api/mobile";
const get = (path: string) => new Request(base + path, { headers: { origin: "https://localhost" } });
const post = (path: string, body: unknown) =>
  new Request(base + path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: "https://localhost" } });
async function call(h: (req: Request, c: never) => Promise<Response>, req: Request, c: unknown = { params: Promise.resolve({}) }) {
  const r = await h(req, c as never);
  return { status: r.status, body: await r.json() };
}
const idc = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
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
    if ((e as Error).message.startsWith("redirect")) return null;
    throw e;
  }
}

let cash: number, bags: number, cust: number, sup: number, grp: number;
const today = todayStr();
const key = (s: string) => `${s}-0000000000000000`.slice(0, 32);
const balOf = async (id: number) => (await partyBalances()).find((x) => x.party.id === id)!.balance.toNumber();
const accOf = async (id: number) => (await accountBalances()).find((x) => x.account.id === id)!.balance.toNumber();

beforeAll(async () => {
  await resetDb();
  await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
  grp = (await db.productGroup.create({ data: { name: "Bags" } })).id;
  cash = (await db.account.create({ data: { name: "Cash", type: "CASH", openingBalance: 1000 } })).id;
  bags = (await db.product.create({ data: { name: "Bags assorted", groupId: grp } })).id;
  cust = (await db.party.create({ data: { name: "Royal Traders", type: "CUSTOMER" } })).id;
  sup = (await db.party.create({ data: { name: "Pradeep bhai", type: "SUPPLIER" } })).id;
});

describe("freight / transportation", () => {
  let purId = 0, saleId = 0;

  it("purchase: freight is on the supplier's bill but not in the stock value", async () => {
    const p = await call(Purchases.POST, post("/purchases", { clientKey: key("fp1"), date: today, partyId: sup, paid: 0, freight: 150, lines: [{ productId: bags, qty: 10, rate: 100 }] }));
    expect(p.status).toBe(200);
    purId = p.body.id;
    expect(p.body.amount).toBe(1150);
    expect(await balOf(sup)).toBe(-1150);
    const st = (await stockPosition(today, db, { productIds: [bags] }))[0];
    expect(st.qty.toNumber()).toBe(10);
    const d = await call(PurchaseOne.GET, get(`/purchases/${purId}`), idc(purId));
    expect(d.body.freight).toBe(150);
    expect(d.body.subtotal).toBe(1000);
    expect(d.body.amount).toBe(1150);
  });

  it("sale: freight and discount on the invoice; the customer owes it, profit stays on the goods", async () => {
    const s = await call(Sales.POST, post("/sales", { clientKey: key("fs1"), date: today, channel: "WHOLESALE", partyId: cust, discount: 100, freight: 250, received: 500, accountId: cash, lines: [{ productId: bags, qty: 4, rate: 300, cost: 400 }] }));
    expect(s.status).toBe(200);
    saleId = s.body.id;
    // 1200 - 100 + 250
    expect(s.body.amount).toBe(1350);
    expect(await balOf(cust)).toBe(850);
    expect(await accOf(cash)).toBe(1500);
    const v = await db.voucher.findUniqueOrThrow({ where: { id: saleId }, include: { lines: true } });
    expect(v.freight.toNumber()).toBe(250);
    expect(v.lines[0].amount.toNumber()).toBe(1100);
    const cs = (await saleCostStatus([saleId])).get(saleId)!;
    expect(cs.costedSales.toNumber()).toBe(1100);
    expect(cs.profit.toNumber()).toBe(700);

    const d = await call(SaleOne.GET, get(`/sales/${saleId}`), idc(saleId));
    expect(d.body.subtotal).toBe(1200);
    expect(d.body.discount).toBe(100);
    expect(d.body.freight).toBe(250);
    expect(d.body.amount).toBe(1350);
    expect(d.body.outstanding).toBe(850);
  });

  it("sales summary counts goods as sales and still splits cash and credit right", async () => {
    const s = await salesSummary(today, today);
    expect(s.total.toNumber()).toBe(1100);
    expect(s.freight.toNumber()).toBe(250);
    expect(s.cash.toNumber()).toBe(500);
    expect(s.credit.toNumber()).toBe(850);
  });

  it("the statement names the freight in the invoice line", async () => {
    const st = await partyStatement(cust);
    const row = st.rows.find((r) => r.ref === "S-0001")!;
    expect(row.text).toContain("incl. freight 250.00");
    expect(row.debit.toNumber()).toBe(1350);
  });

  it("portal: item-wise and by-value sales take freight; payments must cover it", async () => {
    expect(await run(A.saveSale(undefined, fd({ channel: "RETAIL", date: today, freight: 50, lines: [{ productId: bags, qty: 1, rate: 300, amount: 300 }], payments: [{ accountId: cash, amount: 350 }] })))).toBeNull();
    const it = await db.voucher.findFirstOrThrow({ where: { type: "SALE", channel: "RETAIL" }, orderBy: { id: "desc" } });
    expect(it.amount.toNumber()).toBe(350);
    expect(it.freight.toNumber()).toBe(50);

    expect(await run(A.saveValueSale(undefined, fd({ channel: "WHOLESALE", date: today, partyId: cust, freight: 80, lines: [{ groupId: grp, narration: "Bags maal", sales: 1000, cost: 800 }], payments: [], credit: 1000 })))).toMatch(/total with freight \(1080\.00\)/);
    expect(await run(A.saveValueSale(undefined, fd({ channel: "WHOLESALE", date: today, partyId: cust, freight: 80, lines: [{ groupId: grp, narration: "Bags maal", sales: 1000, cost: 800 }], payments: [], credit: 1080 })))).toBeNull();
    const vs = await db.voucher.findFirstOrThrow({ where: { type: "SALE" }, orderBy: { id: "desc" }, include: { valueLines: true } });
    expect(vs.amount.toNumber()).toBe(1080);
    expect(vs.valueLines[0].sales.toNumber()).toBe(1000);
    expect(await balOf(cust)).toBe(850 + 1080);
  });

  it("invoice and purchase PDFs build with freight, and the sales invoice carries the shop's signature", async () => {
    expect((await getShopProfile()).signature?.type).toBe("png");
    for (const id of [saleId, purId]) {
      const r = await voucherPdf(id);
      expect((await PDFDocument.load(r.bytes)).getPageCount()).toBeGreaterThan(0);
    }
  });
});
