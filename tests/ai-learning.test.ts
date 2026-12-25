import { describe, it, expect, vi, beforeAll } from "vitest";

// Shop Agent learning end to end on the throwaway test database, with Gemini scripted: messages are
// logged in order with their outcome; a learning run (at most every 15 days, one at a time) turns
// repeated Gemini wordings into validated suggestions; an approved phrase then answers without Gemini,
// and can be switched off and rolled back.
type U = { id: number; name: string; username: string; role: "OWNER" | "STAFF" | "VIEWER" };
const owner: U = { id: 1, name: "Owner", username: "owner", role: "OWNER" };
vi.mock("@/lib/auth", () => ({
  requireUser: async () => owner,
  requireEditor: async () => owner,
  requireOwner: async () => owner,
  getUser: async () => owner,
}));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error("redirect " + u); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import type { Part } from "@google/genai";
import { db } from "@/lib/db";
import { setTestModel } from "@/lib/ai/gemini";
import { runLearning, approveSuggestion, rejectSuggestion, setCommandActive, learningStats, learningStatus, templatize } from "@/lib/ai/learning";
import { redact } from "@/lib/ai/assistant";
import { registryChanged } from "@/lib/ai/registry";
import { resetDb } from "./reset";
import * as Assistant from "@/app/api/mobile/assistant/route";

const post = (body: unknown) => new Request("https://hsacc.test/api/mobile/assistant", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: "https://localhost" } });
async function turn(text: string, conv = "conv-learn-000000001") {
  const r = await Assistant.POST(post({ conversationId: conv, text, history: [] }), { params: Promise.resolve({}) } as never);
  return { status: r.status, body: await r.json() };
}
const fc = (op: string, args: Record<string, unknown> = {}): Part => ({ functionCall: { name: "act", args: { op, lang: "hi", ...args } } });
let calls = 0;
/** Gemini answers with these, in order; with none left, a call fails the test. */
function script(...steps: Part[][]) {
  let i = 0;
  calls = 0;
  setTestModel(async () => {
    calls++;
    const step = steps[i++];
    if (!step) throw new Error("Gemini was called but the test expected no call");
    return { content: { role: "model", parts: step }, usage: { prompt: 1000, output: 20, thinking: 30, cached: 0 } };
  });
}
const DAY = 86400000;

beforeAll(async () => {
  await resetDb();
  await db.setting.create({ data: { key: "aiEnabled", value: "1" } }); // the AI switch is off unless the owner turns it on
  await db.user.create({ data: { id: 1, name: "Owner", username: "owner", passwordHash: "x", role: "OWNER" } });
  const g = await db.productGroup.create({ data: { name: "Bags" } });
  await db.account.create({ data: { name: "Cash", type: "CASH" } });
  await db.product.createMany({ data: [{ name: "Commander Bag", groupId: g.id }, { name: "Lunch Box", groupId: g.id }] });
  await db.party.create({ data: { name: "Rahul", type: "CUSTOMER" } });
  await db.setting.create({ data: { key: "aiDailyLimit", value: "1000" } });
  // the review flow is tested first; learning straight away is tested at the end
  await db.setting.create({ data: { key: "aiInstantLearn", value: "0" } });
});

describe("Shop Agent learning", () => {
  it("turns a message into a reusable phrase only when it is safe to", () => {
    expect(templatize("Commander bag ka maal godown mein kitna pada hai", { item: "Commander bag" })).toEqual({ pattern: "{item} ka maal godown mein kitna pada hai", fixed: {} });
    expect(templatize("aaj ki bikri kitni rahi", { period: "today" })).toEqual({ pattern: "aaj ki bikri kitni rahi", fixed: { period: "today" } });
    expect(templatize("Rahul se 500 aaye kya", { party: "Rahul", amount: 500 })).toEqual({ pattern: "{party} se {amount} aaye kya", fixed: {} });
    expect(templatize("kal se parso tak ki sale", { from: "2026-12-01", to: "2026-12-02" })).toBeNull(); // dates: not generalised
    expect(templatize("Commandr bag ka maal", { item: "Commander Bag" })).toBeNull(); // Gemini's spelling differs from what was said
    expect(templatize("2 bag ka hisaab", { item: "bag" })).toBeNull(); // a number the operation didn't use
  });

  it("logs each message in order with its outcome, and never stores credentials", async () => {
    script([fc("clarify", { question: "Kya chahiye?" })]);
    await turn("woh wala kaam kar do mera password is hunter22", "conv-learn-seq-00001");
    script();
    await turn("cash kitna hai", "conv-learn-seq-00001");
    const t = await db.aiTurn.findMany({ where: { conversationId: "conv-learn-seq-00001" }, orderBy: { id: "asc" } });
    expect(t.map((x) => x.seq)).toEqual([1, 2]);
    expect(t.map((x) => x.outcome)).toEqual(["not_understood", "answered"]);
    expect(t[0].heard).toContain("password is [removed]");
    expect(t[0].heard).not.toContain("hunter22");
    expect(redact("key AIzaSyA1234567890abcdefghijklmnop")).toBe("key [key removed]");
  });

  it("with a 15-day gap set: runs at most every 15 days, one at a time, and proposes validated phrases for repeated Gemini wordings", async () => {
    await db.setting.create({ data: { key: "aiLearnGapDays", value: "15" } });
    // the same kind of question three times, each needing Gemini
    script([fc("get_stock", { item: "Commander bag" })], [fc("get_stock", { item: "Lunch Box" })], [fc("get_stock", { item: "Commander Bag" })], [fc("clarify", { question: "Kya?" })], [fc("clarify", { question: "Kya?" })]);
    for (const m of ["Commander bag ka maal godown mein kitna pada hai", "Lunch Box ka maal godown mein kitna pada hai", "commander bag ka maal godown mein kitna pada hai", "woh wala kaam kar do", "Woh wala kaam kar do!"]) expect((await turn(m)).body.route).toBe("ai");

    // another run is said to be going on: refused
    const busy = await db.aiLearnRun.create({ data: { cycleKey: "x", lock: "running", startedById: 1 } });
    expect(await runLearning(owner as never)).toMatchObject({ ok: false, reason: "running" });
    // a run stuck for over 15 minutes is closed as failed, so a retry works
    await db.aiLearnRun.update({ where: { id: busy.id }, data: { startedAt: new Date(Date.now() - 20 * 60000) } });

    const r = await runLearning(owner as never);
    expect(r.ok).toBe(true);
    expect((await db.aiLearnRun.findUniqueOrThrow({ where: { id: busy.id } })).status).toBe("failed");
    const run = await db.aiLearnRun.findFirstOrThrow({ where: { status: "success" } });
    expect(run.analysed).toBeGreaterThanOrEqual(6);
    expect(run.nextEligibleAt!.getTime() - run.finishedAt!.getTime()).toBe(15 * DAY);

    const sug = await db.aiSuggestion.findFirstOrThrow({ where: { kind: "command", op: "get_stock" } });
    expect(sug.pattern).toBe("{item} ka maal godown mein kitna pada hai");
    expect(sug.count).toBe(3);
    expect((sug.validation as { ok: boolean }).ok).toBe(true);
    // asked twice and never understood: shown as needing a code change, never approvable
    const code = await db.aiSuggestion.findFirstOrThrow({ where: { kind: "needs_code" } });
    expect(code.pattern).toBe("woh wala kaam kar do");
    await expect(approveSuggestion(code.id, owner as never)).rejects.toThrow(/code change/);

    // clicking again before 15 days: refused on the server, with the date
    const again = await runLearning(owner as never);
    expect(again.ok ? "" : again.message).toMatch(/next learning run is allowed from/i);
    expect(await db.aiLearnRun.count({ where: { status: "success" } })).toBe(1);
    expect((await learningStatus()).due).toBe(false);
    expect((await learningStatus(new Date(Date.now() + 16 * DAY))).due).toBe(true);
  });

  it("an approved phrase answers without Gemini, only for real names, and can be switched off and rolled back", async () => {
    const sug = await db.aiSuggestion.findFirstOrThrow({ where: { kind: "command", op: "get_stock" } });
    const cmd = await approveSuggestion(sug.id, owner as never);
    expect(cmd).toMatchObject({ pattern: "{item} ka maal godown mein kitna pada hai", op: "get_stock", version: 1, active: true });
    expect(await db.auditLog.count({ where: { entity: "ai-command" } })).toBe(1);

    script();
    const a = await turn("Lunch box ka maal godown mein kitna pada hai");
    expect(a.body.route).toBe("learned");
    expect(a.body.reply).toMatch(/^Lunch Box: 0 pcs/);
    expect(calls).toBe(0);
    // a name the books don't have is not forced through the phrase
    script([fc("clarify", { question: "Kaun sa item?" })]);
    expect((await turn("Zubair ka maal godown mein kitna pada hai")).body.route).toBe("ai");

    await setCommandActive(cmd.id, false, owner as never);
    script([fc("get_stock", { item: "Lunch box" })]);
    expect((await turn("Lunch box ka maal godown mein kitna pada hai")).body.route).toBe("ai");
    await setCommandActive(cmd.id, true, owner as never);
    script();
    expect((await turn("Lunch box ka maal godown mein kitna pada hai")).body.route).toBe("learned");

    const s = await learningStats();
    expect(s.measured.learnedMessages).toBe(2);
    expect(s.measured.costAvoided).toBeGreaterThan(0);
    expect(s.current.learned).toBe(2);
    await expect(rejectSuggestion(sug.id, owner as never)).rejects.toThrow(/already decided/);
  });

  it("the next run analyses only new messages and doesn't repeat decided suggestions", async () => {
    const first = await db.aiLearnRun.findFirstOrThrow({ where: { status: "success" } });
    script([fc("get_stock", { item: "Commander Bag" })]);
    await turn("Commander Bag ka maal godown mein kitna pada hai");
    const r = await runLearning(owner as never, new Date(Date.now() + 16 * DAY));
    expect(r.ok).toBe(true);
    const second = await db.aiLearnRun.findFirstOrThrow({ where: { status: "success" }, orderBy: { id: "desc" } });
    expect(second.fromTurnId).toBe(first.toTurnId);
    expect(second.analysed).toBe(await db.aiTurn.count({ where: { id: { gt: first.toTurnId } } }));
    expect(await db.aiSuggestion.count({ where: { kind: "command", pattern: "{item} ka maal godown mein kitna pada hai" } })).toBe(1);
    expect((await db.aiLearnPattern.findFirstOrThrow({ where: { pattern: "{item} ka maal godown mein kitna pada hai" } })).total).toBeGreaterThanOrEqual(4);
  });

  it("with no gap (the default for now) it can run again at once, but only when there are new messages", async () => {
    await db.setting.update({ where: { key: "aiLearnGapDays" }, data: { value: "0" } });
    expect((await learningStatus()).due).toBe(true);
    const none = await runLearning(owner as never);
    expect(none.ok ? "" : none.message).toMatch(/no new messages/);
    script();
    await turn("cash kitna hai");
    expect((await runLearning(owner as never)).ok).toBe(true);
    const again = await runLearning(owner as never);
    expect(again.ok ? "" : again.message).toMatch(/no new messages/);
    // the setting itself defaults to 0 when not set
    await db.setting.delete({ where: { key: "aiLearnGapDays" } });
    expect((await learningStatus()).gap).toBe(0);
  });

  it("learns straight away: a question Gemini understood is answered without AI the next time, for any real item", async () => {
    await db.setting.update({ where: { key: "aiInstantLearn" }, data: { value: "1" } });
    script([fc("get_item", { item: "Commander Bag" })]);
    const first = await turn("Commander Bag ki poori jaankari dikhao");
    expect(first.body.route).toBe("ai");
    const cmd = await db.aiCommand.findFirstOrThrow({ where: { pattern: "{item} ki poori jaankari dikhao" } });
    expect(cmd).toMatchObject({ op: "get_item", source: "auto", active: true });
    expect(await db.auditLog.count({ where: { summary: { contains: "learned a phrase" } } })).toBe(1);
    script(); // no Gemini from here
    const again = await turn("Lunch Box ki poori jaankari dikhao");
    expect(again.body.route).toBe("learned");
    expect(again.body.reply).toMatch(/^Lunch Box/);
    // a name that isn't a real record doesn't go through the learned phrase
    script([fc("clarify", { question: "Kaun sa?" })]);
    expect((await turn("Zubair ki poori jaankari dikhao")).body.route).toBe("ai");
    // entries are never learned straight away
    script([fc("record_expense", { category: "Rent", amount: 500, payment: "cash" })]);
    await turn("rent wala 500 ka bill cash me bhar diya");
    expect(await db.aiCommand.count({ where: { op: "record_expense" } })).toBe(0);
  });

  it("a wrong learned answer followed by a rephrase that worked teaches the first wording the right answer", async () => {
    const old = await db.aiCommand.create({ data: { pattern: "{item} ka lekha jokha batao", op: "get_stock_movement", source: "auto", createdById: 1 } });
    registryChanged();
    script();
    const a = await turn("Lunch Box ka lekha jokha batao", "conv-quality-fix-0001");
    expect(a.body.route).toBe("learned");
    script([fc("get_item", { item: "Lunch Box" })]);
    const b = await turn("Lunch Box ka poora lekha jokha dikhao yaar", "conv-quality-fix-0001");
    expect(b.body.route).toBe("ai");
    const first = await db.aiTurn.findFirstOrThrow({ where: { conversationId: "conv-quality-fix-0001" }, orderBy: { id: "asc" } });
    expect(first.quality).toBe("bad");
    expect(first.qualityWhy).toMatch(/get_item instead of get_stock_movement/);
    expect(first.tools).toEqual([expect.objectContaining({ name: "get_stock_movement", command: old.id })]);
    expect(await db.aiCommand.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({ bad: 1, active: false });
    const fixed = await db.aiCommand.findFirstOrThrow({ where: { pattern: "{item} ka lekha jokha batao", active: true } });
    expect(fixed).toMatchObject({ op: "get_item", source: "corrected", version: 2 });
    expect(await db.auditLog.count({ where: { summary: { contains: "corrected a phrase" } } })).toBe(1);
    script(); // the corrected wording now gets the right answer without Gemini, for any real item
    const c = await turn("Commander Bag ka lekha jokha batao", "conv-quality-fix-0002");
    expect(c.body.route).toBe("learned");
    expect(c.body.reply).toMatch(/^Commander Bag \(Bags\)/);
  });

  it("a learned phrase the user says is wrong twice switches itself off", async () => {
    const cmd = await db.aiCommand.create({ data: { pattern: "{item} ki kundli chahiye", op: "get_stock_movement", source: "auto", createdById: 1 } });
    registryChanged();
    for (const [i, complaint] of ["galat hai bhai", "maine ye nahi pucha"].entries()) {
      const conv = `conv-quality-bad-000${i}`;
      script();
      expect((await turn("Lunch Box ki kundli chahiye", conv)).body.route).toBe("learned");
      script([fc("clarify", { question: "Kya chahiye?" })]);
      await turn(complaint, conv);
    }
    expect(await db.aiCommand.findUniqueOrThrow({ where: { id: cmd.id } })).toMatchObject({ bad: 2, active: false });
    expect(await db.auditLog.count({ where: { summary: { contains: "switched off after 2 wrong answers" } } })).toBe(1);
    script([fc("clarify", { question: "Kaun si report?" })]);
    expect((await turn("Lunch Box ki kundli chahiye", "conv-quality-bad-0009")).body.route).toBe("ai");
  });

  it("the analysis judges every answer and proposes the fix when learning straight away is off", async () => {
    await db.setting.update({ where: { key: "aiInstantLearn" }, data: { value: "0" } });
    script([fc("get_stock", { item: "Commander Bag" })]);
    await turn("Commander Bag ka khata kholo", "conv-quality-run-0001");
    script([fc("get_stock_movement", { item: "Commander Bag" })]);
    await turn("Commander Bag ka khata dikhao na", "conv-quality-run-0001");
    expect(await db.aiCommand.count({ where: { pattern: "{item} ka khata kholo" } })).toBe(0); // nothing changed straight away
    const r = await runLearning(owner as never);
    expect(r.ok).toBe(true);
    const run = await db.aiLearnRun.findFirstOrThrow({ where: { status: "success" }, orderBy: { id: "desc" } });
    const sum = run.summary as { quality: { good: number; bad: number }; badAnswers: { heard: string; next: string }[]; corrections: { said: string; op: string; saved: boolean }[] };
    expect(sum.quality.bad).toBeGreaterThanOrEqual(1);
    expect(sum.badAnswers.some((x) => x.heard === "Commander Bag ka khata kholo" && x.next === "Commander Bag ka khata dikhao na")).toBe(true);
    expect(sum.corrections).toContainEqual(expect.objectContaining({ said: "Commander Bag ka khata kholo", op: "get_stock_movement", saved: false }));
    const sug = await db.aiSuggestion.findFirstOrThrow({ where: { pattern: "{item} ka khata kholo", op: "get_stock_movement" } });
    expect(sug).toMatchObject({ status: "pending", kind: "command" });
    expect(sug.reason).toMatch(/Answered wrongly/);
    expect(await db.aiTurn.count({ where: { conversationId: "conv-quality-run-0001", quality: { not: null } } })).toBe(2);
    await approveSuggestion(sug.id, owner as never);
    script();
    expect((await turn("Lunch Box ka khata kholo", "conv-quality-run-0002")).body.route).toBe("learned");
  });

  it("analyses thousands of messages in a few seconds (well inside the portal's time limit)", async () => {
    const items = ["Commander Bag", "Lunch Box"];
    const rows = Array.from({ length: 3000 }, (_, i) => {
      const item = items[i % 2];
      const words = ["kitna pada hai", "ka stock dikhao", "ka rate batao", "kitne bache", "ki jaankari"][i % 5];
      return { userId: 1, conversationId: `conv-bulk-${String(i % 400).padStart(12, "0")}`, input: "text", heard: `${item} ${words} ${["", "bhai", "zara"][i % 3]}`.trim(), reply: "ok", route: i % 4 ? "ai" : "rule", intent: "get_stock", tools: [{ name: "get_stock", args: { item } }], outcome: "answered", seq: 1, aiCalls: i % 4 ? 1 : 0 };
    });
    await db.aiTurn.createMany({ data: rows });
    const t0 = Date.now();
    const r = await runLearning(owner as never);
    expect(r.ok).toBe(true);
    expect(Date.now() - t0).toBeLessThan(8000);
    const run = await db.aiLearnRun.findFirstOrThrow({ where: { status: "success" }, orderBy: { id: "desc" } });
    expect(run.analysed).toBeGreaterThanOrEqual(3000);
  });
});
