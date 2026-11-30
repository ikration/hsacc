import { describe, it, expect, vi, beforeAll } from "vitest";
import { readFileSync } from "fs";
import path from "path";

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
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error("NEXT_REDIRECT " + u); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { db } from "@/lib/db";
import * as A from "@/lib/actions";
import * as PA from "@/lib/party-actions";
import { accountBalances, partyBalances, partyStatement, splitBalance, partyTotalsOf } from "@/lib/ledger";
import { buildReport } from "@/lib/reports";
import { possibleDuplicates } from "@/lib/parties";
import { reconcile, RECONCILE_SQL } from "@/lib/reconcile";
import { statementPdf, partiesPdf } from "@/lib/pdf/documents";
import { D, ZERO } from "@/lib/num";
import { resetDb } from "./reset";

const fd = (data: unknown) => {
  const f = new FormData();
  f.set("data", JSON.stringify(data));
  return f;
};
const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
const ok = async (p: Promise<A.FormState>) => {
  const r = await p;
  if (r?.error) throw new Error(r.error);
  return r;
};
const bal = async (id: number) => (await partyBalances(db, { ids: [id] }))[0];
const fx = (b: { receive: { toFixed(n: number): string }; pay: { toFixed(n: number): string }; balance: { toFixed(n: number): string } }) => [b.receive.toFixed(2), b.pay.toFixed(2), b.balance.toFixed(2)];

let cash: number, bank: number, bags: number, bagItem: number, partyA: number;

beforeAll(async () => {
  await resetDb();
  await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
  await db.user.create({ data: { id: 2, name: "Staff", username: "staff", passwordHash: "x", role: "STAFF" } });
  cash = (await db.account.create({ data: { name: "Cash", type: "CASH", openingBalance: 50000 } })).id;
  bank = (await db.account.create({ data: { name: "Bank", type: "BANK" } })).id;
  bags = (await db.productGroup.create({ data: { name: "Bags" } })).id;
  bagItem = (await db.product.create({ data: { name: "School Bag", unit: "pcs", groupId: bags } })).id;
});

describe("To receive and To pay", () => {
  it("the owner's example: one party we sell to and buy from", async () => {
    const r = await ok(PA.saveParty(undefined, form({ name: "Party A", type: "BOTH", phone: "98270 11111", openingBalance: "0", openingSide: "THEY_OWE", active: "on" })));
    partyA = Number(r!.goto!.split("/").pop());
    // We purchase from Party A: 7,000 on credit (also gives stock to sell)
    await ok(A.savePurchase(undefined, fd({ date: "2026-11-20", partyId: partyA, paidAmount: 0, lines: [{ productId: bagItem, qty: 100, amount: 7000 }] })));
    // We sell to Party A: 10,000 on credit (wholesale, by value)
    await ok(A.saveValueSale(undefined, fd({ channel: "WHOLESALE", date: "2026-11-21", partyId: partyA, lines: [{ groupId: bags, narration: "Bags maal", sales: 10000, cost: 7000 }], payments: [], credit: 10000 })));
    // Party A pays us 2,000; we pay Party A 1,000
    await ok(A.saveMoney(undefined, fd({ type: "RECEIPT", date: "2026-11-22", partyId: partyA, accountId: cash, amount: 2000 })));
    await ok(A.saveMoney(undefined, fd({ type: "PAYMENT", date: "2026-11-23", partyId: partyA, accountId: bank, amount: 1000 })));
    const b = await bal(partyA);
    expect(fx(b)).toEqual(["8000.00", "6000.00", "2000.00"]); // receivable 8,000, payable 6,000, net receivable 2,000
    expect(b.totals.sales.toFixed(2)).toBe("10000.00");
    expect(b.totals.purchases.toFixed(2)).toBe("7000.00");
    expect(b.totals.receipts.toFixed(2)).toBe("2000.00");
    expect(b.totals.payments.toFixed(2)).toBe("1000.00");
  });

  it("splits advances to the other side and cancels two advances against each other", () => {
    const t = (o: Partial<Record<"sales" | "purchases" | "receipts" | "payments" | "paidAtSale" | "paidAtPurchase", number>>) => ({
      sales: D(o.sales ?? 0), purchases: D(o.purchases ?? 0), receipts: D(o.receipts ?? 0), payments: D(o.payments ?? 0), paidAtSale: D(o.paidAtSale ?? 0), paidAtPurchase: D(o.paidAtPurchase ?? 0),
    });
    const s = (open: number, o: Parameters<typeof t>[0]) => {
      const r = splitBalance(D(open), t(o));
      return [r.receive.toFixed(0), r.pay.toFixed(0), r.net.toFixed(0)];
    };
    expect(s(0, { receipts: 500 })).toEqual(["0", "500", "-500"]); // advance from a customer: we owe it back
    expect(s(0, { payments: 300 })).toEqual(["300", "0", "300"]); // advance to a supplier: they owe us
    expect(s(0, { receipts: 500, payments: 500 })).toEqual(["0", "0", "0"]); // advance refunded: settled, not 500/500
    expect(s(1000, { sales: 200, paidAtSale: 200 })).toEqual(["1000", "0", "1000"]); // a sale paid at the counter changes nothing
    expect(s(-400, { purchases: 600, paidAtPurchase: 100, payments: 900 })).toEqual(["0", "0", "0"]);
    // net always equals the old single balance
    for (const [o, x] of [[250, { sales: 70, receipts: 400, purchases: 90, payments: 10 }], [-80, { sales: 5, payments: 300 }]] as const) {
      const r = splitBalance(D(o), t(x));
      const old = D(o).plus(x.sales ?? 0).minus("receipts" in x ? x.receipts : 0).plus(x.payments ?? 0).minus("purchases" in x ? x.purchases : 0);
      expect(r.net.toFixed(2)).toBe(old.toFixed(2));
    }
  });

  it("any party can be used on a sale and on a purchase, whatever its role", async () => {
    const sup = (await db.party.create({ data: { name: "Only Supplier", type: "SUPPLIER" } })).id;
    await ok(A.saveValueSale(undefined, fd({ channel: "WHOLESALE", date: "2026-11-24", partyId: sup, lines: [{ groupId: bags, narration: "Bags maal", sales: 300, cost: 210 }], payments: [{ accountId: cash, amount: 100 }], credit: 200 })));
    expect(fx(await bal(sup))).toEqual(["200.00", "0.00", "200.00"]);
  });
});

describe("Party statement", () => {
  it("debit / credit with a correct running balance, filters and brought-forward balance", async () => {
    const s = await partyStatement(partyA);
    expect(s.rows.map((r) => [r.kind, r.debit.toFixed(0), r.credit.toFixed(0), r.balance.toFixed(0)])).toEqual([
      ["PURCHASE", "0", "7000", "-7000"],
      ["SALE", "10000", "0", "3000"],
      ["RECEIPT", "0", "2000", "1000"],
      ["PAYMENT", "1000", "0", "2000"],
    ]);
    expect(s.closing.toFixed(2)).toBe("2000.00");
    const only = await partyStatement(partyA, db, { kind: "RECEIPT" });
    expect(only.rows.length).toBe(1);
    expect(only.rows[0].balance.toFixed(0)).toBe("1000"); // keeps its true running balance
    const ranged = await partyStatement(partyA, db, { from: "2026-11-22", to: "2026-11-22" });
    expect(ranged.broughtForward.toFixed(0)).toBe("3000");
    expect(ranged.rows.length).toBe(1);
    expect(ranged.endBalance.toFixed(0)).toBe("1000");
  });

  it("a period: opening brought forward, entries in the period, closing; empty periods keep the balance", async () => {
    const before = await partyStatement(partyA, db, { from: "2026-11-21", to: "2026-11-21" });
    expect(before.broughtForward.toFixed(0)).toBe("-7000"); // the purchase of the 20th, carried forward (not reset to zero)
    expect(before.rows.map((r) => r.kind)).toEqual(["SALE"]);
    expect(before.endBalance.toFixed(0)).toBe("3000");
    const empty = await partyStatement(partyA, db, { from: "2026-12-01", to: "2026-12-31" });
    expect(empty.rows.length).toBe(0);
    expect(empty.broughtForward.toFixed(0)).toBe(empty.endBalance.toFixed(0));
    expect(empty.endBalance.toFixed(0)).toBe(empty.closing.toFixed(0));
    const pdf = await statementPdf(partyA, { from: "2026-11-01", to: "2026-11-30" });
    expect(pdf.filename).toMatch(/PartyStatement_Party-A_2026-11-01_to_2026-11-30\.pdf$/);
  });

  it("makes the statement PDF with filters and the party list PDF", async () => {
    const pdf = await statementPdf(partyA, { kind: "SALE" });
    expect(pdf.filename).toMatch(/PartyStatement_Party-A\.pdf$/);
    expect(pdf.bytes.length).toBeGreaterThan(1000);
    const list = await partiesPdf({ show: "receivable" });
    expect(list.filename).toMatch(/Receivables_/);
  });
});

describe("Party master", () => {
  it("adds a party with full details, refuses the same name, and asks before a same-mobile party", async () => {
    const r = await ok(PA.saveParty(undefined, form({ name: "Royal Traders", type: "CUSTOMER", contactPerson: "Imran", phone: "98260 12345", whatsapp: "98260 12345", email: "royal@example.com", address: "Main road", town: "Dewas", category: "Kirana", notes: "Pays monthly", openingBalance: "500", openingSide: "THEY_OWE", active: "on" })));
    const id = Number(r!.goto!.split("/").pop());
    const p = await db.party.findUniqueOrThrow({ where: { id } });
    expect([p.contactPerson, p.email, p.category, p.notes, D(p.openingBalance).toFixed(2)]).toEqual(["Imran", "royal@example.com", "Kirana", "Pays monthly", "500.00"]);
    expect((await PA.saveParty(undefined, form({ name: "royal  traders", type: "SUPPLIER", openingBalance: "0", openingSide: "WE_OWE" })))?.error).toMatch(/already in Parties/);
    const same = await PA.saveParty(undefined, form({ name: "Royal Supply Co", type: "SUPPLIER", phone: "+91 9826012345", openingBalance: "0", openingSide: "WE_OWE" }));
    expect(same?.error).toMatch(/same mobile.*different party/);
    const forced = await ok(PA.saveParty(undefined, form({ name: "Royal Supply Co", type: "SUPPLIER", phone: "+91 9826012345", openingBalance: "250", openingSide: "WE_OWE", confirmDuplicate: "on" })));
    expect(forced?.goto).toMatch(/^\/parties\/\d+$/);
  });

  it("staff can edit details but not the opening balance", async () => {
    const p = await db.party.findFirstOrThrow({ where: { name: "Royal Traders" } });
    currentUser = { id: 2, name: "Staff", username: "staff", role: "STAFF" };
    try {
      const base = { id: String(p.id), name: p.name, type: "CUSTOMER", phone: "98260 12345", whatsapp: "98260 12345", openingSide: "THEY_OWE", active: "on" };
      expect((await PA.saveParty(undefined, form({ ...base, openingBalance: "900" })))?.error).toMatch(/Only the owner/);
      await ok(PA.saveParty(undefined, form({ ...base, openingBalance: "500", town: "Indore" })));
    } finally {
      currentUser = { id: 1, name: "Owner", username: "owner", role: "OWNER" };
    }
    expect((await db.party.findUniqueOrThrow({ where: { id: p.id } })).town).toBe("Indore");
  });
});

describe("Duplicates and confirmed merge", () => {
  it("lists possible duplicates, merges only on confirmation, keeps every total, and undoes exactly", async () => {
    const cust = (await db.party.findFirstOrThrow({ where: { name: "Royal Traders" } })).id;
    const sup = (await db.party.findFirstOrThrow({ where: { name: "Royal Supply Co" } })).id;
    await ok(A.savePurchase(undefined, fd({ date: "2026-11-25", partyId: sup, paidAmount: 0, lines: [{ productId: bagItem, qty: 10, amount: 700 }] })));
    await ok(A.saveMoney(undefined, fd({ type: "RECEIPT", date: "2026-11-25", partyId: cust, accountId: cash, amount: 100 })));
    const pairs = await possibleDuplicates();
    const pair = pairs.find((p) => [p.a.id, p.b.id].sort().join() === [cust, sup].sort().join());
    expect(pair?.reasons).toContain("Same mobile number");

    const before = { all: partyTotalsOf(await partyBalances()), net: (await partyBalances()).reduce((a, b) => a.plus(b.balance), ZERO), cash: await accountBalances(), vouchers: await db.voucher.count(), parties: await db.party.count() };
    const supVouchers = (await db.voucher.findMany({ where: { partyId: sup }, select: { id: true, amount: true, date: true, number: true } })).map((v) => ({ ...v, amount: v.amount.toString() }));
    const expectNet = (await bal(cust)).balance.plus((await bal(sup)).balance);

    // nothing happens without the tick
    expect((await PA.mergeParties(undefined, form({ from: String(sup), into: String(cust) })))?.error).toMatch(/Tick the box/);
    await ok(PA.mergeParties(undefined, form({ from: String(sup), into: String(cust), confirm: "on" })));

    const merged = await bal(cust);
    expect(merged.balance.toFixed(2)).toBe(expectNet.toFixed(2));
    expect(merged.party.type).toBe("BOTH");
    // the two opening balances become one (500 receivable - 250 payable = 250 receivable)
    expect(D(merged.party.openingBalance).toFixed(2)).toBe("250.00");
    expect(merged.pay.toFixed(2)).toBe("700.00"); // purchase on credit
    expect(merged.receive.toFixed(2)).toBe("150.00"); // 250 opening - 100 received
    const old = await db.party.findUniqueOrThrow({ where: { id: sup } });
    expect([old.mergedIntoId, old.active]).toEqual([cust, false]); // kept, not deleted
    // entries keep their IDs, numbers, amounts and dates; only the party link changed
    const moved = (await db.voucher.findMany({ where: { id: { in: supVouchers.map((v) => v.id) } }, select: { id: true, amount: true, date: true, number: true, partyId: true } }));
    expect(moved.every((v) => v.partyId === cust)).toBe(true);
    expect(moved.map((v) => ({ id: v.id, amount: v.amount.toString(), date: v.date, number: v.number }))).toEqual(supVouchers);
    // totals across the business unchanged
    const after = { all: partyTotalsOf(await partyBalances()), net: (await partyBalances()).reduce((a, b) => a.plus(b.balance), ZERO) };
    expect(after.net.toFixed(2)).toBe(before.net.toFixed(2));
    expect((await accountBalances()).map((a) => a.balance.toFixed(2))).toEqual(before.cash.map((a) => a.balance.toFixed(2)));
    expect(await db.voucher.count()).toBe(before.vouchers);
    expect(await db.party.count()).toBe(before.parties);
    expect((await partyBalances()).some((b) => b.party.id === sup)).toBe(false); // hidden from lists
    expect((await reconcile()).checks.every((c) => c.ok)).toBe(true);

    // undo
    const m = await db.partyMerge.findFirstOrThrow({ where: { fromPartyId: sup } });
    await ok(PA.undoMerge(undefined, form({ id: String(m.id) })));
    expect(fx(await bal(sup))).toEqual(["0.00", "950.00", "-950.00"]);
    expect((await bal(cust)).party.type).toBe("CUSTOMER");
    expect((await db.party.findUniqueOrThrow({ where: { id: sup } })).mergedIntoId).toBeNull();
    expect((await PA.undoMerge(undefined, form({ id: String(m.id) })))?.error).toMatch(/already undone/);
  });
});

describe("Reports and reconciliation", () => {
  it("receivable, payable and party-wise reports add up", async () => {
    const all = partyTotalsOf(await partyBalances());
    const rec = await buildReport("receivable", { from: "2026-11-01", to: "2099-12-31" });
    const pay = await buildReport("payable", { from: "2026-11-01", to: "2099-12-31" });
    expect(D(rec.total!.receive as never).toFixed(2)).toBe(all.receive.toFixed(2));
    expect(D(pay.total!.pay as never).toFixed(2)).toBe(all.pay.toFixed(2));
    const asAt = await buildReport("outstanding", { from: "2026-11-01", to: "2026-11-21" }); // before the receipt and payment
    expect(asAt.rows.find((r) => r.name === "Party A")).toMatchObject({ receive: D(10000), pay: D(7000) });
    const ps = await buildReport("partysales", { from: "2026-11-01", to: "2026-11-30" });
    expect(D(ps.total!.amount as never).toFixed(2)).toBe("10300.00");
    const pr = await buildReport("partyreceipts", { from: "2026-11-01", to: "2026-11-30", q: "party a" });
    expect(pr.rows).toHaveLength(1);
    expect(D(pr.total!.cash as never).toFixed(2)).toBe("2000.00");
    const pp = await buildReport("partypayments", { from: "2026-11-01", to: "2026-11-30" });
    expect(D(pp.total!.bank as never).toFixed(2)).toBe("1000.00");
    const led = await buildReport("ledger", { from: "2026-11-22", to: "2026-11-30", party: partyA });
    expect(led.rows[0].text).toBe("Balance brought forward");
    expect(D(led.total!.balance as never).toFixed(2)).toBe("2000.00");
  });

  it("the reconciliation query matches the app's own cash, bank and party figures", async () => {
    const { figures, checks } = await reconcile();
    expect(checks.every((c) => c.ok)).toBe(true);
    const accts = await accountBalances();
    const cashBal = accts.filter((a) => a.account.type === "CASH").reduce((x, a) => x.plus(a.balance), ZERO);
    const bankBal = accts.filter((a) => a.account.type !== "CASH").reduce((x, a) => x.plus(a.balance), ZERO);
    expect(D(figures.find((f) => f.n === 15)!.value).toFixed(2)).toBe(cashBal.toFixed(2));
    expect(D(figures.find((f) => f.n === 16)!.value).toFixed(2)).toBe(bankBal.toFixed(2));
  });

  it("the SQL file for Neon is the same query as the app's", () => {
    const file = readFileSync(path.join(__dirname, "../scripts/reconcile-parties.sql"), "utf8");
    const body = file.split("\n").filter((l) => !l.startsWith("--")).join("\n").trim().replace(/;$/, "");
    expect(body).toBe(RECONCILE_SQL.trim());
  });

  it("the migration can run again without changing anything", async () => {
    const sql = readFileSync(path.join(__dirname, "../prisma/migrations/20261130090000_unified_parties/migration.sql"), "utf8");
    const before = await db.party.findMany({ orderBy: { id: "asc" } });
    const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    for (const stmt of code.split(";").map((s) => s.trim()).filter(Boolean)) await db.$executeRawUnsafe(stmt);
    expect(await db.party.findMany({ orderBy: { id: "asc" } })).toEqual(before);
  });
});

describe("Invoice and receipt lines", () => {
  it("an invoice paid at sale is a Dr line plus its own Cr receipt line naming the invoice (cases A, B, C)", async () => {
    const c = (await db.party.create({ data: { name: "Case Party", type: "CUSTOMER" } })).id;
    const sale = (received: number) =>
      ok(A.saveValueSale(undefined, fd({ channel: "WHOLESALE", date: "2026-11-30", partyId: c, lines: [{ groupId: bags, narration: "Bags maal", sales: 875, cost: 600 }], payments: received ? [{ accountId: cash, amount: received }] : [], credit: 875 - received })));
    const cashBefore = (await accountBalances()).find((a) => a.account.id === cash)!.balance;
    await sale(875); // A: full payment
    await sale(500); // B: part payment
    await sale(0); // C: on credit
    const s = await partyStatement(c);
    const nums = (await db.voucher.findMany({ where: { partyId: c }, orderBy: { id: "asc" }, select: { number: true } })).map((v) => v.number);
    expect(s.rows.map((r) => [r.kind, r.ref, r.against, r.debit.toFixed(0), r.credit.toFixed(0), r.balance.toFixed(0)])).toEqual([
      ["SALE", nums[0], null, "875", "0", "875"],
      ["RECEIPT", nums[0], nums[0], "0", "875", "0"], // A: outstanding 0
      ["SALE", nums[1], null, "875", "0", "875"],
      ["RECEIPT", nums[1], nums[1], "0", "500", "375"], // B: outstanding 375
      ["SALE", nums[2], null, "875", "0", "1250"], // C: no receipt line, 875 outstanding
    ]);
    expect(s.rows[1].text).toMatch(new RegExp(`against ${nums[0]}`));
    // no line carries both a debit and a credit
    expect(s.rows.every((r) => r.debit.isZero() || r.credit.isZero())).toBe(true);
    // the money is counted once in cash, and the party owes 375 + 875
    const cashAfter = (await accountBalances()).find((a) => a.account.id === cash)!.balance;
    expect(cashAfter.minus(cashBefore).toFixed(2)).toBe("1375.00");
    expect(fx(await bal(c))).toEqual(["1250.00", "0.00", "1250.00"]);
    // filtering to receipts shows the two receipt lines
    expect((await partyStatement(c, db, { kind: "RECEIPT" })).rows.length).toBe(2);
  });
});

describe("Statement periods", () => {
  it("This month, Last month, This year, All time and Custom", async () => {
    const { periodRange, presetOf, periodText } = await import("@/lib/period");
    expect(periodRange("month", "2026-11-30")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(periodRange("lastmonth", "2026-11-30")).toEqual({ from: "2026-10-01", to: "2026-10-31" });
    expect(periodRange("lastmonth", "2026-01-15")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(periodRange("month", "2028-02-10")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(periodRange("year", "2026-11-30")).toEqual({ from: "2026-01-01", to: "2026-12-31" });
    expect(periodRange("all", "2026-11-30")).toEqual({});
    expect(periodRange("custom", "2026-11-30", { from: "2026-11-20", to: "2026-11-05" })).toEqual({ from: "2026-11-05", to: "2026-11-20" });
    expect(presetOf("2026-11-30", "2026-10-01", "2026-10-31")).toBe("lastmonth");
    expect(presetOf("2026-11-30", "2026-10-03", "2026-10-31")).toBe("custom");
    expect(periodText("2026-11-01", "2026-11-30")).toBe("01-11-2026 to 30-11-2026");
  });
});
