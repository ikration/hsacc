import { describe, it, expect } from "vitest";
import { similarity, reaction, judge, canTeach } from "@/lib/ai/quality";

// Comparing what was asked with what was answered, without AI: from what the user did next.
const at = (s: number) => new Date(Date.UTC(2026, 11, 6, 10, 0, s));
describe("answer quality", () => {
  it("sees the same question asked again in other words", () => {
    expect(similarity("Lunch Box ka hisaab batao", "lunch box ka poora hisaab dikhao yaar")).toBeGreaterThanOrEqual(0.6);
    expect(similarity("aaj ki sale", "Rahul ka balance")).toBe(0);
  });

  it("counts 'galat', a rephrase needing another answer, or a rephrase after nothing useful; not a change of details", () => {
    const prev = { heard: "Lunch Box ka hisaab batao", reply: "Lunch Box: kharida 0", intent: "get_stock_movement", outcome: "answered", at: at(0) };
    expect(reaction(prev, { heard: "galat hai", at: at(20) })).toMatch(/wrong/);
    expect(reaction(prev, { heard: "ye nahi pucha maine", at: at(20) })).toMatch(/wrong/);
    expect(reaction(prev, { heard: "Lunch Box ka poora hisaab dikhao", intent: "get_item", at: at(20) })).toMatch(/get_item instead of get_stock_movement/);
    // the same kind of answer with more detail ("aaj ki sale" → "aaj ki cash sale") is not a complaint
    expect(reaction({ heard: "aaj ki sale", intent: "get_sales_summary", outcome: "answered", at: at(0) }, { heard: "aaj ki cash sale", intent: "get_sales_summary", at: at(20) })).toBeNull();
    expect(reaction({ heard: "Rahul ka hisaab", reply: "Rahul nahi mila", intent: "get_balance", outcome: "answered", at: at(0) }, { heard: "Rahul ka pura hisaab", intent: "get_balance", at: at(20) })).toMatch(/didn't help/);
    // too late to be a reaction, or the answer to our own question
    expect(reaction(prev, { heard: "galat hai", at: at(400) })).toBeNull();
    expect(reaction(prev, { heard: "galat", route: "followup", at: at(10) })).toBeNull();
  });

  it("judges each answer", () => {
    const t = { heard: "x y z", reply: "ok", outcome: "answered", intent: "get_item", at: at(0) };
    expect(judge(t, null).quality).toBe("good");
    expect(judge({ ...t, outcome: "not_understood" }, null).quality).toBe("bad");
    expect(judge({ ...t, reply: "Koi entry nahi mili. (0)" }, null).quality).toBe("empty");
    expect(judge(t, { heard: "galat", at: at(5) }).quality).toBe("bad");
    // only a different kind of answer (or a useless first answer) may be taught to the first wording
    expect(canTeach(t, "get_stock")).toBe(true);
    expect(canTeach(t, "get_item")).toBe(false);
  });
});
