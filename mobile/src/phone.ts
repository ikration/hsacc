// Mobile numbers of parties, in one format: "+91 98260-12345". India (+91) is the default country;
// another code can be typed. Used by the portal, its server and the Android app (mobile/src/phone.ts, a copy).

export const DEFAULT_CODE = "91";
// Codes looked for when a number is written without a gap after its country code ("+971501234567")
const CODES = ["971", "966", "965", "968", "973", "974", "977", "880", "91", "92", "94", "44", "61", "65", "60", "1"];

const digitsOf = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

/** Country code and number (digits only) of a typed or saved number. No code typed: +91. */
export function parsePhone(raw: string | null | undefined): { code: string; num: string } {
  const s = (raw ?? "").trim();
  const d = digitsOf(s);
  if (!s.startsWith("+")) {
    // 098260 12345 and 91 98260 12345 are the same Indian number as 98260 12345
    if (d.length === 11 && d[0] === "0") return { code: DEFAULT_CODE, num: d.slice(1) };
    if (d.length === 12 && d.startsWith(DEFAULT_CODE)) return { code: DEFAULT_CODE, num: d.slice(2) };
    return { code: DEFAULT_CODE, num: d };
  }
  const split = s.match(/^\+(\d{1,4})[\s\-(]/);
  const code = split?.[1] ?? CODES.find((c) => d.startsWith(c)) ?? d.slice(0, 2);
  const num = d.slice(code.length);
  return { code, num: code === DEFAULT_CODE && num.length === 11 && num[0] === "0" ? num.slice(1) : num };
}

/** The number part as it is shown: 98260-12345 for India, plain digits for other countries. */
export const showNum = (code: string, num: string) => (code === DEFAULT_CODE && num.length > 5 && num.length <= 10 ? `${num.slice(0, 5)}-${num.slice(5)}` : num);
/** Code and number put together ("" when no number is typed). */
export const joinPhone = (code: string, num: string) => (num ? `+${code || DEFAULT_CODE} ${showNum(code || DEFAULT_CODE, num)}` : "");

/** The number as it is saved: "+91 98260-12345". One that isn't complete is kept exactly as typed. */
export function formatPhone(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  const { code, num } = parsePhone(s);
  return code === DEFAULT_CODE ? (num.length === 10 ? joinPhone(code, num) : s) : num ? joinPhone(code, num) : s;
}

/** Why a typed number can't be saved ("" when it is fine or empty). */
export function phoneError(raw: string | null | undefined): string {
  const { code, num } = parsePhone(raw);
  if (!num) return "";
  if (code === DEFAULT_CODE ? num.length !== 10 : num.length < 5 || num.length > 14) return code === DEFAULT_CODE ? `A mobile number has 10 digits; ${num.length} typed.` : "Check the mobile number.";
  return "";
}

/** Number for WhatsApp links (country code and digits, no +), or null when it isn't a complete number. */
export function waNumber(raw: string | null | undefined): string | null {
  const { code, num } = parsePhone(raw);
  return num && !phoneError(raw) ? code + num : null;
}

/** Two typings of the same number ("98260 12345", "+91 98260-12345"). */
export const samePhone = (a: string | null | undefined, b: string | null | undefined) => (formatPhone(a) ?? "") === (formatPhone(b) ?? "");

/** True when what was typed in a search box is (part of) this phone number, whatever the spaces and dashes. */
export function phoneMatches(phone: string | null | undefined, q: string) {
  if (!/^[\d\s+\-()]+$/.test(q)) return false;
  const d = digitsOf(q);
  return d.length >= 3 && (digitsOf(phone).includes(d) || (d[0] === "0" && d.length >= 6 && digitsOf(phone).includes(d.slice(1))));
}

/** What the number box holds after typing or pasting `text` in it. */
export function typedPhone(code: string, text: string): { code: string; num: string } {
  if (text.trim().startsWith("+")) return parsePhone(text);
  const d = digitsOf(text);
  if (code !== DEFAULT_CODE) return { code, num: d.slice(0, 14) };
  return { code, num: d.length > 10 ? parsePhone(d).num.slice(0, 10) : d };
}
