// Demo data for trying the portal. Never run this against the live database:
// it refuses unless the database is empty and its name contains "demo", "dev" or "test".
// Usage: DATABASE_URL=postgresql://.../hs_demo npx tsx prisma/seed-demo.ts

import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { closingView, snapshotOf } from "../src/lib/ledger";
import { rebuildAllStock } from "../src/lib/stock";

const db = new PrismaClient();
const D = (s: string) => new Date(s + "T00:00:00Z");

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  if (!/(demo|dev|test)/.test(url.split("/").pop() ?? "")) throw new Error("Demo seed only runs on a database named *demo*, *dev* or *test*.");
  if ((await db.user.count()) > 0 || (await db.voucher.count()) > 0) throw new Error("Database is not empty; refusing to add demo data.");

  const owner = await db.user.create({ data: { name: "Demo Owner", username: "owner", passwordHash: await bcrypt.hash("owner1234", 12), role: "OWNER" } });
  await db.user.create({ data: { name: "Demo Staff", username: "staff", passwordHash: await bcrypt.hash("staff1234", 12), role: "STAFF" } });
  await db.setting.create({ data: { key: "shopName", value: "Husaini Shop (DEMO DATA)" } });

  const cash = await db.account.create({ data: { name: "Cash", type: "CASH", openingBalance: 18000 } });
  const upi = await db.account.create({ data: { name: "UPI (SBI)", type: "UPI", openingBalance: 0 } });
  const bank = await db.account.create({ data: { name: "SBI current", type: "BANK", openingBalance: 125000 } });
  for (const name of ["Rent", "Salary", "Electricity", "Transport", "Tea & food", "Miscellaneous"]) await db.expenseCategory.create({ data: { name } });

  const grp = async (name: string) => (await db.productGroup.upsert({ where: { name }, create: { name }, update: {} })).id;
  const gid = new Map<number, number>();
  const P = async (name: string, group: string, unit: string, low = 0) => {
    const p = await db.product.create({ data: { name, groupId: await grp(group), unit, lowStockQty: low } });
    gid.set(p.id, p.groupId!);
    return p.id;
  };
  const khaad = await P("Khaad med", "Khaad", "dzn", 20);
  const net = await P("Net bag large", "Net", "dzn", 10);
  const filter = await P("Filter med", "Filter", "pcs", 100);
  const duffle = await P("Duffle bag 18in", "Bags", "pcs", 10);
  const bags = await P("Bags assorted", "Bags", "pcs", 20);
  const dhaari = await P("Dhaari", "Dhaari", "pcs", 10);
  const hood = await P("Hood jumbo", "Bags", "pcs", 5);
  // groups and items named in the shop's purchase chat (Nov 2026)
  await P("Pitto bag", "Bags", "pcs", 5);
  await P("Tracking bag", "Bags", "pcs", 5);
  await P("China fashion folding", "Bags", "pcs");
  await P("Khaad maal", "Khaad", "dzn");
  await P("Filter sada med", "Filter", "pcs");
  await P("Tiffin", "Tiffin", "pcs", 20);
  await P("Denim pkt", "Denim", "pcs");
  await P("Vimal", "Undergarments", "pcs");
  await P("Rajshree", "Undergarments", "pcs");

  const party = async (name: string, type: "CUSTOMER" | "SUPPLIER", town: string, ob = 0) => (await db.party.create({ data: { name, type, town, openingBalance: ob } })).id;
  const pradeep = await party("Pradeep bhai Jhole", "SUPPLIER", "Indore", -48870);
  const hameed = await party("Hameed Sabh Bhedugarh", "SUPPLIER", "Bhedugarh", 12200);
  const dharmendra = await party("Dharmendra Khaad", "SUPPLIER", "Indore");
  const yousuf = await party("Yousuf bhai Teen", "SUPPLIER", "Indore", -3875);
  await party("Saify bhai Mahu", "SUPPLIER", "Mhow");
  const sadik = await party("Sadik Dhar wala", "SUPPLIER", "Dhar");
  const khozema = await party("Khozema Kirana Dewas", "CUSTOMER", "Dewas");
  const royal = await party("Royal Traders", "CUSTOMER", "Roza compound", 4000);
  await party("Shubham Ghatiya", "CUSTOMER", "Ghatiya", 1245);
  await party("Yash Traders Ghatiya", "CUSTOMER", "Ghatiya");

  let n = 0;
  const num = (p: string) => `${p}-${String(++n).padStart(4, "0")}`;
  await db.voucher.create({
    data: {
      number: num("O"), type: "OPENING_STOCK", date: D("2026-11-19"), createdById: owner.id, note: "Opening stock at go-live (demo)",
      lines: { create: [
        { productId: khaad, qty: 60, amount: 5400 }, { productId: net, qty: 40, amount: 5600 }, { productId: filter, qty: 400, amount: 32000 },
        { productId: duffle, qty: 30, amount: 6600 }, { productId: bags, qty: 120, amount: 30000 }, { productId: dhaari, qty: 20, amount: 1400 }, { productId: hood, qty: 8, amount: 1600 },
      ].map((l) => ({ ...l, groupId: gid.get(l.productId) })) },
    },
  });
  const purchase = async (date: string, partyId: number | null, paid: number, lines: [number, number, number][], note: string) =>
    db.voucher.create({
      data: {
        number: num("P"), type: "PURCHASE", date: D(date), partyId, accountId: paid ? cash.id : null, paidAmount: paid,
        amount: lines.reduce((a, l) => a + l[2], 0), note, createdById: owner.id,
        lines: { create: lines.map(([productId, qty, amount]) => ({ productId, groupId: gid.get(productId), qty, amount })) },
      },
    });
  await purchase("2026-11-23", sadik, 5140, [[dhaari, 75, 5140]], "76×40 + 60×35");
  await purchase("2026-11-24", pradeep, 0, [[filter, 675, 54000]], "Filter med 80×675");
  await purchase("2026-11-24", hameed, 0, [[khaad, 20, 2660]], "110×10 + 156×10");
  await purchase("2026-11-25", dharmendra, 2650, [[khaad, 50, 4240]], "Two rates: 110×20 + 68×30");
  await purchase("2026-11-25", null, 700, [[dhaari, 10, 700]], "Cash purchase");
  const pay = async (date: string, type: "PAYMENT" | "RECEIPT" | "EXPENSE", amount: number, partyId: number | null, note: string, cat?: number, accountId = cash.id) =>
    db.voucher.create({ data: { number: num(type === "PAYMENT" ? "Y" : type === "RECEIPT" ? "R" : "E"), type, date: D(date), partyId, accountId, amount, note, expenseCategoryId: cat ?? null, createdById: owner.id } });
  await pay("2026-11-24", "PAYMENT", 53000, pradeep, "Filter payment", undefined, bank.id);
  await pay("2026-11-24", "PAYMENT", 1200, hameed, "ADVANCE");
  await pay("2026-11-23", "RECEIPT", 4000, royal, "maal");
  const cats = await db.expenseCategory.findMany();
  await pay("2026-11-24", "EXPENSE", 450, null, "Auto to Indore", cats.find((c) => c.name === "Transport")!.id);

  // Leave 20 to 22 Nov, then closings for 23 and 24 (closed) and 25 (open draft)
  for (const d of ["2026-11-20", "2026-11-21", "2026-11-22"])
    await db.dayClosing.create({ data: { date: D(d), holiday: true, status: "CLOSED", closedById: owner.id, closedAt: new Date(), note: "LEAVE" } });

  type L = [number, "RETAIL" | "WHOLESALE", number, "SALES" | "MARKUP_PCT", number];
  const day = async (date: string, lines: L[], credit: [number, number][], close: boolean) => {
    const c = await db.dayClosing.create({
      data: {
        date: D(date),
        saleLines: { create: lines.map(([productId, channel, qty, inputMode, inputValue]) => ({ productId, groupId: gid.get(productId), channel, qty, inputMode, inputValue })) },
        credits: { create: credit.map(([partyId, amount]) => ({ partyId, amount })) },
      },
    });
    await rebuildAllStock(); // demo data is inserted directly, so recalculate stored stock
    const v = await closingView(date, db);
    const due = v.totals.all.sales.minus(credit.reduce((a, x) => a + x[1], 0));
    const upiPart = due.times(0.3).toDecimalPlaces(0);
    await db.dayReceipt.createMany({ data: [{ dayClosingId: c.id, accountId: cash.id, amount: due.minus(upiPart).toString() }, { dayClosingId: c.id, accountId: upi.id, amount: upiPart.toString() }] });
    if (close) await db.dayClosing.update({ where: { id: c.id }, data: { status: "CLOSED", closedById: owner.id, closedAt: new Date(), snapshot: snapshotOf(await closingView(date, db)) } });
  };
  await day("2026-11-23", [[bags, "RETAIL", 12, "SALES", 3690], [khaad, "WHOLESALE", 30, "SALES", 4910], [dhaari, "RETAIL", 6, "SALES", 600]], [[khozema, 4910]], true);
  await day("2026-11-24", [[bags, "RETAIL", 10, "SALES", 3300], [filter, "WHOLESALE", 50, "MARKUP_PCT", 18], [net, "RETAIL", 4, "SALES", 1580], [hood, "RETAIL", 3, "SALES", 900]], [], true);
  await day("2026-11-25", [[bags, "RETAIL", 14, "SALES", 4210], [filter, "WHOLESALE", 160, "MARKUP_PCT", 15], [khaad, "WHOLESALE", 40, "SALES", 6150], [dhaari, "RETAIL", 12, "SALES", 1300]], [[royal, 6150]], false);

  await rebuildAllStock();
  console.log("Demo data added. Log in as owner / owner1234 or staff / staff1234.");
}

main().finally(() => db.$disconnect());
