import { describe, it, expect, vi, beforeAll } from "vitest";

// The Android app's API, end to end against the test database: it must save through the portal's
// own rules, so stock, customer/supplier balances and cash/bank move exactly as in the portal.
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
import { D } from "@/lib/num";
import { accountBalances, partyBalances, stockAlerts, stockPosition } from "@/lib/ledger";
import { todayStr } from "@/lib/dates";
import { resetDb } from "./reset";
import * as Login from "@/app/api/mobile/login/route";
import * as Me from "@/app/api/mobile/me/route";
import * as Items from "@/app/api/mobile/items/route";
import * as Stock from "@/app/api/mobile/stock/route";
import * as StockOne from "@/app/api/mobile/stock/[id]/route";
import * as Parties from "@/app/api/mobile/parties/route";
import * as Sales from "@/app/api/mobile/sales/route";
import * as SaleOne from "@/app/api/mobile/sales/[id]/route";
import * as Purchases from "@/app/api/mobile/purchases/route";
import * as Money from "@/app/api/mobile/money/route";
import * as Summary from "@/app/api/mobile/summary/route";
import * as DaySales from "@/app/api/mobile/day-sales/route";
import * as SalesByDate from "@/app/api/mobile/sales-by-date/route";
import * as Pdf from "@/app/api/mobile/pdf/route";
import * as Statement from "@/app/api/mobile/statement/[id]/route";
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

describe("mobile API", () => {
  it("logs in with portal users and refuses wrong passwords", async () => {
    const ok = await call(Login.POST, post("/login", { username: "owner", password: "secret123" }));
    expect(ok.status).toBe(200);
    expect(ok.body.token).toHaveLength(43);
    expect(ok.body.user.role).toBe("OWNER");
    const bad = await call(Login.POST, post("/login", { username: "owner", password: "nope" }));
    expect(bad.status).toBe(401);
    expect(bad.body.error).toMatch(/Wrong username or password/);
  });

  it("refuses calls without a valid session", async () => {
    signedIn = null;
    const r = await call(Me.GET, get("/me"));
    expect(r.status).toBe(401);
    signedIn = owner;
  });

  it("allows the app's own origin only", async () => {
    const r = await call(Me.GET, get("/me"));
    expect(r.headers.get("access-control-allow-origin")).toBe("https://localhost");
    const other = await Me.GET(new Request(base + "/me", { headers: { origin: "https://evil.example" } }), ctx as never);
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("returns groups and accounts after login", async () => {
    const r = await call(Me.GET, get("/me"));
    expect(r.body.user.username).toBe("owner");
    expect(r.body.groups.map((g: { name: string }) => g.name)).toEqual(["Bags"]);
    expect(r.body.accounts.map((a: { name: string }) => a.name)).toEqual(["Cash", "SBI"]);
  });

  it("searches items on the server, skipping items without a group", async () => {
    const all = await call(Items.GET, get("/items"));
    expect(all.body.items.map((i: { name: string }) => i.name)).toEqual(["Bags assorted", "Duffle bag 18in", "Pitto bag"]);
    const q = await call(Items.GET, get("/items?q=df18"));
    expect(q.body.items.map((i: { name: string }) => i.name)).toEqual(["Duffle bag 18in"]);
    const words = await call(Items.GET, get("/items?q=bag%20pit"));
    expect(words.body.items.map((i: { name: string }) => i.name)).toEqual(["Pitto bag"]);
  });

  it("saves a multi-item purchase: stock up, supplier payable, cash down", async () => {
    const r = await call(
      Purchases.POST,
      post("/purchases", {
        clientKey: key("p1"),
        date: today,
        partyId: sup,
        billNo: "INV-77",
        paid: 1000,
        accountId: cash,
        lines: [
          { productId: bags, qty: 10, rate: 200 },
          { productId: duffle, qty: 5, rate: 300 },
        ],
      }),
    );
    expect(r.status).toBe(200);
    expect(r.body.number).toBe("P-0001");
    expect(r.body.amount).toBe(3500);
    expect(await qtyOf(bags)).toBe(10);
    expect(await qtyOf(duffle)).toBe(5);
    expect(await balOf(sup)).toBe(-2500);
    expect(await accOf(cash)).toBe(0);
    const again = await call(Purchases.POST, post("/purchases", { clientKey: key("p1"), date: today, partyId: sup, paid: 1000, accountId: cash, lines: [{ productId: bags, qty: 10, rate: 200 }] }));
    expect(again.body.number).toBe("P-0001");
    expect(await db.voucher.count({ where: { type: "PURCHASE" } })).toBe(1);
  });

  it("lists stock in hand for the Inventory screen, with low-stock flags", async () => {
    await db.product.update({ where: { id: duffle }, data: { lowStockQty: 5 } });
    const r = await call(Stock.GET, get("/stock"));
    expect(r.status).toBe(200);
    expect(r.body.groups.map((g: { name: string }) => g.name)).toEqual(["Bags"]);
    const by = Object.fromEntries(r.body.items.map((i: { name: string }) => [i.name, i]));
    expect(by["Bags assorted"]).toMatchObject({ stock: 10, unit: "pcs", group: "Bags", low: false, value: 2000 });
    expect(by["Duffle bag 18in"]).toMatchObject({ stock: 5, code: "DF18", lowAt: 5, low: true });
    expect(by["Pitto bag"]).toMatchObject({ stock: 0, low: false });
    await db.product.update({ where: { id: duffle }, data: { lowStockQty: 0 } });
  });

  it("counts low and below-zero items apart for the stock bar on Home", async () => {
    expect((await call(Summary.GET, get("/summary"))).body.stockAlerts).toEqual({ low: 0, negative: 0 });
    await db.product.update({ where: { id: duffle }, data: { lowStockQty: 5 } });
    expect((await call(Summary.GET, get("/summary"))).body.stockAlerts).toEqual({ low: 1, negative: 0 });
    await db.product.update({ where: { id: duffle }, data: { lowStockQty: 0 } });
    const row = (qty: number, low: boolean, active = true) => ({ product: { active }, qty: D(qty), low, negative: qty < 0 });
    // below zero counts once even when it is also under its level; an inactive item with nothing left is skipped
    expect(stockAlerts([row(-2, true), row(-1, false), row(0, true), row(3, true), row(9, false), row(0, true, false), row(-4, false, false)])).toEqual({ low: 2, negative: 3 });
  });

  it("opens one item with stock, last purchase price and its entries", async () => {
    const r = await call(StockOne.GET, get(`/stock/${duffle}`), { params: Promise.resolve({ id: String(duffle) }) });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ name: "Duffle bag 18in", code: "DF18", stock: 5, avgCost: 300, value: 1500, lastPurchase: { rate: 300, party: "Pradeep bhai Jhole" }, lastSale: null });
    expect(r.body.entries).toEqual([expect.objectContaining({ number: "P-0001", label: "Purchase", change: 5, rate: 300 })]);
    const none = await call(StockOne.GET, get("/stock/99999"), { params: Promise.resolve({ id: "99999" }) });
    expect(none.status).toBe(404);
  });

  it("saves a multi-item sale with discount: stock down, customer outstanding, bank up", async () => {
    const r = await call(
      Sales.POST,
      post("/sales", {
        clientKey: key("s1"),
        date: today,
        partyId: cust,
        mobile: "98260 12345",
        discount: 50,
        received: 600,
        accountId: bank,
        lines: [
          { productId: bags, qty: 3, rate: 250 },
          { productId: duffle, qty: 2, rate: 400.5 },
        ],
      }),
    );
    expect(r.status).toBe(200);
    expect(r.body.number).toBe("S-0001");
    // 750 + 801 - 50
    expect(r.body.amount).toBe(1501);
    expect(r.body.paid).toBe(600);
    expect(await qtyOf(bags)).toBe(7);
    expect(await qtyOf(duffle)).toBe(3);
    expect(await balOf(cust)).toBe(500 + 901);
    expect(await accOf(bank)).toBe(600);
    expect((await db.party.findUnique({ where: { id: cust } }))!.phone).toBe("+91 98260-12345");

    const detail = await call(SaleOne.GET, get(`/sales/${r.body.id}`), { params: Promise.resolve({ id: String(r.body.id) }) });
    expect(detail.body.lines.map((l: { name: string; group: string; qty: number; rate: number }) => [l.name, l.group, l.qty, l.rate])).toEqual([
      ["Bags assorted", "Bags", 3, 250],
      ["Duffle bag 18in", "Bags", 2, 400.5],
    ]);
    expect(detail.body.lines.map((l: { amount: number }) => l.amount)).toEqual([750, 801]);
    expect(detail.body.subtotal).toBe(1551);
    expect(detail.body.outstanding).toBe(901);
    expect(detail.body.status).toBe("Part paid");
  });

  it("walk-in sale must be fully paid, and keeps the typed mobile number in remarks", async () => {
    const credit = await call(Sales.POST, post("/sales", { clientKey: key("s2"), date: today, received: 100, accountId: cash, lines: [{ productId: pitto, qty: 1, rate: 150 }] }));
    expect(credit.status).toBe(400);
    expect(credit.body.error).toMatch(/choose the party/);
    const ok = await call(Sales.POST, post("/sales", { clientKey: key("s3"), date: today, mobile: "9999911111", received: 150, accountId: cash, lines: [{ productId: bags, qty: 1, rate: 150 }] }));
    expect(ok.status).toBe(200);
    const v = await db.voucher.findUnique({ where: { id: ok.body.id } });
    expect(v!.note).toBe("Mobile: 9999911111");
    expect(v!.channel).toBe("RETAIL");
  });

  it("lists and searches sales with payment status", async () => {
    const r = await call(Sales.GET, get("/sales"));
    expect(r.body.rows.map((x: { number: string; status: string }) => [x.number, x.status])).toEqual([
      ["S-0002", "Paid"],
      ["S-0001", "Part paid"],
    ]);
    const q = await call(Sales.GET, get("/sales?q=royal"));
    expect(q.body.rows.map((x: { number: string }) => x.number)).toEqual(["S-0001"]);
    // the app's compact summary: today's total, invoices and what is unpaid on them (first page only)
    expect(r.body.today).toEqual({ date: today, total: 1501 + 150, count: 2, pending: 901 });
    expect(typeof r.body.rows[0].at).toBe("string");
    expect(q.body.today).toBeUndefined();
  });

  it("customer receipt and supplier payment move balances and cash/bank", async () => {
    const rec = await call(Money.POST, post("/money", { clientKey: key("r1"), type: "RECEIPT", date: today, partyId: cust, amount: 401, accountId: cash, reference: "UPI 123", note: "part" }));
    expect(rec.status).toBe(200);
    expect(rec.body.number).toBe("R-0001");
    expect(await balOf(cust)).toBe(1000);
    const pay = await call(Money.POST, post("/money", { clientKey: key("y1"), type: "PAYMENT", date: today, partyId: sup, amount: 500, accountId: bank }));
    expect(pay.status).toBe(200);
    expect(await balOf(sup)).toBe(-2000);
    // cash: 1000 - 1000 purchase + 150 walk-in + 401 receipt; bank: 600 - 500
    expect(await accOf(cash)).toBe(551);
    expect(await accOf(bank)).toBe(100);
    const list = await call(Money.GET, get("/money?type=RECEIPT"));
    expect(list.body.rows[0].note).toBe("Ref: UPI 123 · part");
    const parties = await call(Parties.GET, get("/parties?kind=CUSTOMER&q=roy"));
    expect(parties.body.parties).toEqual([{ id: cust, name: "Royal Traders", phone: "+91 98260-12345", town: null, type: "CUSTOMER", balance: 1000, receive: 1000, pay: 0 }]);
    // found by number however it is typed
    for (const q of ["9826012345", "98260 12345", "098260-12345", "6012345"]) expect((await call(Parties.GET, get(`/parties?q=${encodeURIComponent(q)}`))).body.parties.map((x: { id: number }) => x.id)).toEqual([cust]);
    // a statement PDF says whose WhatsApp it can go to; a report has no party
    expect((await call(Pdf.GET, get(`/pdf?doc=statement&party=${cust}`))).body.to).toEqual({ name: "Royal Traders", phone: "+91 98260-12345" });
    expect((await call(Pdf.GET, get("/pdf?doc=parties"))).body.to).toBeNull();
  });

  it("customer and supplier statements show In and Out from the shop's side", async () => {
    const p = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
    const c = await call(Statement.GET, get(`/statement/${cust}`), p(cust));
    expect(c.status).toBe(200);
    expect(c.body.party.name).toBe("Royal Traders");
    expect(c.body.opening).toBe(500);
    expect(c.body.closing).toBe(1000); // + : to receive from the customer
    const received = c.body.rows.find((r: { ref: string }) => r.ref === "R-0001");
    expect(received).toMatchObject({ in: 401, out: 0 }); // money came in
    expect(c.body.rows.some((r: { out: number; in: number }) => r.out > 0)).toBe(true); // a sale: goods went out
    // every sale line nets out-in to what it adds to the balance, so a sale paid in full leaves it unchanged
    const asc = [...c.body.rows].reverse();
    let bal = c.body.opening;
    for (const r of asc) {
      if (r.cancelled) continue;
      bal += r.out - r.in;
      expect(r.balance).toBeCloseTo(bal);
    }
    expect(c.body.totalIn - c.body.totalOut).toBeCloseTo(c.body.opening - c.body.closing);
    expect(JSON.stringify(c.body)).not.toMatch(/debit|credit"/i);
    const s = await call(Statement.GET, get(`/statement/${sup}`), p(sup));
    expect(s.body.closing).toBe(-2000); // - : we have to pay the supplier
    expect(s.body.rows.find((r: { text: string }) => r.text.startsWith("Money paid"))).toMatchObject({ out: 500, in: 0 });
    // a sale paid hand to hand: the invoice is one Out (Dr) line and the money its own In (Cr) receipt line
    // that names the invoice; the balance ends where it was
    const paidSale = await call(Sales.POST, post("/sales", { clientKey: key("stmt1"), date: today, partyId: cust, received: 150, accountId: cash, lines: [{ productId: bags, qty: 1, rate: 150 }] }));
    expect(paidSale.status).toBe(200);
    const c2 = await call(Statement.GET, get(`/statement/${cust}`), p(cust));
    expect(c2.body.rows[1]).toMatchObject({ ref: paidSale.body.number, kind: "SALE", out: 150, in: 0, balance: c.body.closing + 150 });
    expect(c2.body.rows[0]).toMatchObject({ kind: "RECEIPT", against: paidSale.body.number, out: 0, in: 150, balance: c.body.closing });
    expect(c2.body.rows[0].text).toMatch(new RegExp(`against ${paidSale.body.number}`));
    expect(c2.body.closing).toBe(c.body.closing);
    const missing = await call(Statement.GET, get("/statement/99999"), p(99999));
    expect(missing.status).toBe(404);
    const pdf = await call(StatementPdf.GET, get(`/statement/${cust}/pdf`), p(cust));
    expect(pdf.status).toBe(200);
    expect(pdf.body.filename).toMatch(/PartyStatement_Royal-Traders\.pdf$/);
    expect(Buffer.from(pdf.body.base64, "base64").subarray(0, 5).toString()).toBe("%PDF-");
    const list = await call(Parties.GET, get("/parties?kind=SUPPLIER&limit=200"));
    expect(list.body.parties.map((x: { id: number }) => x.id)).toContain(sup);
  });

  it("day-end retail total: one amount and margin, bank part as given, the rest in cash", async () => {
    const g = (await db.productGroup.findFirstOrThrow({ where: { name: "Bags" } })).id;
    const cash0 = await accOf(cash), bank0 = await accOf(bank);
    const body = { clientKey: key("day1"), date: today, groupId: g, sales: 10000, marginPct: 15, bank: [{ accountId: bank, amount: 2500 }] };
    const r = await call(DaySales.POST, post("/day-sales", body));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ amount: 10000, paid: 10000 });
    const again = await call(DaySales.POST, post("/day-sales", body));
    expect(again.body.id).toBe(r.body.id); // a retry never saves twice
    const v = await db.voucher.findUniqueOrThrow({ where: { id: r.body.id }, include: { valueLines: true } });
    expect(v.channel).toBe("RETAIL");
    expect(v.partyId).toBeNull();
    expect(v.valueLines).toHaveLength(1);
    expect(v.valueLines[0]).toMatchObject({ groupId: g, item: "Full day sales" });
    expect(v.valueLines[0].qty?.toString()).toBe("1");
    expect(v.valueLines[0].cost.toString()).toBe("8500");
    expect(await accOf(cash)).toBe(cash0 + 7500);
    expect(await accOf(bank)).toBe(bank0 + 2500);
    const amt = await call(DaySales.POST, post("/day-sales", { clientKey: key("day2"), date: today, groupId: g, sales: 500, marginAmt: 600 }));
    expect(amt.status).toBe(400);
    expect(amt.body.error).toMatch(/margin is more/);
    const none = await call(DaySales.POST, post("/day-sales", { clientKey: key("day3"), date: today, groupId: g, sales: 500 }));
    expect(none.body.error).toMatch(/margin/);
    await db.voucher.delete({ where: { id: r.body.id } }); // keep later balance checks as they were
  });

  it("date-wise sales: retail, wholesale, profit, share % and margin % per day, with a date filter", async () => {
    const day = (d: string, channel: "RETAIL" | "WHOLESALE", sales: number, profit: number) => db.dailySalesTotal.create({ data: { date: new Date(d + "T00:00:00Z"), channel, sales, profit, sourceKey: `dw-${d}-${channel}` } });
    await day("2025-03-10", "RETAIL", 6000, 900);
    await day("2025-03-10", "WHOLESALE", 4000, 400);
    await day("2025-03-12", "RETAIL", 2000, 500);
    const r = await call(SalesByDate.GET, get("/sales-by-date?from=2025-03-01&to=2025-03-31"));
    expect(r.status).toBe(200);
    expect(r.body.rows.map((x: { date: string }) => x.date)).toEqual(["2025-03-12", "2025-03-10"]); // latest first, only days with sales
    const d10 = r.body.rows[1];
    expect(d10.retail).toMatchObject({ sales: 6000, profit: 900, marginPct: 15, sharePct: 60 });
    expect(d10.wholesale).toMatchObject({ sales: 4000, profit: 400, marginPct: 10, sharePct: 40 });
    expect(d10.total).toMatchObject({ sales: 10000, profit: 1300, marginPct: 13, pending: 0 });
    expect(r.body.total).toMatchObject({ days: 2, total: { sales: 12000, profit: 1800, marginPct: 15 }, retail: { sales: 8000, sharePct: 66.7 }, wholesale: { sales: 4000, sharePct: 33.3 } });
    // the filter: one day only, and From / To typed the wrong way round
    const one = await call(SalesByDate.GET, get("/sales-by-date?from=2025-03-12&to=2025-03-11"));
    expect(one.body).toMatchObject({ from: "2025-03-11", to: "2025-03-12" });
    expect(one.body.rows).toHaveLength(1);
    // the day's 4-page Daily Report PDF is downloadable from the app
    const pdf = await call(Pdf.GET, get("/pdf?doc=dailyreport&date=2025-03-10"));
    expect(pdf.status).toBe(200);
    expect(pdf.body.filename).toMatch(/DailyReport_2025-03-10\.pdf$/);
    expect(Buffer.from(pdf.body.base64, "base64").subarray(0, 5).toString()).toBe("%PDF-");
    await db.dailySalesTotal.deleteMany({ where: { sourceKey: { startsWith: "dw-" } } });
  });

  it("three taps at once still save one sale, and all get its number", async () => {
    const body = { clientKey: key("tap3"), date: today, received: 100, accountId: cash, lines: [{ productId: bags, qty: 1, rate: 100 }] };
    const rs = await Promise.all([1, 2, 3].map(() => call(Sales.POST, post("/sales", body))));
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(new Set(rs.map((r) => r.body.number)).size).toBe(1);
    expect(await db.voucher.count({ where: { clientKey: key("tap3") } })).toBe(1);
  });

  it("explains validation errors in plain words", async () => {
    const r = await call(Sales.POST, post("/sales", { clientKey: key("s9"), date: today, lines: [] }));
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("Add at least one item");
    const r2 = await call(Sales.POST, post("/sales", { clientKey: key("s9"), date: today, received: 10, lines: [{ productId: bags, qty: 1, rate: 10 }] }));
    expect(r2.body.error).toMatch(/payment method/);
  });

  it("Home summary matches cash/bank and the day's sales", async () => {
    const r = await call(Summary.GET, get("/summary"));
    expect(r.status).toBe(200);
    const accts = await accountBalances();
    const cashNow = accts.filter((a) => a.account.type === "CASH").reduce((x, a) => x + a.balance.toNumber(), 0);
    expect(r.body.cash).toBeCloseTo(cashNow, 2);
    expect(r.body.sales.total).toBeGreaterThan(0);
    expect(r.body.sales.total).toBeCloseTo(r.body.sales.retail + r.body.sales.wholesale, 2);
    expect(r.body.week).toHaveLength(7);
    expect(r.body.recent.length).toBeGreaterThan(0);
  });
  it("a purchase after selling below zero prices those pieces, even when saved later", async () => {
    const g = (await db.productGroup.findFirst())!.id;
    const denim = (await db.product.create({ data: { name: "Denim pocket", groupId: g } })).id;
    const y = new Date(Date.parse(today + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
    const s = await call(Sales.POST, post("/sales", { clientKey: key("dn-s"), date: y, partyId: cust, received: 0, lines: [{ productId: denim, qty: 3, rate: 80 }] }));
    expect(s.status).toBe(200);
    const p = await call(Purchases.POST, post("/purchases", { clientKey: key("dn-p"), date: today, partyId: sup, paid: 0, lines: [{ productId: denim, qty: 50, rate: 72 }] }));
    expect(p.status).toBe(200);
    const one = await call(StockOne.GET, get(`/stock/${denim}`), { params: Promise.resolve({ id: String(denim) }) });
    expect(one.body).toMatchObject({ stock: 47, avgCost: 72, value: 3384 });
    const line = await db.voucherLine.findFirst({ where: { productId: denim, voucher: { type: "SALE" } } });
    expect(Number(line!.cost)).toBe(216);
  });
});
