import { describe, it, expect, vi, beforeAll } from "vitest";

// Wholesale sold in cash, in bank / UPI and on credit: the daily report, the report and the app.
const owner = { id: 1, name: "Owner", username: "owner", role: "OWNER" as const };
vi.mock("@/lib/auth", () => ({ requireUser: async () => owner, requireEditor: async () => owner, requireOwner: async () => owner, getUser: async () => owner }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error("redirect " + u); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { PDFDocument } from "pdf-lib";
import { db } from "@/lib/db";
import * as A from "@/lib/actions";
import { dailySummary } from "@/lib/ledger";
import { dailyReport } from "@/lib/daily-report";
import { dailyReportPdf } from "@/lib/daily-report-pdf";
import { buildReport } from "@/lib/reports";
import { wholesalePayments, type WholesalePay } from "@/lib/wholesale-pay";
import * as SalesByDate from "@/app/api/mobile/sales-by-date/route";
import { addDays, todayStr } from "@/lib/dates";
import { resetDb } from "./reset";

const D2 = todayStr(), D1 = addDays(D2, -1), OLD = "2025-03-10";
const fd = (data: unknown) => {
  const f = new FormData();
  f.set("data", JSON.stringify(data));
  return f;
};
async function save(p: Promise<A.FormState>) {
  try {
    const r = await p;
    if (r?.error) throw new Error(r.error);
  } catch (e) {
    if (!(e as Error).message.startsWith("redirect")) throw e;
  }
}
const nums = (w: WholesalePay) => ({ sales: w.sales.toNumber(), freight: w.freight.toNumber(), cash: w.cash.toNumber(), bank: w.bank.toNumber(), credit: w.credit.toNumber(), unknown: w.unknown.toNumber() });

let cash: number, upi: number, bag: number, cust: number;
const sale = (date: string, channel: "RETAIL" | "WHOLESALE", amount: number, payments: { accountId: number; amount: number }[], extra = {}) =>
  save(A.saveSale(undefined, fd({ channel, date, partyId: cust, lines: [{ productId: bag, qty: 1, amount }], payments, ...extra })));

beforeAll(async () => {
  await resetDb();
  await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
  const groupId = (await db.productGroup.create({ data: { name: "Bags" } })).id;
  cash = (await db.account.create({ data: { name: "Cash", type: "CASH", openingBalance: 1000 } })).id;
  upi = (await db.account.create({ data: { name: "UPI", type: "UPI" } })).id;
  bag = (await db.product.create({ data: { name: "Bag", groupId } })).id;
  cust = (await db.party.create({ data: { name: "Royal Traders", type: "CUSTOMER" } })).id;
  await sale(D1, "WHOLESALE", 1000, [{ accountId: cash, amount: 300 }, { accountId: upi, amount: 200 }]);
  await sale(D1, "WHOLESALE", 400, [{ accountId: cash, amount: 400 }]);
  await sale(D1, "RETAIL", 700, [{ accountId: cash, amount: 700 }]);
  await sale(D2, "WHOLESALE", 600, []);
});

describe("wholesale by payment", () => {
  it("splits each day into cash, bank and credit, leaving retail out", async () => {
    const { rows, total } = await wholesalePayments(D1, D2);
    expect(rows.map((r) => r.date)).toEqual([D2, D1]);
    expect(nums(rows[1])).toEqual({ sales: 1400, freight: 0, cash: 700, bank: 200, credit: 500, unknown: 0 });
    expect(nums(rows[0])).toEqual({ sales: 600, freight: 0, cash: 0, bank: 0, credit: 600, unknown: 0 });
    expect(nums(total)).toEqual({ sales: 2000, freight: 0, cash: 700, bank: 200, credit: 1100, unknown: 0 });
  });

  it("money received later doesn't turn a credit sale into a cash sale", async () => {
    await save(A.saveMoney(undefined, fd({ type: "RECEIPT", date: D2, partyId: cust, accountId: cash, amount: 550 })));
    expect(nums((await wholesalePayments(D2, D2)).total)).toEqual({ sales: 600, freight: 0, cash: 0, bank: 0, credit: 600, unknown: 0 });
  });

  it("adds freight to the bill, nets off returns and skips cancelled sales", async () => {
    const v = (number: string, extra: object) => db.voucher.create({ data: { number, type: "SALE", channel: "WHOLESALE", date: new Date("2025-04-01T00:00:00Z"), partyId: cust, createdById: 1, ...extra } });
    await v("T-1", { amount: 1250, freight: 250, paidAmount: 500, payments: { create: { accountId: upi, amount: 500 } } });
    await v("T-2", { amount: -200, paidAmount: -200, isReturn: true, payments: { create: { accountId: cash, amount: -200 } } });
    await v("T-3", { amount: 9000, status: "CANCELLED" });
    expect(nums((await wholesalePayments("2025-04-01", "2025-04-01")).total)).toEqual({ sales: 800, freight: 250, cash: -200, bank: 500, credit: 750, unknown: 0 });
    await db.voucher.deleteMany({ where: { number: { startsWith: "T-" } } });
  });

  it("day totals: by their account, or not recorded when there is none", async () => {
    const day = (k: string, sales: number, accountId: number | null) => db.dailySalesTotal.create({ data: { date: new Date(OLD + "T00:00:00Z"), channel: "WHOLESALE", sales, profit: 0, accountId, sourceKey: k } });
    await day("a", 100, cash);
    await day("b", 200, upi);
    await day("c", 300, null);
    expect(nums((await wholesalePayments(OLD, OLD)).total)).toEqual({ sales: 600, freight: 0, cash: 100, bank: 200, credit: 0, unknown: 300 });
  });

  it("old daily closings: the credit part is credit, the rest not recorded", async () => {
    const d = "2025-02-01";
    const c = await db.dayClosing.create({ data: { date: new Date(d + "T00:00:00Z") } });
    const g = await db.productGroup.findFirstOrThrow();
    await db.saleLine.create({ data: { dayClosingId: c.id, productId: bag, groupId: g.id, channel: "WHOLESALE", qty: 1, sales: 900, cost: 0, inputMode: "SALES", inputValue: 900 } });
    await db.dayCredit.create({ data: { dayClosingId: c.id, partyId: cust, amount: 250 } });
    expect(nums((await wholesalePayments(d, d)).total)).toEqual({ sales: 900, freight: 0, cash: 0, bank: 0, credit: 250, unknown: 650 });
  });

  it("the parts always add up to the wholesale sales of the other reports", async () => {
    const { rows } = await wholesalePayments("2025-01-01", D2);
    const days = new Map((await dailySummary("2025-01-01", D2)).map((d) => [d.date, d.wholesaleSales.toNumber()]));
    expect(rows.length).toBe(4);
    for (const r of rows) {
      expect(r.sales.toNumber()).toBe(days.get(r.date));
      expect(r.cash.plus(r.bank).plus(r.credit).plus(r.unknown).toNumber()).toBe(r.billed.toNumber());
    }
  });

  it("is in the daily report, the report and the app", async () => {
    const d = await dailyReport(D1);
    expect(nums(d.wholesalePay)).toMatchObject({ cash: 700, bank: 200, credit: 500 });
    expect(d.wholesalePay.credit.toNumber()).toBe(d.wholesale.total.outstanding.toNumber());
    expect((await PDFDocument.load(await dailyReportPdf(d))).getPageCount()).toBe(4);

    const rep = await buildReport("wholesalepay", { from: D1, to: D2 });
    expect(rep.columns.map((c) => c.key)).toEqual(["date", "sales", "cash", "bank", "credit", "creditShare"]);
    expect(String(rep.total!.credit)).toBe("1100");
    expect(String(rep.total!.creditShare)).toBe("55");

    const res = await SalesByDate.GET(new Request(`https://hsacc.test/api/mobile/sales-by-date?from=${D1}&to=${D2}`), { params: Promise.resolve({}) } as never);
    const body = await res.json();
    expect(body.total.wholesalePay).toEqual({ cash: 700, bank: 200, credit: 1100, unknown: 0, freight: 0 });
    expect(body.rows[1].wholesalePay).toMatchObject({ cash: 700, bank: 200, credit: 500 });
  });
});
