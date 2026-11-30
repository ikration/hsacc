import { describe, it, expect, vi, beforeAll } from "vitest";

// Wholesale day-end totals, the Monthly Sales & Margin report, the view-only role and the app's PDFs.
type U = { id: number; name: string; username: string; role: "OWNER" | "STAFF" | "VIEWER" };
const owner: U = { id: 1, name: "Owner", username: "owner", role: "OWNER" };
const viewer: U = { id: 2, name: "Viewer", username: "viewer", role: "VIEWER" };
let signedIn: U = owner;
vi.mock("@/lib/auth", () => ({
  requireUser: async () => signedIn,
  requireEditor: async () => {
    if (signedIn.role === "VIEWER") throw new Error("View-only access: you can look at everything and download PDFs, but not make changes.");
    return signedIn;
  },
  requireOwner: async () => {
    if (signedIn.role !== "OWNER") throw new Error("Only the owner can do this.");
    return signedIn;
  },
  getUser: async () => signedIn,
  createSession: async () => {},
  destroySession: async () => {},
  verifyLogin: async () => null,
  hashPassword: async (p: string) => "hash:" + p,
}));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error("redirect " + u); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { PDFDocument } from "pdf-lib";
import { db } from "@/lib/db";
import * as A from "@/lib/actions";
import { accountBalances, salesSummary } from "@/lib/ledger";
import { monthlySales, monthsTotal } from "@/lib/monthly-sales";
import { buildReport } from "@/lib/reports";
import { monthlySalesPdf, dayEndPdf } from "@/lib/pdf/documents";
import { quickAdd } from "@/lib/quick-actions";
import { reconcile } from "@/lib/reconcile";
import { RETAIL_DAY_END_NOTE, wholesaleNote } from "@/lib/day-end";
import { resetDb } from "./reset";
import * as DaySales from "@/app/api/mobile/day-sales/route";
import * as Sales from "@/app/api/mobile/sales/route";
import * as SaleOne from "@/app/api/mobile/sales/[id]/route";
import * as Monthly from "@/app/api/mobile/monthly/route";
import * as Pdf from "@/app/api/mobile/pdf/route";
import * as QuickAddApi from "@/app/api/mobile/quick-add/route";

const fd = (data: unknown) => {
  const f = new FormData();
  f.set("data", JSON.stringify(data));
  return f;
};
const base = "https://hsacc.test/api/mobile";
const get = (path: string) => new Request(base + path, { headers: { origin: "https://localhost" } });
const post = (path: string, body: unknown) => new Request(base + path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: "https://localhost" } });
const ctx = { params: Promise.resolve({}) };
async function call(h: (req: Request, c: never) => Promise<Response>, req: Request, c: unknown = ctx) {
  const r = await h(req, c as never);
  return { status: r.status, body: await r.json() };
}
const key = (s: string) => `${s}-0000000000000000000000`.slice(0, 32);
const bal = async (id: number) => (await accountBalances()).find((a) => a.account.id === id)!.balance.toFixed(2);

let cash: number, bank: number, bags: number;
const wholesaleDayEnd = (date: string, sales: number, cost: number | null, extra: Record<string, unknown> = {}) => ({
  channel: "WHOLESALE",
  date,
  partyId: null,
  note: wholesaleNote("6 parties"),
  lines: [{ groupId: bags, item: "Full day sales", qty: "1", unit: "", rate: String(sales), narration: "Full day wholesale sales", sales: String(sales), cost: cost === null ? null : String(cost) }],
  payments: [],
  credit: String(sales),
  ...extra,
});

beforeAll(async () => {
  await resetDb();
  await db.user.createMany({ data: [{ id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" }, { id: 2, name: "Viewer", username: "viewer", passwordHash: "x", role: "VIEWER" }] });
  await db.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"User"', 'id'), 10)`);
  cash = (await db.account.create({ data: { name: "Cash", type: "CASH", openingBalance: 1000 } })).id;
  bank = (await db.account.create({ data: { name: "Bank", type: "BANK" } })).id;
  bags = (await db.productGroup.create({ data: { name: "Bags" } })).id;
  await db.party.create({ data: { name: "Village Store", type: "CUSTOMER" } });
});

describe("wholesale day-end total", () => {
  it("saves the day's wholesale sales with a cost: profit = sales − cost, nothing in cash by default", async () => {
    expect((await A.saveValueSale(undefined, fd(wholesaleDayEnd("2026-11-10", 50000, 44000))))?.error).toBeUndefined();
    const v = await db.voucher.findFirstOrThrow({ where: { note: { startsWith: "Day-end wholesale total" } }, include: { valueLines: true } });
    expect(v.channel).toBe("WHOLESALE");
    expect(v.partyId).toBeNull();
    expect(v.note).toBe("Day-end wholesale total · 6 parties");
    expect(v.valueLines[0].costEntered).toBe(true);
    expect(Number(v.valueLines[0].cost)).toBe(44000);
    expect(await bal(cash)).toBe("1000.00");
    const s = await salesSummary("2026-11-10", "2026-11-10");
    expect(s.wholesale.toNumber()).toBe(50000);
    expect(s.profit.toNumber()).toBe(6000);
    // credit without a party is allowed for the day total only, and the party check stays green
    expect((await reconcile()).checks.find((c) => /credit sale is linked/.test(c.label))?.ok).toBe(true);
  });

  it("refuses a second wholesale day-end total for the same date (no duplicate sales)", async () => {
    const r = await A.saveValueSale(undefined, fd(wholesaleDayEnd("2026-11-10", 1000, null)));
    expect(r?.error).toMatch(/already saved/);
  });

  it("saves without cost as Cost pending (never zero cost or 100% profit), with optional money received", async () => {
    const r = await A.saveValueSale(undefined, fd(wholesaleDayEnd("2026-11-11", 30000, null, { payments: [{ accountId: bank, amount: 5000 }], credit: "25000" })));
    expect(r?.error).toBeUndefined();
    const v = await db.voucher.findFirstOrThrow({ where: { date: new Date("2026-11-11T00:00:00Z"), channel: "WHOLESALE" }, include: { valueLines: true } });
    expect(v.valueLines[0].costEntered).toBe(false);
    expect(await bal(bank)).toBe("5000.00");
    const s = await salesSummary("2026-11-11", "2026-11-11");
    expect(s.profit.toNumber()).toBe(0);
    expect(s.pendingSales.toNumber()).toBe(30000);
  });

  it("still needs a party for an ordinary wholesale sale", async () => {
    const r = await A.saveValueSale(undefined, fd({ ...wholesaleDayEnd("2026-11-12", 100, 80), note: "Bags maal" }));
    expect(r?.error).toMatch(/Choose the party/);
  });

  it("the app saves a wholesale day total with margin %, or without margin", async () => {
    const a = await call(DaySales.POST, post("/day-sales", { clientKey: key("wd1"), channel: "WHOLESALE", date: "2026-10-05", groupId: bags, sales: 20000, marginPct: 10, notes: "Net maal" }));
    expect(a.status).toBe(200);
    const b = await call(DaySales.POST, post("/day-sales", { clientKey: key("wd2"), channel: "WHOLESALE", date: "2026-10-06", groupId: bags, sales: 8000, cashAmt: 3000 }));
    expect(b.status).toBe(200);
    const d = await call(SaleOne.GET, get(`/sales/${a.body.id}`), { params: Promise.resolve({ id: String(a.body.id) }) });
    expect(d.body.dayEndKind).toBe("WHOLESALE");
    expect(d.body.dayEndNotes).toBe("Net maal");
    expect(d.body.profit).toBe(2000);
    expect(d.body.marginPct).toBe(10);
    const e = await call(SaleOne.GET, get(`/sales/${b.body.id}`), { params: Promise.resolve({ id: String(b.body.id) }) });
    expect(e.body.costPending).toBe(true);
    expect(e.body.paid).toBe(3000);
    // retail still needs its margin, as before
    const c = await call(DaySales.POST, post("/day-sales", { clientKey: key("rd0"), date: "2026-10-05", groupId: bags, sales: 5000 }));
    expect(c.status).toBe(400);
  });
});

describe("Monthly Sales & Margin", () => {
  beforeAll(async () => {
    // retail day-end totals: Nov 2 (12% margin) and Oct 5
    for (const [k, date, sales, cost] of [["rd1", "2026-11-02", 10000, 8800], ["rd2", "2026-10-05", 4000, 3000]] as const)
      expect((await call(DaySales.POST, post("/day-sales", { clientKey: key(k), date, groupId: bags, sales, marginAmt: sales - cost }))).status).toBe(200);
    // a retail invoice by value without cost in November (Cost pending)
    expect((await A.saveValueSale(undefined, fd({ channel: "RETAIL", date: "2026-11-03", partyId: null, note: null, lines: [{ groupId: bags, narration: "Counter", sales: "1500", cost: null }], payments: [{ accountId: cash, amount: 1500 }], credit: "0" })))?.error).toBeUndefined();
  });

  it("adds up each month from the real records, retail and wholesale apart, and flags missing cost", async () => {
    const rows = await monthlySales("2026-11", 3);
    expect(rows.map((r) => r.month)).toEqual(["2026-11", "2026-10", "2026-09"]);
    const [nov, oct, sep] = rows;
    expect(nov.retail.sales.toNumber()).toBe(11500);
    expect(nov.retail.margin.toNumber()).toBe(1200);
    expect(nov.retail.complete).toBe(false);
    expect(nov.retail.pendingSales.toNumber()).toBe(1500);
    expect(nov.wholesale.sales.toNumber()).toBe(80000);
    expect(nov.wholesale.margin.toNumber()).toBe(6000);
    expect(nov.wholesale.dayEnds).toBe(2);
    expect(nov.total.sales.toNumber()).toBe(91500);
    expect(nov.total.margin.toNumber()).toBe(7200);
    expect(nov.marginPct).toBeNull(); // incomplete: no misleading %
    expect(oct.retail.sales.toNumber()).toBe(4000);
    expect(oct.retail.margin.toNumber()).toBe(1000);
    expect(oct.wholesale.sales.toNumber()).toBe(28000);
    expect(oct.wholesale.margin.toNumber()).toBe(2000);
    expect(oct.total.complete).toBe(false);
    expect(sep.total.sales.toNumber()).toBe(0);
    expect(sep.marginPct).toBeNull();
    const t = monthsTotal(rows);
    expect(t.total.sales.toNumber()).toBe(91500 + 32000);
    // matches the sales summary of the same days
    const s = await salesSummary("2026-10-01", "2026-11-30");
    expect(s.total.toNumber()).toBe(t.total.sales.toNumber());
    expect(s.retail.toNumber()).toBe(t.retail.sales.toNumber());
    expect(s.wholesale.toNumber()).toBe(t.wholesale.sales.toNumber());
  });

  it("gives Margin % only for a month where every sale has a cost", async () => {
    await db.voucher.create({ data: { number: "X-1", type: "SALE", channel: "RETAIL", date: new Date("2026-08-04T00:00:00Z"), amount: 1000, paidAmount: 1000, createdById: 1, note: RETAIL_DAY_END_NOTE, valueLines: { create: [{ groupId: bags, narration: "Full day sales", item: "Full day sales", sales: 1000, cost: 750 }] } } });
    const [aug] = await monthlySales("2026-08", 1);
    expect(aug.marginPct?.toNumber()).toBe(25);
  });

  it("report table, PDF and app endpoint agree; file name has the month", async () => {
    const rep = await buildReport("salesmonthly", { from: "2026-11-30", to: "2026-11-30", month: "2026-11", months: 6 });
    expect(rep.rows[0].month).toBe("November 2026");
    expect(String(rep.rows[0].status)).toMatch(/Incomplete/);
    expect(rep.note).toMatch(/Margin incomplete/);
    const pdf = await monthlySalesPdf({ month: "2026-11", months: "12" });
    expect(pdf.filename).toBe("HusainiShop_MonthlySalesReport_November2026.pdf");
    expect((await PDFDocument.load(pdf.bytes)).getPageCount()).toBeGreaterThanOrEqual(1);
    const w = await dayEndPdf({ channel: "WHOLESALE", month: "2026-11" });
    expect(w.filename).toBe("HusainiShop_WholesaleSales_November2026.pdf");
    const r = await dayEndPdf({ channel: "RETAIL", month: "2026-11" });
    expect(r.filename).toBe("HusainiShop_RetailSales_November2026.pdf");
    const app = await call(Monthly.GET, get("/monthly?month=2026-11&months=6"));
    expect(app.status).toBe(200);
    expect(app.body.rows[0].total.sales).toBe(91500);
    expect(app.body.rows[0].retail.complete).toBe(false);
    expect(app.body.rows[0].wholesale.margin).toBe(6000);
    expect(app.body.options[0].value).toMatch(/^\d{4}-\d{2}$/);
  });
});

describe("view-only role", () => {
  it("can read and download PDFs, but every save is refused on the server", async () => {
    signedIn = viewer;
    try {
      const list = await call(Sales.GET, get("/sales"));
      expect(list.status).toBe(200);
      const pdf = await call(Pdf.GET, get("/pdf?doc=salesmonthly&month=2026-11"));
      expect(pdf.status).toBe(200);
      expect(pdf.body.filename).toBe("HusainiShop_MonthlySalesReport_November2026.pdf");
      expect(Buffer.from(pdf.body.base64, "base64").subarray(0, 4).toString()).toBe("%PDF");

      const before = await db.voucher.count();
      const r = await A.saveValueSale(undefined, fd(wholesaleDayEnd("2026-11-20", 100, 50)));
      expect(r?.error).toMatch(/View-only/);
      const app = await call(DaySales.POST, post("/day-sales", { clientKey: key("v1"), channel: "WHOLESALE", date: "2026-11-21", groupId: bags, sales: 100 }));
      expect(app.status).toBe(403);
      expect(app.body.error).toMatch(/View-only/);
      const sale = await call(Sales.POST, post("/sales", { clientKey: key("v2"), date: "2026-11-21", lines: [] }));
      expect(sale.status).toBe(403);
      const qa = await quickAdd({ kind: "customer", name: "New Party" });
      expect(qa.ok).toBe(false);
      const qa2 = await call(QuickAddApi.POST, post("/quick-add", { kind: "group", name: "New group" }));
      expect(qa2.status).toBe(403);
      const party = await (await import("@/lib/party-actions")).saveParty(undefined, (() => { const f = new FormData(); f.set("name", "X"); f.set("type", "CUSTOMER"); return f; })());
      expect(party?.error).toMatch(/View-only/);
      expect((await A.saveUser(undefined, (() => { const f = new FormData(); f.set("name", "Y"); f.set("username", "yyy"); f.set("role", "OWNER"); f.set("password", "12345678"); return f; })()))?.error).toMatch(/owner/i);
      expect(await db.voucher.count()).toBe(before);
      expect(await db.party.count({ where: { name: "New Party" } })).toBe(0);
    } finally {
      signedIn = owner;
    }
  });

  it("the owner can create a Viewer login", async () => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ name: "Accountant", username: "acc", role: "VIEWER", password: "secret123", active: "on" })) f.set(k, v);
    expect((await A.saveUser(undefined, f))?.error).toBeUndefined();
    expect((await db.user.findUniqueOrThrow({ where: { username: "acc" } })).role).toBe("VIEWER");
  });
});
