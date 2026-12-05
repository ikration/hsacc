import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// The AI assistant end to end against the throwaway test database, with Gemini replaced by a scripted
// model (the tests never call Google). Checks the two-stage rule: the model can only prepare; saving
// happens through the app's own save, once, after the user confirms.
type U = { id: number; name: string; username: string; role: "OWNER" | "STAFF" | "VIEWER" };
const owner: U = { id: 1, name: "Owner", username: "owner", role: "OWNER" };
const staff: U = { id: 2, name: "Staff", username: "staff", role: "STAFF" };
const viewer: U = { id: 3, name: "Viewer", username: "viewer", role: "VIEWER" };
let signedIn: U | null = owner;
vi.mock("@/lib/auth", () => ({
  requireUser: async () => {
    if (!signedIn) throw new Error("not signed in");
    return signedIn;
  },
  requireEditor: async () => {
    if (!signedIn) throw new Error("not signed in");
    if (signedIn.role === "VIEWER") throw new Error("View-only access: you can look at everything and download PDFs, but not make changes.");
    return signedIn;
  },
  requireOwner: async () => signedIn,
  getUser: async () => signedIn,
}));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error("redirect " + u); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import type { Content, Part } from "@google/genai";
import { db } from "@/lib/db";
import { accountBalances, partyBalances, stockPosition } from "@/lib/ledger";
import { todayStr } from "@/lib/dates";
import { setTestModel, AiUnavailable } from "@/lib/ai/gemini";
import { TOOLS } from "@/lib/ai/assistant";
import { resetDb } from "./reset";
import * as Assistant from "@/app/api/mobile/assistant/route";
import * as Confirm from "@/app/api/mobile/assistant/confirm/route";
import * as Discard from "@/app/api/mobile/assistant/discard/route";

const base = "https://hsacc.test/api/mobile";
const post = (path: string, body: unknown) => new Request(base + path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: "https://localhost" } });
const ctx = { params: Promise.resolve({}) };
async function call(h: (req: Request, c: never) => Promise<Response>, req: Request) {
  const r = await h(req, ctx as never);
  return { status: r.status, body: await r.json() };
}

// ---------- a scripted stand-in for Gemini ----------
type Req = { system: string; contents: Content[] };
type Step = (req: Req) => Part[];
const fc = (name: string, args: Record<string, unknown> = {}): Part => ({ functionCall: { id: name + Math.random().toString(36).slice(2, 7), name, args } });
const respond = (reply: string, heard = "") => fc("respond", { heard, reply, speak: reply, language: "en-IN" });
/** The function results the app sent back to the model in the last step. */
const lastResults = (req: Req) => (req.contents[req.contents.length - 1].parts ?? []).filter((p) => p.functionResponse).map((p) => ({ name: p.functionResponse!.name!, ...(p.functionResponse!.response as { result?: unknown; error?: string }) }));
let seen: Req[] = [];
function script(...steps: Step[]) {
  let i = 0;
  seen = [];
  setTestModel(async (req) => {
    seen.push({ system: req.system, contents: structuredClone(req.contents) });
    const step = steps[i++];
    if (!step) throw new Error("model called more times than scripted");
    return { content: { role: "model", parts: step(req) } };
  });
}

const conv = "conv-0000000000000001";
const turn = (text: string, extra: Record<string, unknown> = {}) => call(Assistant.POST, post("/assistant", { conversationId: conv, text, history: [], ...extra }));
const today = todayStr();

let cash: number, upi: number, bag: number, green: number, rahul: number, abc: number, rent: number, groupId: number;
const qtyOf = async (id: number) => (await stockPosition(today, db, { productIds: [id] }))[0].qty.toNumber();
const balOf = async (id: number) => (await partyBalances()).find((x) => x.party.id === id)!.balance.toNumber();
const accOf = async (id: number) => (await accountBalances()).find((x) => x.account.id === id)!.balance.toNumber();

beforeAll(async () => {
  await resetDb();
  await db.user.createMany({ data: [{ id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" }, { id: 2, name: "Staff", username: "staff", passwordHash: "x", role: "STAFF" }, { id: 3, name: "Viewer", username: "viewer", passwordHash: "x", role: "VIEWER" }] });
  groupId = (await db.productGroup.create({ data: { name: "Bags" } })).id;
  cash = (await db.account.create({ data: { name: "Cash", type: "CASH", openingBalance: 1000 } })).id;
  upi = (await db.account.create({ data: { name: "PhonePe", type: "UPI" } })).id;
  bag = (await db.product.create({ data: { name: "Commander Bag", groupId, lowStockQty: 5 } })).id;
  green = (await db.product.create({ data: { name: "Commander Bag Green", groupId } })).id;
  rahul = (await db.party.create({ data: { name: "Rahul", type: "CUSTOMER", phone: "9876543210" } })).id;
  abc = (await db.party.create({ data: { name: "ABC Suppliers", type: "SUPPLIER" } })).id;
  rent = (await db.expenseCategory.create({ data: { name: "Rent" } })).id;
  // opening stock: 10 bags
  await db.voucher.create({ data: { number: "OS-0001", type: "OPENING_STOCK", date: new Date(today + "T00:00:00Z"), createdById: 1, lines: { create: [{ productId: bag, groupId, qty: 10, amount: 5000 }] } } });
});

beforeEach(() => {
  signedIn = owner;
});

describe("AI assistant", () => {
  it("exposes only fixed functions to the model (no SQL, no direct save)", () => {
    const names = TOOLS.map((t) => t.name);
    expect(names).toContain("prepare_sale");
    expect(names).toContain("confirm_entry");
    expect(names.some((n) => /sql|query_db|execute|delete/i.test(n!))).toBe(false);
  });

  it("finds items and parties by spoken names, typos included", async () => {
    let found: unknown;
    script(() => [fc("find_items", { query: "comander bag" }), fc("find_parties", { query: "rahul" })], (req) => ((found = lastResults(req)), [respond("ok")]));
    const r = await turn("comander bag stock?");
    expect(r.status).toBe(200);
    const [items, parties] = found as { result: { matches: { name: string; stockQty?: number; toReceive?: number }[] } }[];
    expect(items.result.matches[0].name).toBe("Commander Bag");
    expect(items.result.matches[0].stockQty).toBe(10);
    expect(parties.result.matches[0].name).toBe("Rahul");
  });

  it("prepares a sale from Hinglish without saving anything, with totals worked out by the app", async () => {
    script(
      () => [fc("find_parties", { query: "Rahul" }), fc("find_items", { query: "Commander bag" })],
      () => [fc("prepare_sale", { partyId: rahul, lines: [{ productId: bag, qty: 2, rate: 850 }], payment: "full", accountId: cash })],
      (req) => {
        const r = lastResults(req)[0] as { result: { prepared: boolean } };
        expect(r.result.prepared).toBe(true);
        return [respond("Rahul ko 2 Commander Bag, ₹1,700, cash. Save karun?", "Rahul ko do Commander bag diye, 850 rupaye each, payment cash mein mil gaya.")];
      },
    );
    const before = await db.voucher.count({ where: { type: "SALE" } });
    const r = await turn("Rahul ko do Commander bag diye, 850 rupaye each, payment cash mein mil gaya.");
    expect(r.status).toBe(200);
    expect(r.body.heard).toMatch(/Rahul ko do/);
    expect(r.body.draft.kind).toBe("sale");
    expect(r.body.draft.preview.totals).toContainEqual(["Total", "₹1,700"]);
    expect(r.body.draft.preview.totals).toContainEqual(["Status", "Paid"]);
    expect(await db.voucher.count({ where: { type: "SALE" } })).toBe(before);
    // the model saw today's date, the accounts and the waiting-entry state
    expect(seen[0].system).toContain(today);
    expect(seen[0].system).toContain(`${cash}: Cash (CASH)`);
  });

  it("refuses to prepare when payment or price was not said (never assumes)", async () => {
    let errs: string[] = [];
    script(
      () => [fc("prepare_sale", { partyId: rahul, lines: [{ productId: bag, qty: 2, rate: 850 }] }), fc("prepare_purchase", { partyId: abc, lines: [{ productId: bag, qty: 2 }], payment: "none" })],
      (req) => ((errs = lastResults(req).map((x) => x.error ?? "")), [respond("How did Rahul pay?")]),
    );
    const r = await turn("Rahul ko 2 bag diye 850 each");
    expect(errs[0]).toMatch(/Payment was not said/);
    expect(errs[1]).toMatch(/price .* was not given/i);
    expect(r.body.draft).toBeNull();
  });

  it("a correction replaces the shown entry; Confirm saves it once, even when tapped twice", async () => {
    script(() => [fc("prepare_sale", { partyId: rahul, lines: [{ productId: bag, qty: 2, rate: 850 }], payment: "full", accountId: cash })], () => [respond("Save?")]);
    const first = await turn("Rahul 2 bag 850 cash");
    script(
      (req) => {
        expect(req.system).toContain(`draft ${first.body.draft.id}`);
        return [fc("prepare_sale", { partyId: rahul, lines: [{ productId: bag, qty: 3, rate: 850 }], payment: "full", accountId: cash })];
      },
      () => [respond("Updated: 3 bags, ₹2,550. Save?")],
    );
    const second = await turn("Change the quantity to three");
    expect(second.body.draft.preview.totals).toContainEqual(["Total", "₹2,550"]);
    expect((await db.aiDraft.findUnique({ where: { id: first.body.draft.id } }))!.status).toBe("SUPERSEDED");
    // the replaced one can't be saved
    const old = await call(Confirm.POST, post("/assistant/confirm", { draftId: first.body.draft.id }));
    expect(old.status).toBe(400);

    const stock0 = await qtyOf(bag), cash0 = await accOf(cash);
    const [a, b] = await Promise.all([
      call(Confirm.POST, post("/assistant/confirm", { draftId: second.body.draft.id })),
      call(Confirm.POST, post("/assistant/confirm", { draftId: second.body.draft.id })),
    ]);
    const saved = [a.body, b.body].find((x) => x.status === "SAVED")!;
    expect(saved.reference).toMatch(/^S-/);
    const again = await call(Confirm.POST, post("/assistant/confirm", { draftId: second.body.draft.id }));
    expect(again.body.status).toBe("SAVED");
    expect(again.body.reference).toBe(saved.reference);
    expect(await db.voucher.count({ where: { type: "SALE" } })).toBe(1);
    const v = await db.voucher.findFirstOrThrow({ where: { type: "SALE" } });
    expect(v.amount.toNumber()).toBe(2550);
    expect(v.paidAmount.toNumber()).toBe(2550);
    expect(await qtyOf(bag)).toBe(stock0 - 3);
    expect(await accOf(cash)).toBe(cash0 + 2550);
    // audit: the app's own history for the sale, plus the AI confirmation
    expect(await db.auditLog.count({ where: { entity: "voucher", entityId: v.id, action: "create" } })).toBe(1);
    expect(await db.auditLog.count({ where: { entity: "ai-draft", entityId: second.body.draft.id } })).toBe(1);
  });

  it("saves by voice only an entry the user has already seen", async () => {
    // prepare + confirm in the same turn: refused
    let err = "";
    script(
      () => [fc("prepare_purchase", { partyId: abc, lines: [{ productId: bag, qty: 100, rate: 150 }], payment: "none" })],
      () => [fc("confirm_entry")],
      (req) => ((err = lastResults(req)[0].error ?? ""), [respond("Purchase of 100 bags, ₹15,000. Save?")]),
    );
    const p = await turn("Create a purchase of 100 school bags from ABC supplier at 150 rupees each, on credit");
    expect(err).toMatch(/not seen/);
    expect(p.body.draft.preview.totals).toContainEqual(["Total", "₹15,000"]);
    expect(await db.voucher.count({ where: { type: "PURCHASE" } })).toBe(0);

    // next turn: "Yes, save it"
    script(() => [fc("confirm_entry")], (req) => {
      const r = lastResults(req)[0].result as { status: string; reference: string };
      return [respond(`Your purchase entry ${r.reference} has been created successfully.`)];
    });
    const stock0 = await qtyOf(bag);
    const yes = await turn("Yes, save it.");
    expect(yes.body.saved.status).toBe("SAVED");
    expect(yes.body.reply).toContain(yes.body.saved.reference);
    expect(await qtyOf(bag)).toBe(stock0 + 100);
    expect(await balOf(abc)).toBe(-15000);
  });

  it("records customer and supplier payments through the app's money entry", async () => {
    // Rahul owes nothing yet (the sale was cash). Make a credit sale first, then a receipt.
    script(() => [fc("prepare_sale", { partyId: rahul, lines: [{ productId: green, qty: 1, rate: 500 }], payment: "none" })], () => [respond("Save?")]);
    const s = await turn("Rahul 1 green bag 500 udhaar");
    expect(s.body.draft.preview.totals).toContainEqual(["Status", "Not paid (on credit)"]);
    expect(s.body.draft.preview.notes.join(" ")).toMatch(/below zero/);
    await call(Confirm.POST, post("/assistant/confirm", { draftId: s.body.draft.id }));
    expect(await balOf(rahul)).toBe(500);

    script(() => [fc("prepare_money", { type: "RECEIPT", partyId: rahul, amount: 300, accountId: upi })], () => [respond("Receipt ₹300 from Rahul. Save?")]);
    const r = await turn("Rahul ne 300 PhonePe kiya");
    expect(r.body.draft.preview.fields).toContainEqual(["Receivable (In) after", "₹200"]);
    const c = await call(Confirm.POST, post("/assistant/confirm", { draftId: r.body.draft.id }));
    expect(c.body.status).toBe("SAVED");
    expect(await balOf(rahul)).toBe(200);
    expect(await accOf(upi)).toBe(300);

    script(() => [fc("prepare_money", { type: "PAYMENT", partyId: abc, amount: 5000, accountId: cash })], () => [respond("Save?")]);
    const p = await turn("ABC ko 5000 cash diye");
    await call(Confirm.POST, post("/assistant/confirm", { draftId: p.body.draft.id }));
    expect(await balOf(abc)).toBe(-10000);
  });

  it("answers business questions from the app's own reports", async () => {
    let res: Record<string, { result: Record<string, unknown> }> = {};
    script(
      () => [fc("sales_report", { from: today, to: today }), fc("outstanding", { side: "receive" }), fc("outstanding", { side: "pay" }), fc("cash_bank"), fc("get_stock", { lowOnly: true }), fc("profit_report", { from: today, to: today })],
      (req) => {
        for (const x of lastResults(req)) res[x.name + (res[x.name] ? "2" : "")] = x as never;
        return [respond("Today's sales ₹3,050.")];
      },
    );
    await turn("How much did we sell today? Who owes us the most?");
    expect(res.sales_report.result.totalSales).toBe(3050);
    expect((res.sales_report.result.profit as { complete: boolean }).complete).toBe(false);
    expect((res.outstanding.result.top as { name: string; amount: number }[])[0]).toMatchObject({ name: "Rahul", amount: 200 });
    expect((res.outstanding2.result.top as { name: string; amount: number }[])[0]).toMatchObject({ name: "ABC Suppliers", amount: 10000 });
    expect(res.cash_bank.result.cashTotal).toBe(1000 + 2550 - 5000);
    expect(res.profit_report.result.complete).toBe(false);
    expect(String(res.profit_report.result.note)).toMatch(/Incomplete/);
    res = {};
  });

  it("view-only users can ask but not prepare or save", async () => {
    signedIn = viewer;
    let err = "";
    script(() => [fc("prepare_money", { type: "RECEIPT", partyId: rahul, amount: 100, accountId: cash })], (req) => ((err = lastResults(req)[0].error ?? ""), [respond("You have view-only access.")]));
    const r = await turn("Rahul ne 100 diye");
    expect(r.status).toBe(200);
    expect(err).toMatch(/View-only/);
    const d = await db.aiDraft.create({ data: { userId: 3, conversationId: conv, kind: "receipt", payload: {}, preview: {}, clientKey: "ai-viewer-test-key-0001" } });
    const c = await call(Confirm.POST, post("/assistant/confirm", { draftId: d.id }));
    expect(c.status).toBe(403);
  });

  it("nobody can confirm another user's entry; staff can't cancel entries", async () => {
    script(() => [fc("prepare_expense", { categoryId: rent, amount: 2000, accountId: cash })], () => [respond("Save?")]);
    const e = await turn("Rent 2000 cash");
    signedIn = staff;
    const c = await call(Confirm.POST, post("/assistant/confirm", { draftId: e.body.draft.id }));
    expect(c.status).toBe(400);
    expect(c.body.error).toMatch(/not found/);
    let err = "";
    script(() => [fc("prepare_cancel_entry", { number: "S-0001", reason: "wrong entry" })], (req) => ((err = lastResults(req)[0].error ?? ""), [respond("Only the owner can cancel.")]));
    await turn("Cancel S-0001");
    expect(err).toMatch(/Only the owner/);
    signedIn = owner;
    const ok = await call(Confirm.POST, post("/assistant/confirm", { draftId: e.body.draft.id }));
    expect(ok.body.status).toBe("SAVED");
  });

  it("sensitive entries need a tap, never a spoken yes", async () => {
    script(() => [fc("prepare_stock_adjustment", { lines: [{ productId: bag, qty: -1, reason: "damaged" }] })], () => [respond("Adjust −1. Tap Confirm.")]);
    const a = await turn("1 commander bag damaged");
    expect(a.body.draft.sensitive).toBe(true);
    let err = "";
    script(() => [fc("confirm_entry")], (req) => ((err = lastResults(req)[0].error ?? ""), [respond("Please tap Confirm.")]));
    const y = await turn("haan kar do");
    expect(err).toMatch(/needs the Confirm button/);
    expect(y.body.saved).toBeNull();
    const stock0 = await qtyOf(bag);
    const c = await call(Confirm.POST, post("/assistant/confirm", { draftId: a.body.draft.id }));
    expect(c.body.status).toBe("SAVED");
    expect(await qtyOf(bag)).toBe(stock0 - 1);
  });

  it("Cancel discards the entry and nothing is saved", async () => {
    script(() => [fc("prepare_transfer", { fromAccountId: cash, toAccountId: upi, amount: 100 })], () => [respond("Save?")]);
    const t = await turn("100 cash se PhonePe");
    const n0 = await db.voucher.count();
    const d = await call(Discard.POST, post("/assistant/discard", { draftId: t.body.draft.id }));
    expect(d.body.status).toBe("CANCELLED");
    const c = await call(Confirm.POST, post("/assistant/confirm", { draftId: t.body.draft.id }));
    expect(c.status).toBe(400);
    expect(await db.voucher.count()).toBe(n0);
  });

  it("a failed save is reported as not saved, with the app's reason", async () => {
    // a walk-in credit sale is refused at prepare; here a sale whose item loses its group before confirming
    script(() => [fc("prepare_sale", { lines: [{ productId: green, qty: 1, rate: 500 }], payment: "full", accountId: cash })], () => [respond("Save?")]);
    const s = await turn("1 green bag 500 cash");
    await db.product.update({ where: { id: green }, data: { groupId: null } });
    const c = await call(Confirm.POST, post("/assistant/confirm", { draftId: s.body.draft.id }));
    expect(c.body.status).toBe("FAILED");
    expect(c.body.message).toMatch(/Not saved: .*has no group/);
    await db.product.update({ where: { id: green }, data: { groupId } });
    // retry after fixing: saves once
    const r = await call(Confirm.POST, post("/assistant/confirm", { draftId: s.body.draft.id }));
    expect(r.body.status).toBe("SAVED");
  });

  it("reports Gemini failures clearly and logs them", async () => {
    setTestModel(async () => {
      throw new AiUnavailable("The AI is busy or its daily limit is used up. Please try again in a minute.", 429);
    });
    const r = await turn("today's sales?");
    expect(r.status).toBe(429);
    expect(r.body.error).toMatch(/busy/);
    const last = await db.aiTurn.findFirstOrThrow({ orderBy: { id: "desc" } });
    expect(last.error).toMatch(/busy/);

    setTestModel(null);
    const old = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    const g = await call(Assistant.GET, new Request(base + "/assistant"));
    expect(g.body.ready).toBe(false);
    const n = await turn("hello");
    expect(n.status).toBe(503);
    expect(n.body.error).toMatch(/GEMINI_API_KEY/);
    if (old) process.env.GEMINI_API_KEY = old;
  });

  it("refuses bad input and oversize audio", async () => {
    const r = await call(Assistant.POST, post("/assistant", { conversationId: "x", text: "hi" }));
    expect(r.status).toBe(400);
    const a = await call(Assistant.POST, post("/assistant", { conversationId: conv, audio: { mimeType: "audio/wav", data: "A".repeat(3_000_001) } }));
    expect(a.status).toBe(400);
    expect(a.body.error).toMatch(/too long/);
  });
});
