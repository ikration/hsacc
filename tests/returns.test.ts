import { describe, it, expect, vi, beforeAll } from "vitest";

// Sales returns and purchase returns, end to end through the app's API against the test database:
// stock, party balances, cash & bank, statements, Today figures and reports must net them off.
const owner = { id: 1, name: "Owner", username: "owner", role: "OWNER" as const };
let signedIn: typeof owner | null = owner;
vi.mock("@/lib/auth", () => ({
  requireUser: async () => {
    if (!signedIn) throw new Error("not signed in");
    return signedIn;
  },
  requireEditor: async () => {
    if (!signedIn) throw new Error("not signed in");
    if ((signedIn as { role: string }).role === "VIEWER") throw new Error("View-only access: you can look at everything and download PDFs, but not make changes.");
    return signedIn;
  },
  requireOwner: async () => signedIn,
  getUser: async () => signedIn,
  createSession: async () => {},
  destroySession: async () => {},
  createAppToken: async () => ({ token: "t".repeat(43), expiresAt: new Date() }),
  destroyAppToken: async () => {},
  verifyLogin: async (u: string, p: string) => (u === "owner" && p === "secret123" ? { ...owner } : null),
  hashPassword: async (p: string) => "hash:" + p,
}));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error("redirect " + u); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { db } from "@/lib/db";
import { accountBalances, partyBalances, stockPosition } from "@/lib/ledger";
import { todayStr } from "@/lib/dates";
import { resetDb } from "./reset";
import * as Login from "@/app/api/mobile/login/route";
import * as Me from "@/app/api/mobile/me/route";
import * as Items from "@/app/api/mobile/items/route";
import * as Parties from "@/app/api/mobile/parties/route";
import * as Sales from "@/app/api/mobile/sales/route";
import * as SaleOne from "@/app/api/mobile/sales/[id]/route";
import * as Purchases from "@/app/api/mobile/purchases/route";
import * as Money from "@/app/api/mobile/money/route";
import * as Summary from "@/app/api/mobile/summary/route";
import * as DaySales from "@/app/api/mobile/day-sales/route";
import * as Statement from "@/app/api/mobile/statement/[id]/route";
import * as Returns from "@/app/api/mobile/returns/route";
import * as PurchaseOne from "@/app/api/mobile/purchases/[id]/route";
import * as Today from "@/app/api/mobile/today/route";
import { salesSummary, partyStatement, accountBook } from "@/lib/ledger";
import { cancelVoucher } from "@/lib/actions";
import * as StatementPdf from "@/app/api/mobile/statement/[id]/pdf/route";

const base = "https://hsacc.test/api/mobile";
const get = (path: string) => new Request(base + path, { headers: { origin: "https://localhost" } });
const post = (path: string, body: unknown) =>
  new Request(base + path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: "https://localhost" } });
const ctx = { params: Promise.resolve({}) };
async function call(h: (req: Request, c: never) => Promise<Response>, req: Request, c: unknown = ctx) {
  const r = await h(req, c as never);
  return { status: r.status, body: await r.json(), headers: r.headers };
}

let cash: number, bank: number, bags: number, duffle: number, pitto: number, cust: number, sup: number;
const today = todayStr();
const key = (s: string) => `${s}-0000000000000000`.slice(0, 32);
const qtyOf = async (id: number) => (await stockPosition(today, db, { productIds: [id] }))[0].qty.toNumber();
const balOf = async (id: number) => (await partyBalances()).find((x) => x.party.id === id)!.balance.toNumber();
const accOf = async (id: number) => (await accountBalances()).find((x) => x.account.id === id)!.balance.toNumber();

beforeAll(async () => {
  await resetDb();
  await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
  const g = (await db.productGroup.create({ data: { name: "Bags" } })).id;
  cash = (await db.account.create({ data: { name: "Cash", type: "CASH", openingBalance: 1000 } })).id;
  bank = (await db.account.create({ data: { name: "SBI", type: "BANK" } })).id;
  bags = (await db.product.create({ data: { name: "Bags assorted", groupId: g } })).id;
  duffle = (await db.product.create({ data: { name: "Duffle bag 18in", code: "DF18", groupId: g } })).id;
  pitto = (await db.product.create({ data: { name: "Pitto bag", groupId: g } })).id;
  await db.product.create({ data: { name: "No group item" } });
  cust = (await db.party.create({ data: { name: "Royal Traders", type: "CUSTOMER", openingBalance: 500 } })).id;
  sup = (await db.party.create({ data: { name: "Pradeep bhai Jhole", type: "SUPPLIER" } })).id;
});


const idc = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });

describe("returns", () => {
  let saleId = 0, purId = 0;
  it("sets up stock, a sale on credit and a paid sale", async () => {
    const p = await call(Purchases.POST, post("/purchases", { clientKey: key("rp1"), date: today, partyId: sup, paid: 0, lines: [{ productId: bags, qty: 20, rate: 100 }, { productId: duffle, qty: 10, rate: 50 }] }));
    expect(p.status).toBe(200);
    purId = p.body.id;
    const s = await call(Sales.POST, post("/sales", { clientKey: key("rs1"), date: today, channel: "WHOLESALE", partyId: cust, discount: 100, received: 0, lines: [{ productId: bags, qty: 5, rate: 200, cost: 500 }, { productId: duffle, qty: 4, rate: 100 }] }));
    expect(s.status).toBe(200);
    saleId = s.body.id;
    expect(s.body.amount).toBe(1300);
    expect(await qtyOf(bags)).toBe(15);
    expect(await balOf(cust)).toBe(1800); // 500 opening + 1300
  });

  it("offers what is left to return, at the price charged after discount", async () => {
    const r = await call(Returns.GET, get(`/returns?kind=sale&of=${saleId}`));
    expect(r.status).toBe(200);
    expect(r.body.party.name).toBe("Royal Traders");
    const b = r.body.items.find((i: { productId: number }) => i.productId === bags);
    expect(b.left).toBe(5);
    expect(b.rate).toBe(185.71); // 1000 less its share of the 100 discount (1000/1400) = 928.57 / 5
  });

  it("saves a sales return from the sale: stock back, customer owes less, sales net off", async () => {
    const before = (await salesSummary(today, today)).total.toNumber();
    const r = await call(Returns.POST, post("/returns", { clientKey: key("rr1"), kind: "SALE", returnOfId: saleId, date: today, lines: [{ productId: bags, qty: 2, rate: 9999 }], refund: 0 }));
    expect(r.status).toBe(200);
    expect(r.body.number).toBe("SR-0001");
    expect(r.body.amount).toBe(-371.43); // the typed price is ignored on a linked return
    expect(await qtyOf(bags)).toBe(17);
    expect(await balOf(cust)).toBeCloseTo(1800 - 371.43, 2);
    expect((await salesSummary(today, today)).total.toNumber()).toBeCloseTo(before - 371.43, 2);
    // the next sale keeps its own numbering
    const s = await call(Sales.POST, post("/sales", { clientKey: key("rs2"), date: today, received: 300, accountId: cash, lines: [{ productId: duffle, qty: 3, rate: 100 }] }));
    expect(s.body.number).toBe("S-0002");
  });

  it("never returns more than was sold, and the last unit takes what is left", async () => {
    const tooMany = await call(Returns.POST, post("/returns", { clientKey: key("rr2"), kind: "SALE", returnOfId: saleId, date: today, lines: [{ productId: bags, qty: 4 }], refund: 0 }));
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error).toMatch(/Only 3/);
    const rest = await call(Returns.POST, post("/returns", { clientKey: key("rr3"), kind: "SALE", returnOfId: saleId, date: today, lines: [{ productId: bags, qty: 3 }], refund: 500, accountId: cash }));
    expect(rest.status).toBe(200);
    expect(rest.body.amount).toBe(-557.14); // 928.57 - 371.43
    const d = await call(SaleOne.GET, get(`/sales/${saleId}`), idc(saleId));
    expect(d.body.returns.map((x: { number: string }) => x.number)).toEqual(["SR-0001", "SR-0002"]);
    expect(d.body.canReturn).toBe(true); // the duffle bags are still there
    const det = await call(SaleOne.GET, get(`/sales/${rest.body.id}`), idc(rest.body.id));
    expect(det.body.isReturn).toBe(true);
    expect(det.body.returnOf.number).toBe("S-0001");
    expect(det.body.status).toBe("Part refunded");
    expect(det.body.payments).toEqual([{ account: "Cash", amount: -500 }]);
  });

  it("puts a refund in the cash book, the statement and Money out", async () => {
    // 1000 opening + 300 from the cash sale - 500 refunded
    expect(await accOf(cash)).toBe(800);
    const book = await accountBook(cash, today, today);
    expect(book.rows.find((r) => r.ref === "SR-0002")?.outAmt.toNumber()).toBe(500);
    const st = await partyStatement(cust);
    const ret = st.rows.find((r) => r.ref === "SR-0002" && r.kind === "SALE")!;
    expect(ret.credit.toNumber()).toBe(557.14);
    expect(ret.debit.toNumber()).toBe(0);
    expect(st.rows.find((r) => r.ref === "SR-0002" && r.kind === "PAYMENT")?.debit.toNumber()).toBe(500);
    expect(st.closing.toNumber()).toBe(await balOf(cust));
    const sum = await call(Summary.GET, get("/summary"));
    expect(sum.body.returns.sales).toBeCloseTo(928.57, 2);
    expect(sum.body.returns.refundsOut).toBe(500);
    const out = await call(Today.GET, get("/today?kind=out"));
    expect(out.body.total).toBe(sum.body.moneyOut);
    expect(out.body.sections.find((s: { title: string }) => s.title === "Refunds to customers").total).toBe(500);
    const inn = await call(Today.GET, get("/today?kind=in"));
    expect(inn.body.total).toBe(sum.body.moneyIn);
    const sales = await call(Today.GET, get("/today?kind=sales"));
    expect(sales.body.total).toBeCloseTo(sum.body.sales.total, 2);
  });

  it("refuses a walk-in return that is not refunded in full", async () => {
    const r = await call(Returns.POST, post("/returns", { clientKey: key("rr4"), kind: "SALE", date: today, lines: [{ productId: pitto, qty: 1, rate: 50 }], refund: 20, accountId: cash }));
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/choose the party/);
    const ok = await call(Returns.POST, post("/returns", { clientKey: key("rr5"), kind: "SALE", date: today, lines: [{ productId: pitto, qty: 1, rate: 50 }], refund: 50, accountId: cash }));
    expect(ok.status).toBe(200);
    expect(await qtyOf(pitto)).toBe(1);
  });

  it("saves a purchase return: stock goes out, we owe the supplier less, refund comes into the bank", async () => {
    const src = await call(Returns.GET, get(`/returns?kind=purchase&of=${purId}`));
    expect(src.body.items.find((i: { productId: number }) => i.productId === duffle).left).toBe(10);
    const r = await call(Returns.POST, post("/returns", { clientKey: key("rp2"), kind: "PURCHASE", returnOfId: purId, date: today, lines: [{ productId: duffle, qty: 2 }], refund: 60, accountId: bank }));
    expect(r.status).toBe(200);
    expect(r.body.number).toBe("PR-0001");
    expect(await qtyOf(duffle)).toBe(10 - 4 - 3 - 2);
    expect(await balOf(sup)).toBe(-2500 + 100 - 60);
    expect(await accOf(bank)).toBe(60);
    const d = await call(PurchaseOne.GET, get(`/purchases/${r.body.id}`), idc(r.body.id));
    expect(d.body.payments).toEqual([{ account: "SBI", amount: -60 }]);
    const st = await partyStatement(sup);
    expect(st.rows.find((x) => x.ref === "PR-0001" && x.kind === "PURCHASE")?.debit.toNumber()).toBe(100);
    expect(st.rows.find((x) => x.ref === "PR-0001" && x.kind === "RECEIPT")?.credit.toNumber()).toBe(60);
    const sum = await call(Summary.GET, get("/summary"));
    expect(sum.body.returns.refundsIn).toBe(60);
    const inn = await call(Today.GET, get("/today?kind=in"));
    expect(inn.body.total).toBe(sum.body.moneyIn);
    const out = await call(Today.GET, get("/today?kind=out"));
    expect(out.body.total).toBe(sum.body.moneyOut);
    const pur = await call(Today.GET, get("/today?kind=purchases"));
    expect(pur.body.total).toBe(sum.body.purchases);
    expect(sum.body.purchases).toBe(2500 - 100);
  });

  it("can't cancel a sale with returns, but can cancel the return", async () => {
    const fd = (id: number) => {
      const f = new FormData();
      f.set("id", String(id));
      f.set("reason", "test cancel");
      return f;
    };
    const blocked = await cancelVoucher(undefined, fd(saleId));
    expect(blocked?.error).toMatch(/SR-0001, SR-0002/);
    const sr1 = await db.voucher.findFirstOrThrow({ where: { number: "SR-0001" } });
    expect((await cancelVoucher(undefined, fd(sr1.id)))?.error).toBeUndefined();
    const src = await call(Returns.GET, get(`/returns?kind=sale&of=${saleId}`));
    expect(src.body.items.find((i: { productId: number }) => i.productId === bags).left).toBe(2);
  });
});
