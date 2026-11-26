import Decimal from "decimal.js";

// All money and quantity maths goes through Decimal; never plain JS floats.
export { Decimal };
export type Num = Decimal;
export const D = (v: Decimal.Value | { toString(): string } | null | undefined): Decimal =>
  v === null || v === undefined || v === "" ? new Decimal(0) : new Decimal(v.toString());
export const ZERO = new Decimal(0);
export const money = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
export const qty3 = (d: Decimal) => d.toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
export const sum = (xs: Decimal[]) => xs.reduce((a, b) => a.plus(b), ZERO);

const CURRENCY_SYMBOL: Record<string, string> = { INR: "₹", AED: "AED " };

/** Indian digit grouping: 1,78,085.00 */
export function fmtMoney(v: Decimal.Value | { toString(): string }, opts: { currency?: string; decimals?: boolean } = {}) {
  const d = D(v);
  const neg = d.isNegative();
  const fixed = d.abs().toFixed(opts.decimals === false ? 0 : 2, Decimal.ROUND_HALF_UP);
  const [int, frac] = fixed.split(".");
  const last3 = int.slice(-3);
  const rest = int.slice(0, -3);
  const grouped = rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + last3 : last3;
  const sym = CURRENCY_SYMBOL[opts.currency ?? "INR"] ?? "";
  return (neg ? "-" : "") + sym + grouped + (frac ? "." + frac : "");
}

export function fmtQty(v: Decimal.Value | { toString(): string }) {
  const d = D(v);
  return d.isInteger() ? d.toFixed(0) : d.toDecimalPlaces(3).toString();
}

export function fmtPct(v: Decimal | null) {
  return v === null ? "–" : v.toFixed(1) + "%";
}
