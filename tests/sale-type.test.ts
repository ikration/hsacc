import { describe, it, expect, vi, beforeAll } from "vitest";

// Changing a sale's type (Retail ↔ Wholesale) after it was saved: on Edit sale (portal) and from the
// app's sale details. Only the type changes; amounts, stock, the party's account and cash / bank stay.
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

import { db } from "@/lib/db";
import { accountBalances, partyBalances, stockPosition, salesSummary } from "@/lib/ledger";
import { todayStr } from "@/lib/dates";
import { resetDb } from "./reset";
import * as A from "@/lib/actions";
import * as Sales from "@/app/api/mobile/sales/route";
import * as SaleOne from "@/app/api/mobile/sales/[id]/route";
import * as Returns from "@/app/api/mobile/returns/route";
import { RETAIL_DAY_END_NOTE } from "@/lib/day-end";

const base = "https://hsacc.test/api/mobile";
const post = (path: string, body: unknown) => new Request(base + path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: "https://localhost" } });
const idc = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
async function call(h: (req: Request, c: never) => Promise<Response>, req: Request, c: unknown = { params: Promise.resolve({}) }) {
  const r = await h(req, c as never);
  return { status: r.status, body: await r.json() };
}
const fd = (o: unknown) => {
  const f = new FormData();
  f.set("data", JSON.stringify(o));
  return f;
};
const run = async (p: Promise<A.FormState>) => (await p)?.error ?? null;

let cash: number, grp: number, bags: number, cust: number, sup: number, retailLedger: number, wholesaleLedger: number;
const today = todayStr();
const key = (s: string) => `${s}-0000000000000000`.slice(0, 32);
const qtyOf = async (id: number) => (await stockPosition(today, db, { productIds: [id] }))[0].qty.toNumber();
const balOf = async (id: number) => (await partyBalances()).find((x) => x.party.id === id)!.balance.toNumber();
const accOf = async (id: number) => (await accountBalances()).find((x) => x.account.id === id)!.balance.toNumber();
const channelOf = async (id: number) => (await db.voucher.findUniqueOrThrow({ where: { id } })).channel;

beforeAll(async () => {
  await resetDb();
  await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
  grp = (await db.productGroup.create({ data: { name: "Bags" } })).id;
  cash = (await db.account.create({ data: { name: "Cash", type: "CASH", openingBalance: 1000 } })).id;
  bags = (await db.product.create({ data: { name: "Bags assorted", groupId: grp } })).id;
  cust = (await db.party.create({ data: { name: "Parvez Bhai Green Stores", type: "CUSTOMER" } })).id;
  sup = (await db.party.create({ data: { name: "Supplier", type: "SUPPLIER" } })).id;
  retailLedger = (await db.salesLedger.create({ data: { name: "Retail sales", channel: "RETAIL" } })).id;
  wholesaleLedger = (await db.salesLedger.create({ data: { name: "Wholesale sales", channel: "WHOLESALE" } })).id;
  expect(await run(A.savePurchase(undefined, fd({ date: today, partyId: sup, paidAmount: 0, lines: [{ productId: bags, qty: 20, amount: 2000 }] })))).toBeNull();
});

describe("change sale type", () => {
  let itemSale = 0;
  it("Edit sale: a retail item-wise sale on credit becomes wholesale, nothing else moves", async () => {
    const s = await call(Sales.POST, post("/sales", { clientKey: key("st1"), date: today, channel: "RETAIL", partyId: cust, received: 100, accountId: cash, lines: [{ productId: bags, qty: 3, rate: 130 }] }));
    expect(s.status).toBe(200);
    itemSale = s.body.id;
    const before = { qty: await qtyOf(bags), bal: await balOf(cust), cash: await accOf(cash), total: (await salesSummary(today, today)).total.toNumber() };
    expect(before.bal).toBe(290);
    expect(await run(A.saveSale(undefined, fd({ id: itemSale, channel: "WHOLESALE", date: today, partyId: cust, lines: [{ productId: bags, qty: 3, rate: 130, amount: 390 }], payments: [{ accountId: cash, amount: 100 }] })))).toBeNull();
    expect(await channelOf(itemSale)).toBe("WHOLESALE");
    expect({ qty: await qtyOf(bags), bal: await balOf(cust), cash: await accOf(cash), total: (await salesSummary(today, today)).total.toNumber() }).toEqual(before);
    const log = await db.auditLog.findFirst({ where: { entityId: itemSale, action: "edit" }, orderBy: { id: "desc" } });
    expect(log?.summary).toMatch(/Retail → Wholesale/);
  });

  it("wholesale still needs a party", async () => {
    const s = await call(Sales.POST, post("/sales", { clientKey: key("st2"), date: today, channel: "RETAIL", received: 130, accountId: cash, lines: [{ productId: bags, qty: 1, rate: 130 }] }));
    expect(await run(A.saveSale(undefined, fd({ id: s.body.id, channel: "WHOLESALE", date: today, partyId: null, lines: [{ productId: bags, qty: 1, rate: 130, amount: 130 }], payments: [{ accountId: cash, amount: 130 }] })))).toMatch(/party/);
    const r = await call(SaleOne.POST, post(`/sales/${s.body.id}`, { channel: "WHOLESALE" }), idc(s.body.id));
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/needs a party/);
    expect(await channelOf(s.body.id)).toBe("RETAIL");
  });

  it("app: Change sale type switches it back and its returns follow", async () => {
    const ret = await call(Returns.POST, post("/returns", { clientKey: key("str1"), kind: "SALE", returnOfId: itemSale, date: today, lines: [{ productId: bags, qty: 1 }], refund: 0 }));
    expect(ret.status).toBe(200);
    expect(await channelOf(ret.body.id)).toBe("WHOLESALE");
    const bal = await balOf(cust);
    const r = await call(SaleOne.POST, post(`/sales/${itemSale}`, { channel: "RETAIL" }), idc(itemSale));
    expect(r.status).toBe(200);
    expect(r.body.channel).toBe("RETAIL");
    expect(await channelOf(ret.body.id)).toBe("RETAIL");
    expect(await balOf(cust)).toBe(bal);
    // a return itself can't be switched
    const bad = await call(SaleOne.POST, post(`/sales/${ret.body.id}`, { channel: "WHOLESALE" }), idc(ret.body.id));
    expect(bad.body.error).toMatch(/takes its type from its sale/);
  });

  it("value sale: the lines move to the new type's ledger; a day-end total keeps its type", async () => {
    const line = { groupId: grp, narration: "Net maal", sales: 500, cost: 400 };
    expect(await run(A.saveValueSale(undefined, fd({ channel: "RETAIL", date: today, partyId: cust, lines: [line], payments: [], credit: 500 })))).toBeNull();
    const v = await db.voucher.findFirstOrThrow({ where: { valueLines: { some: { narration: "Net maal" } } }, include: { valueLines: true } });
    expect(v.valueLines[0].ledgerId).toBe(retailLedger);
    expect(await run(A.saveValueSale(undefined, fd({ id: v.id, channel: "WHOLESALE", date: today, partyId: cust, lines: [line], payments: [], credit: 500 })))).toBeNull();
    const after = await db.voucher.findUniqueOrThrow({ where: { id: v.id }, include: { valueLines: true } });
    expect(after.channel).toBe("WHOLESALE");
    expect(after.valueLines[0].ledgerId).toBe(wholesaleLedger);
    // and back from the app
    expect((await call(SaleOne.POST, post(`/sales/${v.id}`, { channel: "RETAIL" }), idc(v.id))).status).toBe(200);
    expect((await db.saleValueLine.findFirstOrThrow({ where: { voucherId: v.id } })).ledgerId).toBe(retailLedger);

    expect(await run(A.saveValueSale(undefined, fd({ channel: "RETAIL", date: today, note: RETAIL_DAY_END_NOTE, lines: [{ groupId: grp, sales: 1000, cost: 800 }], payments: [{ accountId: cash, amount: 1000 }] })))).toBeNull();
    const de = await db.voucher.findFirstOrThrow({ where: { note: RETAIL_DAY_END_NOTE } });
    const r = await call(SaleOne.POST, post(`/sales/${de.id}`, { channel: "WHOLESALE" }), idc(de.id));
    expect(r.body.error).toMatch(/day-end total keeps its sale type/);
  });
});
