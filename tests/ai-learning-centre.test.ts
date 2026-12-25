import { describe, it, expect, vi, beforeAll } from "vitest";

// The AI Learning Centre end to end on the throwaway test database: query definitions are checked
// against the datasets (no SQL), run on the shop's entries through the app's own calculations, proposed
// in the background only when they find something, activated by the owner after a test run, and then
// used by Shop Agent for matching questions without Gemini. Gemini is scripted (never called for real).
type U = { id: number; name: string; username: string; role: "OWNER" | "STAFF" | "VIEWER" };
const owner: U = { id: 1, name: "Owner", username: "owner", role: "OWNER" };
let signedIn: U = owner;
vi.mock("@/lib/auth", () => ({
  requireUser: async () => signedIn,
  requireEditor: async () => signedIn,
  requireOwner: async () => {
    if (signedIn.role !== "OWNER") throw new Error("Only the owner can do this.");
    return signedIn;
  },
  getUser: async () => signedIn,
}));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error("redirect " + u); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import type { Part } from "@google/genai";
import { db } from "@/lib/db";
import { todayStr, addDays } from "@/lib/dates";
import { setTestModel } from "@/lib/ai/gemini";
import { checkSpec, runSpec, describeSpec } from "@/lib/ai/query-engine";
import { CATALOG, runCentre, activateSuggestion, noteInstruction } from "@/lib/ai/learning-centre";
import { createSale, createPurchase, createMoney } from "@/lib/mobile-vouchers";
import { activateSuggestionAction, rejectSuggestionAction, saveQueryEditAction, setQueryActiveAction, addKnowledgeAction } from "@/lib/ai-centre-actions";
import { resetDb } from "./reset";
import * as Assistant from "@/app/api/mobile/assistant/route";

const key = () => crypto.randomUUID();
const post = (body: unknown) => new Request("https://hsacc.test/api/mobile/assistant", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: "https://localhost" } });
async function turn(text: string, conv = "conv-centre-000000001") {
  const r = await Assistant.POST(post({ conversationId: conv, text, history: [] }), { params: Promise.resolve({}) } as never);
  return { status: r.status, body: await r.json() };
}
let calls = 0;
function script(...steps: Part[][]) {
  let i = 0;
  calls = 0;
  setTestModel(async () => {
    calls++;
    const step = steps[i++];
    if (!step) throw new Error("Gemini was called but the test expected no call");
    return { content: { role: "model", parts: step }, usage: { prompt: 500, output: 50, thinking: 0, cached: 0 } };
  });
}
const ids: Record<string, number> = {};

beforeAll(async () => {
  await resetDb();
  await db.setting.create({ data: { key: "aiEnabled", value: "1" } }); // the AI switch is off unless the owner turns it on
  await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
  await db.setting.create({ data: { key: "aiDailyLimit", value: "1000" } });
  const bags = await db.productGroup.create({ data: { name: "Bags" } });
  const filters = await db.productGroup.create({ data: { name: "Filters" } });
  const cash = await db.account.create({ data: { name: "Cash", type: "CASH" } });
  ids.cash = cash.id;
  for (const [name, g] of [["Commander Bag", bags.id], ["Lunch Box", bags.id], ["Filter Sada Medium", filters.id], ["Old Stock Item", filters.id]] as const) ids[name] = (await db.product.create({ data: { name, groupId: g } })).id;
  ids.Rahul = (await db.party.create({ data: { name: "Rahul Traders", type: "CUSTOMER" } })).id;
  ids.Zubair = (await db.party.create({ data: { name: "Zubair Supplies", type: "SUPPLIER" } })).id;
  const t = todayStr(), old = addDays(t, -80);
  // stock in: bought 80 days ago; the old item never sells
  await createPurchase({ clientKey: key(), date: old, partyId: ids.Zubair, paid: 0, lines: [{ productId: ids["Commander Bag"], qty: 20, rate: 500 }, { productId: ids["Lunch Box"], qty: 30, rate: 100 }, { productId: ids["Filter Sada Medium"], qty: 10, rate: 50 }, { productId: ids["Old Stock Item"], qty: 5, rate: 200 }] });
  // sales today with costs entered: Commander bag on credit to Rahul, Lunch box walk-in
  await createSale(owner, { clientKey: key(), date: t, channel: "WHOLESALE", partyId: ids.Rahul, received: 0, lines: [{ productId: ids["Commander Bag"], qty: 4, rate: 850, cost: 2000 }] });
  await createSale(owner, { clientKey: key(), date: t, channel: "RETAIL", received: 300, accountId: cash.id, lines: [{ productId: ids["Lunch Box"], qty: 2, rate: 150, cost: 200 }] });
  // the filter sold 70 days ago (slow stock)
  await createSale(owner, { clientKey: key(), date: addDays(t, -70), channel: "RETAIL", received: 60, accountId: cash.id, lines: [{ productId: ids["Filter Sada Medium"], qty: 1, rate: 60, cost: 50 }] });
  await createMoney({ clientKey: key(), date: addDays(t, -40), type: "RECEIPT", partyId: ids.Rahul, amount: 100, accountId: cash.id });
});

describe("AI Learning Centre", () => {
  it("checks every definition against the datasets: no unknown dataset, field, operator or unlimited result", () => {
    expect(checkSpec({ dataset: "vouchers_raw" }).ok).toBe(false);
    expect(checkSpec({ dataset: "items", filters: [{ field: "password", op: "eq", value: "x" }] }).ok).toBe(false);
    expect(checkSpec({ dataset: "items", filters: [{ field: "item", op: "gt", value: 5 }] }).ok).toBe(false); // > on a text field
    expect(checkSpec({ dataset: "items", limit: 100000 }).ok).toBe(false);
    expect(checkSpec({ dataset: "items", groupBy: ["group"], metrics: [{ fn: "drop", field: "stock_value", as: "x" }] }).ok).toBe(false);
    const ok = checkSpec({ dataset: "items", filters: [{ field: "stock_qty", op: "gt", value: 0 }], sort: [{ field: "stock_value", dir: "desc" }], limit: 5 });
    expect(ok.ok).toBe(true);
    expect(ok.checks.map((c) => c.name)).toContain("Read-only");
    for (const t of CATALOG) expect(checkSpec(t.spec).ok, t.key).toBe(true);
  });

  it("runs on the shop's real entries with the app's own figures", async () => {
    const stock = await runSpec(checkSpec({ dataset: "items", columns: ["item", "stock_qty", "days_since_sold"], sort: [{ field: "item", dir: "asc" }] }).spec!);
    const row = (name: string) => stock.rows.find((r) => r[0] === name)!;
    expect(row("Commander Bag")[1]).toBe(16);
    expect(row("Lunch Box")[1]).toBe(28);
    expect(row("Filter Sada Medium")[2]).toBe(70);
    expect(row("Old Stock Item")[2]).toBeNull();
    const owed = await runSpec(checkSpec(CATALOG.find((c) => c.key === "parties_outstanding")!.spec).spec!);
    expect(owed.rows[0][0]).toBe("Rahul Traders");
    expect(owed.rows[0][1]).toBe(3300); // 3400 sold on credit − 100 received
    const profit = await runSpec(checkSpec(CATALOG.find((c) => c.key === "profit_period")!.spec).spec!, { period: "today" });
    expect(profit.rows[0]).toEqual([3700, 3700, 1500, 40.5]); // sales, with cost, profit, margin %
    expect(describeSpec(checkSpec(CATALOG[1].spec).spec!)).toMatch(/^From Items/);
  });

  it("proposes useful queries in the background from the shop's data, and asks Gemini only about unanswered questions", async () => {
    // a question Shop Agent couldn't answer
    script([{ functionCall: { name: "act", args: { op: "clarify", lang: "en", question: "Which report?" } } }]);
    await turn("which supplier gave me the most items last quarter please");
    script([
      {
        functionCall: {
          name: "propose_queries",
          args: { items: [{ question: "which supplier gave me the most items last quarter please", title: "Purchase quantity by supplier", description: "Quantity bought from each supplier.", spec_json: JSON.stringify({ dataset: "purchases", period: "last_90_days", groupBy: ["supplier"], metrics: [{ fn: "sum", field: "qty", as: "qty", label: "Qty" }], sort: [{ field: "qty", dir: "desc" }], limit: 10 }), phrases: ["kis supplier se sabse zyada maal aaya"] }, { question: "bad one", title: "Bad", spec_json: JSON.stringify({ dataset: "Voucher", sql: "DELETE FROM Voucher" }) }] },
        },
      },
    ]);
    process.env.GEMINI_API_KEY ||= "test-key";
    const r = await runCentre({ force: true });
    expect(r).not.toBeNull();
    expect(r!.created).toBeGreaterThan(0);
    expect(r!.fromQuestions).toBe(1); // the bad proposal failed its checks and was dropped
    const all = await db.aiQuerySuggestion.findMany();
    const dead = all.find((s) => s.title === "Items with stock not sold in 60 days")!;
    expect(dead).toMatchObject({ status: "pending", source: "data" });
    expect(dead.why).toMatch(/haven't sold in 60\+ days/);
    expect(JSON.stringify(dead.sample)).toContain("Filter Sada Medium");
    const fromQ = all.find((s) => s.source === "questions")!;
    expect(fromQ.title).toBe("Purchase quantity by supplier");
    expect(JSON.stringify(fromQ.sample)).toContain("Zubair Supplies");
    // a second pass never proposes the same query twice
    const before = await db.aiQuerySuggestion.count();
    script();
    await runCentre({ force: true });
    const dupes = await db.aiQuerySuggestion.groupBy({ by: ["dedupeKey"], _count: true });
    expect(dupes.every((d) => d._count === 1)).toBe(true);
    expect(await db.aiQuerySuggestion.count()).toBeGreaterThanOrEqual(before);
    expect(await db.aiQueryLog.count({ where: { kind: "generate", ok: false } })).toBeGreaterThan(0); // the bad proposal is logged
  });

  it("Approve & Activate checks, tests on real data, saves, and Shop Agent then answers matching questions without Gemini", async () => {
    const s = await db.aiQuerySuggestion.findFirstOrThrow({ where: { title: "Items with stock not sold in 60 days" } });
    const r = await activateSuggestionAction(s.id);
    expect(r.ok).toBe(true);
    expect(r.review!.checks.every((c) => c.ok)).toBe(true);
    expect(r.review!.checks.map((c) => c.name)).toEqual(expect.arrayContaining(["Uses an existing dataset", "Every field exists in the dataset", "Test run on the shop's data", "Permissions"]));
    const q = await db.aiQuery.findFirstOrThrow({ where: { suggestionId: s.id } });
    expect(q).toMatchObject({ active: true, uses: 0 });
    expect(await db.auditLog.count({ where: { entity: "ai-query", summary: { contains: "query activated" } } })).toBe(1);
    await expect(activateSuggestion(s.id, owner as never)).rejects.toThrow(/already decided/);

    script(); // no Gemini
    const a = await turn("kaun sa maal nahi bik raha", "conv-centre-ask-000001");
    expect(a.body.route).toBe("query");
    expect(a.body.reply).toMatch(/Items with stock not sold in 60 days/);
    expect(a.body.reply).toMatch(/Filter Sada Medium/);
    expect(calls).toBe(0);
    const used = await db.aiQuery.findUniqueOrThrow({ where: { id: q.id } });
    expect(used.uses).toBe(1);
    expect(used.lastRunAt).not.toBeNull();
    expect(await db.aiQueryLog.count({ where: { queryId: q.id, kind: "agent", ok: true } })).toBe(1);

    // Gemini can also pick it by key for other wordings
    script([{ functionCall: { name: "act", args: { op: "approved_report", lang: "en", key: q.key } } }]);
    const b = await turn("show me stuff gathering dust on the shelves", "conv-centre-ask-000002");
    expect(b.body.reply).toMatch(/Filter Sada Medium/);

    // deactivated: not used any more
    const fd = new FormData();
    fd.set("id", String(q.id));
    fd.set("active", "0");
    expect((await setQueryActiveAction(undefined, fd))?.ok).toMatch(/Deactivated/);
    script([{ functionCall: { name: "act", args: { op: "clarify", lang: "hi", question: "Kya chahiye?" } } }]);
    expect((await turn("kaun sa maal nahi bik raha", "conv-centre-ask-000003")).body.route).toBe("rule"); // the app's own list answers it
  });

  it("a query with a name: edited, checked again, activated, and filled from the question", async () => {
    const s = await db.aiQuerySuggestion.findFirstOrThrow({ where: { status: "pending", source: "questions" } });
    // an invalid edit is refused with the reason, and nothing is saved
    const bad = await saveQueryEditAction("suggestion", s.id, { title: "Xyz", description: "", phrases: "", spec: '{"dataset":"purchases","filters":[{"field":"cost_secret","op":"eq","value":1}]}' });
    expect(bad.ok).toBe(false);
    expect(bad.message).toMatch(/cost_secret/);
    const good = await saveQueryEditAction("suggestion", s.id, {
      title: "Items bought from a supplier",
      description: "What was bought from one supplier.",
      phrases: "{party} se kya kya maal aaya\nwhat did we buy from {party}",
      spec: JSON.stringify({ dataset: "purchases", period: "last_365_days", params: ["party"], filters: [{ field: "supplier", op: "eq", value: "{party}" }], groupBy: ["item"], metrics: [{ fn: "sum", field: "qty", as: "qty", label: "Qty" }], sort: [{ field: "qty", dir: "desc" }], limit: 10 }),
    });
    expect(good.ok).toBe(true);
    expect(good.review!.checks.find((c) => c.name === "Test run on the shop's data")!.detail).toMatch(/tested with party = /);
    expect((await activateSuggestionAction(s.id)).ok).toBe(true);
    script();
    const a = await turn("what did we buy from Zubair Supplies", "conv-centre-ask-000004");
    expect(a.body.route).toBe("query");
    expect(a.body.reply).toMatch(/Items bought from a supplier — Zubair Supplies/);
    expect(a.body.reply).toMatch(/• Lunch Box: Qty 30/);
    // the apps show a compact table: the name and the figures, no more than four columns
    expect(a.body.table.head).toMatch(/^Items bought from a supplier — Zubair Supplies/);
    expect(a.body.table.columns[0].label).toBe("Item");
    expect(a.body.table.columns.length).toBeLessThanOrEqual(4);
    expect(a.body.table.rows[0]).toContain("Lunch Box");
    expect(a.body.brief).toBe(a.body.table.head);
    expect(a.body.speak).toBe(a.body.table.head);
  });

  it("rejects suggestions for good, and keeps knowledge the owner approves", async () => {
    const s = await db.aiQuerySuggestion.findFirstOrThrow({ where: { status: "pending" } });
    expect((await rejectSuggestionAction(s.id)).ok).toBe(true);
    expect((await db.aiQuerySuggestion.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("rejected");
    await runCentre({ force: true });
    expect(await db.aiQuerySuggestion.count({ where: { dedupeKey: s.dedupeKey } })).toBe(1); // not proposed again

    const t = await db.aiTurn.findFirstOrThrow();
    await noteInstruction("yaad rakhna wholesale sale hamesha alag dikhana", t.id, owner as never);
    expect(await db.aiKnowledge.findFirstOrThrow({ where: { source: "chat" } })).toMatchObject({ status: "pending" });
    const fd = new FormData();
    fd.set("text", "Retail means walk-in customers without a party name");
    expect((await addKnowledgeAction(undefined, fd))?.ok).toMatch(/Saved/);
    // approved knowledge goes to Gemini with the question (only then)
    let sent = "";
    setTestModel(async (req) => {
      sent = JSON.stringify(req.contents);
      return { content: { role: "model", parts: [{ functionCall: { name: "act", args: { op: "clarify", lang: "en", question: "?" } } }] } };
    });
    await turn("tell me something interesting about my shop today", "conv-centre-ask-000005");
    expect(sent).toContain("Retail means walk-in customers");
    expect(sent).not.toContain("wholesale sale hamesha alag"); // still pending
  });

  it("only the owner can review or activate", async () => {
    signedIn = { id: 1, name: "Staff", username: "s", role: "STAFF" };
    const s = await db.aiQuerySuggestion.findFirst({ where: { status: "pending" } });
    const r = await activateSuggestionAction(s?.id ?? 1);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/owner/i);
    signedIn = owner;
  });
});
