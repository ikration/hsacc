import { describe, it, expect, vi, beforeAll } from "vitest";

// Receipts settled against invoices: through the app's API and the portal's actions, on the test database.
const owner = { id: 1, name: "Owner", username: "owner", role: "OWNER" as "OWNER" | "STAFF" | "VIEWER" };
let me = owner;
vi.mock("@/lib/auth", () => ({
  requireUser: async () => me,
  requireEditor: async () => {
    if (me.role === "VIEWER") throw new Error("View-only access");
    return me;
  },
  requireOwner: async () => {
    if (me.role !== "OWNER") throw new Error("Only the owner can do this.");
    return me;
  },
  getUser: async () => me,
  createSession: async () => {},
  destroySession: async () => {},
  verifyLogin: async () => null,
  hashPassword: async (p: string) => p,
}));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error("redirect " + u); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { db } from "@/lib/db";
import { cancelVoucher, markInvoicesReceived, matchReceipts, saveMoney, saveValueSale, settleReceipt } from "@/lib/actions";
import { mergeParties, undoMerge } from "@/lib/party-actions";
import { accountBalances, partyBalances, partyStatement } from "@/lib/ledger";
import { dailyReport } from "@/lib/daily-report";
import { buildReport } from "@/lib/reports";
import { voucherPdf, moneyListPdf } from "@/lib/pdf/documents";
import { payRecords } from "@/lib/pay-record";
import { invoiceDues, openInvoices, settledFrom } from "@/lib/settlements";
import { oldestFirst, pickProblem, togglePick } from "@/lib/settle-pick";
import { todayStr, addDays } from "@/lib/dates";
import { resetDb } from "./reset";
import * as Money from "@/app/api/mobile/money/route";
import * as MoneyOne from "@/app/api/mobile/money/[id]/route";
import * as Invoices from "@/app/api/mobile/money/invoices/route";
import * as Sales from "@/app/api/mobile/sales/route";
import * as SaleOne from "@/app/api/mobile/sales/[id]/route";
import * as Returns from "@/app/api/mobile/returns/route";

const today = todayStr();
const base = "https://hsacc.test/api/mobile";
const get = (p: string) => new Request(base + p);
const post = (p: string, body: unknown) => new Request(base + p, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const idc = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
async function call(h: (req: Request, c: never) => Promise<Response>, req: Request, c: unknown = { params: Promise.resolve({}) }) {
  const r = await h(req, c as never);
  return { status: r.status, body: await r.json() };
}
const act = async (fn: (s: undefined, fd: FormData) => Promise<{ error?: string; ok?: string; goto?: string } | undefined>, data: unknown) => {
  const fd = new FormData();
  fd.set("data", JSON.stringify(data));
  return fn(undefined, fd);
};
const form = async (fn: (s: undefined, fd: FormData) => Promise<{ error?: string; ok?: string; goto?: string } | undefined>, f: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(f)) fd.set(k, v);
  return fn(undefined, fd);
};
let n = 0;
const key = () => `settle-test-key-${String(++n).padStart(8, "0")}`;
let cash = 0, bank = 0, group = 0, item = 0, asif = 0, zubair = 0;

const sale = async (partyId: number, amount: number, opts: { cash?: number; date?: string; id?: number } = {}) => {
  const r = await act(saveValueSale, { id: opts.id, clientKey: opts.id ? undefined : key(), channel: "WHOLESALE", date: opts.date ?? today, partyId, lines: [{ groupId: group, narration: "Maal", sales: amount, cost: null }], payments: opts.cash ? [{ accountId: cash, amount: opts.cash }] : [], credit: amount - (opts.cash ?? 0) });
  expect(r?.error).toBeUndefined();
  return Number(/\/sales\/(\d+)/.exec(r!.goto!)![1]);
};
const receipt = (partyId: number, amount: number, settle?: { saleId: number; amount: number }[], date = today) =>
  call(Money.POST, post("/money", { clientKey: key(), type: "RECEIPT", date, partyId, amount, accountId: bank, ...(settle ? { settle } : {}) }));
const due = async (id: number) => (await invoiceDues(db, { ids: [id] }))[0].due.toNumber();
const against = async (id: number) => ((await settledFrom(db, [id])).get(id) ?? []).map((a) => [a.saleId, a.amount.toNumber()]);
const bal = async (id: number) => (await partyBalances(db, { ids: [id] }))[0].balance.toNumber();

beforeAll(async () => {
  await resetDb();
  await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
  group = (await db.productGroup.create({ data: { name: "Bags" } })).id;
  item = (await db.product.create({ data: { name: "Duffle", groupId: group } })).id;
  cash = (await db.account.create({ data: { name: "Cash", type: "CASH" } })).id;
  bank = (await db.account.create({ data: { name: "SBI", type: "BANK" } })).id;
  asif = (await db.party.create({ data: { name: "Asif Bags", type: "CUSTOMER", openingBalance: 1000 } })).id;
  zubair = (await db.party.create({ data: { name: "Zubair Traders", type: "CUSTOMER" } })).id;
});

describe("settling receipts against invoices", () => {
  let s1 = 0, s2 = 0, r1 = 0;

  it("splits one receipt over two invoices and leaves the rest on account", async () => {
    s1 = await sale(asif, 5000, { cash: 1000, date: addDays(today, -2) });
    s2 = await sale(asif, 3000);
    const open = await call(Invoices.GET, get(`/money/invoices?party=${asif}`));
    expect(open.body.rows.map((r: { id: number; due: number }) => [r.id, r.due])).toEqual([[s1, 4000], [s2, 3000]]);
    const before = await bal(asif);
    const r = await receipt(asif, 6000, [{ saleId: s1, amount: 4000 }, { saleId: s2, amount: 1500 }]);
    expect(r.status).toBe(200);
    r1 = r.body.id;
    expect(await due(s1)).toBe(0);
    expect(await due(s2)).toBe(1500);
    // money, balances and the sale's own figures are as for any receipt
    expect(await bal(asif)).toBe(before - 6000);
    expect((await accountBalances()).find((a) => a.account.id === bank)!.balance.toNumber()).toBe(6000);
    expect((await db.voucher.findUniqueOrThrow({ where: { id: s1 } })).paidAmount.toString()).toBe("1000");
    const list = await call(Money.GET, get("/money?type=RECEIPT"));
    expect(list.body.rows[0].against.map((a: { amount: number }) => a.amount)).toEqual([4000, 1500]);
  });

  it("shows the receipt on the invoice, and the invoices on the statement, daily report and reports", async () => {
    const d = (await call(SaleOne.GET, get(`/sales/${s1}`), idc(s1))).body;
    expect(d).toMatchObject({ status: "Paid", paid: 1000, outstanding: 0, due: 0 });
    expect(d.settled).toMatchObject([{ id: r1, amount: 4000, account: "SBI" }]);
    const rows = (await call(Sales.GET, get("/sales"))).body.rows;
    expect(rows.find((x: { id: number }) => x.id === s2).status).toBe("Part paid");
    const nos = [d.number, rows.find((x: { id: number }) => x.id === s2).number];
    const line = (await partyStatement(asif)).rows.find((x) => x.text.startsWith("Money received"))!;
    expect(line.text).toContain(`against ${nos[0]} (4000.00), ${nos[1]} (1500.00)`);
    expect((await dailyReport(today)).receipts[0].remarks).toBe(`Against ${nos.join(", ")}`);
    const rep = await buildReport("invoices", { from: addDays(today, -5), to: today });
    expect(rep.rows.map((x) => [x.number, String(x.later), String(x.due), x.status])).toEqual([[nos[0], "4000", "0", "Paid"], [nos[1], "1500", "1500", "Part paid"]]);
    expect((await voucherPdf(s1)).bytes.length).toBeGreaterThan(1000);
    expect((await voucherPdf(r1)).bytes.length).toBeGreaterThan(1000);
    expect((await moneyListPdf({ from: today, to: today })).bytes.length).toBeGreaterThan(1000);
  });

  it("refuses more than is due, more than was received, another party's invoice and a repeated one", async () => {
    const other = await sale(zubair, 900);
    const count = await db.voucher.count({ where: { type: "RECEIPT" } });
    expect((await receipt(asif, 5000, [{ saleId: s2, amount: 1501 }])).body.error).toMatch(/Only 1500.00 is due/);
    expect((await receipt(asif, 100, [{ saleId: s2, amount: 200 }])).body.error).toMatch(/more than the 100.00 received/);
    expect((await receipt(asif, 100, [{ saleId: s1, amount: 50 }])).body.error).toMatch(/already fully paid/);
    expect((await receipt(asif, 900, [{ saleId: other, amount: 900 }])).body.error).toMatch(/another party/);
    expect((await receipt(asif, 900, [{ saleId: s2, amount: 1 }, { saleId: s2, amount: 1 }])).body.error).toMatch(/only once/);
    // refused receipts are not saved at all
    expect(await db.voucher.count({ where: { type: "RECEIPT" } })).toBe(count);
    await form(cancelVoucher, { id: String(other), reason: "test only" });
  });

  it("two receipts at the same moment can't both take an invoice's last amount", async () => {
    const s = await sale(zubair, 700);
    const rs = await Promise.all([receipt(zubair, 700, [{ saleId: s, amount: 700 }]), receipt(zubair, 700, [{ saleId: s, amount: 700 }])]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(await due(s)).toBe(0);
  });

  it("editing a receipt keeps its invoices, changes them, or refuses an amount that no longer fits", async () => {
    const edit = (x: object) => act(saveMoney, { id: r1, type: "RECEIPT", date: today, partyId: asif, accountId: bank, amount: 6000, note: "ref 9", ...x });
    expect((await edit({}))?.error).toBeUndefined();
    expect(await against(r1)).toEqual([[s1, 4000], [s2, 1500]]);
    expect((await edit({ amount: 5000 }))?.error).toMatch(/more than the 5000.00 received/);
    expect((await db.voucher.findUniqueOrThrow({ where: { id: r1 } })).amount.toString()).toBe("6000");
    expect((await edit({ settle: [{ saleId: s2, amount: 3000 }] }))?.error).toBeUndefined();
    expect([await due(s1), await due(s2)]).toEqual([4000, 0]);
    // only the invoices, from the app; a view-only login can't
    const one = (settle: object[]) => call(MoneyOne.POST, post(`/money/${r1}`, { settle }), idc(r1));
    expect((await one([{ saleId: s1, amount: 4000 }, { saleId: s2, amount: 2000 }])).body.against).toHaveLength(2);
    me = { ...owner, role: "VIEWER" };
    expect((await one([])).status).toBe(403);
    expect((await act(settleReceipt, { id: r1, settle: [] }))?.error).toMatch(/View-only/);
    me = owner;
    expect(await against(r1)).toEqual([[s1, 4000], [s2, 2000]]);
    // changed to another party without choosing invoices: nothing stays settled
    expect((await edit({ partyId: zubair }))?.error).toBeUndefined();
    expect(await against(r1)).toEqual([]);
    expect((await edit({ settle: [{ saleId: s1, amount: 4000 }, { saleId: s2, amount: 2000 }] }))?.error).toBeUndefined();
  });

  it("lowering or cancelling an invoice releases the extra to the account", async () => {
    await sale(asif, 1200, { id: s2 });
    expect(await against(r1)).toEqual([[s1, 4000], [s2, 1200]]);
    expect(await due(s2)).toBe(0);
    await form(cancelVoucher, { id: String(s2), reason: "wrong bill" });
    expect(await against(r1)).toEqual([[s1, 4000]]);
    const h = await db.auditLog.findMany({ where: { entityId: r1, summary: { contains: "released" } } });
    expect(h).toHaveLength(2);
  });

  it("cancelling the receipt makes the invoice due again", async () => {
    await form(cancelVoucher, { id: String(r1), reason: "cheque bounced" });
    expect(await due(s1)).toBe(4000);
    expect((await call(SaleOne.GET, get(`/sales/${s1}`), idc(s1))).body).toMatchObject({ status: "Part paid", outstanding: 4000, settled: [] });
  });

  it("goods returned on account lower the due, and release what no longer fits", async () => {
    const r = await call(Sales.POST, post("/sales", { clientKey: key(), date: today, channel: "WHOLESALE", partyId: zubair, received: 0, lines: [{ productId: item, qty: 10, rate: 100 }] }));
    const s = r.body.id;
    const m = (await receipt(zubair, 800, [{ saleId: s, amount: 800 }])).body.id;
    const back = await call(Returns.POST, post("/returns", { clientKey: key(), kind: "SALE", returnOfId: s, date: today, lines: [{ productId: item, qty: 5 }], refund: 0 }));
    expect(back.status).toBe(200);
    expect(await due(s)).toBe(0);
    expect(await against(m)).toEqual([[s, 500]]);
  });

  it("matches old receipts oldest first, after the opening balance, and only once", async () => {
    // Asif: opening 1000, s1 4000 due from two days ago
    const s3 = await sale(asif, 2000);
    const a = (await receipt(asif, 1500, undefined, addDays(today, -1))).body.id; // 1000 opening, 500 on s1
    const b = (await receipt(asif, 4000)).body.id; // 3500 on s1, 500 on s3
    const before = await bal(asif);
    expect((await form(matchReceipts, { partyId: String(asif) }))?.ok).toMatch(/^4500.00 from 2 receipts matched to 2 invoices/);
    expect(await against(a)).toEqual([[s1, 500]]);
    expect(await against(b)).toEqual([[s1, 3500], [s3, 500]]);
    expect(await due(s3)).toBe(1500);
    expect(await bal(asif)).toBe(before);
    // what is still due is exactly what the party owes
    expect((await openInvoices(db, asif)).reduce((x, i) => x + i.due.toNumber(), 0)).toBe(before);
    expect((await form(matchReceipts, { partyId: String(asif) }))?.ok).toMatch(/Nothing to match/);
    me = { ...owner, role: "STAFF" };
    expect((await form(matchReceipts, {}))?.error).toMatch(/Only the owner/);
    me = owner;
  });

  it("undoing a party merge drops settlements that would cross two parties", async () => {
    const x = (await db.party.create({ data: { name: "Kamal", type: "CUSTOMER" } })).id, y = (await db.party.create({ data: { name: "Royal", type: "CUSTOMER" } })).id;
    const s = await sale(x, 400);
    expect((await form(mergeParties, { from: String(x), into: String(y), confirm: "on" }))?.error).toBeUndefined();
    const m = (await receipt(y, 400, [{ saleId: s, amount: 400 }])).body.id;
    expect(await against(m)).toEqual([[s, 400]]);
    const merge = await db.partyMerge.findFirstOrThrow({ where: { fromPartyId: x } });
    expect((await form(undoMerge, { id: String(merge.id) }))?.error).toBeUndefined();
    expect(await against(m)).toEqual([]);
    expect(await due(s)).toBe(400);
  });
});

describe("closing old invoices as received", () => {
  let p = 0, a = 0, b = 0, part = 0, c = 0;
  const close = (ids: number[], reopen = false) => act(markInvoicesReceived, { ids, reopen });
  const one = async (id: number) => (await call(SaleOne.GET, get(`/sales/${id}`), idc(id))).body;

  it("stops them showing as unpaid, with no receipt and no change to money or balances", async () => {
    p = (await db.party.create({ data: { name: "Old Bills", type: "CUSTOMER" } })).id;
    a = await sale(p, 5000, { cash: 1000, date: addDays(today, -60) });
    b = await sale(p, 3000, { date: addDays(today, -50) });
    part = (await receipt(p, 500, [{ saleId: b, amount: 500 }], addDays(today, -45))).body.id;
    const before = { bal: await bal(p), acc: (await accountBalances()).map((x) => x.balance.toString()), vouchers: await db.voucher.count(), links: await db.settlement.count() };
    me = { ...owner, role: "STAFF" };
    expect((await close([a, b]))?.error).toMatch(/Only the owner/);
    me = owner;
    expect((await close([a, b]))?.ok).toBe("2 invoices closed as received (6500.00).");
    expect([await due(a), await due(b)]).toEqual([0, 0]);
    expect({ bal: await bal(p), acc: (await accountBalances()).map((x) => x.balance.toString()), vouchers: await db.voucher.count(), links: await db.settlement.count() }).toEqual(before);
    expect(await openInvoices(db, p)).toEqual([]);
    expect(await one(a)).toMatchObject({ status: "Paid", paid: 1000, outstanding: 0, due: 0, settled: [{ id: 0, number: "Marked as received", date: today, amount: 4000 }] });
    const rows = (await call(Sales.GET, get("/sales"))).body.rows;
    expect(rows.find((x: { id: number }) => x.id === b).status).toBe("Paid");
    const rep = await buildReport("invoices", { from: addDays(today, -70), to: addDays(today, -40), q: "Old Bills" });
    expect(rep.rows.map((x) => [x.status, String(x.closed), String(x.due)])).toEqual([["Closed", "4000", "0"], ["Closed", "2500", "0"]]);
    expect(rep.columns.map((x) => x.key)).toContain("closed");
    expect((await voucherPdf(a)).bytes.length).toBeGreaterThan(1000);
    expect((await close([a]))?.ok).toMatch(/Nothing to close/);
    expect(await db.auditLog.count({ where: { entityId: a, summary: { contains: "marked as received (4000.00)" } } })).toBe(1);
  });

  it("neither praises nor blames the party for a bill with no payment date", async () => {
    // only the 500 with a receipt is timed: 5 days
    expect((await payRecords({ partyId: p }))[0]).toMatchObject({ bills: 1, onTime: 1, avgDays: 5 });
  });

  it("a receipt already on it can still be edited, and the closed part stays closed", async () => {
    const edit = (amount: number) => act(saveMoney, { id: part, type: "RECEIPT", date: addDays(today, -45), partyId: p, accountId: bank, amount, settle: [{ saleId: b, amount }] });
    expect((await openInvoices(db, p, part)).map((i) => [i.id, i.due.toNumber()])).toEqual([[b, 500]]);
    expect((await edit(600))?.error).toMatch(/Only 500.00 is due/);
    expect((await edit(300))?.error).toBeUndefined();
    expect(await due(b)).toBe(200);
    expect((await edit(500))?.error).toBeUndefined();
    expect(await due(b)).toBe(0);
  });

  it("old money on account is not matched to a newer invoice", async () => {
    c = await sale(p, 2000);
    const m = (await receipt(p, 7000, undefined, addDays(today, -30))).body.id;
    await form(matchReceipts, { partyId: String(p) });
    // 6500 of it was for the closed ones
    expect(await against(m)).toEqual([[c, 500]]);
    expect(await due(c)).toBe(1500);
    // with the receipt found, those bills are timed by it again
    expect((await payRecords({ partyId: p }))[0]).toMatchObject({ bills: 3, onTime: 2 });
  });

  it("raising the bill makes only the extra due; reopening makes it all due", async () => {
    await sale(p, 5400, { id: a, cash: 1000, date: addDays(today, -60) });
    expect(await due(a)).toBe(400);
    expect(await one(a)).toMatchObject({ status: "Part paid", outstanding: 400 });
    expect((await close([a, b], true))?.ok).toBe("2 invoices reopened.");
    expect([await due(a), await due(b)]).toEqual([4400, 2500]);
    expect((await close([]))?.error).toMatch(/Tick at least one/);
  });
});

describe("choosing invoices on screen", () => {
  const list = [{ id: 1, number: "S-1", date: "2026-12-01", amount: 500, due: 300.5 }, { id: 2, number: "S-2", date: "2026-12-02", amount: 900, due: 900 }];
  const f = (x: number) => x.toFixed(2);
  it("fills oldest first, ticks within what is left, and names the problem", () => {
    expect(oldestFirst(list, 1000)).toEqual({ 1: "300.5", 2: "699.5" });
    expect(togglePick({}, list[1], null)).toEqual({ 2: "900" });
    expect(togglePick({ 1: "300.5" }, list[1], 400)).toEqual({ 1: "300.5", 2: "99.5" });
    expect(togglePick({ 1: "300.5" }, list[1], 300.5)).toEqual({ 1: "300.5" });
    expect(togglePick({ 1: "300.5" }, list[0], 400)).toEqual({});
    expect(pickProblem(list, { 1: "301" }, 1000, f)).toMatch(/Only 300.50 is due on S-1/);
    expect(pickProblem(list, { 2: "900" }, 500, f)).toMatch(/add up to 900.00/);
    expect(pickProblem(list, { 2: "500" }, 500, f)).toBe("");
  });
});
