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
import { TOOLS, SYSTEM } from "@/lib/ai/assistant";
import { usageSummary } from "@/lib/ai/usage";
import { aiLimitStatus } from "@/lib/ai/limit";
import { saveAiLimit, resetAiCount } from "@/lib/ai-limit-actions";
import { resetDb } from "./reset";
import * as Assistant from "@/app/api/mobile/assistant/route";
import * as Confirm from "@/app/api/mobile/assistant/confirm/route";
import * as Discard from "@/app/api/mobile/assistant/discard/route";
import * as History from "@/app/api/mobile/assistant/history/route";

const base = "https://hsacc.test/api/mobile";
const post = (path: string, body: unknown) => new Request(base + path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: "https://localhost" } });
const ctx = { params: Promise.resolve({}) };
async function call(h: (req: Request, c: never) => Promise<Response>, req: Request) {
  const r = await h(req, ctx as never);
  return { status: r.status, body: await r.json() };
}

// ---------- a scripted stand-in for Gemini ----------
type Req = { system: string; contents: Content[] };
/** Gemini's answer: act with op = the operation (the compact form the server declares). */
const fc = (op: string, args: Record<string, unknown> = {}): Part => ({ functionCall: { id: op + Math.random().toString(36).slice(2, 7), name: "act", args: { op, lang: "en", ...args } } });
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
  await db.setting.create({ data: { key: "aiEnabled", value: "1" } }); // the AI switch is off unless the owner turns it on
  await db.user.createMany({ data: [{ id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" }, { id: 2, name: "Staff", username: "staff", passwordHash: "x", role: "STAFF" }, { id: 3, name: "Viewer", username: "viewer", passwordHash: "x", role: "VIEWER" }] });
  groupId = (await db.productGroup.create({ data: { name: "Bags" } })).id;
  cash = (await db.account.create({ data: { name: "Cash", type: "CASH", openingBalance: 1000 } })).id;
  upi = (await db.account.create({ data: { name: "PhonePe", type: "UPI" } })).id;
  bag = (await db.product.create({ data: { name: "Commander Bag", groupId, lowStockQty: 5 } })).id;
  green = (await db.product.create({ data: { name: "Commander Bag Green", groupId } })).id;
  rahul = (await db.party.create({ data: { name: "Rahul", type: "CUSTOMER", phone: "9876543210", town: "Dewas" } })).id;
  abc = (await db.party.create({ data: { name: "ABC Suppliers", type: "SUPPLIER" } })).id;
  await db.expenseCategory.create({ data: { name: "Rent" } });
  // a high daily AI limit while the other tests run; the limit itself is tested last
  await db.setting.create({ data: { key: "aiDailyLimit", value: "1000" } });
  // opening stock: 10 bags
  await db.voucher.create({ data: { number: "OS-0001", type: "OPENING_STOCK", date: new Date(today + "T00:00:00Z"), createdById: 1, lines: { create: [{ productId: bag, groupId, qty: 10, amount: 5000 }] } } });
});

beforeEach(() => {
  signedIn = owner;
});

describe("Shop Agent", () => {
  it("offers Gemini one compact function whose op is one of the approved operations (no SQL, no direct save)", () => {
    expect(TOOLS.map((t) => t.name)).toEqual(["act"]);
    const schema = TOOLS[0].parametersJsonSchema as { required: string[]; properties: Record<string, { enum?: string[] }> };
    const ops = schema.properties.op.enum!;
    for (const n of ["get_sales_summary", "get_party_balance", "get_stock", "create_sale", "create_purchase", "record_receipt", "confirm_entry", "clarify"]) expect(ops).toContain(n);
    expect(ops.some((n) => /sql|query|execute|delete|update_db/i.test(n))).toBe(false);
    expect(schema.required).toEqual(["op", "lang"]);
    // the instruction lists every operation once, and the whole fixed part stays small
    for (const n of ops) expect(SYSTEM).toContain(`\n${n}(`);
    expect(SYSTEM.length + JSON.stringify(TOOLS).length).toBeLessThan(10000);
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
    script(); // a plain typed entry needs no Gemini at all
    const a = await turn("Rahul ko 2 Commander bag diye");
    expect(a.body.route).toBe("rule");
    expect(a.body.reply).toBe("Commander Bag ka rate kya hai?");
    expect(a.body.draft).toBeNull();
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
    const z = await turn("Zubair bhai ka hisaab kitna baaki hai unka");
    expect(z.body.reply).toMatch(/"Zubair" naam ka party nahi mila/); // the app's own reading: no Gemini needed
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

    script();
    const p = await turn("ABC ko 5000 diye");
    expect(p.body.route).toBe("rule");
    expect(p.body.reply).toBe("Kaise diya: cash, UPI ya bank?");
    const p2 = await turn("cash");
    expect(p2.body.route).toBe("followup");
    await call(Confirm.POST, post("/assistant/confirm", { draftId: p2.body.draft.id }));
    expect(await balOf(abc)).toBe(-10000);
  });

  it("business questions are answered from the app's own figures", async () => {
    script();
    const sale = await turn("aaj ki sale kitni hui");
    expect(sale.body.reply).toMatch(/^Aaj ki sale ₹3,050 hui \(2 entries\)\. Mila ₹2,550, baaki ₹500\./);
    expect(sale.body.table.rows).toEqual([["Mila cash", "₹2,550"], ["Mila bank/UPI", "₹0"], ["Baaki (udhaar)", "₹500"]]);
    expect((await turn("who owes us? receivables")).body.reply).toBe("Receivable (In): ₹200 from 1 parties.\n• Rahul: ₹200");
    expect((await turn("payables")).body.reply).toBe("Payable (Out): ₹10,000 from 1 parties.\n• ABC Suppliers: ₹10,000");
    expect((await turn("cash balance")).body.reply).toBe(`Cash in hand: ₹${(1000 + 2550 - 5000).toLocaleString("en-IN")}.`.replace("₹-", "−₹"));
    expect((await turn("today's profit")).body.reply).toMatch(/Incomplete: ₹3,050 of sales have no cost entered/);
    expect((await turn("Rahul ka balance")).body.reply).toMatch(/^Rahul: Net Receivable \(In\) ₹200\./);
    expect((await turn("S-1")).body.reply).toMatch(/^S-0001 · SALE/);
    expect(seen.length).toBe(0);
  });

  it("sales answers say how much was received and how much is pending, for a period or day by day", async () => {
    await freshMinutes();
    script();
    await turn("aaj ki sale kitni hui");
    // received and pending of those sales, asked as a follow-up or in one go, and day by day
    const split = await turn("out of which how much received and pending");
    expect(split.body.route).toBe("followup");
    expect(split.body.reply).toMatch(/^Sales today: ₹3,050 \(2 entries\)\. Received ₹2,550, pending ₹500\./);
    expect((await turn("aaj ki sale me kitna mila kitna baaki")).body.reply).toMatch(/Mila ₹2,550, baaki ₹500/);
    const days = await turn("total sales date wise out of which how much received and pending");
    expect(days.body.route).toBe("rule");
    expect(days.body.table.columns.map((c: { label: string }) => c.label)).toEqual(["Date", "Sales", "Received", "Pending"]);
    expect(days.body.table.rows[0].slice(1)).toEqual(["₹3,050", "₹2,550", "₹500"]);
    expect(days.body.brief).toMatch(/day by day: ₹3,050, received ₹2,550, pending ₹500/);
    // the days add up to the period's totals
    const month = (await turn("is mahine ki sale me kitna mila kitna baaki")).body.reply.match(/sale (₹[\d,]+) hui.*Mila (₹[\d,]+), baaki (−?₹[\d,]+)/);
    const byDay = (await turn("is mahine ki sale day wise")).body.brief.match(/: (₹[\d,]+), mila (₹[\d,]+), baaki (−?₹[\d,]+)/);
    expect(byDay.slice(1)).toEqual(month.slice(1));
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
    const n = await turn("Rahul ko kuch bags diye the woh likh lo");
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

  it("prepares plain typed entries without Gemini; anything not plain still goes to Gemini", async () => {
    await freshMinutes();
    script(); // any Gemini call fails until the last case
    const discard = async (r: { body: { draft: { id: number } } }) => call(Discard.POST, post("/assistant/discard", { draftId: r.body.draft.id }));
    const before = await db.voucher.count();

    const sale = await turn("sold 2 Commander bag to Rahul at 850 cash");
    expect(sale.body.route).toBe("rule");
    expect(sale.body.draft.kind).toBe("sale");
    expect(sale.body.draft.preview.fields).toContainEqual(["Customer", "Rahul"]);
    expect(sale.body.draft.preview.totals).toContainEqual(["Total", "₹1,700"]);
    expect(sale.body.draft.preview.totals).toContainEqual(["Received", "₹1,700 in Cash"]);
    await discard(sale);

    const pur = await turn("ABC Suppliers se 5 Commander bag 400 each udhaar liye");
    expect(pur.body.route).toBe("rule");
    expect(pur.body.draft.kind).toBe("purchase");
    expect(pur.body.draft.preview.totals).toContainEqual(["Total", "₹2,000"]);
    await discard(pur);

    const rec = await turn("Rahul ne 150 upi se diye");
    expect(rec.body.route).toBe("rule");
    expect(rec.body.draft.kind).toBe("receipt");
    expect(JSON.stringify(rec.body.draft.preview)).toContain("PhonePe");
    await discard(rec);

    const pay = await turn("paid 1000 to ABC Suppliers in cash");
    expect(pay.body.route).toBe("rule");
    expect(pay.body.draft.kind).toBe("payment");
    await discard(pay);

    const exp = await turn("rent ka kharcha 5000 cash");
    expect(exp.body.route).toBe("rule");
    expect(exp.body.draft.kind).toBe("expense");
    expect(JSON.stringify(exp.body.draft.preview)).toContain("₹5,000");
    await discard(exp);

    // a walk-in sale with no payment said: it asks, it doesn't assume
    const walk = await turn("2 Commander bag 850 each becha");
    expect(walk.body.route).toBe("rule");
    expect(walk.body.draft).toBeNull();
    expect(walk.body.reply).toMatch(/cash, UPI/);
    expect(seen.length).toBe(0);
    expect(await db.voucher.count()).toBe(before); // nothing saved without Confirm

    // a name the books don't have, or a part payment, is left to Gemini
    script([fc("clarify", { question: "Who is Zubair?" })], [fc("clarify", { question: "How much was paid now?" })]);
    expect((await turn("Zubair ko 2 Commander bag diye")).body.route).toBe("ai");
    expect((await turn("Rahul ko 2 Commander bag 850 diye 1000 cash baaki udhaar")).body.route).toBe("ai");
    expect(seen.length).toBe(2);
  });

  it("answers more kinds of questions without Gemini", async () => {
    await freshMinutes();
    script();
    const ask = async (text: string, op: string) => {
      const r = await turn(text);
      expect(r.body.route, text).toBe("rule");
      expect((await lastTurn()).intent, text).toBe(op);
      return r.body.reply as string;
    };
    expect(await ask("Commander bag ka rate", "get_item")).toMatch(/Commander Bag/);
    expect(await ask("Rahul ka number", "search_party")).toMatch(/9876543210/);
    await ask("Commander bag kitna bika", "get_stock_movement");
    await ask("aaj ke bills", "get_sales_list");
    await ask("Rahul ke bills", "get_sales_list");
    await ask("top customers this month", "get_top_selling");
    await ask("payments today", "get_money");
    await ask("receipts this week", "get_money");
    expect(seen.length).toBe(0);
  });

  it("stops Gemini after the daily limit, keeps app answers working, and the owner can change or reset it", async () => {
    await freshMinutes();
    await db.setting.deleteMany({ where: { key: { in: ["aiDailyLimit", "aiLimitResetAt"] } } });
    expect((await aiLimitStatus()).limit).toBe(20); // the default
    signedIn = owner;
    expect((await saveAiLimit(undefined, fd({ limit: "abc" })))?.error).toBeTruthy();
    expect((await saveAiLimit(undefined, fd({ limit: "2" })))?.ok).toMatch(/2 a day/);
    expect((await resetAiCount(undefined, fd({})))?.ok).toMatch(/reset/);
    expect(await aiLimitStatus()).toMatchObject({ limit: 2, used: 0, left: 2 });

    script([fc("clarify", { question: "Which one?" })], [fc("clarify", { question: "Which one?" })]);
    expect((await turn("kuch samajh nahi aaya woh wala")).body.route).toBe("ai");
    expect((await turn("aur ek baat thi woh bhi dekh lo")).body.route).toBe("ai");
    expect((await aiLimitStatus()).used).toBe(2);
    const stopped = await turn("ek kaam tha woh samjhao zara");
    expect(stopped.status).toBe(200);
    expect(stopped.body.route).toBe("limit");
    expect(stopped.body.reply).toMatch(/AI limit \(2\) is used up.*Settings → Shop Agent usage/);
    expect(seen.length).toBe(2); // Gemini was not called the third time
    expect((await lastTurn()).aiCalls).toBe(0);
    // questions and plain entries the app answers itself still work
    expect((await turn("cash kitna hai")).body.route).toBe("rule");
    // the owner resets: Gemini works again
    await resetAiCount(undefined, fd({}));
    script([fc("clarify", { question: "Which one?" })]);
    expect((await turn("ek kaam tha woh samjhao zara")).body.route).toBe("ai");
    expect(await db.auditLog.count({ where: { summary: { contains: "Shop Agent" } } })).toBeGreaterThanOrEqual(3);
  });
  it("finds items by approximate names, offers the nearest when unsure, and learns from the pick", async () => {
    await freshMinutes();
    await db.setting.upsert({ where: { key: "aiDailyLimit" }, create: { key: "aiDailyLimit", value: "1000" }, update: { value: "1000" } });
    await db.product.create({ data: { name: "Filter Sada Medium", groupId } });
    script(); // all without Gemini
    const a = await turn("filter sada med");
    expect(a.body.route).toBe("rule");
    expect(a.body.reply).toMatch(/^Filter Sada Medium/);
    expect((await turn("saada medium stock")).body.reply).toMatch(/^Filter Sada Medium: 0 pcs/);

    // too far to be sure: the nearest names, then the pick is remembered
    expect((await turn("fltr sda mdm stock")).body.reply).toMatch(/^Filter Sada Medium: 0 pcs/);
    script([fc("get_stock", { item: "fitler mdeium" })]);
    const b = await turn("fitler mdeium godown mein kitna pada hai bata");
    expect(b.body.reply).toMatch(/Did you mean:\n1\. Filter Sada Medium/);
    expect(b.body.choices).toContain("Filter Sada Medium"); // shown as buttons to tap
    script();
    expect((await turn("1")).body.reply).toMatch(/^Filter Sada Medium: 0 pcs/);
    expect(await db.aiAlias.count({ where: { kind: "item", said: "fitlermdeium" } })).toBe(1);
    const c = await turn("fitler mdeium stock");
    expect(c.body.route).toBe("rule");
    expect(c.body.reply).toMatch(/^Filter Sada Medium: 0 pcs/);
    expect(seen.length).toBe(0);
  });

  it("keeps every chat: the list of past chats and each chat in order, with its entries and open question", async () => {
    const get = (q = "") => call(History.GET as never, new Request(base + "/assistant/history" + q, { headers: { origin: "https://localhost" } }));
    const list = await get();
    expect(list.status).toBe(200);
    expect(list.body.chats.length).toBeGreaterThan(0);
    const latest = list.body.chats[0];
    expect(latest).toMatchObject({ id: expect.any(String), title: expect.any(String), messages: expect.any(Number) });
    const chat = await get(`?id=${latest.id}`);
    expect(chat.body.messages.length).toBe(latest.messages * 2);
    expect(chat.body.messages[0].role).toBe("user");
    expect(chat.body.messages[1].role).toBe("assistant");
    // a chat that prepared an entry shows its card with the entry's state now
    const withDraft = await db.aiTurn.findFirstOrThrow({ where: { outcome: "prepared", draftId: { not: null } } });
    const d = await get(`?id=${withDraft.conversationId}`);
    expect(d.body.messages.some((m: { draft?: { id: number; state: string } }) => m.draft?.id === withDraft.draftId)).toBe(true);
    expect((await get("?id=bad id!")).status).toBe(400);
  });

  it("lists come as a compact table, questions with options to tap, and both come back with the chat", async () => {
    await freshMinutes();
    const id = "conv-tables-0000000001";
    const say = (text: string) => call(Assistant.POST, post("/assistant", { conversationId: id, text, history: [] }));
    script();
    const r = await say("payables");
    expect(r.body.table).toEqual({ head: "Payable (Out): ₹10,000 from 1 parties.", columns: [{ label: "Party" }, { label: "Amount", num: true }], rows: [["ABC Suppliers", "₹10,000"]] });
    expect(r.body.brief).toBe("Payable (Out): ₹10,000 from 1 parties.");
    expect(r.body.speak).toBe("Payable (Out): ₹10,000 from 1 parties.");
    expect(r.body.reply).toBe("Payable (Out): ₹10,000 from 1 parties.\n• ABC Suppliers: ₹10,000"); // older apps
    // a one-line answer has no table
    expect((await say("Rahul ka balance")).body.table).toBeNull();
    // Gemini's question with answers to pick: they come as buttons, and the question stays as context
    script([fc("clarify", { question: "Which report?", options: ["Sales", "Purchases", "sales", "Stock", ""] })]);
    const q = await say("kaunsi report banegi");
    expect(q.body.reply).toBe("Which report?");
    expect(q.body.choices).toEqual(["Sales", "Purchases", "Stock"]);
    script([fc("get_sales_summary", { period: "today" })]);
    await say("hmm zara sochke");
    expect(promptText(seen[0])).toContain('The assistant asked: "Which report?"');
    const chat = await call(History.GET as never, new Request(base + "/assistant/history?id=" + id, { headers: { origin: "https://localhost" } }));
    const bot = chat.body.messages.filter((m: { role: string }) => m.role === "assistant");
    expect(bot[0].table.rows).toEqual([["ABC Suppliers", "₹10,000"]]);
    expect(bot[0].brief).toBe("Payable (Out): ₹10,000 from 1 parties.");
    expect(bot[2].choices).toEqual(["Sales", "Purchases", "Stock"]);
  });
});

/** Earlier messages move back 10 minutes: past the per-minute rate limit and any unfinished request (still today). */
async function freshMinutes() {
  await db.$executeRaw`UPDATE "AiTurn" SET "at" = "at" - interval '10 minutes'`;
  await db.$executeRaw`UPDATE "AiTurn" SET "at" = date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata' + interval '1 second' WHERE "at" < date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'`;
}

function fd(o: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
}
