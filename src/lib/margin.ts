// Manual cost & margin on a sale line, and the totals of a sale. Pure functions on plain numbers
// (rounded to paise), shared by the sale entry screens and copied as-is into the Android app
// (mobile/src/margin.ts). Covered by tests/margin.test.ts.
//
//   Line sales total = Quantity × Selling price
//   Line cost total  = Quantity × Cost price
//   Line profit      = Line sales total − Line cost total
//   Profit margin %  = Line profit ÷ Line sales total × 100
//
// A line without a cost or margin typed is "Cost pending": its cost is never taken as zero, and it is
// left out of cost, profit and margin % (which are worked out on the lines that do have a cost).

/** Which of the three boxes was typed: cost price, profit, or margin % (on the selling price). */
export type CostBasis = "cost" | "profit" | "pct";
/** Cost and profit typed per unit (needs a quantity) or for the whole line. */
export type CostPer = "unit" | "line";
export type CostInput = { basis: CostBasis; value: string; per: CostPer };

export const EMPTY_COST: CostInput = { basis: "cost", value: "", per: "unit" };

export const r2 = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100;
const r4 = (x: number) => Math.round((x + Number.EPSILON) * 10000) / 10000;
const num = (s: string) => {
  const t = s.trim().replace(/,/g, "");
  if (t === "" || t === "." || t === "-") return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
};

/** True when a quantity makes "per unit" possible. */
export const hasQty = (qty: number | null | undefined): qty is number => typeof qty === "number" && Number.isFinite(qty) && qty > 0;

/**
 * Cost of the whole line from what was typed, or null when nothing (or nothing valid) was typed:
 * null means Cost pending, never zero.
 */
export function lineCost(sales: number, qty: number | null | undefined, c: CostInput): number | null {
  const v = num(c.value);
  if (v === null) return null;
  const unit = c.per === "unit" && hasQty(qty);
  switch (c.basis) {
    case "cost":
      return r2(unit ? qty! * v : v);
    case "profit":
      return r2(sales - (unit ? qty! * v : v));
    case "pct":
      return r2(sales * (1 - v / 100));
  }
}

export type LineFigures = { sales: number; cost: number | null; profit: number | null; marginPct: number | null; pending: boolean };

/** Profit and margin % of a line once its cost is known; a pending line has neither. */
export function lineFigures(sales: number, cost: number | null): LineFigures {
  const s = r2(sales);
  if (cost === null || !Number.isFinite(cost)) return { sales: s, cost: null, profit: null, marginPct: null, pending: true };
  const profit = r2(s - cost);
  return { sales: s, cost: r2(cost), profit, marginPct: s !== 0 ? Math.round((profit / s) * 1000) / 10 : null, pending: false };
}

/**
 * What to show in the three boxes for a line: the box being typed keeps the typed text, the other
 * two are worked out from it. Empty strings while the cost is pending.
 */
export function costBoxes(sales: number, qty: number | null | undefined, c: CostInput): { cost: string; profit: string; pct: string } {
  const cost = lineCost(sales, qty, c);
  if (cost === null) return { cost: c.basis === "cost" ? c.value : "", profit: c.basis === "profit" ? c.value : "", pct: c.basis === "pct" ? c.value : "" };
  const unit = c.per === "unit" && hasQty(qty);
  const per = (x: number) => String(unit ? r4(x / qty!) : r2(x));
  const profit = r2(sales - cost);
  return {
    cost: c.basis === "cost" ? c.value : per(cost),
    profit: c.basis === "profit" ? c.value : per(profit),
    pct: c.basis === "pct" ? c.value : sales ? String(Math.round((profit / sales) * 1000) / 10) : "",
  };
}

/** Switching per unit ↔ line total keeps the same cost: the typed amount is converted. */
export function switchPer(sales: number, qty: number | null | undefined, c: CostInput, per: CostPer): CostInput {
  if (per === c.per) return c;
  const cost = lineCost(sales, qty, c);
  if (cost === null || c.basis === "pct" || !hasQty(qty)) return { ...c, per };
  const amt = c.basis === "cost" ? cost : r2(sales - cost);
  return { ...c, per, value: String(per === "unit" ? r4(amt / qty) : r2(amt)) };
}

/** The boxes for a line saved earlier with this cost (cost per unit when it divides evenly). */
export function costInputFrom(cost: number | null, qty: number | null | undefined): CostInput {
  if (cost === null) return { ...EMPTY_COST, per: hasQty(qty) ? "unit" : "line" };
  if (hasQty(qty)) {
    const unit = r4(cost / qty);
    if (r2(unit * qty) === r2(cost)) return { basis: "cost", value: String(unit), per: "unit" };
  }
  return { basis: "cost", value: String(r2(cost)), per: "line" };
}

export type SaleTotals = {
  /** every line */
  totalSales: number;
  /** lines with a cost entered */
  costedSales: number;
  totalCost: number;
  profit: number;
  /** profit ÷ sales of the lines with a cost, null when none has one */
  marginPct: number | null;
  pendingSales: number;
  pendingLines: number;
  costedLines: number;
  /** every line has a cost: the profit is complete */
  complete: boolean;
};

/** Totals of a sale (or any set of lines). Cost, profit and margin come only from lines with a cost. */
export function saleTotals(lines: { sales: number; cost: number | null }[]): SaleTotals {
  let totalSales = 0, costedSales = 0, totalCost = 0, pendingSales = 0, pendingLines = 0, costedLines = 0;
  for (const l of lines) {
    totalSales += l.sales;
    if (l.cost === null || !Number.isFinite(l.cost)) {
      pendingSales += l.sales;
      pendingLines++;
    } else {
      costedSales += l.sales;
      totalCost += l.cost;
      costedLines++;
    }
  }
  const profit = r2(costedSales - totalCost);
  return {
    totalSales: r2(totalSales),
    costedSales: r2(costedSales),
    totalCost: r2(totalCost),
    profit,
    marginPct: costedLines && costedSales ? Math.round((profit / costedSales) * 1000) / 10 : null,
    pendingSales: r2(pendingSales),
    pendingLines,
    costedLines,
    complete: pendingLines === 0 && lines.length > 0,
  };
}
