import "server-only";
// Fixed-pattern routing: common, predictable messages go straight to an operation, with no Gemini
// call at all ("today's sales", "cash kitna hai", "Rahul ka balance", "Commander bag stock", "haan
// save karo"), and so do short answers to the assistant's own question ("850 each", "cash", "2").
// Anything conversational, long or unclear returns null and goes to Gemini. Kept deliberately small:
// a pattern only fires when it is clearly a question (or a clear yes / no), never for an entry.
import { db } from "../db";
import { nameKey } from "../quick-add";
import { rank } from "./data";
import { fuzzyScore } from "./match";
import { aliasExists } from "./alias";
import { PERIODS, type Lang, type Pending } from "./ops";

export type Routed = { op: string; params: Record<string, unknown>; lang: Lang };

const HINGLISH = /\b(aaj|kal|kitna|kitni|kitne|hai|hain|hua|hui|batao|bata|dikhao|ka|ki|ke|mein|me|kya|kaun|kaise|mahine|mahina|haan|nahi|karo|kar|do|diye|diya|liye|liya|wala|wale|bacha|bache|udhaar|udhar|paisa|paise|rupaye|abhi|kharcha|hisaab|hisab|maal)\b/;
export const langOf = (text: string): Lang => (/[ऀ-ॿ]/.test(text) || HINGLISH.test(text.toLowerCase()) ? "hi" : "en");

export const clean = (t: string) =>
  t
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^\p{L}\p{N}'\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

// an entry being described (money or goods changing hands), which the rules never handle
const ENTRY = /\b(diye|diya|de diye|de diya|dedo|de do|liye|liya|le liye|add|create|record|entry|banao|bana do|jama|mil gaya|mila|mile|received from|paid to|bech diye|becha hai|kharida hai|sold to|bought from|return|wapas|cancel karo|delete)\b/;
const ASK = /\b(kitna|kitni|kitne|how much|how many|what|show|tell|check|batao|bata|bataiye|dikhao|dikha|list|total|report|summary|kya|status|balance|hisaab|hisab|kaisa|kaun|kaunsa|konsa|kon|which|who)\b/;

// Every word the shop-wide rules below understand. A shop-wide rule ("sale kitni", "kharcha", "udhaar")
// only answers when the message has no other words: "Rahul ko kitni sale hui" or "chai ka kharcha" carry
// a name the shop-wide total would ignore, so they go to the party / item rules or to Gemini instead.
const KNOWN = new Set(
  (
    "kitna kitni kitne how much many what whats is are was were the a an hai hain hua hui huye hue huwa tha thi the batao bata bataiye bataye btao dikhao dikha dikhaye dikhaiye do de dena show tell me check give list total kya kaun kaunsa konsa kon sa which who whose " +
    "aaj today today's kal yesterday parso is this us mahine mahina month monthly week weekly hafte hafta last pichhle pichle pichhla pichla previous din saat 7 abhi ab tak till now so far current " +
    "please bhai ji zara jara sir yaar poora pura puri poori sab saara sara sare saare all overall dukaan dukan shop ka ki ke ko se ne mein me main in of for on my mera meri mere hamara hamari apna apni kul aur and or " +
    "report hisaab hisab summary profit munafa munaafa fayda faayda margin collection collected vasooli wasooli vasuli expense expenses kharcha kharche kharch " +
    "receivable receivables udhaar udhar baaki baki outstanding pending payment payments dues owes owe lena lene leni dene payable payables supplier suppliers customer customers grahak party parties " +
    "cash nakad galla bank upi balance hand bacha bache available accounts account top best sabse zyada jyada most receipts receipt jama received mila mile aaya aaye paisa paise rupaye " +
    "sale sales bikri becha bechi beche sold sell selling bika bike biki purchase purchases kharid khareed kharidi kharida bought stock value maal inventory worth low kam khatam out reorder item items " +
    "raha rahe rahi ho gaya gaye gayi wala wale wali kitno diya diye bheja bheje liya liye " +
    "date dates day days daily wise datewise daywise date-wise day-wise roz rozana har each per by tarikh tareekh din-wise usme usmein isme ismein jisme jismein unme out recived recieved recevied pendng paid unpaid credit along with"
  ).split(" "),
);
const covered = (s: string) => !!s && s.split(" ").every((w) => KNOWN.has(w));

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
  if (!t || t.split(" ").length > 16) return null;
  const lang = langOf(text);

  if (ctx.hasDraft && t && YES.test(t) && !ctx.draftSensitive) return { op: "confirm_entry", params: {}, lang };
  if (ctx.hasDraft && NO.test(t)) return { op: "discard_entry", params: {}, lang };
  if (HELLO.test(t)) return { op: "chat", params: {}, lang };

  // simple typed entries ("Rahul ko 2 Commander bag 850 cash diye"): prepared for Confirm, like any entry
  const en = await entryRoute(t);
  if (en) return { ...en, lang };
  const period = periodIn(t);
  const p = period ? { period } : {};
  const question = ASK.test(t);

  // "<party> ko kitni sale hui", "Zubair ne kitna diya", "Rahul se kitna lena hai": one party's figures
  if ((question || t.split(" ").length <= 5) && !/\d/.test(t)) {
    const named = await namedQuestion(t, p);
    if (named) return { ...named, lang };
  }

  // a longer shop-wide sales question ("total sales date wise, out of which how much received and pending")
  if (covered(t) && /\b(sale|sales|bikri)\b/.test(t) && (DAY_WISE.test(t) || SPLIT.test(t))) {
    const r = shopWideRule(t, p);
    if (r) return { ...r, lang };
  }
  if (ENTRY.test(t) || t.split(" ").length > 9) return null;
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

  const shopWide = covered(t);
  if (shopWide) {
    const r = shopWideRule(t, p);
    if (r) return { ...r, lang };
  }
  // "<item> ka rate", "price of <item>": one item's details
  const pr = t.match(/^(?:what is the |check )?(?:price|rate) of (.+)$/) ?? t.match(/^(.+?) (?:ka|ki|ke) (?:rate|price|daam|dam|bhav|kimat|keemat)(?: kya hai| kitna hai| batao| hai)?$/);
  if (pr && (await itemNamed(pr[1]))) return { op: "get_item", params: { item: pr[1] }, lang };
  // "<party> ka number", "phone of <party>": find the party
  const ph = t.match(/^(.+?) (?:ka|ki|ke) (?:number|phone|mobile|contact|no)(?: kya hai| batao| hai| do)?$/) ?? t.match(/^(?:phone|mobile|contact|number) (?:number )?of (.+)$/);
  if (ph && (await partyNamed(ph[1]))) return { op: "search_party", params: { query: ph[1] }, lang };
  // "<item> kitna bika", "<item> ki movement", "how many <item> sold": one item's movement
  const mv = t.match(/^(?:aaj |kal |is mahine |is hafte )?(.+?) (?:kitna|kitne|kitni) (?:bika|bike|biki|beche|becha|bechi|sold)(?: aaj| kal| is mahine| is hafte| this month| this week| today)?$/) ?? t.match(/^how many (.+?) (?:were |did we )?(?:sold|sell)(?: today| yesterday| this week| this month)?$/) ?? t.match(/^(.+?) (?:ki|ka) (?:movement|aana jaana|in out)(?: aaj| is mahine| is hafte)?$/);
  if (mv && (await itemNamed(mv[1]))) return { op: "get_stock_movement", params: { item: mv[1], ...p }, lang };
  // "aaj ke bills", "sales list", "<party> ke bills": the sales themselves
  const bills = t.match(/^(?:show |aaj ke |kal ke |is mahine ke )?(?:(.+?) (?:ke|ki|ka) )?(?:bills|bill list|sale list|sales list|sale entries|sales entries|invoices)(?: dikhao| batao| today| aaj| kal)?$/) ?? t.match(/^(?:list of sales|sales bills|bills of)(?: (.+))?$/);
  if (bills) {
    const who = bills[1] && !/^(aaj|kal|is mahine|today|yesterday|this month|all|sab)$/.test(bills[1]) ? bills[1] : undefined;
    if (!who) return { op: "get_sales_list", params: p, lang };
    if (await partyNamed(who)) return { op: "get_sales_list", params: { ...p, customer: who }, lang };
  }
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
    // not a name when it holds another question's words ("filter pe profit kitna hai")
    const other = /\b(profit|munafa|sale|sales|bikri|kharcha|expense|udhaar|udhar|balance|hisaab|hisab|report|collection|purchase|payment|rate|price|paisa|cash|bank|upi)\b/.test(said);
    if (said && ((await itemNamed(said)) || (!other && (await itemExists(said))))) return { op: "get_stock", params: { item: said }, lang };
  }
  // just an item's name ("filter sada med"): its details (stock, rates)
  if (t.split(" ").length <= 5 && !/\d/.test(t) && (await itemNamed(t))) return { op: "get_item", params: { item: t }, lang };
  return null;
}


/** "date wise", "day wise", "roz ki", "har din": a list of days */
export const DAY_WISE = /\b(date ?-?wise|day ?-?wise|din ?-?wise|daily|rozana|roz ki|har din|each day|per day|day by day|tarikh wise|tareekh wise|by date|by day)\b/;
/** received / pending of sales: "kitna mila kitna baaki", "received and pending", "paid unpaid" */
export const SPLIT = /\b(received|recived|recieved|recevied|mila|mile|aaya|aaye|jama|pending|pendng|pensidng|baaki|baki|udhaar|udhar|credit|paid|unpaid|collected)\b/;

/** Shop-wide questions (totals for the whole shop), used only when every word is understood (KNOWN). */
function shopWideRule(t: string, p: { period?: string }): { op: string; params: Record<string, unknown> } | null {
  // sales with what was received and what is pending, for a period or day by day: before the
  // receivable / receipts rules, which would take "baaki" or "mila" alone
  if (/\b(sale|sales|bikri|becha|bechi|beche|sold)\b/.test(t) && !/\b(top|best|sabse|purchase|purchases|kharid|profit|munafa)\b/.test(t)) {
    if (DAY_WISE.test(t)) return { op: "get_sales_by_day", params: p };
    if (SPLIT.test(t)) return { op: "get_sales_summary", params: p };
  }
  if (/\b(stock value|stock ki value|maal ki value|inventory value|stock worth)\b/.test(t)) return { op: "get_stock_value", params: {} };
  if (/\b(low stock|stock kam|kam stock|maal kam|kam maal|khatam|out of stock|reorder)\b/.test(t)) return { op: "get_stock", params: { low_only: true } };
  if (/\b(expense|expenses|kharcha|kharche|kharch)\b/.test(t)) return { op: "get_money", params: { ...p, type: "expenses" } };
  if (/\b(report|hisaab|hisab|summary)\b/.test(t) && !/\b(sale|sales|purchase|purchases|profit|stock|maal|udhaar|udhar|collection)\b/.test(t)) return { op: "get_report", params: p };
  if (/\b(profit|munafa|munaafa|fayda|faayda|margin)\b/.test(t)) return { op: "get_profit", params: p };
  if (/\b(collection|collected|vasooli|wasooli|vasuli)\b/.test(t)) return { op: "get_collections", params: p };
  if (/\b(expense|expenses|kharcha|kharche|kharch)\b/.test(t)) return { op: "get_money", params: { ...p, type: "expenses" } };
  if (/\b(receivable|receivables|udhaar|udhar|baaki|baki|outstanding|pending payment|pending payments|dues|who owes|lena hai|lene hai)\b/.test(t) && !/\b(payable|dena)\b/.test(t)) return { op: "get_outstanding", params: { side: "receivable" } };
  if (/\b(payable|payables|dena hai|dene hai|supplier dues)\b/.test(t)) return { op: "get_outstanding", params: { side: "payable" } };

  // "cash kitna hai", "cash balance", "bank balance"
  const balance = /\b(balance|kitna|kitne|hai|in hand|bacha|available)\b/.test(t) || t.split(" ").length <= 2;
  const came = /\b(aaya|aaye|mila|mile|jama|received|receipts?|payments?|diya|diye)\b/.test(t);
  if (/\b(cash|nakad|galla)\b/.test(t) && balance && !came && !/\b(sale|sales|collection|bikri)\b/.test(t)) return { op: "get_cash_bank", params: { kind: "cash" } };
  if (/\b(bank|upi|account balance|accounts)\b/.test(t) && balance && !came && !/\b(sale|sales|bikri|collection)\b/.test(t)) return { op: "get_cash_bank", params: { kind: /\b(bank|upi)\b/.test(t) ? "bank" : "all" } };

  if (/\b(top|best|sabse zyada)\b/.test(t) && /\b(customer|customers|grahak|party|parties)\b/.test(t)) return { op: "get_top_selling", params: { ...p, by: "party" } };
  if (/\b(payments|payment kitna|kitna payment|kitne payment|paid out|kitna diya|kitna diye)\b/.test(t) && !/\b(sale|sales|received|mila|mile)\b/.test(t)) return { op: "get_money", params: { ...p, type: "payments" } };
  if (/\b(receipts|kitna jama|kitni receipt|received kitna|kitna (?:paisa |paise |payment )?(?:mila|aaya|jama)|kitne (?:paise )?(?:mile|aaye))\b/.test(t) && !/\b(cash|upi|bank)\b/.test(t)) return { op: "get_money", params: { ...p, type: "receipts" } };

  if (/\b(sale|sales|bikri|becha|bechi|beche|sold|sell|selling|bika|bike|biki)\b/.test(t)) {
    if (/\b(top|best|sabse|most|zyada|jyada)\b/.test(t)) return { op: "get_top_selling", params: { ...p, by: "item" } };
    return { op: "get_sales_summary", params: p };
  }
  if (/\b(purchase|purchases|kharid|khareed|kharidi|kharida|bought)\b/.test(t)) return { op: "get_purchases", params: p };

  if (/^(?:sara |saara |pura |poora |total |kul )?(?:stock|maal)(?: kitna| kitna hai| batao| dikhao| list| hai| kitna bacha hai)?$/.test(t)) return { op: "get_stock", params: {} };
  return null;
}

/**
 * A question about one party or item: "<name> ko kitni sale hui", "<name> se kitna aaya", "<name> ko
 * kitna dena hai", "<item> ki sale", "<item> kitne me becha". The words after the name must all be
 * understood, and the name must be a real record; otherwise null (Gemini reads it).
 */
async function namedQuestion(t: string, p: { period?: string }): Promise<{ op: string; params: Record<string, unknown> } | null> {
  // "<item> kitne me becha / bika": its rates
  const rate = t.match(/^(.+?) (?:kitne|kitna|kis rate|kis bhav) (?:me|mein|main|pe|par) (?:becha|beche|bechi|bika|biki|bike|sold|liya|liye|kharida|aaya|aata|milta|bikta|jata)(?: hai| tha| hain)?$/);
  if (rate && (await itemNamed(rate[1]))) return { op: "get_item", params: { item: rate[1] } };
  const m = t.match(/^(?:(?:aaj|kal|is mahine|is hafte|pichhle mahine)\s+)?(.+?)(?: bhai| ji| saab| sahab| bhaiya)? (ko|se|ne|ka|ki|ke|pe|par) (.+)$/);
  if (!m) return null;
  const [, said, marker, rest] = m;
  if (covered(said) || !covered(rest) || said.split(" ").length > 4) return null;
  // "Rahul ko maal diya" without a question word is an entry being described, not a question
  if (!ASK.test(t) && /\b(diya|diye|liya|liye|becha|beche|bechi|bheja|bheje|kharida|aaya|aaye|mila|mile)\b/.test(rest)) return null;
  const sale = /\b(sale|sales|bikri|becha|bechi|beche|sold|bika|bike|biki|maal diya|maal diye)\b/.test(rest);
  const purchase = /\b(purchase|purchases|kharid|khareed|kharidi|kharida|bought)\b/.test(rest) || (marker === "se" && /\bmaal\b/.test(rest) && /\b(liya|liye|aaya|aaye)\b/.test(rest));
  const gotMoney = (marker === "ne" && /\b(diya|diye|bheja|bheje|payment)\b/.test(rest)) || (marker === "se" && /\b(aaya|aaye|mila|mile|jama|payment|collection|received)\b/.test(rest));
  const paidMoney = marker === "ko" && /\b(diya|diye|bheja|bheje|payment)\b/.test(rest) && !/\bdena\b/.test(rest);
  const account = /\b(balance|hisaab|hisab|khata|lena|leni|lene|dena|dene|baaki|baki|udhaar|udhar|outstanding)\b/.test(rest);
  if (await partyNamed(said)) {
    if (sale && !purchase) return { op: "get_sales_list", params: { ...p, customer: said } };
    if (purchase) return { op: "get_purchases", params: { ...p, supplier: said } };
    if (gotMoney) return { op: "get_money", params: { ...p, type: "receipts", party: said } };
    if (paidMoney) return { op: "get_money", params: { ...p, type: "payments", party: said } };
    if (account) return { op: "get_party_balance", params: { party: said } };
    return null;
  }
  if (await itemNamed(said)) {
    if (/\b(rate|price|daam|dam|bhav|kimat|keemat)\b/.test(rest)) return { op: "get_item", params: { item: said } };
    if (sale) return { op: "get_stock_movement", params: { item: said, ...p } };
    if (/\b(stock|bacha|bache|bachi|maal)\b/.test(rest)) return { op: "get_stock", params: { item: said } };
  }
  return null;
}

// ---------- simple typed entries ----------
// Only plain, complete sentences: a party the books already have, items they already have, and
// numbers. Anything else (discounts, dates, part payments, returns, new names) goes to Gemini.
// The result is only a prepared entry: the user still checks it and taps Confirm.

const GIVE = "diye|diya|di|de diye|de diya|de di|dediye|dediya|bheje|bheja|bheji|paid|pay kiye|pay kiya|payment kiya|payment kiye|payment ki";
const SELL = "becha|beche|bechi|bech diye|bech diya|bech di|sold|sale kiya|sale kiye|sale ki";
const TAKE = "liye|liya|li|le liye|le liya|le li|le gaye|le gaya|le gayi|kharida|kharide|kharidi|khareeda|khareede|purchase kiya|purchase kiye|purchase ki|mangwaya|mangwaye";
const GOT = "mile|mila|mili|aaye|aaya|aayi|aa gaye|aa gaya|received|jama kiye|jama kiya|jama";
const NUM_WORD: Record<string, number> = { ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, che: 6, saat: 7, aath: 8, nau: 9, das: 10, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
// things the simple sentences don't cover
const NOT_SIMPLE = /\b(discount|freight|bhada|kal|yesterday|parso|tarikh|date|return|wapas|cancel|adjust|adjustment|transfer|baaki|baki|half|aadha|partial|advance|part|kuch|thoda|bill no|bill number|note|wholesale)\b|\?/;

const PAY_TERMS: [string, string][] = [
  ["udhaar|udhar|credit|baad mein|khaate mein|khate mein", "credit"],
  ["upi|gpay|google pay|phonepe|phone pe|paytm|online|qr", "upi"],
  ["card", "card"],
  ["bank|neft|rtgs|imps", "bank"],
  ["cheque", "cheque"],
  ["cash|nakad|nagad", "cash"],
];

const amountOnly = (b: string) => {
  const m = b.match(/^(?:rs |₹)?(\d+(?:\.\d+)?)( ?k| hazaar| hazar| thousand)?(?: rs| rupaye| rupees| rupay| rupee)?$/);
  return m ? Number(m[1]) * (m[2] ? 1000 : 1) : null;
};

/** "2 Commander bag 850 each aur 3 Lunch box" → lines, only when every item is in the books. */
async function itemsIn(b: string, withPrice: boolean) {
  const out: { item: string; qty: number; price?: number }[] = [];
  for (const chunk of b.split(/ aur | and | , |, /)) {
    const m = chunk.trim().match(/^(\d+(?:\.\d+)?|[a-z]+) (?:pcs |pc |piece |pieces |nos |packet |packets )?(.+?)(?: (?:at|@|rate|for|of)? ?(?:rs |₹)?(\d+(?:\.\d+)?)(?: (?:each|per piece|per pc|per|piece|ka|ke|ki|wala|wale|rs|rupaye|rupees|rupee|mein|me))*)?$/);
    if (!m) return null;
    const qty = /^\d/.test(m[1]) ? Number(m[1]) : NUM_WORD[m[1]];
    if (!qty || qty <= 0) return null;
    const item = m[2].replace(/\b(wala|wale|wali|ka|ke|ki)$/, "").trim();
    if (!item || /\d/.test(item) || !(await itemNamed(item))) return null;
    out.push({ item, qty, ...(m[3] && withPrice ? { price: Number(m[3]) } : {}) });
  }
  return out.length ? out : null;
}

const payFor = (pay: string | undefined, kind: "goods" | "money") => {
  if (!pay) return {};
  if (kind === "goods") return { payment: pay === "cheque" ? "bank" : pay };
  return pay === "credit" ? {} : { payment: pay };
};

async function entryRoute(t0: string): Promise<{ op: string; params: Record<string, unknown> } | null> {
  if (NOT_SIMPLE.test(t0) || t0.split(" ").length > 16) return null;
  let t = ` ${t0} `.replace(/ (aaj|abhi|today|just now|please|bhai|ji|sahab|saab)(?= )/g, " ");
  // the payment word, with the little words around it ("cash mein", "by upi", "upi se")
  let pay: string | undefined;
  for (const [words, val] of PAY_TERMS) {
    const g = new RegExp(`(?: (?:by|in|via|through))? (?:${words})(?: (?:mein|me|main|se|par|pe|payment|mode))?(?= )`);
    if (g.test(t)) {
      if (pay) return null; // two ways of paying: a part payment, for Gemini
      pay = val;
      t = t.replace(g, " ");
    }
  }
  t = t.replace(/\s+/g, " ").trim();
  // "… to Rahul at 850 each": a price said once at the end applies to lines without one
  let atPrice: number | undefined;
  const at = t.match(/ (?:at|@) ?(?:rs |₹)?(\d+(?:\.\d+)?)(?: each| per piece| per pc| rs)?$/);
  if (at && /^(sold|bought|purchased) /.test(t)) {
    atPrice = Number(at[1]);
    t = t.slice(0, at.index).trim();
  }
  const priced = (items: { item: string; qty: number; price?: number }[]) => (atPrice == null ? items : items.map((l) => (l.price == null ? { ...l, price: atPrice } : l)));

  let m: RegExpMatchArray | null;
  // English: "sold 2 bag to Rahul at 850", "bought 10 bag from ABC", "received 5000 from Rahul", "paid 5000 to ABC", "Rahul paid 5000"
  if ((m = t.match(/^sold (.+?)(?: to (.+?))?$/))) {
    const items = await itemsIn(m[1], true);
    if (!items) return null;
    if (m[2] && !(await partyNamed(m[2]))) return null;
    return { op: "create_sale", params: { ...(m[2] ? { customer: m[2] } : {}), items: priced(items), ...payFor(pay, "goods") } };
  }
  if ((m = t.match(/^(?:bought|purchased) (.+?) from (.+)$/))) {
    const items = await itemsIn(m[1], true);
    if (!items || !(await partyNamed(m[2]))) return null;
    return { op: "create_purchase", params: { supplier: m[2], items: priced(items), ...payFor(pay, "goods") } };
  }
  if ((m = t.match(/^(?:received|got) (.+?) from (.+)$/)) || (m = t.match(/^(.+?) paid (?:us )?(.+)$/))) {
    const [said, amt] = t.startsWith("received") || t.startsWith("got") ? [m[2], m[1]] : [m[1], m[2]];
    const amount = amountOnly(amt);
    if (amount == null || !(await partyNamed(said))) return null;
    return { op: "record_receipt", params: { party: said, amount, ...payFor(pay, "money") } };
  }
  if ((m = t.match(/^paid (.+?) to (.+)$/))) {
    const amount = amountOnly(m[1]);
    if (amount == null || !(await partyNamed(m[2]))) return null;
    return { op: "record_payment", params: { party: m[2], amount, ...payFor(pay, "money") } };
  }
  // expense: "chai ka kharcha 50", "50 chai kharcha", "expense rent 5000"
  if ((m = t.match(/^(?:expense|kharcha) (?:for |of )?([a-z ]{2,30}?) (?:rs |₹)?(\d+(?:\.\d+)?)(?: rs| rupaye)?$/)) || (m = t.match(/^([a-z ]{2,30}?) (?:ka |ke |ki |par |pe )?(?:kharcha|kharche|kharch|expense)(?: of| kiya| kiye| hua)? (?:rs |₹)?(\d+(?:\.\d+)?)(?: rs| rupaye)?(?: kiya| kiye| hua| diye)?$/))) {
    return { op: "record_expense", params: { category: m[1].trim(), amount: Number(m[2]), ...payFor(pay, "money") } };
  }
  if ((m = t.match(/^(?:rs |₹)?(\d+(?:\.\d+)?)(?: rs| rupaye)? ([a-z ]{2,30}?) (?:ka |ke |ki |par |pe )?(?:kharcha|kharche|kharch|expense)(?: kiya| kiye| hua)?$/))) {
    return { op: "record_expense", params: { category: m[2].trim(), amount: Number(m[1]), ...payFor(pay, "money") } };
  }

  // Hinglish: "<party> ko|ne|se <amount or items> <verb>", or a walk-in "<items> becha"
  const verb = t.match(new RegExp(`^(.+) (${GIVE}|${SELL}|${TAKE}|${GOT})$`));
  if (!verb) return null;
  const [, rest, v] = verb;
  const is = (list: string) => new RegExp(`^(?:${list})$`).test(v);
  const pm = rest.match(/^(.+?) (ko|ne|se) (.+)$/);
  if (!pm) {
    if (!is(SELL)) return null;
    const items = await itemsIn(rest, true);
    return items ? { op: "create_sale", params: { items, ...payFor(pay, "goods") } } : null;
  }
  const [, said, marker, body] = pm;
  if (!(await partyNamed(said))) return null;
  const amount = amountOnly(body);
  if (amount != null) {
    if (marker === "ne" && is(GIVE)) return { op: "record_receipt", params: { party: said, amount, ...payFor(pay, "money") } };
    if (marker === "se" && (is(GOT) || is(TAKE))) return { op: "record_receipt", params: { party: said, amount, ...payFor(pay, "money") } };
    if (marker === "ko" && is(GIVE)) return { op: "record_payment", params: { party: said, amount, ...payFor(pay, "money") } };
    return null;
  }
  const items = await itemsIn(body, true);
  if (!items) return null;
  if ((marker === "ko" && (is(GIVE) || is(SELL))) || (marker === "ne" && is(TAKE))) return { op: "create_sale", params: { customer: said, items, ...payFor(pay, "goods") } };
  if (marker === "se" && (is(TAKE) || is(GOT))) return { op: "create_purchase", params: { supplier: said, items, ...payFor(pay, "goods") } };
  return null;
}

// checks for the newer patterns: a name taught earlier, or every word said found in a real name
// (roughly spelled is fine: "sada med" → "Sada Medium"), never a loose guess
async function partyNamed(said: string) {
  if (nameKey(said).length < 2) return false;
  if (await aliasExists("party", said)) return true;
  const all = await db.party.findMany({ where: { active: true, mergedIntoId: null }, select: { name: true } });
  return all.some((p) => nameKey(p.name).includes(nameKey(said)) || fuzzyScore(p.name, said) >= 70);
}
async function itemNamed(said: string) {
  if (nameKey(said).length < 2) return false;
  if (await aliasExists("item", said)) return true;
  const all = await db.product.findMany({ where: { active: true }, select: { name: true } });
  return all.some((p) => nameKey(p.name).includes(nameKey(said)) || fuzzyScore(p.name, said) >= 70);
}

async function partyExists(said: string) {
  if (await aliasExists("party", said)) return true;
  const all = await db.party.findMany({ where: { active: true, mergedIntoId: null }, select: { id: true, name: true } });
  return rank(all, said, 1).length > 0;
}
async function itemExists(said: string) {
  if (await aliasExists("item", said)) return true;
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
