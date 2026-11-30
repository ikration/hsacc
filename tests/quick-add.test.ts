import { describe, it, expect, vi, beforeAll } from "vitest";

// "+ Add" from dropdowns (portal and app): creates the record, never twice, warns about similar names,
// and keeps owner-only lists closed to staff.
const owner = { id: 1, name: "Owner", username: "owner", role: "OWNER" as const };
const staff = { id: 2, name: "Staff", username: "staff", role: "STAFF" as const };
let signedIn: typeof owner | typeof staff = owner;
vi.mock("@/lib/auth", () => ({
  requireUser: async () => signedIn,
  requireEditor: async () => {
    if (signedIn && (signedIn as { role: string }).role === "VIEWER") throw new Error("View-only access: you can look at everything and download PDFs, but not make changes.");
    return signedIn;
  },
  requireOwner: async () => signedIn,
  getUser: async () => signedIn,
}));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error("redirect " + u); } }));

import { db } from "@/lib/db";
import { resetDb } from "./reset";
import { isSimilar, nameKey, quickCreate } from "@/lib/quick-add";
import { quickAdd } from "@/lib/quick-actions";
import * as QuickRoute from "@/app/api/mobile/quick-add/route";
import * as Items from "@/app/api/mobile/items/route";

let bags: number;
beforeAll(async () => {
  await resetDb();
  await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
  await db.user.create({ data: { id: 2, name: "Staff", username: "staff", passwordHash: "x", role: "STAFF" } });
  bags = (await db.productGroup.create({ data: { name: "Bags" } })).id;
  await db.product.create({ data: { name: "Duffle bag 18in", groupId: bags } });
  await db.party.create({ data: { name: "Royal Traders", type: "CUSTOMER", phone: "98270 12345" } });
  await db.party.create({ data: { name: "Pradeep bhai", type: "SUPPLIER" } });
});

describe("name matching", () => {
  it("treats case, spaces and punctuation as the same name", () => {
    expect(nameKey("  Urea  Bag. ")).toBe(nameKey("urea bag"));
  });
  it("spots plurals, typos and longer names, but not different short names", () => {
    expect(isSimilar("Urea Bag", "Urea Bags")).toBe(true);
    expect(isSimilar("Royal Trader", "Royal Traders")).toBe(true);
    expect(isSimilar("Khaad maal", "Khad maal")).toBe(true);
    expect(isSimilar("Net", "Nut")).toBe(false);
    expect(isSimilar("Bags", "Belts")).toBe(false);
  });
});

describe("quick add", () => {
  it("adds an item with group, unit and prices, and the app's item search returns it with its price", async () => {
    const r = await quickAdd({ kind: "item", name: "  New   Product ", groupId: bags, unit: "kg", purchasePrice: "80", salePrice: "100" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.record).toMatchObject({ name: "New Product", unit: "kg", groupId: bags, group: "Bags", purchasePrice: 80, salePrice: 100 });
    const p = await db.product.findUniqueOrThrow({ where: { id: r.record.id } });
    expect(p.groupId).toBe(bags);
    expect(await db.auditLog.count({ where: { entity: "product", entityId: p.id, action: "create" } })).toBe(1);

    const res = await Items.GET(new Request("https://hsacc.test/api/mobile/items?q=new%20prod&for=sale"), { params: Promise.resolve({}) } as never);
    const body = await res.json();
    expect(body.items[0]).toMatchObject({ name: "New Product", lastRate: 100 });
  });

  it("needs a group for an item", async () => {
    const r = await quickAdd({ kind: "item", name: "Loose item" });
    expect(r).toEqual({ ok: false, error: "Choose the item's group." });
  });

  it("returns the existing record instead of a duplicate", async () => {
    const r = await quickAdd({ kind: "item", name: "duffle BAG 18 in", groupId: bags });
    expect(r.ok && r.existed).toBeTruthy();
    expect(await db.product.count({ where: { name: { contains: "uffle", mode: "insensitive" } } })).toBe(1);
  });

  it("asks before saving a similar name, and saves when confirmed", async () => {
    const first = await quickAdd({ kind: "group", name: "Bag" });
    expect(first).toMatchObject({ ok: false, similar: [{ name: "Bags" }] });
    const forced = await quickAdd({ kind: "group", name: "Bag", force: true });
    expect(forced).toMatchObject({ ok: true, record: { name: "Bag" } });
  });

  it("adds a customer with mobile and opening balance; same mobile is flagged", async () => {
    const r = await quickAdd({ kind: "customer", name: "Saify Mhow", phone: "9876543210", openingBalance: "1500" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const p = await db.party.findUniqueOrThrow({ where: { id: r.record.id } });
    expect(p.type).toBe("CUSTOMER");
    expect(p.openingBalance.toString()).toBe("1500");
    const same = await quickAdd({ kind: "customer", name: "Sk Traders", phone: "+91 98270 12345" });
    expect(same).toMatchObject({ ok: false, similar: [{ name: "Royal Traders", note: expect.stringContaining("same mobile") }] });
  });

  it("adds a supplier whose opening balance is what we owe", async () => {
    const r = await quickAdd({ kind: "supplier", name: "Agarwal Fertilisers", openingBalance: "2000" });
    if (!r.ok) throw new Error("not saved");
    expect((await db.party.findUniqueOrThrow({ where: { id: r.record.id } })).openingBalance.toString()).toBe("-2000");
  });

  it("makes an existing supplier a customer too instead of a second record", async () => {
    const r = await quickAdd({ kind: "customer", name: "Pradeep Bhai" });
    expect(r.ok && r.existed).toBeTruthy();
    expect((await db.party.findFirstOrThrow({ where: { name: "Pradeep bhai" } })).type).toBe("BOTH");
  });

  it("lets the owner add narrations, ledgers, categories and accounts, but not staff", async () => {
    for (const kind of ["narration", "ledger", "category", "account"] as const) {
      signedIn = staff;
      const no = await quickAdd({ kind, name: `Staff ${kind}` });
      expect(no.ok).toBe(false);
      signedIn = owner;
      const yes = await quickAdd({ kind, name: `Owner ${kind}`, channel: kind === "narration" ? "WHOLESALE" : undefined });
      expect(yes.ok).toBe(true);
    }
    expect((await db.narrationTemplate.findFirstOrThrow({ where: { text: "Owner narration" } })).channel).toBe("WHOLESALE");
    expect(await db.expenseCategory.count({ where: { name: "Owner category" } })).toBe(1);
    expect(await db.account.count({ where: { name: "Owner account", type: "BANK" } })).toBe(1);
  });

  it("staff can add items, groups, customers and suppliers", async () => {
    signedIn = staff;
    expect((await quickCreate(staff, { kind: "group", name: "Khaad" })).ok).toBe(true);
    expect((await quickCreate(staff, { kind: "supplier", name: "Mehta Agencies" })).ok).toBe(true);
    signedIn = owner;
  });

  it("works from the app, with the new customer's balance", async () => {
    const res = await QuickRoute.POST(
      new Request("https://hsacc.test/api/mobile/quick-add", { method: "POST", body: JSON.stringify({ kind: "customer", name: "Bohra Stores", openingBalance: 250 }), headers: { "content-type": "application/json", origin: "https://localhost" } }),
      { params: Promise.resolve({}) } as never,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, record: { name: "Bohra Stores", balance: 250 } });
  });
});
