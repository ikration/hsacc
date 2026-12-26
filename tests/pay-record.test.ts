import { describe, it, expect, vi, beforeAll } from "vitest";

// Who pays on time: the payment record of parties who buy on credit.
const owner = { id: 1, name: "Owner", username: "owner", role: "OWNER" as const };
vi.mock("@/lib/auth", () => ({ requireUser: async () => owner, requireEditor: async () => owner, requireOwner: async () => owner, getUser: async () => owner }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error("redirect " + u); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { db } from "@/lib/db";
import { matchReceipts, saveSettings } from "@/lib/actions";
import { D } from "@/lib/num";
import { addDays, toDate, todayStr } from "@/lib/dates";
import { payRecords, payStats, payWords, type CreditBill } from "@/lib/pay-record";
import { buildReport } from "@/lib/reports";
import { reportPdf } from "@/lib/pdf/documents";
import * as Record from "@/app/api/mobile/pay-record/route";
import * as Statement from "@/app/api/mobile/statement/[id]/route";
import { resetDb } from "./reset";

const today = todayStr();
const ago = (n: number) => addDays(today, -n);
const lim = { fast: 7, onTime: 30 };

describe("rating from the bills", () => {
  const bill = (age: number, credit: number, ...paid: [number, number][]): CreditBill => ({ date: ago(age), credit: D(credit), paid: paid.map(([a, x]) => ({ date: ago(a), amount: D(x) })) });
  const rate = (...b: CreditBill[]) => payStats(b, lim, today).rating;
  it("names each kind of payer", () => {
    expect(rate(bill(60, 100, [57, 100]), bill(40, 100, [34, 100]))).toBe("FAST");
    expect(rate(bill(90, 100, [70, 100]), bill(60, 100, [30, 100]))).toBe("GOOD");
    expect(rate(bill(90, 100, [58, 100]), bill(60, 100, [55, 100]))).toBe("MIXED"); // 32 days is late
    expect(rate(bill(90, 100, [20, 100]), bill(60, 100))).toBe("LATE");
    // a good past with something overdue now is not a good payer
    expect(rate(...[200, 180, 160, 140, 120, 110].map((a) => bill(a, 100, [a - 1, 100])), bill(31, 100))).toBe("MIXED");
  });
  it("does not judge one bill, or bills that still have time, unless something is overdue", () => {
    expect(rate(bill(20, 100, [19, 100]))).toBe("NEW");
    expect(rate(bill(30, 100), bill(10, 100, [9, 50]))).toBe("NEW");
    expect(rate(bill(31, 100))).toBe("LATE");
  });
  it("weighs days by amount, counts an advance as day 0 and forgives a few rupees rounded off", () => {
    const s = payStats([bill(50, 1000, [40, 900], [30, 100]), bill(40, 500, [45, 498])], lim, today);
    expect(s).toMatchObject({ counted: 2, onTime: 2, slowest: 20, rating: "GOOD", avgDays: 7 });
    expect(s.overdue.toNumber()).toBe(0);
    expect(payWords(s)).toBe("2 of 2 bills on time · about 7 days to pay");
  });
});

describe("from the books", () => {
  let n = 0, cash = 0;
  const ids: { [k: string]: number } = {};
  const v = (type: "SALE" | "RECEIPT", party: string, age: number, amount: number, more: object = {}) =>
    db.voucher.create({ data: { number: `T-${++n}`, type, date: toDate(ago(age)), partyId: ids[party], amount, channel: type === "SALE" ? "WHOLESALE" : null, accountId: type === "RECEIPT" ? cash : null, createdById: 1, ...more } });
  const rec = async (party: string, f = {}) => (await payRecords({ partyId: ids[party], ...f }))[0];

  beforeAll(async () => {
    await resetDb();
    await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
    cash = (await db.account.create({ data: { name: "Cash", type: "CASH" } })).id;
    for (const [name, opening] of [["Fast", 0], ["Old balance", 500], ["Slow", 0], ["Cash only", 0], ["Chosen", 0], ["Returner", 0]] as const) ids[name] = (await db.party.create({ data: { name, type: "CUSTOMER", openingBalance: opening } })).id;
    await v("SALE", "Fast", 60, 1000, { paidAmount: 400 });
    await v("RECEIPT", "Fast", 56, 600);
    await v("SALE", "Fast", 40, 2000);
    await v("RECEIPT", "Fast", 38, 2000);
    // first 500 goes to the opening balance, so the bill was paid on day 20, not day 5
    await v("SALE", "Old balance", 50, 1000);
    await v("RECEIPT", "Old balance", 45, 500);
    await v("RECEIPT", "Old balance", 30, 1000);
    await v("SALE", "Slow", 400, 700);
    await v("SALE", "Slow", 100, 300);
    await v("RECEIPT", "Slow", 10, 100, { status: "CANCELLED" });
    await v("SALE", "Cash only", 20, 900, { paidAmount: 900 });
    // the money was for the newer bill: the older one is still overdue
    await v("SALE", "Chosen", 80, 100);
    const newer = await v("SALE", "Chosen", 50, 100);
    const r = await v("RECEIPT", "Chosen", 49, 100);
    await db.settlement.create({ data: { receiptId: r.id, saleId: newer.id, amount: 100 } });
    await v("SALE", "Returner", 90, 100);
    await v("SALE", "Returner", 70, 100, { isReturn: true, amount: -100 });
  });

  it("times each party's credit bills, with or without the invoice being chosen", async () => {
    expect(await rec("Fast")).toMatchObject({ rating: "FAST", bills: 2, onTime: 2, avgDays: 2, slowest: 4, lastPaid: ago(38) });
    expect((await rec("Fast")).credit.toNumber()).toBe(2600);
    expect(await rec("Old balance")).toMatchObject({ rating: "NEW", avgDays: 20, onTime: 1 });
    expect(await rec("Cash only")).toBeUndefined();
    const c = await rec("Chosen");
    expect(c).toMatchObject({ counted: 2, onTime: 1, overdueDays: 80 });
    expect(c.overdue.toNumber()).toBe(100);
    expect((await rec("Returner")).overdue.toNumber()).toBe(0);
  });

  it("keeps an unpaid bill older than the period, and leaves out a cancelled receipt", async () => {
    const s = await rec("Slow");
    expect(s).toMatchObject({ rating: "LATE", bills: 2, avgDays: null, overdueDays: 400, lastPaid: null });
    expect(s.overdue.toNumber()).toBe(1000);
    expect(s.owes.toNumber()).toBe(1000);
  });

  it("gives the same record after old receipts are matched to invoices", async () => {
    const before = JSON.stringify(await payRecords());
    expect((await matchReceipts(undefined, new FormData()))?.error).toBeUndefined();
    expect(await db.settlement.count()).toBeGreaterThan(1);
    expect(JSON.stringify(await payRecords())).toBe(before);
  });

  it("shows best payers first in the report, its filter, the PDF and the app", async () => {
    const p = { from: ago(365), to: today };
    const rep = await buildReport("payrecord", p);
    expect(rep.rows[0]).toMatchObject({ name: "Fast", rating: "Pays fast", onTime: "2 of 2" });
    expect(rep.rows.map((r) => r.name)).not.toContain("Cash only");
    expect((await buildReport("payrecord", { ...p, pays: "good" })).rows.map((r) => r.name)).toEqual(["Fast"]);
    expect((await buildReport("payrecord", { ...p, pays: "late" })).rows.map((r) => r.name)).toContain("Slow");
    expect((await reportPdf({ report: "payrecord", pays: "good" })).filename).toMatch(/CreditPaymentRecord/);
    const get = (u: string) => new Request("https://hsacc.test/api/mobile" + u);
    const app = await (await Record.GET(get("/pay-record"), { params: Promise.resolve({}) } as never)).json();
    expect(app.limits).toEqual(lim);
    expect(app.rows[0]).toMatchObject({ rating: "FAST", label: "Pays fast", credit: 2600, party: { name: "Fast" } });
    const st = async (k: string) => (await (await Statement.GET(get(`/statement/${ids[k]}`), { params: Promise.resolve({ id: String(ids[k]) }) } as never)).json()).record;
    expect(await st("Fast")).toMatchObject({ label: "Pays fast" });
    expect(await st("Cash only")).toBeNull();
  });

  it("follows the days set in Settings", async () => {
    const save = (fast: string, onTime: string) => {
      const f = new FormData();
      for (const [k, x] of Object.entries({ shopName: "HS", currency: "INR", defaultInputMode: "SALES", staffEditDays: "7", payFastDays: fast, payOnTimeDays: onTime })) f.set(k, x);
      return saveSettings(undefined, f);
    };
    expect((await save("20", "10"))?.error).toMatch(/can't be more/);
    expect((await save("1", "3"))?.error).toBeUndefined();
    expect((await rec("Fast")).rating).toBe("MIXED"); // 4 days is now late for one of two bills
  });
});
