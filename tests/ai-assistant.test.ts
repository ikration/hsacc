import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// Shop Agent end to end against the throwaway test database, with Gemini replaced by a scripted model
// (the tests never call Google). Checks the architecture: common questions and follow-up answers are
// handled without Gemini; otherwise one Gemini call only picks the operation and fills in what was
// said; the server finds the records, works out every figure, prepares entries, and saves only after
// the user confirms, once.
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
import { setTestModel, AiUnavailable, costUsd } from "@/lib/ai/gemini";
import { TOOLS } from "@/lib/ai/assistant";
import { usageSummary } from "@/lib/ai/usage";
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
const fc = (name: string, args: Record<string, unknown> = {}): Part => ({ functionCall: { id: name + Math.random().toString(36).slice(2, 7), name, args: { lang: "en", ...args } } });
let seen: Req[] = [];
/** Each argument is Gemini's answer to one call. With no arguments, any call to Gemini fails the test. */
function script(...steps: Part[][]) {
  let i = 0;
  seen = [];
  setTestModel(async (req) => {
    seen.push({ system: req.system, contents: structuredClone(req.contents) });
    const step = steps[i++];
    if (!step) throw new Error("Gemini was called but the test expected no call");
    return { content: { role: "model", parts: step }, usage: { prompt: 1500, output: 40, thinking: 60, cached: 1000 } };
  });
}
const promptText = (r: Req) => r.contents.flatMap((c) => c.parts ?? []).map((p) => p.text ?? "").join("\n");

const conv = "conv-0000000000000001";
const turn = (text: string, extra: Record<string, unknown> = {}) => call(Assistant.POST, post("/assistant", { conversationId: conv, text, history: [], ...extra }));
const lastTurn = () => db.aiTurn.findFirstOrThrow({ orderBy: { id: "desc" } });
const today = todayStr();

let cash: number, upi: number, bag: number, green: number, rahul: number, abc: number, groupId: number;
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
  rahul = (await db.party.create({ data: { name: "Rahul", type: "CUSTOMER", phone: "9876543210", town: "Dewas" } })).id;
  abc = (await db.party.create({ data: { name: "ABC Suppliers", type: "SUPPLIER" } })).id;
  await db.expenseCategory.create({ data: { name: "Rent" } });
  // opening stock: 10 bags
  await db.voucher.create({ data: { number: "OS-0001", type: "OPENING_STOCK", date: new Date(today + "T00:00:00Z"), createdById: 1, lines: { create: [{ productId: bag, groupId, qty: 10, amount: 5000 }] } } });
});

beforeEach(() => {
  signedIn = owner;
});

describe("Shop Agent", () => {
  it("offers Gemini only the approved operations (no SQL, no direct save), each with lang", () => {
    const names = TOOLS.map((t) => t.name!);
    for (const n of ["get_sales_summary", "get_party_balance", "get_stock", "create_sale", "create_purchase", "record_receipt", "confirm_entry", "clarify"]) expect(names).toContain(n);
    expect(names.some((n) => /sql|query|execute|delete|update_db/i.test(n))).toBe(false);
    for (const t of TOOLS) expect((t.parametersJsonSchema as { required: string[] }).required).toContain("lang");
  });

  it("answers common questions with fixed patterns, without calling Gemini", async () => {
    script(); // any Gemini call fails the test
    const s = await turn("today's sales?");
    expect(s.status).toBe(200);
    expect(s.body.route).toBe("rule");
    expect(s.body.reply).toMatch(/^Sales today: ₹0 \(0 entries\)/);
    expect((await turn("Commander bag stock")).body.reply).toBe("Commander Bag: 10 pcs in stock (value ₹5,000).");
    expect((await turn("cash kitna hai")).body.reply).toBe("Cash mein ₹1,000 hai.");
    expect((await turn("Rahul ka balance")).body.reply).toMatch(/^Rahul: Hisaab barabar hai/);
    expect((await turn("hello")).body.reply).toMatch(/I can make sales/);
    const t = await lastTurn();
    expect(t.route).toBe("rule");
    expect(t.aiCalls).toBe(0);
    expect(t.costUsd.toNumber()).toBe(0);
    expect(seen.length).toBe(0);
  });

  it("an entry takes one Gemini call that only names the operation; the server finds records and works out totals", async () => {
    script([fc("create_sale", { customer: "Rahul", items: [{ item: "Commander bag", qty: 2, price: 850 }], payment: "cash", lang: "hi", heard: "Rahul ko do Commander bag diye 850 each cash" })]);
    const before = await db.voucher.count({ where: { type: "SALE" } });
    const r = await turn("Rahul ko do Commander bag diye, 850 rupaye each, payment cash mein mil gaya.");
    expect(r.status).toBe(200);
    expect(r.body.route).toBe("ai");
    expect(r.body.draft.kind).toBe("sale");
    expect(r.body.draft.preview.fields).toContainEqual(["Customer", "Rahul"]);
    expect(r.body.draft.preview.totals).toContainEqual(["Total", "₹1,700"]);
    expect(r.body.draft.preview.totals).toContainEqual(["Received", "₹1,700 in Cash"]);
    expect(r.body.reply).toMatch(/Sale – Rahul, total ₹1,700\. Check kar lijiye/);
    expect(await db.voucher.count({ where: { type: "SALE" } })).toBe(before);
    // one call; Gemini saw today's date and the message, but no customers, items, accounts or figures
    expect(seen.length).toBe(1);
    const sent = seen[0].system + promptText(seen[0]);
    expect(sent).toContain(today);
    for (const secret of ["ABC Suppliers", "Commander Bag Green", "9876543210", "5,000"]) expect(sent).not.toContain(secret);
    expect(promptText(seen[0])).not.toContain("PhonePe"); // only the fixed payment-word rule mentions it
    // tokens and cost are recorded
    const t = await lastTurn();
    expect(t).toMatchObject({ route: "ai", intent: "create_sale", aiCalls: 1, inTokens: 1500, outTokens: 40, thinkTokens: 60, cachedTokens: 1000 });
    expect(t.costUsd.toNumber()).toBeCloseTo(costUsd({ prompt: 1500, output: 40, thinking: 60, cached: 1000 }), 6);
    await call(Discard.POST, post("/assistant/discard", { draftId: r.body.draft.id }));
  });

  it("asks for what is missing and completes it from short answers, without Gemini", async () => {
    script([fc("create_sale", { customer: "Rahul", items: [{ item: "Commander bag", qty: 2 }] })]);
    const a = await turn("Rahul ko 2 Commander bag diye");
    expect(a.body.reply).toBe("What price for Commander Bag?");
    expect(a.body.draft).toBeNull();
    script(); // the rest needs no Gemini
    const b = await turn("850 each");
    expect(b.body.route).toBe("followup");
    expect(b.body.reply).toMatch(/How did they pay: cash, UPI, or on credit/);
    const c = await turn("udhaar");
    expect(c.body.route).toBe("followup");
    expect(c.body.draft.preview.totals).toContainEqual(["Total", "₹1,700"]);
    expect(c.body.draft.preview.totals).toContainEqual(["Status", "Not paid (on credit)"]);
    expect(seen.length).toBe(0);
    await call(Discard.POST, post("/assistant/discard", { draftId: c.body.draft.id }));
  });

  it("when a name matches several records it lists them and takes the pick, and never invents one", async () => {
    script(); // the rule router answers this one, no Gemini
    const a = await turn("commander wale bag kitne hain");
    expect(a.body.route).toBe("rule");
    expect(a.body.reply).toBe("Kaun sa item?\n1. Commander Bag (Bags)\n2. Commander Bag Green (Bags)");
    script();
    const b = await turn("2");
    expect(b.body.route).toBe("followup");
    expect(b.body.reply).toMatch(/^Commander Bag Green: 0 pcs/);
    expect(seen.length).toBe(0);
    script([fc("get_party_balance", { party: "Zubair" })]);
    const z = await turn("Zubair bhai ka hisaab kitna baaki hai unka");
    expect(z.body.reply).toMatch(/couldn't find "Zubair"/);
    script();
    const r = await turn("Rahul bhai ka hisaab kitna baaki hai");
    expect(r.body.route).toBe("rule");
    expect((await lastTurn()).intent).toBe("get_party_balance");
  });

  it("a correction resends the entry; Confirm saves it once, even when tapped twice", async () => {
    script([fc("create_sale", { customer: "Rahul", items: [{ item: "Commander bag", qty: 2, price: 850 }], payment: "cash" })]);
    const first = await turn("Rahul 2 bag 850 cash");
    script([fc("create_sale", { customer: "Rahul", items: [{ item: "Commander bag", qty: 3, price: 850 }], payment: "cash" })]);
    const second = await turn("Change the quantity to three");
    // Gemini got the entry on screen (names only, no ids) so it could resend it whole
    expect(promptText(seen[0])).toMatch(/Entry on screen, not saved yet: create_sale .*"qty":2/);
    expect(promptText(seen[0])).not.toMatch(/_id/);
    expect(second.body.draft.preview.totals).toContainEqual(["Total", "₹2,550"]);
    expect((await db.aiDraft.findUnique({ where: { id: first.body.draft.id } }))!.status).toBe("SUPERSEDED");
    expect((await call(Confirm.POST, post("/assistant/confirm", { draftId: first.body.draft.id }))).status).toBe(400);

    const stock0 = await qtyOf(bag), cash0 = await accOf(cash);
    const [a, b] = await Promise.all([call(Confirm.POST, post("/assistant/confirm", { draftId: second.body.draft.id })), call(Confirm.POST, post("/assistant/confirm", { draftId: second.body.draft.id }))]);
    const saved = [a.body, b.body].find((x) => x.status === "SAVED")!;
    expect(saved.reference).toMatch(/^S-/);
    const again = await call(Confirm.POST, post("/assistant/confirm", { draftId: second.body.draft.id }));
    expect(again.body.reference).toBe(saved.reference);
    expect(await db.voucher.count({ where: { type: "SALE" } })).toBe(1);
    const v = await db.voucher.findFirstOrThrow({ where: { type: "SALE" } });
    expect(v.amount.toNumber()).toBe(2550);
    expect(await qtyOf(bag)).toBe(stock0 - 3);
    expect(await accOf(cash)).toBe(cash0 + 2550);
    expect(await db.auditLog.count({ where: { entity: "voucher", entityId: v.id, action: "create" } })).toBe(1);
    expect(await db.auditLog.count({ where: { entity: "ai-draft", entityId: second.body.draft.id } })).toBe(1);
  });

  it("a spoken yes saves only an entry already shown; never in the same message that prepared it", async () => {
    script([fc("create_purchase", { supplier: "ABC", items: [{ item: "Commander bag", qty: 100, price: 150 }], payment: "credit" }), fc("confirm_entry")]);
    const p = await turn("Create a purchase of 100 Commander bags from ABC at 150 each on credit and save it");
    expect(p.body.draft.preview.totals).toContainEqual(["Total", "₹15,000"]);
    expect(p.body.saved).toBeNull();
    expect(await db.voucher.count({ where: { type: "PURCHASE" } })).toBe(0);

    script(); // "yes save it" is recognised without Gemini
    const stock0 = await qtyOf(bag);
    const yes = await turn("Yes, save it.");
    expect(yes.body.route).toBe("rule");
    expect(yes.body.saved.status).toBe("SAVED");
    expect(yes.body.reply).toContain(yes.body.saved.reference);
    expect(await qtyOf(bag)).toBe(stock0 + 100);
    expect(await balOf(abc)).toBe(-15000);
  });

  it("records receipts and payments with the account found from how it was paid", async () => {
    script([fc("create_sale", { customer: "Rahul", items: [{ item: "Commander bag green", qty: 1, price: 500 }], payment: "credit" })]);
    const s = await turn("Rahul 1 green bag 500 udhaar");
    expect(s.body.draft.preview.notes.join(" ")).toMatch(/below zero/);
    await call(Confirm.POST, post("/assistant/confirm", { draftId: s.body.draft.id }));
    expect(await balOf(rahul)).toBe(500);

    script([fc("record_receipt", { party: "Rahul", amount: 300, payment: "upi" })]);
    const r = await turn("Rahul ne 300 PhonePe kiya");
    expect(r.body.draft.preview.fields).toContainEqual(["Receivable (In) after", "₹200"]);
    expect((await call(Confirm.POST, post("/assistant/confirm", { draftId: r.body.draft.id }))).body.status).toBe("SAVED");
    expect(await balOf(rahul)).toBe(200);
    expect(await accOf(upi)).toBe(300);

    script([fc("record_payment", { party: "ABC", amount: 5000 })]);
    const p = await turn("ABC ko 5000 diye");
    expect(p.body.reply).toBe("Paid how: cash, UPI or bank?");
    script();
    const p2 = await turn("cash");
    expect(p2.body.route).toBe("followup");
    await call(Confirm.POST, post("/assistant/confirm", { draftId: p2.body.draft.id }));
    expect(await balOf(abc)).toBe(-10000);
  });

  it("business questions are answered from the app's own figures", async () => {
    script();
    expect((await turn("aaj ki sale kitni hui")).body.reply).toMatch(/^Aaj ki sale ₹3,050 hui \(2 entries\)\. Cash ₹2,550, bank\/UPI ₹0, udhaar ₹500\./);
    expect((await turn("who owes us? receivables")).body.reply).toBe("Receivable (In): ₹200 from 1 parties.\n• Rahul: ₹200");
    expect((await turn("payables")).body.reply).toBe("Payable (Out): ₹10,000 from 1 parties.\n• ABC Suppliers: ₹10,000");
    expect((await turn("cash balance")).body.reply).toBe(`Cash in hand: ₹${(1000 + 2550 - 5000).toLocaleString("en-IN")}.`.replace("₹-", "−₹"));
    expect((await turn("today's profit")).body.reply).toMatch(/Incomplete: ₹3,050 of sales have no cost entered/);
    expect((await turn("Rahul ka balance")).body.reply).toMatch(/^Rahul: Net Receivable \(In\) ₹200\./);
    expect((await turn("S-1")).body.reply).toMatch(/^S-0001 · SALE/);
    expect(seen.length).toBe(0);
  });

  it("view-only users can ask but not prepare; staff can't cancel entries", async () => {
    signedIn = viewer;
    script();
    expect((await turn("today's sales")).status).toBe(200);
    script([fc("record_receipt", { party: "Rahul", amount: 100, payment: "cash" })]);
    const r = await turn("Rahul ne 100 diye");
    expect(r.body.reply).toMatch(/View-only/);
    expect(r.body.draft).toBeNull();
    const d = await db.aiDraft.create({ data: { userId: 3, conversationId: conv, kind: "receipt", payload: {}, preview: {}, clientKey: "ai-viewer-test-key-0001" } });
    expect((await call(Confirm.POST, post("/assistant/confirm", { draftId: d.id }))).status).toBe(403);

    signedIn = staff;
    script([fc("cancel_entry", { number: "S-0001", reason: "wrong entry" })]);
    expect((await turn("S-0001 cancel karo, galat entry thi")).body.reply).toMatch(/Only the owner/);
  });

  it("sensitive entries need a tap, never a spoken yes; cancel discards", async () => {
    script([fc("stock_adjustment", { items: [{ item: "Commander bag", qty: -1, reason: "damaged" }] })]);
    const a = await turn("1 commander bag damaged");
    expect(a.body.draft.sensitive).toBe(true);
    script([fc("confirm_entry")]); // a yes to a sensitive entry is not taken by the rules
    const y = await turn("haan kar do");
    expect(y.body.reply).toMatch(/tap Confirm/);
    expect(y.body.saved).toBeNull();
    const stock0 = await qtyOf(bag);
    expect((await call(Confirm.POST, post("/assistant/confirm", { draftId: a.body.draft.id }))).body.status).toBe("SAVED");
    expect(await qtyOf(bag)).toBe(stock0 - 1);

    script([fc("record_transfer", { from_account: "cash", to_account: "upi", amount: 100 })]);
    const t = await turn("100 cash se PhonePe mein daale");
    const n0 = await db.voucher.count();
    script();
    const c = await turn("cancel");
    expect(c.body.discarded).toBe(t.body.draft.id);
    expect((await call(Confirm.POST, post("/assistant/confirm", { draftId: t.body.draft.id }))).status).toBe(400);
    expect(await db.voucher.count()).toBe(n0);
  });

  it("a failed save is reported as not saved, with the app's reason", async () => {
    script([fc("create_sale", { items: [{ item: "Commander bag green", qty: 1, price: 500 }], payment: "cash" })]);
    const s = await turn("1 green bag 500 cash");
    await db.product.update({ where: { id: green }, data: { groupId: null } });
    const c = await call(Confirm.POST, post("/assistant/confirm", { draftId: s.body.draft.id }));
    expect(c.body.status).toBe("FAILED");
    expect(c.body.message).toMatch(/Not saved: .*has no group/);
    await db.product.update({ where: { id: green }, data: { groupId } });
    expect((await call(Confirm.POST, post("/assistant/confirm", { draftId: s.body.draft.id }))).body.status).toBe("SAVED");
  });

  it("reports Gemini failures clearly and logs them; questions still work without Gemini", async () => {
    setTestModel(async () => {
      throw new AiUnavailable("The AI is busy or its daily limit is used up. Please try again in a minute.", 429);
    });
    const r = await turn("Rahul ko kal wale bags ka payment bhi add kar do");
    expect(r.status).toBe(429);
    expect(r.body.error).toMatch(/busy/);
    expect((await lastTurn()).error).toMatch(/busy/);

    setTestModel(null);
    const old = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    expect((await call(Assistant.GET, new Request(base + "/assistant"))).body.ready).toBe(false);
    const n = await turn("Rahul ko 2 bag diye");
    expect(n.status).toBe(503);
    expect(n.body.error).toMatch(/GEMINI_API_KEY/);
    expect((await turn("today's sales")).status).toBe(200);
    if (old) process.env.GEMINI_API_KEY = old;
  });

  it("refuses bad input and oversize audio", async () => {
    expect((await call(Assistant.POST, post("/assistant", { conversationId: "x", text: "hi" }))).status).toBe(400);
    const a = await call(Assistant.POST, post("/assistant", { conversationId: conv, audio: { mimeType: "audio/wav", data: "A".repeat(3_000_001) } }));
    expect(a.status).toBe(400);
    expect(a.body.error).toMatch(/too long/);
  });

  it("usage summary counts messages, how many needed Gemini, tokens and cost", async () => {
    const u = await usageSummary(1);
    expect(u.messages).toBeGreaterThan(20);
    expect(u.noAi).toBeGreaterThan(10);
    expect(u.aiCalls).toBeGreaterThan(5);
    expect(u.inTokens).toBe(u.aiCalls * 1500);
    expect(u.costUsd).toBeGreaterThan(0);
    expect(u.byRoute.map((r) => r.route).sort()).toEqual(["ai", "followup", "rule"]);
  });
});
