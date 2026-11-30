import { describe, it, expect, vi, beforeAll } from "vitest";

// Stand-ins for Next.js request features so server actions can run in tests.
let currentUser = { id: 1, name: "Owner", username: "owner", role: "OWNER" as "OWNER" | "STAFF" };
vi.mock("@/lib/auth", () => ({
  requireUser: async () => currentUser,
  requireEditor: async () => {
    if (currentUser && (currentUser as { role: string }).role === "VIEWER") throw new Error("View-only access: you can look at everything and download PDFs, but not make changes.");
    return currentUser;
  },
  requireOwner: async () => {
    if (currentUser.role !== "OWNER") throw new Error("Only the owner can do this.");
    return currentUser;
  },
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

import { db } from "@/lib/db";
import * as A from "@/lib/actions";
import { closingView, accountBalances, partyBalances, stockPosition, partyStatement } from "@/lib/ledger";
import { resetDb } from "./reset";

const fd = (data: unknown, extra: Record<string, string> = {}) => {
  const f = new FormData();
  f.set("data", JSON.stringify(data));
  for (const [k, v] of Object.entries(extra)) f.set(k, v);
  return f;
};
const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
/** Runs an action; a redirect counts as success. Returns error text if any. */
async function run(p: Promise<A.FormState>) {
  try {
    const r = await p;
    return r?.error ?? null;
  } catch (e) {
    if (e instanceof Redirect) return null;
    throw e;
  }
}

let cash: number, upi: number, itemA: number, itemB: number, sup: number, cust: number;

beforeAll(async () => {
  await resetDb();
  const g = (await db.productGroup.create({ data: { name: "Bags" } })).id;
  await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
  await db.user.create({ data: { id: 2, name: "Staff", username: "staff", passwordHash: "x", role: "STAFF" } });
  cash = (await db.account.create({ data: { name: "Cash", type: "CASH", openingBalance: 5000 } })).id;
  upi = (await db.account.create({ data: { name: "UPI", type: "UPI" } })).id;
  itemA = (await db.product.create({ data: { name: "Item A", unit: "pcs", lowStockQty: 20, groupId: g } })).id;
  itemB = (await db.product.create({ data: { name: "Item B", unit: "pcs", groupId: g } })).id;
  sup = (await db.party.create({ data: { name: "Pradeep bhai Jhole", type: "SUPPLIER" } })).id;
  cust = (await db.party.create({ data: { name: "Khozema Kirana Dewas", type: "CUSTOMER", openingBalance: 1000 } })).id;
});

describe("owner's worked example end to end", () => {
  it("opening stock, consolidated purchase, closing with profit and carry-forward", async () => {
    expect(await run(A.saveAdjustment(undefined, fd({ type: "OPENING_STOCK", date: "2026-11-24", lines: [{ productId: itemA, qty: 100, amount: 1000 }] })))).toBeNull();
    // Two bills of Item A the same day entered as one consolidated purchase, half paid
    expect(await run(A.savePurchase(undefined, fd({ clientKey: "purchase-key-1", date: "2026-11-25", partyId: sup, paidAmount: 200, accountId: cash, lines: [{ productId: itemA, qty: 50, amount: 600 }] })))).toBeNull();

    const v0 = await closingView("2026-11-25");
    const a = v0.rows.find((r) => r.productId === itemA)!;
    expect(a.openingQty.toString()).toBe("100");
    expect(a.inQty.toString()).toBe("50");
    expect(a.avgCost.toString()).toBe("10.6667");

    const err = await run(
      A.saveClosing(
        undefined,
        fd(
          { date: "2026-11-25", lines: [{ productId: itemA, channel: "RETAIL", qty: 40, inputMode: "SALES", inputValue: 600 }], receipts: [{ accountId: cash, amount: 600 }], credits: [] },
          { intent: "close" },
        ),
      ),
    );
    expect(err).toBeNull();
    const v = await closingView("2026-11-25");
    expect(v.status).toBe("CLOSED");
    expect(v.totals.all.cost.toFixed(2)).toBe("426.67");
    expect(v.totals.all.profit.toFixed(2)).toBe("173.33");
    const row = v.rows.find((r) => r.productId === itemA)!;
    expect(row.closingQty.toString()).toBe("110");
    expect(row.closingValue.toFixed(2)).toBe("1173.33");

    const next = await closingView("2026-11-26");
    const n = next.rows.find((r) => r.productId === itemA)!;
    expect(n.openingQty.toString()).toBe("110");
    expect(n.openingValue.toFixed(2)).toBe("1173.33");
  });

  it("a double-tap does not save the purchase twice", async () => {
    await run(A.savePurchase(undefined, fd({ clientKey: "purchase-key-1", date: "2026-11-25", partyId: sup, paidAmount: 200, accountId: cash, lines: [{ productId: itemA, qty: 50, amount: 600 }] })));
    expect(await db.voucher.count({ where: { type: "PURCHASE" } })).toBe(1);
  });

  it("updates cash and supplier balance from one purchase entry", async () => {
    const acc = await accountBalances();
    // 5000 opening - 200 paid for purchase + 600 sales received
    expect(acc.find((x) => x.account.id === cash)!.balance.toFixed(2)).toBe("5400.00");
    const pb = await partyBalances();
    expect(pb.find((x) => x.party.id === sup)!.balance.toFixed(2)).toBe("-400.00");
  });

  it("locks a closed day for new stock entries", async () => {
    const err = await run(A.savePurchase(undefined, fd({ date: "2026-11-25", partyId: sup, paidAmount: 0, lines: [{ productId: itemA, qty: 1, amount: 10 }] })));
    expect(err).toMatch(/closed day/);
    const err2 = await run(A.savePurchase(undefined, fd({ date: "2026-11-20", partyId: sup, paidAmount: 0, lines: [{ productId: itemA, qty: 1, amount: 10 }] })));
    expect(err2).toMatch(/closed day/);
  });

  it("refuses to close when money doesn't add up to sales", async () => {
    const err = await run(
      A.saveClosing(
        undefined,
        fd({ date: "2026-11-26", lines: [{ productId: itemA, channel: "WHOLESALE", qty: 10, inputMode: "MARKUP_PCT", inputValue: 20 }], receipts: [{ accountId: cash, amount: 50 }], credits: [] }, { intent: "close" }),
      ),
    );
    expect(err).toMatch(/must equal sales/);
    expect((await closingView("2026-11-26")).status).toBe("OPEN"); // saved as draft, still open
  });

  it("wholesale credit goes on the customer's account and receipts reduce it", async () => {
    const v = await closingView("2026-11-26");
    const sales = v.totals.all.sales; // 10 x 10.6667 = 106.67 cost, +20% = 128.00
    expect(sales.toFixed(2)).toBe("128.00");
    const err = await run(
      A.saveClosing(
        undefined,
        fd(
          { date: "2026-11-26", lines: [{ productId: itemA, channel: "WHOLESALE", qty: 10, inputMode: "MARKUP_PCT", inputValue: 20 }], receipts: [{ accountId: upi, amount: 28 }], credits: [{ partyId: cust, amount: 100 }] },
          { intent: "close" },
        ),
      ),
    );
    expect(err).toBeNull();
    expect(await run(A.saveMoney(undefined, fd({ type: "RECEIPT", date: "2026-11-27", partyId: cust, accountId: cash, amount: 1100 })))).toBeNull();
    const pb = await partyBalances();
    expect(pb.find((x) => x.party.id === cust)!.balance.toFixed(2)).toBe("0.00"); // 1000 opening + 100 credit - 1100 received: all clear
    const st = await partyStatement(cust);
    expect(st.rows.length).toBe(2);
  });

  it("transfers move money without changing the total", async () => {
    const before = (await accountBalances()).reduce((a, b) => a + b.balance.toNumber(), 0);
    expect(await run(A.saveMoney(undefined, fd({ type: "TRANSFER", date: "2026-11-27", accountId: cash, toAccountId: upi, amount: 1000 })))).toBeNull();
    const after = await accountBalances();
    expect(after.reduce((a, b) => a + b.balance.toNumber(), 0)).toBeCloseTo(before, 2);
    expect(after.find((x) => x.account.id === upi)!.balance.toFixed(2)).toBe("1028.00");
  });

  it("supplier advance shows as positive balance", async () => {
    await run(A.saveMoney(undefined, fd({ type: "PAYMENT", date: "2026-11-27", partyId: sup, accountId: cash, amount: 1000, note: "ADVANCE" })));
    const pb = await partyBalances();
    expect(pb.find((x) => x.party.id === sup)!.balance.toFixed(2)).toBe("600.00"); // owed 400, paid 1000 → 600 advance
  });

  it("days must close in order", async () => {
    await run(A.saveClosing(undefined, fd({ date: "2026-11-27", lines: [], receipts: [], credits: [] })));
    const err = await run(A.saveClosing(undefined, fd({ date: "2026-11-28", lines: [], receipts: [], credits: [] }, { intent: "close" })));
    expect(err).toMatch(/Close 2026-11-27 first/);
    expect(await run(A.saveClosing(undefined, fd({ date: "2026-11-27", lines: [], receipts: [], credits: [] }, { intent: "close" })))).toBeNull();
    expect(await run(A.saveClosing(undefined, fd({ date: "2026-11-28", lines: [], receipts: [], credits: [] }, { intent: "close" })))).toBeNull();
  });

  it("staff can't reopen; owner reopens, corrects a past day and later days are recalculated", async () => {
    currentUser = { id: 2, name: "Staff", username: "staff", role: "STAFF" };
    expect(await run(A.reopenDay(undefined, form({ date: "2026-11-25", reason: "late bill" })))).toMatch(/owner/);
    currentUser = { id: 1, name: "Owner", username: "owner", role: "OWNER" };
    expect(await run(A.reopenDay(undefined, form({ date: "2026-11-25", reason: "late bill" })))).toBeNull();

    // Late purchase bill for 25 Nov raises the average cost for that day and every later day
    expect(await run(A.savePurchase(undefined, fd({ date: "2026-11-25", paidAmount: 150, accountId: cash, lines: [{ productId: itemA, qty: 10, amount: 150 }] })))).toBeNull();
    const r = await A.saveClosing(
      undefined,
      fd({ date: "2026-11-25", lines: [{ productId: itemA, channel: "RETAIL", qty: 40, inputMode: "SALES", inputValue: 600 }], receipts: [{ accountId: cash, amount: 600 }], credits: [] }, { intent: "close" }),
    );
    expect(r?.error).toBeUndefined();
    expect(r?.ok).toMatch(/Later days recalculated: 2026-11-26/);
    const v = await closingView("2026-11-25");
    // (1000 + 600 + 150) / 160 = 10.9375
    expect(v.rows.find((x) => x.productId === itemA)!.avgCost.toString()).toBe("10.9375");
    const v26 = await closingView("2026-11-26");
    expect(v26.rows.find((x) => x.productId === itemA)!.openingQty.toString()).toBe("120");
    const log = await db.auditLog.findFirst({ where: { summary: { contains: "recalculated" } } });
    expect(log).not.toBeNull();
  });

  it("cancel reverses stock and money; history keeps both", async () => {
    const before = await stockPosition("2026-11-30");
    const p = await db.voucher.findFirstOrThrow({ where: { type: "PURCHASE", date: new Date("2026-11-25T00:00:00Z"), partyId: null } });
    // closed day: must reopen first
    expect(await run(A.cancelVoucher(undefined, form({ id: String(p.id), reason: "duplicate bill" })))).toMatch(/closed day/);
    await run(A.reopenDay(undefined, form({ date: "2026-11-25", reason: "remove duplicate" })));
    expect(await run(A.cancelVoucher(undefined, form({ id: String(p.id), reason: "duplicate bill" })))).toBeNull();
    const after = await stockPosition("2026-11-30");
    const qa = (x: typeof before) => x.find((r) => r.product.id === itemA)!.qty.toNumber();
    expect(qa(before) - qa(after)).toBe(10);
    expect(await db.auditLog.count({ where: { entityId: p.id, entity: "voucher" } })).toBe(2);
  });

  it("negative stock is allowed but flagged", async () => {
    await run(A.saveClosing(undefined, fd({ date: "2026-11-25", lines: [{ productId: itemA, channel: "RETAIL", qty: 40, inputMode: "SALES", inputValue: 600 }], receipts: [{ accountId: cash, amount: 600 }], credits: [] }, { intent: "close" })));
    await run(A.reopenDay(undefined, form({ date: "2026-11-28", reason: "test" })));
    await run(A.saveClosing(undefined, fd({ date: "2026-11-28", lines: [{ productId: itemB, channel: "RETAIL", qty: 3, inputMode: "PROFIT", inputValue: 30 }], receipts: [{ accountId: cash, amount: 30 }], credits: [] })));
    const v = await closingView("2026-11-28");
    expect(v.shortages.map((s) => s.productName)).toContain("Item B");
  });

  it("staff cannot edit money entries older than the allowed window", async () => {
    currentUser = { id: 2, name: "Staff", username: "staff", role: "STAFF" };
    const err = await run(A.saveMoney(undefined, fd({ type: "EXPENSE", date: "2020-01-01", accountId: cash, expenseCategoryId: 1, amount: 10 })));
    expect(err).toMatch(/last 7 days/);
    currentUser = { id: 1, name: "Owner", username: "owner", role: "OWNER" };
  });

  it("validates inputs on the server", async () => {
    expect(await run(A.savePurchase(undefined, fd({ date: "2026-12-01", paidAmount: 0, lines: [{ productId: itemA, qty: 5, amount: 50 }] })))).toMatch(/needs a party/);
    expect(await run(A.savePurchase(undefined, fd({ date: "2026-12-01", paidAmount: 100, accountId: cash, lines: [{ productId: itemA, qty: 5, amount: 50 }] })))).toMatch(/more than the total/);
    expect(await run(A.saveClosing(undefined, fd({ date: "2026-12-01", lines: [{ productId: itemA, channel: "RETAIL", qty: 1, inputMode: "MARGIN_PCT", inputValue: 100 }], receipts: [], credits: [] })))).toMatch(/below 100/);
  });
});
