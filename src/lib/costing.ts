// Weighted average costing, recalculated per product per day.
// Pure functions: no database access, fully unit-tested.
//
//   Average cost  = (Opening value + Purchase value) / (Opening qty + Purchase qty)
//   Closing qty   = Opening qty + Purchased qty + Adjustment qty - Sold qty
//   Cost of sales = Sold qty x Average cost
//   Closing value = Opening value + Purchase value + Adjustment value - Cost of sales
//
// Selling before buying: pieces sold while there is no stock and no earlier cost get their cost from
// the next purchase (its rate), and that earlier sale's cost and profit are corrected. Without this
// they would count as free, and the next purchase's value would be spread over fewer pieces, pushing
// the average cost up (e.g. 3 sold first, then 50 bought @72 showed an average of 76.60, not 72).

import { D, Decimal, ZERO, money, sum } from "./num";

export type InputModeT = "SALES" | "PROFIT" | "MARGIN_PCT" | "MARKUP_PCT";

export type StockEvent =
  | { date: string; kind: "IN"; qty: Decimal; value: Decimal } // purchase or opening stock
  | { date: string; kind: "ADJ"; qty: Decimal } // stock adjustment / count difference, valued at average cost
  // src "S": a line of the (older) daily closing; "V": a line of a sale invoice / retail sale entry
  | { date: string; kind: "SALE"; qty: Decimal; lineId: number; src?: "S" | "V"; mode: InputModeT; input: Decimal };

export type SaleCalc = { lineId: number; src: "S" | "V"; qty: Decimal; cost: Decimal; sales: Decimal; profit: Decimal };

export type ProductDay = {
  date: string;
  openingQty: Decimal;
  openingValue: Decimal;
  inQty: Decimal;
  inValue: Decimal;
  avgCost: Decimal; // 4 decimals
  adjQty: Decimal;
  adjValue: Decimal;
  soldQty: Decimal;
  costOfSales: Decimal;
  sales: Decimal;
  profit: Decimal;
  closingQty: Decimal;
  closingValue: Decimal;
  saleLines: SaleCalc[];
};

/** Sales amount from what the user typed, given the cost of the goods sold on that line. */
export function salesFromInput(mode: InputModeT, input: Decimal, cost: Decimal): Decimal {
  switch (mode) {
    case "SALES":
      return money(input);
    case "PROFIT":
      return money(cost.plus(input));
    case "MARGIN_PCT": {
      // gross margin is a share of the selling price: sales = cost / (1 - m)
      const m = input.div(100);
      if (m.gte(1)) throw new Error("Margin % must be below 100");
      return money(cost.div(new Decimal(1).minus(m)));
    }
    case "MARKUP_PCT":
      // markup is a share of cost: sales = cost x (1 + k)
      return money(cost.times(new Decimal(1).plus(input.div(100))));
  }
}

export const marginPct = (profit: Decimal, sales: Decimal) => (sales.isZero() ? null : profit.div(sales).times(100));
export const markupPct = (profit: Decimal, cost: Decimal) => (cost.isZero() ? null : profit.div(cost).times(100));

export type StartState = { qty: Decimal; value: Decimal; lastAvg: Decimal };

/** Runs all events of one product in date order and returns one row per date that has events.
 *  `start` lets a recalculation begin part-way through history (from the last stored day). */
export function runProduct(events: StockEvent[], start?: StartState): ProductDay[] {
  const byDate = new Map<string, StockEvent[]>();
  for (const e of events) {
    const list = byDate.get(e.date) ?? [];
    list.push(e);
    byDate.set(e.date, list);
  }
  const dates = [...byDate.keys()].sort();
  const out: ProductDay[] = [];
  let q = start?.qty ?? ZERO;
  let v = start?.value ?? ZERO;
  let lastAvg = start?.lastAvg ?? ZERO;
  // pieces sold below zero before any cost was known, waiting for the next purchase's rate
  const pending: { day: ProductDay; line: SaleCalc; mode: InputModeT; input: Decimal; qty: Decimal }[] = [];

  for (const date of dates) {
    const evs = byDate.get(date)!;
    const ins = evs.filter((e) => e.kind === "IN") as Extract<StockEvent, { kind: "IN" }>[];
    const adjs = evs.filter((e) => e.kind === "ADJ") as Extract<StockEvent, { kind: "ADJ" }>[];
    const sales = evs.filter((e) => e.kind === "SALE") as Extract<StockEvent, { kind: "SALE" }>[];

    const inQty = sum(ins.map((e) => e.qty));
    const inValue = sum(ins.map((e) => e.value));

    // a purchase after selling below zero: the missing pieces cost the purchase rate
    if (pending.length && inQty.gt(0)) {
      const rate = inValue.div(inQty);
      let left = Decimal.min(inQty, sum(pending.map((x) => x.qty)));
      let added = ZERO;
      while (left.gt(0) && pending.length) {
        const x = pending[0];
        const u = Decimal.min(left, x.qty);
        const add = money(u.times(rate));
        const oldSales = x.line.sales;
        x.line.cost = x.line.cost.plus(add);
        x.line.sales = salesFromInput(x.mode, x.input, x.line.cost);
        x.line.profit = x.line.sales.minus(x.line.cost);
        x.day.costOfSales = x.day.costOfSales.plus(add);
        x.day.sales = x.day.sales.plus(x.line.sales.minus(oldSales));
        x.day.profit = x.day.sales.minus(x.day.costOfSales);
        added = added.plus(add);
        left = left.minus(u);
        x.qty = x.qty.minus(u);
        if (x.qty.lte(0)) pending.shift();
      }
      // the stock below zero is now valued at that cost (it was carried at zero)
      v = v.minus(added);
    }
    const availQty = q.plus(inQty);
    const availValue = v.plus(inValue);

    let avg: Decimal;
    if (availQty.gt(0) && availValue.gte(0)) avg = availValue.div(availQty);
    else if (inQty.gt(0)) avg = inValue.div(inQty);
    else avg = lastAvg;
    avg = avg.toDecimalPlaces(4, Decimal.ROUND_HALF_UP);

    const adjQty = sum(adjs.map((e) => e.qty));
    const adjValue = money(adjQty.times(avg));

    const saleLines: SaleCalc[] = sales.map((s) => {
      const cost = money(s.qty.times(avg));
      const salesAmt = salesFromInput(s.mode, s.input, cost);
      return { lineId: s.lineId, src: s.src ?? "S", qty: s.qty, cost, sales: salesAmt, profit: salesAmt.minus(cost) };
    });
    const soldQty = sum(sales.map((s) => s.qty));
    const costOfSales = sum(saleLines.map((l) => l.cost));
    const salesTotal = sum(saleLines.map((l) => l.sales));

    const closingQty = availQty.plus(adjQty).minus(soldQty);
    // Closing value by subtraction so rounding never drifts; an empty shelf is worth exactly zero.
    let closingValue = availValue.plus(adjValue).minus(costOfSales);
    if (closingQty.isZero()) closingValue = ZERO;

    const day: ProductDay = {
      date,
      openingQty: q,
      openingValue: v,
      inQty,
      inValue,
      avgCost: avg,
      adjQty,
      adjValue,
      soldQty,
      costOfSales,
      sales: salesTotal,
      profit: salesTotal.minus(costOfSales),
      closingQty,
      closingValue,
      saleLines,
    };
    out.push(day);
    // sold below zero with no cost known yet: the next purchase prices these pieces (last lines first)
    if (avg.isZero()) {
      let short = Decimal.max(ZERO, soldQty.minus(Decimal.max(ZERO, availQty.plus(adjQty))));
      for (let i = saleLines.length - 1; i >= 0 && short.gt(0); i--) {
        const u = Decimal.min(short, saleLines[i].qty);
        if (u.lte(0)) continue;
        pending.unshift({ day, line: saleLines[i], mode: sales[i].mode, input: sales[i].input, qty: u });
        short = short.minus(u);
      }
    }
    q = closingQty;
    v = closingValue;
    if (!avg.isZero()) lastAvg = avg;
  }
  return out;
}

/** Position of a product at the start of `date` (i.e. after all earlier days). */
export function positionBefore(days: ProductDay[], date: string) {
  let last: ProductDay | undefined;
  for (const d of days) {
    if (d.date < date) last = d;
    else break;
  }
  const lastAvg = [...days].reverse().find((d) => d.date < date && !d.avgCost.isZero())?.avgCost ?? ZERO;
  return { qty: last?.closingQty ?? ZERO, value: last?.closingValue ?? ZERO, avgCost: lastAvg };
}

/** Position at the end of `date` (inclusive). */
export function positionAt(days: ProductDay[], date: string) {
  let last: ProductDay | undefined;
  for (const d of days) {
    if (d.date <= date) last = d;
    else break;
  }
  return { qty: last?.closingQty ?? ZERO, value: last?.closingValue ?? ZERO, avgCost: last?.avgCost ?? ZERO };
}

export const dec = D;
