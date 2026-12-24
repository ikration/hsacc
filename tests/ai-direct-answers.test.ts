import * as React from "react";
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";

// Shop Agent with AI switched off (the default): every question is answered from the database by the
// app's own predefined queries. The figures below are worked out by hand from the entries, so a wrong
// period, party, sign or total fails. Also: Gemini is never called, permissions hold, and every
// question is logged with its query, filters, time and result.
type U = { id: number; name: string; username: string; role: "OWNER" | "STAFF" | "VIEWER" };
const owner: U = { id: 1, name: "Owner", username: "owner", role: "OWNER" };
const staff: U = { id: 2, name: "Staff", username: "staff", role: "STAFF" };
const viewer: U = { id: 3, name: "Viewer", username: "viewer", role: "VIEWER" };
let signedIn: U | null = owner;
(globalThis as { React?: unknown }).React = React; // the page is a .tsx file outside Next here
vi.mock("@/lib/auth", () => ({
  requireUser: async () => {
    if (!signedIn) throw new Error("not signed in");
    return signedIn;
  },
  requireEditor: async () => {
    if (!signedIn || signedIn.role === "VIEWER") throw new Error("View-only access: you can look at everything and download PDFs, but not make changes.");
    return signedIn;
  },
  requireOwner: async () => {
    if (signedIn?.role !== "OWNER") throw new Error("Only the owner can do this.");
    return signedIn;
  },
  getUser: async () => signedIn,
}));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error("redirect " + u); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { db } from "@/lib/db";
import { AiUnavailable, callModel, setTestModel } from "@/lib/ai/gemini";
import { runTurn, type TurnResult } from "@/lib/ai/assistant";
import * as data from "@/lib/ai/data";
import * as drafts from "@/lib/ai/drafts";
import { setAiEnabled } from "@/lib/ai-limit-actions";
import { questionAnalysis, questionCsv, questionList, runsOf } from "@/lib/ai/question-log";
import { usageSummary } from "@/lib/ai/usage";
import QuestionLogPage from "@/app/(app)/settings/question-log/page";
import * as Export from "@/app/(app)/settings/question-log/export/route";
import * as Assistant from "@/app/api/mobile/assistant/route";
import { resetDb } from "./reset";

let geminiCalls = 0;
let n = 0;
/** One question in its own conversation (or in `conv`). */
const ask = (text: string, conv?: string): Promise<TurnResult> => runTurn(signedIn as never, { conversationId: conv ?? `conv-direct-${String(++n).padStart(6, "0")}`, text, history: [] });
const lastTurn = () => db.aiTurn.findFirstOrThrow({ orderBy: { id: "desc" } });
const rows = (r: TurnResult) => r.table?.rows;

let bag: number, lunch: number, rahul: number, ali: number, abc: number, cash: number, upi: number;
beforeAll(async () => {
  // Thursday 24 December 2026, noon in India
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T06:30:00Z") });
  await resetDb();
  setTestModel(async () => {
    geminiCalls++;
    throw new Error("Gemini must not be called");
  });
  await db.user.createMany({ data: [owner, staff, viewer].map((u) => ({ ...u, passwordHash: "x" })) });
  const bags = (await db.productGroup.create({ data: { name: "Bags" } })).id;
  const boxes = (await db.productGroup.create({ data: { name: "Boxes" } })).id;
  cash = (await db.account.create({ data: { name: "Cash", type: "CASH", openingBalance: 20000 } })).id;
  upi = (await db.account.create({ data: { name: "PhonePe", type: "UPI", openingBalance: 10000 } })).id;
  bag = (await db.product.create({ data: { name: "Commander Bag", groupId: bags, lowStockQty: 30 } })).id;
  lunch = (await db.product.create({ data: { name: "Lunch Box", groupId: boxes, lowStockQty: 5 } })).id;
  rahul = (await db.party.create({ data: { name: "Rahul", type: "CUSTOMER", phone: "9876543210" } })).id;
  ali = (await db.party.create({ data: { name: "Ali Bhai", type: "CUSTOMER" } })).id;
  abc = (await db.party.create({ data: { name: "ABC Suppliers", type: "SUPPLIER" } })).id;
  const tea = (await db.expenseCategory.create({ data: { name: "Tea & Snacks" } })).id;
  const rent = (await db.expenseCategory.create({ data: { name: "Rent" } })).id;

  const ctx = { user: owner as never, conversationId: "conv-setup-00000001" };
  const save = async (d: Promise<drafts.Prepared>) => {
    const r = await drafts.confirmDraft(owner as never, (await d).draftId, "tap");
    if (r.status !== "SAVED") throw new Error(r.message);
    return r.voucherId!;
  };
  const line = (productId: number, qty: number, rate: number) => ({ productId, qty, rate });
  await save(drafts.preparePurchase(ctx, { partyId: abc, lines: [line(bag, 30, 500)], payment: "none", date: "2026-11-01" })); // 15,000 on credit
  await save(drafts.preparePurchase(ctx, { partyId: abc, lines: [line(lunch, 20, 150)], payment: "full", accountId: cash, date: "2026-12-10" })); // 3,000 cash
  await save(drafts.prepareSale(ctx, { partyId: ali, channel: "WHOLESALE", lines: [line(bag, 3, 800)], payment: "full", accountId: cash, date: "2026-11-10" })); // 2,400 cash
  await save(drafts.prepareSale(ctx, { partyId: rahul, channel: "RETAIL", lines: [line(bag, 1, 1000)], payment: "partial", received: 400, accountId: cash, date: "2026-12-15" }));
  await save(drafts.prepareSale(ctx, { partyId: rahul, channel: "RETAIL", lines: [line(lunch, 4, 250)], payment: "none", date: "2026-12-23" })); // 1,000 on credit
  const today1 = await save(drafts.prepareSale(ctx, { partyId: rahul, channel: "RETAIL", lines: [line(bag, 2, 850)], payment: "full", accountId: cash })); // 1,700 cash
  await save(drafts.prepareSale(ctx, { channel: "RETAIL", lines: [line(lunch, 1, 300)], payment: "full", accountId: upi })); // 300 UPI, walk-in
  await save(drafts.prepareSale(ctx, { partyId: ali, channel: "RETAIL", lines: [line(bag, 1, 900)], payment: "none" })); // 900 on credit
  await save(drafts.prepareMoney(ctx, { type: "RECEIPT", partyId: rahul, amount: 500, accountId: cash, date: "2026-12-22" }));
  await save(drafts.prepareMoney(ctx, { type: "PAYMENT", partyId: abc, amount: 5000, accountId: upi }));
  await save(drafts.prepareExpense(ctx, { categoryId: tea, amount: 120, accountId: cash, note: "biscuit" }));
  await save(drafts.prepareExpense(ctx, { categoryId: rent, amount: 4000, accountId: upi, date: "2026-12-05" }));
  // the cost of the two bags sold today is known: 500 each
  await db.voucherLine.updateMany({ where: { voucherId: today1 }, data: { enteredCost: 1000 } });
  await db.aiTurn.deleteMany();
});
afterAll(() => vi.useRealTimers());
beforeEach(async () => {
  signedIn = owner;
  await db.aiTurn.deleteMany(); // so the messages-per-minute limit isn't reached
});

describe("answers from the database, with AI off", () => {
  // [question, the figures the answer must have]
  const Q: [string, RegExp][] = [
    // sales and periods. Today: 1,700 cash + 300 UPI + 900 on credit
    ["aaj ki sale", /₹2,900 .*\(3 entries\)\. Mila ₹2,000, baaki ₹900/],
    ["today's sales", /^Sales today: ₹2,900 \(3 entries\)/],
    ["kal kitni sale hui", /₹1,000 /],
    ["parso ki sale", /^22-12-2026 ko ki sale ₹0/],
    ["15 december ki sale", /₹1,000 .*Mila ₹400, baaki ₹600/],
    ["sales on 15/12/2026", /₹1,000 /],
    ["1 se 20 december ki sale", /₹1,000 /],
    ["is mahine ki sale", /₹4,900 /],
    ["pichhle mahine ki sale", /₹2,400 /],
    ["november ki sale", /₹2,400 /],
    ["is saal ki sale", /₹7,300 /],
    ["आज की बिक्री कितनी हुई", /₹2,900 /],
    ["aj ki sel ktni hui", /₹2,900 /],
    ["is mahine ki sale vs pichhle mahine", /₹4,900.*₹2,400: ₹2,500 \(104\.2%\) zyada/],
    ["aaj ki sale kal se zyada hai kya", /₹2,900.*₹1,000: ₹1,900 \(190%\) zyada/],
    ["is mahine ki retail sale", /retail sale ₹4,900 \(kul sale ₹4,900\)/],
    ["november ki wholesale sale", /wholesale sale ₹2,400/],
    ["aaj kitne bill bane", /3 bill bane\. Naam wale customer 2, bina naam ke bill 1/],
    ["is mahine sabse zyada sale kis din hui", /24-12-2026 ko: ₹2,900/],
    ["is mahine roz ki average sale", /₹1,633\.33 \(3 din mein ₹4,900\)/],
    // money
    ["cash kitna hai", /₹21,880/],
    ["kal cash kitna tha", /₹20,300/],
    ["bank balance", /₹1,300/],
    ["aaj cash kitna aaya", /Cash aaya ₹1,700/],
    ["aaj kitna paisa gaya", /gaya ₹5,120/],
    ["is mahine ka collection", /₹2,900 collection/], // 1,700 + 400 cash, 300 UPI with sales, and a 500 receipt
    // expenses
    ["is mahine ka kharcha", /₹4,120 \(2 entries\)/],
    ["chai ka kharcha", /Tea & Snacks.*₹120 \(1 entries\)/],
    ["rent expense this month", /Rent.*₹4,000/],
    ["biscuit ka kharcha", /"biscuit".*₹120/],
    ["is mahine cash kharcha", /₹120/],
    // dues
    ["total udhaar kitna hai", /₹2,000, 2 parties/],
    ["supplier ko kitna dena hai", /₹10,000, 1 parties/],
    ["lena dena kitna hai", /Lena ₹2,000, dena ₹10,000: net −₹8,000/],
    ["aaj kitna udhaar diya", /baaki ₹900/],
    ["Rahul ka balance", /Receivable \(In\) ₹1,100/],
    ["राहुल का बैलेंस", /Receivable \(In\) ₹1,100/],
    ["Ali bhai se kitna lena hai", /₹900/],
    ["ABC ko kitna dena hai", /Payable \(Out\) ₹10,000/],
    // one party, one item
    ["Rahul ne is mahine kitna diya", /₹500 \(1 entries\)\. Sale ke saath diya: ₹2,100/],
    ["Rahul ko is mahine kitni sale hui", /3 entries, ₹3,700, baaki ₹1,600/],
    ["Rahul ne last payment kab diya", /₹500, 22-12-2026/],
    ["Rahul ko commander bag kis rate me diya", /3 pcs, ₹2,700\. Pichhla rate ₹850, 24-12-2026/],
    ["ABC se kitna maal liya is mahine", /1 entries, ₹3,000/],
    ["commander bag ka stock", /^Commander Bag: 23 pcs/],
    ["comander bag stock", /^Commander Bag: 23 pcs/],
    ["lunch box kitna bika is mahine", /becha 5,/],
    ["commander bag ka rate", /pichhli sale ₹(850|900), pichhli kharid ₹500/],
    ["commander bag pe aaj kitna profit", /sale ₹2,600 .*Gross profit ₹700 \(margin 41\.18%\).*Adhoora: ₹900/],
    // profit: 1,700 − 1,000 on the sales with a cost
    ["aaj ka profit", /₹700, ₹1,700 ki sale par \(margin 41\.18%\)\. Adhoora: ₹1,200/],
    ["aaj ka net profit", /net profit ₹580 \(gross profit ₹700, kharcha ₹120\)/],
    // purchases
    ["aaj kitna maal aaya", /0 entries, ₹0/],
    ["is mahine ki purchase", /1 entries, ₹3,000/],
  ];
  it("gives the right figure for everyday questions, in English, Hindi and Hinglish", async () => {
    const wrong: string[] = [];
    for (const [q, want] of Q) {
      const r = await ask(q);
      if (!want.test(r.reply)) wrong.push(`${q}  =>  [${r.route}] ${r.reply.split("\n")[0]}`);
    }
    expect(wrong).toEqual([]);
    expect(geminiCalls).toBe(0);
  }, 60000);

  it("lists come from the same figures, biggest first", async () => {
    expect(rows(await ask("is mahine sabse zyada kya bika"))).toEqual([["Commander Bag", "₹3,600", "4 pcs"], ["Lunch Box", "₹1,300", "5 pcs"]]);
    expect(rows(await ask("top customers this month"))!.slice(0, 2)).toEqual([["Rahul", "₹3,700"], ["Ali Bhai", "₹900"]]);
    expect(rows(await ask("kis kis ka udhaar baaki hai"))).toEqual([["Rahul", "₹1,100"], ["Ali Bhai", "₹900"]]);
    expect(rows(await ask("Rahul ne is mahine kya kya liya"))).toEqual([["Commander Bag", "3 pcs", "₹2,700"], ["Lunch Box", "4 pcs", "₹1,000"]]);
    expect(rows(await ask("commander bag kisne liya is mahine"))).toEqual([["Rahul", "₹2,700"], ["Ali Bhai", "₹900"]]);
    expect(rows(await ask("low stock"))).toEqual([["Commander Bag", "23 pcs"]]);
    expect(rows(await ask("kharcha head wise is mahine"))!.map((r) => r[0])).toEqual(["Rent", "Tea & Snacks"]);
    expect(rows(await ask("last 2 bill"))!.length).toBe(2);
  });

  it("follows on from the last answer: a new date or name keeps the question", async () => {
    const c = "conv-direct-follow-01";
    await ask("aaj ki sale", c);
    expect((await ask("aur kal?", c)).reply).toMatch(/₹1,000/);
    expect((await ask("is mahine?", c)).reply).toMatch(/₹4,900/);
    await ask("Rahul ka balance", c);
    expect((await ask("aur Ali ka?", c)).reply).toMatch(/Ali Bhai: Net Receivable \(In\) ₹900/);
  });

  it("never guesses: what it doesn't fully understand is said, with questions that work", async () => {
    for (const q of ["mausam kaisa hai", "aaj sale kyun kam hai", "kal kitni sale hogi", "sale badhane ke liye kya karu", "Rahul aur Ali ka balance", "wholesale ka profit", "din wise kharcha", "commander bag red ka warranty"]) {
      const r = await ask(q);
      expect([q, r.route]).toEqual([q, "unanswered"]);
      expect(r.choices.length).toBeGreaterThan(2);
      expect(r.reply).not.toMatch(/₹/);
      expect((await lastTurn()).outcome).toBe("not_understood");
    }
    // every question it offers does work
    for (const q of (await ask("aaj sale kyun kam hai")).choices) expect([q, (await ask(q)).route]).toEqual([q, "rule"]);
    for (const q of (await ask("commander bag red ka warranty")).choices) expect([q, (await ask(q)).route]).toEqual([q, "rule"]);
    // a name the books don't have: asked about, never swapped for another
    const s = await ask("Rahul Sharma ka balance");
    expect(s.reply).toMatch(/"Rahul Sharma" nahi mila. Kya aapka matlab:\n1\. Rahul/);
    expect((await ask("commander bag red ka stock")).reply).toMatch(/nahi mila. Kya aapka matlab:\n1\. Commander Bag/);
    expect((await ask("Suresh ka balance")).reply).toMatch(/"Suresh" naam ka party nahi mila/);
    // a number in a name is that number: "Traders 8" is not "Traders 80"
    const p = await db.party.create({ data: { name: "Quasar Traders 80", type: "CUSTOMER" } });
    expect((await ask("Quasar Traders 8 ka balance")).reply).toMatch(/"Quasar Traders 8" nahi mila. Kya aapka matlab:\n1\. Quasar Traders 80/i);
    expect((await ask("Quasar Traders 80 ka balance")).reply).not.toMatch(/nahi mila/);
    await db.party.delete({ where: { id: p.id } });
  });

  it("a figure that only exists as of now says so when a past date is asked", async () => {
    expect((await ask("kal commander bag ka stock kitna tha")).reply).toMatch(/23 pcs.*abhi ka hisaab hai/);
    expect((await ask("commander bag ka stock")).reply).not.toMatch(/abhi ka hisaab/);
  });
});

describe("the AI switch", () => {
  it("AI off: nothing reaches Gemini, not even a direct call; voice messages are told to type", async () => {
    await expect(callModel({ system: "", contents: [], tools: [] })).rejects.toThrow(AiUnavailable);
    const v = await runTurn(owner as never, { conversationId: "conv-direct-voice-01", audio: { mimeType: "audio/wav", data: "AAAA" }, history: [] });
    expect(v.route).toBe("unanswered");
    expect(v.reply).toMatch(/type the question/);
    expect(geminiCalls).toBe(0);
    const g = await Assistant.GET(new Request("https://hsacc.test/api/mobile/assistant", { headers: { origin: "https://localhost" } }), { params: Promise.resolve({}) } as never);
    expect(await g.json()).toMatchObject({ ready: true, ai: false, voice: false });
  });

  it("only the owner can switch it, it is audited, and switched on Gemini reads only what the queries don't", async () => {
    const fd = (v: string) => {
      const f = new FormData();
      f.set("enabled", v);
      return f;
    };
    signedIn = staff;
    expect((await setAiEnabled(undefined as never, fd("1")))?.error).toMatch(/owner/i);
    signedIn = owner;
    expect((await setAiEnabled(undefined as never, fd("1")))?.ok).toMatch(/AI is on/);
    expect(await db.auditLog.count({ where: { summary: "Shop Agent AI switched on" } })).toBe(1);
    let asked = 0;
    setTestModel(async () => {
      asked++;
      return { content: { role: "model", parts: [{ functionCall: { name: "act", args: { op: "clarify", lang: "en", question: "What do you need?" } } }] } };
    });
    expect((await ask("aaj ki sale")).route).toBe("rule");
    expect(asked).toBe(0);
    expect((await ask("mausam kaisa hai")).route).toBe("ai");
    expect(asked).toBe(1);
    await setAiEnabled(undefined as never, fd("0"));
    expect((await ask("mausam kaisa hai")).route).toBe("unanswered");
    expect(asked).toBe(1);
  });
});

describe("permissions", () => {
  it("a viewer can ask but not make entries; entries still wait for Confirm", async () => {
    signedIn = viewer;
    expect((await ask("aaj ki sale")).reply).toMatch(/₹2,900/);
    const no = await ask("Rahul ko 2 commander bag 850 cash diye");
    expect(no.draft).toBeNull();
    expect(no.reply).toMatch(/view-only/i);
    signedIn = staff;
    const before = await db.voucher.count();
    const c = "conv-direct-entry-01";
    const e = await ask("kal Rahul ne 200 cash diye", c);
    expect(e.draft?.preview.fields.map((f) => f.join(" ")).join("; ")).toMatch(/23-12-2026/);
    expect(await db.voucher.count()).toBe(before);
    expect((await ask("nahi", c)).discarded).toBe(e.draft!.id);
    expect(await db.voucher.count()).toBe(before);
  });

  it("the question log and its CSV are for the owner only", async () => {
    signedIn = staff;
    await expect(QuestionLogPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect /");
    expect((await Export.GET(new Request("https://hsacc.test/settings/question-log/export"))).status).toBe(403);
    signedIn = null;
    expect((await Export.GET(new Request("https://hsacc.test/settings/question-log/export"))).status).toBe(401);
    signedIn = owner;
    const ok = await Export.GET(new Request("https://hsacc.test/settings/question-log/export?days=1"));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toMatch(/text\/csv/);
    await expect(QuestionLogPage({ searchParams: Promise.resolve({}) })).resolves.toBeTruthy();
  });
});

describe("the question log", () => {
  it("keeps the question, the query with its filters, the time, the answer and the result", async () => {
    await ask("Rahul ko december me kitni sale hui");
    const t = await lastTurn();
    expect(t.heard).toBe("Rahul ko december me kitni sale hui");
    expect(t.reply).toMatch(/₹3,700/);
    expect(t).toMatchObject({ route: "rule", outcome: "answered", error: null, aiCalls: 0 });
    expect(t.ms).toBeGreaterThanOrEqual(t.queryMs!);
    expect(runsOf(t)).toEqual([expect.objectContaining({ op: "get_sales_list", type: "read", title: "Sale bills", ok: true, rows: 3, filters: expect.objectContaining({ customer: "Rahul", from: "2026-12-01", to: "2026-12-24" }) })]);
    expect(runsOf(t)[0].source).toMatch(/Voucher/);
  });

  it("a query that fails is logged as failed, with the reason, and the user gets an error", async () => {
    const spy = vi.spyOn(data, "listPurchases").mockRejectedValueOnce(new Error("connection lost"));
    await expect(ask("is mahine ki purchase")).rejects.toThrow();
    spy.mockRestore();
    const t = await lastTurn();
    expect(t).toMatchObject({ outcome: "error", error: "connection lost" });
    expect(runsOf(t)[0]).toMatchObject({ op: "get_purchases", ok: false, error: "connection lost" });
    expect((await ask("is mahine ki purchase")).reply).toMatch(/₹3,000/);
  });

  it("groups the same kind of question, and shows what isn't answered yet", async () => {
    for (const q of ["Rahul ka balance", "Ali Bhai ka balance", "ABC Suppliers ka balance", "aaj ki sale", "15 december ki sale", "mausam kaisa hai", "mausam kaisa hai"]) await ask(q);
    const a = await questionAnalysis({ days: 365 });
    expect(a.count).toMatchObject({ answered: 5, unanswered: 2, failed: 0 });
    expect(a.answeredPct).toBe(71);
    expect(a.wordings[0]).toMatchObject({ key: "{party} ka balance", count: 3, title: "Party balance" });
    expect(a.wordings.find((w) => w.title === "Sales total")).toMatchObject({ key: "sale {date}", count: 2 });
    expect(a.gaps).toEqual([expect.objectContaining({ key: "mausam kaisa hai", count: 2 })]);
    expect((await questionList({ days: 365, status: "unanswered" }, 1, 50)).total).toBe(2);
    expect((await questionList({ days: 365, q: "rahul" }, 1, 50)).rows[0]).toMatchObject({ user: "Owner", status: "answered" });
    expect((await usageSummary(365)).noAi).toBe(5);
  });

  it("the CSV has every column and can't run a formula in Excel", async () => {
    await ask('=HYPERLINK("http://x","y")');
    const csv = await questionCsv({ days: 365 });
    const lines = csv.split("\r\n");
    expect(lines[0]).toMatch(/Time \(India\),User,Typed \/ voice,Question,Query,Query type,Tables,Filters,Rows,Query ms,Total ms,Status,Error,Answer/);
    expect(csv).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
  });
});
