import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { costBoxes, costInputFrom, lineCost, lineFigures, saleTotals, switchPer, EMPTY_COST, type CostInput } from "@/lib/margin";

const ci = (basis: CostInput["basis"], value: string, per: CostInput["per"] = "unit"): CostInput => ({ basis, value, per });

describe("manual cost & margin: one line", () => {
  // 10 pcs × ₹50 = ₹500 sales
  const sales = 500, qty = 10;

  it("Option A: cost price per unit gives cost, profit and margin %", () => {
    const cost = lineCost(sales, qty, ci("cost", "40"));
    expect(cost).toBe(400); // 10 × 40
    expect(lineFigures(sales, cost)).toEqual({ sales: 500, cost: 400, profit: 100, marginPct: 20, pending: false });
  });

  it("Option B: profit per unit or for the whole line gives the cost", () => {
    expect(lineCost(sales, qty, ci("profit", "12"))).toBe(380); // 500 − 10 × 12
    expect(lineCost(sales, qty, ci("profit", "120", "line"))).toBe(380); // 500 − 120
    expect(lineFigures(sales, 380)).toMatchObject({ profit: 120, marginPct: 24 });
  });

  it("margin % is on the selling price", () => {
    expect(lineCost(sales, qty, ci("pct", "25"))).toBe(375);
    expect(lineFigures(sales, 375).marginPct).toBe(25);
  });

  it("cost for the whole line when there is no quantity", () => {
    expect(lineCost(800, null, ci("cost", "650"))).toBe(650);
    expect(lineCost(800, null, ci("profit", "150"))).toBe(650); // "per unit" without a quantity means the line
  });

  it("nothing typed is Cost pending: never zero cost, never 100% profit", () => {
    expect(lineCost(sales, qty, EMPTY_COST)).toBeNull();
    expect(lineCost(sales, qty, ci("cost", "  "))).toBeNull();
    expect(lineCost(sales, qty, ci("cost", "abc"))).toBeNull();
    expect(lineFigures(sales, null)).toEqual({ sales: 500, cost: null, profit: null, marginPct: null, pending: true });
  });

  it("a cost of zero typed on purpose is a real cost (free goods)", () => {
    expect(lineFigures(sales, lineCost(sales, qty, ci("cost", "0")))).toMatchObject({ cost: 0, profit: 500, marginPct: 100, pending: false });
  });

  it("selling below cost shows a loss", () => {
    expect(lineFigures(sales, lineCost(sales, qty, ci("cost", "55")))).toMatchObject({ cost: 550, profit: -50, marginPct: -10 });
  });

  it("rounds to paise", () => {
    // 3 × ₹33.33 = ₹99.99 sales, cost ₹21.111 per unit → ₹63.33
    expect(lineCost(99.99, 3, ci("cost", "21.111"))).toBe(63.33);
    expect(lineFigures(99.99, 63.33)).toMatchObject({ profit: 36.66, marginPct: 36.7 });
  });

  it("the boxes fill each other in from the one typed", () => {
    expect(costBoxes(sales, qty, ci("cost", "40"))).toEqual({ cost: "40", profit: "10", pct: "20" });
    expect(costBoxes(sales, qty, ci("profit", "120", "line"))).toEqual({ cost: "380", profit: "120", pct: "24" });
    expect(costBoxes(sales, qty, ci("pct", "25"))).toEqual({ cost: "37.5", profit: "12.5", pct: "25" });
    expect(costBoxes(sales, qty, ci("cost", ""))).toEqual({ cost: "", profit: "", pct: "" });
  });

  it("switching per unit / line total keeps the same cost", () => {
    const line = switchPer(sales, qty, ci("cost", "40"), "line");
    expect(line).toEqual(ci("cost", "400", "line"));
    expect(lineCost(sales, qty, line)).toBe(400);
    expect(switchPer(sales, qty, line, "unit")).toEqual(ci("cost", "40", "unit"));
    expect(switchPer(sales, qty, ci("profit", "12"), "line")).toEqual(ci("profit", "120", "line"));
  });

  it("a saved cost opens as cost per unit when it divides evenly, else as the line total", () => {
    expect(costInputFrom(400, 10)).toEqual(ci("cost", "40", "unit"));
    expect(costInputFrom(100, 3)).toEqual(ci("cost", "33.3333", "unit"));
    expect(lineCost(100, 3, costInputFrom(100, 3))).toBe(100); // opens and saves back unchanged
    expect(costInputFrom(100, 3000)).toEqual(ci("cost", "100", "line"));
    expect(costInputFrom(650, null)).toEqual(ci("cost", "650", "line"));
    expect(lineCost(500, 10, costInputFrom(null, 10))).toBeNull();
  });
});

describe("manual cost & margin: sale totals", () => {
  it("adds up only the lines with a cost; pending lines are kept apart", () => {
    const t = saleTotals([
      { sales: 500, cost: 400 },
      { sales: 300, cost: 240 },
      { sales: 200, cost: null },
    ]);
    expect(t).toEqual({ totalSales: 1000, costedSales: 800, totalCost: 640, profit: 160, marginPct: 20, pendingSales: 200, pendingLines: 1, costedLines: 2, complete: false });
  });

  it("all lines costed: profit complete", () => {
    expect(saleTotals([{ sales: 500, cost: 400 }])).toMatchObject({ profit: 100, marginPct: 20, complete: true });
  });

  it("no line costed: no profit and no margin, not 100%", () => {
    expect(saleTotals([{ sales: 500, cost: null }, { sales: 100, cost: null }])).toMatchObject({ totalSales: 600, totalCost: 0, profit: 0, marginPct: null, pendingSales: 600, costedLines: 0, complete: false });
  });

  it("the app keeps an identical copy of the calculations", () => {
    const body = (p: string) => readFileSync(p, "utf8").split("\n").filter((l) => !l.startsWith("//")).join("\n").trim();
    expect(body("mobile/src/margin.ts")).toBe(body("src/lib/margin.ts"));
  });
});
