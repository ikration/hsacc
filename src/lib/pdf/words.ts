// Rupees in words, Indian style (lakh, crore): "Rupees Twelve Thousand Five Hundred and Fifty Paise Only".
import { D, type Decimal } from "../num";

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function upTo99(n: number) {
  return n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : "");
}
function upTo999(n: number) {
  const h = Math.floor(n / 100), r = n % 100;
  return [h ? ONES[h] + " Hundred" : "", r ? upTo99(r) : ""].filter(Boolean).join(" ");
}

function intWords(n: number): string {
  if (n === 0) return "Zero";
  const parts: string[] = [];
  const crore = Math.floor(n / 1e7);
  n %= 1e7;
  const lakh = Math.floor(n / 1e5);
  n %= 1e5;
  const thousand = Math.floor(n / 1e3);
  n %= 1e3;
  if (crore) parts.push(intWords(crore) + " Crore");
  if (lakh) parts.push(upTo99(lakh) + " Lakh");
  if (thousand) parts.push(upTo99(thousand) + " Thousand");
  if (n) parts.push(upTo999(n));
  return parts.join(" ");
}

export function rupeesInWords(v: Decimal) {
  const d = D(v).abs().toDecimalPlaces(2);
  const rupees = d.floor().toNumber();
  const paise = d.minus(d.floor()).times(100).round().toNumber();
  return `Rupees ${intWords(rupees)}${paise ? ` and ${upTo99(paise)} Paise` : ""} Only`;
}
