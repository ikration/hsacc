import { describe, expect, it } from "vitest";
import { chatTable, hiddenRows, wantsAll } from "@/lib/ai/chat-table";

describe("chat tables", () => {
  const rows = Array.from({ length: 40 }, (_, i) => [`Item ${i + 1}`, `${i} pcs`]);

  it("sends every row, shows the first ten until the list is opened", () => {
    const t = chatTable("Stock (40 items)", [["Item"], ["Stock", true]], rows);
    expect(t.rows.length).toBe(40);
    expect(t.show).toBe(10);
    expect(t.more).toBeUndefined();
    expect(hiddenRows(t)).toBe(30);
  });

  it("a short list has nothing folded; rows past the cap are counted as not sent", () => {
    expect(chatTable("x", [["A"]], rows.slice(0, 6)).show).toBeUndefined();
    const big = Array.from({ length: 250 }, (_, i) => [String(i)]);
    const t = chatTable("x", [["A"]], big, 250);
    expect(t.rows.length).toBe(200);
    expect(t.more).toBe(50);
    expect(hiddenRows(t)).toBe(240);
  });

  it("knows when the whole list is wanted", () => {
    for (const s of ["show all 40 itemz", "sab dikhao", "poori list", "saare items ka stock", "full list"]) expect(wantsAll(s)).toBe(true);
    for (const s of ["stock", "total sales", "top 5 items", "payables"]) expect(wantsAll(s)).toBe(false);
  });
});
