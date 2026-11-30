import { describe, it, expect, vi, beforeAll } from "vitest";

const currentUser = { id: 1, name: "Owner", username: "owner", role: "OWNER" as "OWNER" | "STAFF" };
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
import { closingView, stockDays, stockPosition, dailySummary, partyBalances, accountBalances } from "@/lib/ledger";
import { groupSummary, groupReport } from "@/lib/group-reports";
import { rebuildAllStock } from "@/lib/stock";
import { fromDate, addDays } from "@/lib/dates";
import { D } from "@/lib/num";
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
async function run(p: Promise<A.FormState>) {
  try {
    const r = await p;
    return r?.error ?? null;
  } catch (e) {
    if (e instanceof Redirect) return null;
    throw e;
  }
}

/** Stored stock must always equal a full recalculation from the entries. */
async function expectStoredMatchesFull() {
  const full = await stockDays();
  const stored = await db.stockDay.findMany({ orderBy: [{ productId: "asc" }, { date: "asc" }] });
  const flat = [...full.entries()].flatMap(([pid, days]) => days.map((d) => `${pid}|${d.date}|${d.closingQty}|${d.closingValue.toFixed(2)}|${d.sales.toFixed(2)}|${d.costOfSales.toFixed(2)}`)).sort();
  const st = stored.map((s) => `${s.productId}|${fromDate(s.date)}|${D(s.closingQty)}|${D(s.closingValue).toFixed(2)}|${D(s.sales).toFixed(2)}|${D(s.costOfSales).toFixed(2)}`).sort();
  expect(st).toEqual(flat);
  const lines = new Map([...full.values()].flatMap((ds) => ds.flatMap((d) => d.saleLines.map((l) => [l.lineId, l] as const))));
  for (const l of await db.saleLine.findMany()) {
    expect(D(l.cost ?? -1).toFixed(2)).toBe(lines.get(l.id)!.cost.toFixed(2));
    expect(D(l.sales ?? -1).toFixed(2)).toBe(lines.get(l.id)!.sales.toFixed(2));
  }
}

let bags: number, khaad: number, net: number, duffle: number, pitto: number, khaadMed: number, loose: number, cash: number, sup: number;

beforeAll(async () => {
  await resetDb();
  await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
  cash = (await db.account.create({ data: { name: "Cash", type: "CASH", openingBalance: 100000 } })).id;
  sup = (await db.party.create({ data: { name: "Bag supplier", type: "SUPPLIER" } })).id;
  // an item from before groups were required
  loose = (await db.product.create({ data: { name: "Old item", unit: "pcs" } })).id;
});

describe("inventory groups", () => {
  it("creates and renames groups, refuses duplicates", async () => {
    expect(await run(A.saveGroup(undefined, form({ name: "Bags" })))).toBeNull();
    expect(await run(A.saveGroup(undefined, form({ name: "Khaad" })))).toBeNull();
    expect(await run(A.saveGroup(undefined, form({ name: "Nett" })))).toBeNull();
    expect(await run(A.saveGroup(undefined, form({ name: "bags" })))).toMatch(/already exists/);
    const gs = Object.fromEntries((await db.productGroup.findMany()).map((g) => [g.name, g.id]));
    expect(await run(A.saveGroup(undefined, form({ id: String(gs.Nett), name: "Net", active: "true" })))).toBeNull();
    [bags, khaad, net] = [gs.Bags, gs.Khaad, gs.Nett];
    expect((await db.productGroup.findUnique({ where: { id: net } }))!.name).toBe("Net");
  });

  it("requires a group for every item and refuses duplicate names or codes", async () => {
    const add = (o: Record<string, string>) => run(A.saveProduct(undefined, form({ unit: "pcs", lowStockQty: "0", active: "on", ...o })));
    expect(await add({ name: "Duffle 18in" })).toMatch(/group/);
    expect(await add({ name: "Duffle 18in", groupId: String(bags), code: "bg-01" })).toBeNull();
    expect(await add({ name: "duffle  18IN", groupId: String(bags) })).toMatch(/already exists/);
    expect(await add({ name: "Duffle 20in", groupId: String(bags), code: "BG-01" })).toMatch(/already used/);
    expect(await add({ name: "Pitto", groupId: String(bags) })).toBeNull();
    expect(await add({ name: "Khaad med", groupId: String(khaad), unit: "dzn" })).toBeNull();
    const ps = Object.fromEntries((await db.product.findMany()).map((p) => [p.name, p]));
    [duffle, pitto, khaadMed] = [ps["Duffle 18in"].id, ps.Pitto.id, ps["Khaad med"].id];
    expect(ps["Duffle 18in"].code).toBe("BG-01");
  });

  it("blocks purchases and sales of items without a group, or with the wrong group", async () => {
    const buy = (lines: unknown[]) => run(A.savePurchase(undefined, fd({ date: "2026-10-01", partyId: sup, paidAmount: 0, accountId: cash, lines })));
    expect(await buy([{ productId: loose, qty: 1, amount: 10 }])).toMatch(/has no group/);
    expect(await buy([{ productId: duffle, groupId: khaad, qty: 1, amount: 10 }])).toMatch(/belongs to group Bags/);
    const sell = await run(A.saveClosing(undefined, fd({ date: "2026-10-01", lines: [{ productId: loose, channel: "RETAIL", qty: 1, inputMode: "SALES", inputValue: 5 }], receipts: [], credits: [] })));
    expect(sell).toMatch(/has no group/);
    expect(await db.voucher.count()).toBe(0);
  });

  it("fixes items without a group from the list, and imports items without duplicates", async () => {
    expect(await run(A.assignGroups(undefined, fd([{ productId: loose, groupId: net }])))).toBeNull();
    expect((await db.product.findUnique({ where: { id: loose } }))!.groupId).toBe(net);
    const r = await A.importItems(undefined, form({ rows: "Item name\tGroup\tUnit\tCode\nNet 4ft\tNet\tdzn\tNT-4\nPitto\tBags\tpcs\nTiffin steel\tTiffin\tpcs\nNet 4ft\tNet\tdzn" }));
    expect(r?.error).toBeUndefined();
    expect(r?.ok).toMatch(/^2 items added/);
    expect(await db.productGroup.count({ where: { name: "Tiffin" } })).toBe(1);
    expect(await db.product.count({ where: { name: "Pitto" } })).toBe(1);
    expect(await run(A.importItems(undefined, form({ rows: "Something\t\tpcs" })))).toMatch(/no group/);
  });

  it("records each line's group and shows group-wise daily figures", async () => {
    expect(await run(A.saveAdjustment(undefined, fd({ type: "OPENING_STOCK", date: "2026-10-01", lines: [{ productId: duffle, qty: 10, amount: 2000 }, { productId: khaadMed, qty: 5, amount: 500 }] })))).toBeNull();
    expect(
      await run(A.savePurchase(undefined, fd({ date: "2026-10-02", partyId: sup, paidAmount: 0, lines: [{ productId: duffle, groupId: bags, qty: 10, amount: 2400 }, { productId: pitto, qty: 4, amount: 1200 }, { productId: khaadMed, qty: 10, amount: 1100 }] }))),
    ).toBeNull();
    expect((await db.voucherLine.findMany({ where: { voucher: { type: "PURCHASE" } } })).every((l) => l.groupId !== null)).toBe(true);
    const day = {
      date: "2026-10-02",
      lines: [
        { productId: duffle, channel: "RETAIL", qty: 5, inputMode: "MARKUP_PCT", inputValue: 50 },
        { productId: khaadMed, channel: "WHOLESALE", qty: 10, inputMode: "SALES", inputValue: 1500 },
      ],
      receipts: [{ accountId: cash, amount: 1500 + 1650 }],
      credits: [],
    };
    expect(await run(A.saveClosing(undefined, fd(day)))).toBeNull();
    const rows = await groupSummary({ from: "2026-10-02", to: "2026-10-02" }, false);
    const b = rows.find((r) => r.name === "Bags")!;
    // Duffle: opening 10 @200, bought 10 @240 -> avg 220; sold 5 at 50% markup -> cost 1100, sales 1650
    expect(b.openingValue.toFixed(2)).toBe("2000.00");
    expect(b.purchaseQty.toString()).toBe("14");
    expect(b.purchaseValue.toFixed(2)).toBe("3600.00");
    expect(b.soldQty.toString()).toBe("5");
    expect(b.sales.toFixed(2)).toBe("1650.00");
    expect(b.cost.toFixed(2)).toBe("1100.00");
    expect(b.profit.toFixed(2)).toBe("550.00");
    expect(b.closingQty.toString()).toBe("19"); // 15 duffle + 4 pitto
    expect(b.closingValue.toFixed(2)).toBe("4500.00"); // 3300 + 1200
    expect(b.items).toBe(2);
    // Opening + purchases - cost of goods sold = closing, per group
    for (const r of rows) expect(r.openingValue.plus(r.purchaseValue).plus(r.otherInValue).minus(r.cost).toFixed(2)).toBe(r.closingValue.toFixed(2));
    const k = rows.find((r) => r.name === "Khaad")!;
    // Khaad: avg (500 + 1100) / 15 = 106.6667; 10 sold cost 1066.67, sales 1500, margin 433.33 / 1500
    expect(k.cost.toFixed(2)).toBe("1066.67");
    expect(k.margin!.toFixed(1)).toBe("28.9");
    await expectStoredMatchesFull();
  });

  it("drills into a group by item, and by day for one item", async () => {
    const items = await groupSummary({ from: "2026-10-01", to: "2026-10-02", groupId: bags }, true);
    expect(items.map((i) => i.name).sort()).toEqual(["Duffle 18in", "Pitto"]);
    const daily = await groupReport({ from: "2026-10-01", to: "2026-10-02", groupId: bags, productId: duffle, period: "day" });
    expect(daily.rows.map((r) => r.period)).toEqual(["2026-10-02", "2026-10-01"]);
    expect(daily.rows[1].otherInValue.toFixed(2)).toBe("2000.00");
  });

  it("moving an item to another group keeps old reports under the old group", async () => {
    const before = (await groupSummary({ from: "2026-10-02", to: "2026-10-02" }, false)).find((r) => r.name === "Bags")!;
    // Pitto moves to Net "today" (after these dates)
    expect(await run(A.saveProduct(undefined, form({ id: String(pitto), name: "Pitto", groupId: String(net), unit: "pcs", lowStockQty: "0", active: "on" })))).toBeNull();
    expect(await db.productGroupChange.count({ where: { productId: pitto } })).toBe(1);
    const after = (await groupSummary({ from: "2026-10-02", to: "2026-10-02" }, false)).find((r) => r.name === "Bags")!;
    expect(after.purchaseValue.toFixed(2)).toBe(before.purchaseValue.toFixed(2));
    expect(after.closingValue.toFixed(2)).toBe(before.closingValue.toFixed(2));
    expect(after.items).toBe(before.items);
  });

  it("deactivating keeps history; a group with active items can't be deactivated", async () => {
    expect(await run(A.saveGroup(undefined, form({ id: String(bags), name: "Bags", active: "false" })))).toMatch(/active items/);
    expect(await run(A.saveProduct(undefined, form({ id: String(duffle), name: "Duffle 18in", code: "BG-01", groupId: String(bags), unit: "pcs", lowStockQty: "0" })))).toBeNull();
    expect((await db.product.findUnique({ where: { id: duffle } }))!.active).toBe(false);
    expect((await stockPosition("2026-10-02")).find((r) => r.product.id === duffle)!.qty.toString()).toBe("15");
  });

  it("edits and cancels on an earlier date recalculate later days", async () => {
    const p = await db.voucher.findFirstOrThrow({ where: { type: "PURCHASE" } });
    // a cheaper earlier purchase changes the average for the 2nd
    expect(await run(A.savePurchase(undefined, fd({ date: "2026-09-30", partyId: sup, paidAmount: 0, lines: [{ productId: khaadMed, qty: 5, amount: 250 }] })))).toBeNull();
    await expectStoredMatchesFull();
    const v = await closingView("2026-10-02");
    expect(v.rows.find((r) => r.productId === khaadMed)!.openingQty.toString()).toBe("10");
    expect(await run(A.cancelVoucher(undefined, form({ id: String(p.id), reason: "entered twice" })))).toBeNull();
    await expectStoredMatchesFull();
    expect((await stockPosition("2026-10-02")).find((r) => r.product.id === khaadMed)!.qty.toString()).toBe("0");
  });
});

describe("performance with 250 items and a year of history", () => {
  it("stays fast", async () => {
    await resetDb();
    await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
    const acc = (await db.account.create({ data: { name: "Cash", type: "CASH" } })).id;
    const groups = await Promise.all(Array.from({ length: 12 }, (_, i) => db.productGroup.create({ data: { name: `Group ${i + 1}` } })));
    await db.product.createMany({ data: Array.from({ length: 250 }, (_, i) => ({ name: `Item ${i + 1}`, groupId: groups[i % 12].id })) });
    const products = await db.product.findMany({ select: { id: true, groupId: true } });
    const parties = await Promise.all(Array.from({ length: 40 }, (_, i) => db.party.create({ data: { name: `Party ${i}`, type: i % 2 ? "CUSTOMER" : "SUPPLIER" } })));

    // opening stock for every item
    await db.voucher.create({ data: { number: "O-0001", type: "OPENING_STOCK", date: new Date("2025-11-01T00:00:00Z"), createdById: 1, lines: { create: products.map((p) => ({ productId: p.id, groupId: p.groupId, qty: 500, amount: 50000 })) } } });
    let n = 1;
    const start = "2025-11-02";
    for (let d = 0; d < 365; d++) {
      const date = addDays(start, d);
      const dt = new Date(date + "T00:00:00Z");
      // ~5 purchase lines and ~30 sale lines per day
      const buy = Array.from({ length: 5 }, (_, i) => products[(d * 7 + i * 31) % 250]);
      await db.voucher.create({ data: { number: `P-${String(++n).padStart(4, "0")}`, type: "PURCHASE", date: dt, partyId: parties[d % 20 * 2].id, amount: 5 * 1100, paidAmount: 0, createdById: 1, lines: { create: buy.map((p, i) => ({ productId: p.id, groupId: p.groupId, qty: 10 + i, amount: 1100 })) } } });
      const sold = Array.from({ length: 30 }, (_, i) => products[(d * 13 + i * 8) % 250]);
      await db.dayClosing.create({
        data: {
          date: dt,
          status: "CLOSED",
          saleLines: { create: sold.map((p, i) => ({ productId: p.id, groupId: p.groupId, channel: i % 3 ? "RETAIL" : "WHOLESALE", qty: 1 + (i % 4), inputMode: "MARKUP_PCT", inputValue: 25 })) },
          receipts: { create: [{ accountId: acc, amount: 1000 }] },
          credits: { create: [{ partyId: parties[(d % 20) * 2 + 1].id, amount: 100 }] },
        },
      });
    }
    expect(await db.saleLine.count()).toBe(365 * 30);

    const time = async <T,>(label: string, f: () => Promise<T>, limitMs: number) => {
      const t = Date.now();
      const r = await f();
      const ms = Date.now() - t;
      console.log(`${label}: ${ms} ms`);
      expect(ms).toBeLessThan(limitMs);
      return r;
    };
    await time("old way: recalculating all history (what every page did before)", () => stockDays(), 60000);
    await time("one-time stock build (after upgrade)", () => rebuildAllStock(), 30000);
    const last = addDays(start, 364);
    await time("daily closing screen", () => closingView(last), 1500);
    await time("stock list", () => stockPosition(last), 1500);
    await time("group-wise month", () => groupReport({ from: addDays(last, -29), to: last, period: "total" }), 1500);
    await time("group-wise month by day", () => groupReport({ from: addDays(last, -29), to: last, period: "day" }), 6000);
    await time("group-wise year by month", () => groupReport({ from: start, to: last, period: "month" }), 4000);
    await time("daily summary for a year", () => dailySummary(start, last), 1500);
    await time("party balances", () => partyBalances(), 1500);
    await time("account balances", () => accountBalances(), 1500);
    // worst case save: a purchase on the first day recalculates that item's whole year
    const reopen = async () => db.dayClosing.updateMany({ data: { status: "OPEN" } });
    await reopen();
    await time("save a purchase dated a year back", () => run(A.savePurchase(undefined, fd({ date: start, paidAmount: 0, partyId: parties[0].id, lines: [{ productId: products[0].id, qty: 5, amount: 500 }] }))), 5000);
    await expectStoredMatchesFull();
  }, 300000);
});
