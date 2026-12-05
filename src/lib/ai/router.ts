import "server-only";
// Fixed-pattern routing: common, predictable messages go straight to an operation, with no Gemini
// call at all ("today's sales", "cash kitna hai", "Rahul ka balance", "Commander bag stock", "haan
// save karo"), and so do short answers to the assistant's own question ("850 each", "cash", "2").
// Anything conversational, long or unclear returns null and goes to Gemini. Kept deliberately small:
// a pattern only fires when it is clearly a question (or a clear yes / no), never for an entry.
import { db } from "../db";
import { nameKey } from "../quick-add";
import { rank } from "./data";
import { PERIODS, type Lang, type Pending } from "./ops";

export type Routed = { op: string; params: Record<string, unknown>; lang: Lang };

const HINGLISH = /\b(aaj|kal|kitna|kitni|kitne|hai|hain|hua|hui|batao|bata|dikhao|ka|ki|ke|mein|me|kya|kaun|kaise|mahine|mahina|haan|nahi|karo|kar|do|diye|diya|liye|liya|wala|wale|bacha|bache|udhaar|udhar|paisa|paise|rupaye|abhi|kharcha|hisaab|hisab|maal)\b/;
export const langOf = (text: string): Lang => (/[ऀ-ॿ]/.test(text) || HINGLISH.test(text.toLowerCase()) ? "hi" : "en");

const clean = (t: string) =>
  t
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^\p{L}\p{N}'\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

// an entry being described (money or goods changing hands), which the rules never handle
const ENTRY = /\b(diye|diya|de diye|de diya|dedo|de do|liye|liya|le liye|add|create|record|entry|banao|bana do|jama|mil gaya|mila|mile|received from|paid to|bech diye|becha hai|kharida hai|sold to|bought from|return|wapas|cancel karo|delete)\b/;
const ASK = /\b(kitna|kitni|kitne|how much|how many|what|show|tell|check|batao|bata|bataiye|dikhao|dikha|list|total|report|summary|kya|status|balance|hisaab|hisab|kaisa)\b/;

function periodIn(t: string): string | undefined {
  if (/\b(yesterday|kal)\b/.test(t)) return "yesterday";
  if (/\b(last month|pichhle mahine|pichle mahine|pichhla mahina|pichla mahina|previous month)\b/.test(t)) return "last_month";
  if (/\b(this month|is mahine|is mahina|month|monthly|mahine|mahina)\b/.test(t)) return "this_month";
  if (/\b(this week|week|weekly|hafte|hafta|7 din|saat din)\b/.test(t)) return "this_week";
  return undefined;
}

// "yes", "haan", "ok save it", "haan save kar do", "theek hai confirm karo", "yes please"
const YES = /^(?:(?:yes|yeah|yep|ok|okay|haan|han|ha|haa|ji|haan ji|ji haan|theek hai|thik hai|sahi hai|bilkul|done|go ahead)\s*)?(?:please\s*)?(?:(?:save|confirm)(?: it| this| karo| kar do| kardo| kar dijiye| please)?|kar do|kardo|karo|kar dijiye)?(?:\s*please)?$/;
const NO = /^(no|nope|nahi|nahin|na|cancel|cancel karo|cancel kar do|rehne do|rahne do|mat karo|discard|hata do|chhodo|chodo|nahi chahiye)$/;
const HELLO = /^(hi|hello|hey|namaste|namaskar|salaam|salam|assalamualaikum|good morning|good evening|thanks|thank you|thankyou|shukriya|dhanyavad|help|what can you do)$/;

/** Common questions and yes / no, recognised without Gemini. Returns null when not confidently recognised. */
export async function route(text: string, ctx: { hasDraft: boolean; draftSensitive: boolean }): Promise<Routed | null> {
  const t = clean(text);
  if (!t || t.split(" ").length > 9) return null;
  const lang = langOf(text);

  if (ctx.hasDraft && t && YES.test(t) && !ctx.draftSensitive) return { op: "confirm_entry", params: {}, lang };
  if (ctx.hasDraft && NO.test(t)) return { op: "discard_entry", params: {}, lang };
  if (HELLO.test(t)) return { op: "chat", params: {}, lang };

  if (ENTRY.test(t)) return null;
  const period = periodIn(t);
  const p = period ? { period } : {};
  const question = ASK.test(t);
  if (!question && t.split(" ").length > 4) return null;

  // an entry number: "S-0012", "show P-3"
  const num = t.match(/^(?:show |check |open |dikhao )?([a-z]{1,3})[- ]?(\d{1,6})(?: dikhao| batao| details)?$/);
  if (num && /^(s|p|r|py|pay|e|sr|pr|t|de|adj|v)$/.test(num[1])) return { op: "get_entry", params: { number: `${num[1]}-${num[2].padStart(4, "0")}` }, lang };
  // numbers or "X ko …" without a question word are an entry being described ("2 bag becha", "Rahul ko 500"): Gemini
  if (!question && (/\d/.test(t) || /\bko\b/.test(t))) return null;

  // "Zubair bhai ka hisaab", "Rahul ki udhaar": a named party's account, not the shop's report or totals
  const whose = t.match(/(?:^|\s)([a-z][a-z.]*)(?: bhai| ji| saab| sahab| bhaiya)? (?:ka|ki|ke) (?:hisaab|hisab|khata|balance|baaki|baki|udhaar|udhar)\b/);
  if (whose && !/^(aaj|kal|parso|mahine|mahina|month|week|hafte|saal|year|dukaan|dukan|shop|total|sab|sabka|cash|bank|upi|is|us|mera|meri|apna)$/.test(whose[1])) {
    if (await partyExists(whose[1])) return { op: "get_party_balance", params: { party: whose[1] }, lang };
    return null; // Gemini reads the name; the resolver then says if no such party exists
  }

  if (/\b(stock value|stock ki value|maal ki value|inventory value|stock worth)\b/.test(t)) return { op: "get_stock_value", params: {}, lang };
  if (/\b(low stock|stock kam|kam stock|khatam|out of stock|reorder)\b/.test(t)) return { op: "get_stock", params: { low_only: true }, lang };
  if (/\b(report|hisaab|hisab|summary)\b/.test(t) && !/\b(sale|sales|purchase|profit)\b/.test(t)) return { op: "get_report", params: p, lang };
  if (/\b(profit|munafa|munaafa|fayda|faayda|margin)\b/.test(t)) return { op: "get_profit", params: p, lang };
  if (/\b(collection|collected|vasooli|wasooli|vasuli)\b/.test(t)) return { op: "get_collections", params: p, lang };
  if (/\b(expense|expenses|kharcha|kharche|kharch)\b/.test(t)) return { op: "get_money", params: { ...p, type: "expenses" }, lang };
  if (/\b(receivable|receivables|udhaar|udhar|baaki|baki|outstanding|pending payment|pending payments|dues|who owes|lena hai|lene hai)\b/.test(t) && !/\b(payable|dena)\b/.test(t)) return { op: "get_outstanding", params: { side: "receivable" }, lang };
  if (/\b(payable|payables|dena hai|dene hai|supplier dues)\b/.test(t)) return { op: "get_outstanding", params: { side: "payable" }, lang };

  // "cash kitna hai", "cash balance", "bank balance"
  const balance = /\b(balance|kitna|kitne|hai|in hand|bacha|available)\b/.test(t) || t.split(" ").length <= 2;
  if (/\b(cash|nakad|galla)\b/.test(t) && balance && !/\b(sale|sales|collection)\b/.test(t)) return { op: "get_cash_bank", params: { kind: "cash" }, lang };
  if (/\b(bank|upi|account balance|accounts)\b/.test(t) && balance && !/\b(sale|sales)\b/.test(t)) return { op: "get_cash_bank", params: { kind: /\b(bank|upi)\b/.test(t) ? "bank" : "all" }, lang };

  if (/\b(sale|sales|bikri|becha|bechi|sold|sell|selling)\b/.test(t)) {
    if (/\b(top|best|sabse zyada|most|zyada)\b/.test(t)) return { op: "get_top_selling", params: { ...p, by: "item" }, lang };
    return { op: "get_sales_summary", params: p, lang };
  }
  if (/\b(purchase|purchases|kharid|khareed|kharidi|kharida|bought)\b/.test(t)) return { op: "get_purchases", params: p, lang };

  // "<party> ka balance", "balance of <party>", "<party>'s balance"
  const pb = t.match(/^(?:show |check )?(.+?)(?:'s| ka| ki| ke)? (?:balance|hisaab|hisab|khata)(?: kitna hai| batao| kya hai| hai)?$/) ?? t.match(/^(?:balance|hisaab|khata) (?:of )?(.+)$/);
  if (pb) {
    const said = pb[1].replace(/^(show|check)\s+/, "").trim();
    if (said && !/^(cash|bank|upi|total|my|account)$/.test(said) && (await partyExists(said))) return { op: "get_party_balance", params: { party: said }, lang };
  }

  // "<item> stock", "stock of <item>", "<item> kitne bache", "check <item> stock"
  const st = t.match(/^(?:check |show )?(.+?)(?: ka| ki| ke)? stock(?: kitna hai| kitne hai| kitna| batao| hai| left)?$/) ?? t.match(/^(?:check )?stock (?:of |for )?(.+)$/) ?? t.match(/^(?:how many )?(.+?) (?:kitne|kitna|kitni) (?:bache|bacha|bachi|hai|hain|left)(?: hai| hain)?$/) ?? t.match(/^how many (.+?) (?:are )?left$/);
  if (st) {
    const said = st[1].trim();
    if (said && (await itemExists(said))) return { op: "get_stock", params: { item: said }, lang };
  }
  return null;
}

async function partyExists(said: string) {
  const all = await db.party.findMany({ where: { active: true, mergedIntoId: null }, select: { id: true, name: true } });
  return rank(all, said, 1).length > 0;
}
async function itemExists(said: string) {
  const all = await db.product.findMany({ where: { active: true }, select: { id: true, name: true } });
  return rank(all, said, 1).length > 0;
}

const PAY_WORDS: [RegExp, string][] = [
  [/\b(udhaar|udhar|credit|baad mein|later|khaate mein|khate mein)\b/, "credit"],
  [/\b(upi|gpay|google pay|phonepe|phone pe|paytm|online|qr)\b/, "upi"],
  [/\b(card)\b/, "card"],
  [/\b(bank|neft|rtgs|imps|transfer)\b/, "bank"],
  [/\b(cheque|check)\b/, "cheque"],
  [/\b(cash|nakad|nagad|cash mein)\b/, "cash"],
];
const amountIn = (t: string) => {
  const m = t.replace(/,/g, "").match(/(?:₹|rs\.?\s*)?(\d+(?:\.\d+)?)\s*(k|hazaar|hazar|thousand)?/);
  if (!m) return null;
  return Number(m[1]) * (m[2] ? 1000 : 1);
};

/**
 * A short answer to the assistant's own question completes the unfinished request without Gemini:
 * a number from a list ("2") or the name, the payment ("cash", "udhaar"), a price ("850 each"), an
 * amount ("5000"). Returns the completed params, or null when the answer needs Gemini.
 */
export function followUp(text: string, pending: Pending): Record<string, unknown> | null {
  const t = clean(text);
  if (!t || t.split(" ").length > 5) return null;
  const params = structuredClone(pending.params);

  if (pending.choose) {
    const { field, options } = pending.choose;
    const pick = /^\d$/.test(t) ? options[Number(t) - 1] : options.find((o) => nameKey(o.name) === nameKey(t)) ?? (rank(options, t, 2).length === 1 ? rank(options, t, 1)[0] : undefined);
    if (!pick) return null;
    const line = field.match(/^item:(\d+)$/);
    if (line) {
      const items = (params.items as Record<string, unknown>[] | undefined) ?? [];
      if (items[Number(line[1])]) items[Number(line[1])] = { ...items[Number(line[1])], item: pick.name, item_id: pick.id };
      params.items = items;
    } else params[field + "_id"] = pick.id;
    return params;
  }

  const missing = pending.missing ?? [];
  if (missing.length !== 1) return null;
  const want = missing[0];
  if (want === "payment" || want === "account") {
    const m = PAY_WORDS.find(([re]) => re.test(t));
    if (!m) return null;
    params.payment = m[1];
    return params;
  }
  if (want === "price" || want === "amount" || want === "paid_amount" || want === "sales") {
    if (/[a-z]{3,}/.test(t.replace(/\b(each|per|piece|pcs|rs|rupaye|rupees|rupee|ka|ki|ke|wala|hazaar|hazar|thousand|only|bas)\b/g, "").trim())) return null;
    const x = amountIn(t);
    if (x == null) return null;
    if (want === "price") {
      const items = ((params.items as Record<string, unknown>[] | undefined) ?? []).map((l) => (l.price == null || l.price === "" ? { ...l, price: x } : l));
      params.items = items;
    } else params[want] = x;
    return params;
  }
  return null;
}

export const PERIOD_NAMES = PERIODS;
