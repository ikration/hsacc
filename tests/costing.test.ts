import { describe, it, expect } from "vitest";
import { runProduct, salesFromInput, marginPct, markupPct, positionBefore } from "@/lib/costing";
import { D } from "@/lib/num";

const IN = (date: string, qty: number, value: number) => ({ date, kind: "IN" as const, qty: D(qty), value: D(value) });
const SALE = (date: string, qty: number, input: number, mode: "SALES" | "PROFIT" | "MARGIN_PCT" | "MARKUP_PCT" = "SALES", lineId = 1) =>
  ({ date, kind: "SALE" as const, qty: D(qty), input: D(input), mode, lineId });

describe("weighted average costing", () => {
  it("matches the owner's worked example", () => {
    const [d0, d1] = runProduct([IN("2026-11-24", 100, 1000), IN("2026-11-25", 50, 600), SALE("2026-11-25", 40, 600)]);
    expect(d0.closingQty.toString()).toBe("100");
    expect(d1.openingQty.toString()).toBe("100");
    expect(d1.openingValue.toString()).toBe("1000");
    expect(d1.avgCost.toString()).toBe("10.6667");
    expect(d1.costOfSales.toFixed(2)).toBe("426.67");
    expect(d1.profit.toFixed(2)).toBe("173.33");
    expect(d1.closingQty.toString()).toBe("110");
    expect(d1.closingValue.toFixed(2)).toBe("1173.33");
    expect(marginPct(d1.profit, d1.sales)!.toFixed(1)).toBe("28.9");
    expect(markupPct(d1.profit, d1.costOfSales)!.toFixed(1)).toBe("40.6");
  });

  it("carries closing into the next day's opening and re-averages", () => {
    const days = runProduct([IN("2026-11-01", 10, 100), SALE("2026-11-01", 5, 80), IN("2026-11-02", 5, 75)]);
    expect(days[1].openingQty.toString()).toBe("5");
    expect(days[1].openingValue.toFixed(2)).toBe("50.00");
    expect(days[1].avgCost.toString()).toBe("12.5"); // (50 + 75) / 10
  });

  it("supports all four entry methods without mixing margin and markup", () => {
    const cost = D("426.67");
    expect(salesFromInput("SALES", D(600), cost).toFixed(2)).toBe("600.00");
    expect(salesFromInput("PROFIT", D(100), cost).toFixed(2)).toBe("526.67");
    expect(salesFromInput("MARGIN_PCT", D(30), cost).toFixed(2)).toBe("609.53");
    expect(salesFromInput("MARKUP_PCT", D(30), cost).toFixed(2)).toBe("554.67");
    expect(() => salesFromInput("MARGIN_PCT", D(100), cost)).toThrow();
  });

  it("splits cost across retail and wholesale lines of the same product", () => {
    const [d] = runProduct([IN("2026-11-01", 100, 1000), SALE("2026-11-01", 10, 150, "SALES", 1), SALE("2026-11-01", 30, 20, "MARKUP_PCT", 2)]);
    expect(d.saleLines.map((l) => l.cost.toFixed(2))).toEqual(["100.00", "300.00"]);
    expect(d.saleLines[1].sales.toFixed(2)).toBe("360.00");
    expect(d.soldQty.toString()).toBe("40");
    expect(d.closingValue.toFixed(2)).toBe("600.00");
  });

  it("flags negative stock and costs it at the last known average", () => {
    const days = runProduct([IN("2026-11-01", 4, 300), SALE("2026-11-02", 6, 600)]);
    expect(days[1].closingQty.toString()).toBe("-2");
    expect(days[1].avgCost.toString()).toBe("75");
    expect(days[1].costOfSales.toFixed(2)).toBe("450.00");
  });

  it("costs pieces sold before any purchase at the next purchase rate, and corrects that sale", () => {
    // the owner's case: 3 sold first, then 16 + 17 bought @72, then 3 sold and 17 more bought @72
    const days = runProduct([
      SALE("2026-12-07", 3, 240),
      IN("2026-12-08", 16, 1152),
      IN("2026-12-08", 17, 1224),
      SALE("2026-12-09", 3, 240, "SALES", 2),
      IN("2026-12-09", 17, 1224),
    ]);
    const [d7, d8, d9] = days;
    expect(d7.costOfSales.toFixed(2)).toBe("216.00");
    expect(d7.saleLines[0].cost.toFixed(2)).toBe("216.00");
    expect(d7.profit.toFixed(2)).toBe("24.00");
    expect(d8.avgCost.toString()).toBe("72");
    expect(d9.avgCost.toString()).toBe("72");
    expect(d9.closingQty.toString()).toBe("44");
    expect(d9.closingValue.toFixed(2)).toBe("3168.00");
  });

  it("prices only the pieces that were short, and re-works sales typed as profit or markup", () => {
    const days = runProduct([IN("2026-11-01", 2, 0), SALE("2026-11-02", 5, 20, "MARKUP_PCT"), IN("2026-11-03", 10, 100)]);
    // 2 free pieces cost nothing; the 3 short pieces cost the purchase rate of 10
    expect(days[1].saleLines[0].cost.toFixed(2)).toBe("30.00");
    expect(days[1].saleLines[0].sales.toFixed(2)).toBe("36.00");
    expect(days[2].avgCost.toString()).toBe("10");
    expect(days[2].closingQty.toString()).toBe("7");
    expect(days[2].closingValue.toFixed(2)).toBe("70.00");
  });

  it("spreads a short sale over several smaller purchases", () => {
    const days = runProduct([SALE("2026-11-01", 5, 500), IN("2026-11-02", 2, 20), IN("2026-11-03", 10, 150)]);
    expect(days[0].costOfSales.toFixed(2)).toBe("65.00"); // 2 @10 + 3 @15
    expect(days[1].closingQty.toString()).toBe("-3");
    expect(days[2].avgCost.toString()).toBe("15");
    expect(days[2].closingValue.toFixed(2)).toBe("105.00");
  });

  it("values adjustments at average cost and empties to exactly zero", () => {
    const days = runProduct([IN("2026-11-01", 3, 100), { date: "2026-11-01", kind: "ADJ", qty: D(-3) }]);
    expect(days[0].closingQty.toString()).toBe("0");
    expect(days[0].closingValue.toString()).toBe("0");
  });

  it("does not drift over many days of rounding", () => {
    const evs = [IN("2026-01-01", 3, 10)];
    for (let i = 2; i <= 28; i++) {
      const d = `2026-01-${String(i).padStart(2, "0")}`;
      evs.push(IN(d, 3, 10) as never, SALE(d, 1, 5) as never);
    }
    const days = runProduct(evs as never);
    const last = days[days.length - 1];
    expect(last.closingQty.toString()).toBe(String(3 + 27 * 2));
    // total value in minus total cost out equals closing value exactly
    const totalIn = 10 * 28;
    const totalCost = days.reduce((a, d) => a.plus(d.costOfSales), D(0));
    expect(last.closingValue.toFixed(2)).toBe(D(totalIn).minus(totalCost).toFixed(2));
    expect(positionBefore(days, "2026-01-02").qty.toString()).toBe("3");
  });
});
