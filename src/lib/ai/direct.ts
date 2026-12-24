import "server-only";
// Reading a question without AI, part 2: which predefined query answers it, and with which filters.
//
// The rule that keeps the answers right: every word of the question must be understood. The dates are
// taken out first (words.ts), then the shop's own names (a party, item, group or expense head), and
// what is left must all be known question words. When a word is left over, or no query fits, nothing
// is guessed: the question is logged as unanswered and the user gets questions that do work.
//
// The result is only the name of an operation (ops.ts, direct-ops.ts) and its values. The operation
// reads the figures through the same calculations as the reports.
import { nameKey } from "../quick-add";
import { addDays, todayStr } from "../dates";
import { fuzzyScore, numbersFit } from "./match";
import { shopNames, taught, type Names } from "./turn-context";
import { normalise, takePeriod, type AskedPeriod } from "./words";
import { KNOWN, clean, entryRoute, langOf, yesNoHello } from "./router";
import { opOf } from "./direct-ops";
import { say, type Lang } from "./ops";

export type Query = {
  op: string;
  params: Record<string, unknown>;
  lang: Lang;
  /** a past date was asked for, but this figure only exists as of now: the answer says so */
  nowOnly?: boolean;
};
export type Previous = { at: Date; tools: unknown; outcome: string | null } | null;

// words of shop questions besides the router's own
const EXTRA = new Set(
  (
    "kis kiska kisko kisne kiske kiski kin kinka kinko kinse kaunsi kaunse kab when any koi kuch us uska uski uske usko unka unki inka iska iski iske isko it its this that these those there here we you your our us i have has had did do does done get got want need see " +
    "kahan where bhi hi to toh sirf only just abhi tak and with at by from " +
    "sale sales retail wholesale bill bills invoice invoices entry entries number phone mobile contact detail details statement ledger khata khaata account rate price daam cost value worth " +
    "group groups category categories head heads breakup breakdown type types product products cheez cheezein cheezon list wise itemwise item-wise partywise party-wise customerwise customer-wise groupwise group-wise supplierwise supplier-wise monthwise month-wise headwise head-wise hisaab " +
    "average roz best worst highest lowest least bottom minimum maximum max min bada bade badi biggest largest accha acchi achha achhi zyada most kam less more top " +
    "last aakhri new net gross asli actual loss nuksan kamai kamaya kamaye earning earnings income revenue turnover percent percentage " +
    "compare vs than comparison difference farak fark trend flow cash-flow cashflow money amount rupee rupees rs in out inout inward outward aana jaana " +
    "aaya aaye aayi aata aate gaya gaye gayi mila mile mili milna diya diye di dena deni dene liya liye li lena leni lene lega dega denge lenge bheja bheje mangwaya mangwaye kharida khareeda bought buy buys purchased bika bike biki bikta bikte bikti bik becha beche bechi sold sell sells selling " +
    "return returns wapas wapasi returned nahi nahin not never kabhi dead slow moving pada padi pade without " +
    "spent spend spending kharcha expense expenses kharch paid pay owe owes owed due dues debt karz karza " +
    "stock maal samaan saman inventory quantity qty pieces piece pcs left bacha bache bachi bachega remaining khatam finished shortage reorder zero negative minus " +
    "dukaan dukan shop business store bhai bhaiya ji sahab saab sir madam please plz pls ok okay acha accha haan kya hai hain ho hoga raha rahi rahe rha rhi rhe chal chala hota hoti hote karo kar karna kiya kiye ki kiska batao bolo dikhao check show open de do dedo " +
    "ka ke ko ne se mein me main par pe ek one all sabka sabki sabke sabko sabhi saare full poora ab jo jinka jinko jinse jinhone jisne jisko kitni kitna kitne kul total len den chahiye pata malum maloom janna aur bana bane bani banaye nikal nikalke nikalkar hatakar hata na market bazaar bazar kaat kaatke baad minus after kharide khareede kharidne bikne bechne closing paas purane purana purani old puraani"
  ).split(/\s+/),
);
// router words that carry a meaning the date reader should have taken, or a number
const NOT_WORDS = new Set(["7", "saat"]);
const known = (w: string) => (KNOWN.has(w) || EXTRA.has(w)) && !NOT_WORDS.has(w);
// words that add nothing: a message of only these (and a date or a name) asks nothing of its own
const FILLER = /^(aur|and|or|what|about|kya|ka|ki|ke|ko|se|ne|for|of|the|to|toh|bhi|batao|dikhao|show|tell|me|please|bhai|ji|phir|then|how|is|hai|hain|tha|thi|the|mein|check|sab|only|sirf|kitna|kitni|kitne|hua|hui|total)$/;

const nk = (s: string) => nameKey(normalise(s));

// ---------- the shop's names in a question ----------

type Kind = "party" | "item" | "group" | "category";
type Found = { kind: Kind; name: string; id: number | null; said: string };
type Hit = { id: number; name: string; exact: boolean };

function hitsOf(rows: { id: number; name: string }[], said: string): Hit[] {
  const k = nk(said);
  if (k.length < 2) return [];
  const exact = rows.filter((r) => nk(r.name) === k);
  if (exact.length) return exact.map((r) => ({ ...r, exact: true }));
  const inside = rows.filter((r) => k.length >= 3 && wordStart(r.name, said));
  const list = inside.length ? inside : rows.filter((r) => fuzzyScore(r.name, said) >= 70);
  return list.map((r) => ({ ...r, exact: false }));
}
/** The said words are in the name, starting at the beginning of one of its words ("bag" in "Commander Bag", not "ali" in "Sonali"). */
function wordStart(name: string, said: string) {
  const words = normalise(name).split(" ");
  const k = nk(said);
  return words.some((_, i) => nameKey(words.slice(i).join(" ")).startsWith(k));
}

const plural = (a: string, b: string) => a === b || a + "s" === b || a === b + "s";

/** What a few words of the question name, one entry per kind of record that fits. */
function named(n: Names, said: string, expense: boolean): Found[] {
  const out: (Found & { exact: boolean })[] = [];
  const add = (kind: Kind, hits: Hit[]) => {
    if (!hits.length) return;
    // a different number ("Traders 8" for "Traders 80") is left open, so the query asks about it
    const one = hits.length === 1 && (hits[0].exact || numbersFit(hits[0].name, said)) ? hits[0] : null;
    out.push({ kind, name: one ? one.name : said, id: one ? one.id : null, said, exact: hits[0].exact });
  };
  const byAlias = (kind: "party" | "item") => {
    const id = taught(n, kind, said);
    const r = id && (kind === "party" ? n.parties : n.items).find((x) => x.id === id);
    return r ? [{ id: r.id, name: r.name, exact: true }] : null;
  };
  const code = n.items.filter((x) => x.code && x.code.toLowerCase() === said.toLowerCase());
  add("party", byAlias("party") ?? hitsOf(n.parties, said));
  add("item", code.length === 1 ? [{ ...code[0], exact: true }] : (byAlias("item") ?? hitsOf(n.items, said)));
  const g = n.groups.filter((x) => plural(nk(x.name), nk(said)));
  add("group", g.length ? g.map((x) => ({ ...x, exact: true })) : hitsOf(n.groups, said));
  if (expense) add("category", hitsOf(n.categories, said));
  // a group's own name doesn't rule out the items called the same ("filter ka rate" is about an item)
  const exact = out.filter((f) => f.exact);
  return exact.some((f) => f.kind !== "group") ? exact : out;
}

type Read = { found: Found[][]; at: number[]; words: string[]; unknown: string[] };

/** Finds the shop's names in the question. `words` is what is left of it. */
function readNames(q: string, n: Names): Read {
  const w = q.split(" ").filter(Boolean);
  const expense = /\b(kharcha|expense|expenses|spent|spend)\b/.test(q);
  const all = [...n.parties, ...n.items, ...n.groups, ...(expense ? n.categories : [])];
  const full = new Set(all.map((r) => nk(r.name)));
  n.aliases.forEach((a) => full.add(a.said));
  const found: Found[][] = [];
  const at: number[] = [];
  const used = w.map(() => false);
  const free = (i: number, len: number) => used.slice(i, i + len).every((u) => !u);
  const take = (i: number, len: number, f: Found[]) => {
    for (let k = i; k < i + len; k++) used[k] = true;
    found.push(f);
    at.push(i);
  };
  // 1. a whole name, word for word (it may hold question words: "Cash Box"), the longest first
  for (let len = Math.min(6, w.length); len >= 1; len--)
    for (let i = 0; i + len <= w.length; i++) {
      const span = w.slice(i, i + len);
      if (!free(i, len) || span.every(known)) {
        // only question words: a name only when it is several words and really a full name
        if (!free(i, len) || len < 2 || !full.has(nameKey(span.join(" ")))) continue;
      }
      if (!full.has(nameKey(span.join(" ")))) continue;
      const f = named(n, span.join(" "), expense);
      if (f.length) take(i, len, f);
    }
  // 2. runs of words that aren't question words: a short form or a rough spelling of a name
  for (let i = 0; i < w.length; i++) {
    if (used[i] || known(w[i])) continue;
    if (/^\d{1,2}$/.test(w[i]) && (i + 1 >= w.length || known(w[i + 1]))) continue; // a count ("top 10"), not a name
    let end = i;
    while (end + 1 < w.length && !used[end + 1] && !known(w[end + 1])) end++;
    // as long a piece as names something; the rest is tried on its own ("rahul commander bag")
    let len = end - i + 1;
    for (; len >= 1; len--) {
      const f = named(n, w.slice(i, i + len).join(" "), expense);
      if (f.length) {
        // a question word right before or after that belongs to the name ("box cash" stays apart)
        take(i, len, f);
        break;
      }
    }
    i += Math.max(len, 1) - 1;
  }
  return { found, at, words: w.filter((x, i) => !used[i]), unknown: w.filter((x, i) => !used[i] && !known(x)) };
}

// ---------- questions about the whole shop ----------

type Pick = { op: string; params?: Record<string, unknown> };
const R = {
  sale: /\b(sale|sales|bikri|becha|beche|bechi|sold|sell|sells|selling|bika|bike|biki|bikta|bikte|bikti|bikne|bechne|bik|turnover|revenue)\b/,
  purchase: /\b(purchase|purchases|purchased|kharid|khareed|kharida|kharidi|kharide|khareeda|bought|buy|mangwaya|mangwaye)\b/,
  expense: /\b(expense|expenses|kharcha|spent|spend|spending)\b/,
  profit: /\b(profit|munafa|fayda|margin|kamai|kamaya|kamaye|loss|nuksan|earning|earnings|income)\b/,
  margin: /\b(margin|percent|percentage)\b/,
  stock: /\b(stock|maal|inventory|samaan|saman|bacha|bache|bachi|left|remaining|quantity|qty)\b/,
  due: /\b(udhaar|baaki|receivable|receivables|payable|payables|outstanding|pending|due|dues|owe|owes|owed|debt|karz|karza|lena|leni|lene|dena|deni|dene|dega|denge|lenge|lega)\b/,
  pay: /\b(payable|payables|dena|deni|dene|denge|supplier|suppliers|we owe)\b/,
  receive: /\b(receivable|receivables|lena|leni|lene|lenge|udhaar)\b/,
  most: /\b(top|best|sabse|zyada|most|highest|biggest|largest|maximum|max|bada|bade|badi|accha|acchi|achha|achhi)\b/,
  least: /\b(kam|least|lowest|bottom|minimum|min|worst|less)\b/,
  not: /\b(nahi|nahin|not|never|without)\b/,
  day: /\b(din|day|date|tarikh)\b/,
  daywise: /\b(date ?-?wise|day ?-?wise|din ?-?wise|daily|rozana|roz|har din|each day|per day|day by day|tarikh wise|by date|by day|datewise|daywise)\b/,
  party: /\b(kis kis|customer|customers|party|parties|kisne|kisko|kiska|kiske|kisse|kinka|kinko|kinse|who|whose|kaun|partywise|customerwise|party-wise|customer-wise)\b/,
  item: /\b(item|items|product|products|maal|cheez|cheezein|samaan|itemwise|item-wise)\b/,
  group: /\b(group|groups|groupwise|group-wise)\b/,
  supplier: /\b(supplier|suppliers|supplierwise|supplier-wise)\b/,
  cash: /\b(cash|nakad|galla)\b/,
  bank: /\b(bank|upi)\b/,
  in: /\b(aaya|aaye|aayi|mila|mile|mili|received|jama|in|receipt|receipts|collection|collected|vasooli|wasooli|vasuli|inward)\b/,
  out: /\b(gaya|gaye|gayi|diya|diye|paid|out|outward|payments)\b/,
  money: /\b(paisa|paise|money|amount|payment|payments|rupaye|rupee|rupees)\b/,
  returns: /\b(return|returns|returned|wapas|wapasi)\b/,
};

/** The query for a question about the whole shop (every word known, no names in it). */
function shopQuery(q: string, periods: AskedPeriod[]): Pick | null {
  const has = (k: keyof typeof R) => R[k].test(q);
  const p: Record<string, unknown> = periods[0] ?? {};
  const top = q.match(/\b(\d{1,2})\b/)?.[1];
  const limit = top ? { limit: Number(top) } : {};
  const wise = (word: string) => new RegExp(`\\b(${word}) ?-?wise\\b|\\bby (${word})\\b|\\b(har|each|per|every) (${word})\\b`).test(q);

  // two periods: one figure of each, side by side
  if (periods.length === 2) {
    if (has("stock") && !has("sale") && !has("purchase")) return null;
    if (has("due") || has("returns") || has("cash") || has("bank") || has("not") || has("party") || has("item") || has("group") || has("supplier")) return null;
    const what = has("profit") ? "profit" : has("expense") ? "expenses" : has("purchase") ? "purchases" : "sales";
    if (what === "sales" && !has("sale") && !/\b(compare|vs|farak|fark|difference)\b/.test(q)) return null;
    return { op: "compare", params: { ...p, vs: periods[1], what } };
  }
  if (periods.length > 2) return null;

  if (wise("month|mahine|mahina|months") || /\b(monthwise|month-wise|trend)\b/.test(q)) return has("money") || /\b(flow|cashflow|cash-flow)\b/.test(q) ? std("monthly_cash_flow", p) : has("sale") || has("profit") || /\btrend\b/.test(q) ? std("monthly_trend", p) : null;

  // what is not happening: not selling, not paying
  if (has("not")) {
    if (/\bkabhi|never\b/.test(q) && has("sale")) return std("items_never_sold", {});
    if (has("sale") && (has("item") || has("stock"))) return std("items_not_sold_60", {});
    if (has("money") && (has("party") || has("supplier") === false)) return std("customers_no_payment_30", {});
    return null;
  }
  if (/\b(dead|slow)\b/.test(q) || (/\b(pada|padi|pade)\b/.test(q) && has("stock"))) return std("items_not_sold_60", {});

  if (has("returns")) return /\b(paisa|paise|payment|udhaar)\b/.test(q) ? { op: "get_money", params: { ...p, type: "receipts" } } : { op: "returns", params: p };

  // the last few entries
  if (/\b(last|aakhri|kab)\b/.test(q) && !has("profit") && !has("stock")) {
    const type = has("purchase") ? "PURCHASE" : has("expense") ? "EXPENSE" : /\b(payment|payments|paisa|paise|receipt|receipts)\b/.test(q) ? (/\b(diya|diye|paid|supplier|kiya|kiye)\b/.test(q) ? "PAYMENT" : "RECEIPT") : has("sale") || /\b(bill|bills|invoice|invoices|entry|entries)\b/.test(q) ? "SALE" : null;
    if (type && !periods.length) return { op: "last_entries", params: { type, ...limit } };
  }
  if (/\b(kitne|how many|total|number of|count)\b.*\b(bill|bills|invoice|invoices|customer|customers)\b/.test(q) && !has("due") && !has("money") && (periods.length || /\b(bill|bills|invoice|invoices|aaya|aaye)\b/.test(q))) return { op: "bill_count", params: p };

  // best, worst and average day
  if (/\baverage\b/.test(q) && has("sale") && !has("item") && !has("party")) return { op: "sales_days", params: { ...p, what: "average" } };
  if (has("sale") && has("day") && !has("daywise") && !has("item") && !has("party") && (has("most") || has("least"))) return { op: "sales_days", params: { ...p, what: has("least") ? "worst" : "best" } };

  if (has("expense")) {
    if (has("sale") || has("purchase")) return null;
    if (has("profit")) return { op: "net_profit", params: p };
    if (wise("head|category|cheez|type|heads") || /\b(headwise|head-wise|breakup|breakdown|heads|head|category|categories|kis|kaunsa|kahan|which|most|zyada|sabse)\b/.test(q)) return std("expenses_by_head", p);
    if (has("cash") || has("bank")) return has("cash") && has("bank") ? null : { op: "expenses_on", params: { ...p, mode: has("cash") ? "cash" : "bank" } };
    if (has("daywise")) return null;
    return { op: "get_money", params: { ...p, type: "expenses" } };
  }

  if (has("profit")) {
    if (/\b(retail|wholesale)\b/.test(q) || has("daywise") || has("purchase")) return null;
    if (/\b(net|asli|actual|loss|nuksan|kharcha|expense|expenses)\b/.test(q) && !has("item") && !has("group") && !has("party")) return { op: "net_profit", params: p };
    if (has("group")) return std("groups_profit", p, limit);
    if (has("item")) return has("least") || /\b(loss|nuksan)\b/.test(q) ? std("items_low_margin", p, limit) : has("margin") ? std("items_top_margin", p, limit) : std("items_top_profit", p, limit);
    if (has("party") || wise("customer|party")) return std("customers_profit", p, limit);
    return has("stock") || has("due") || has("day") ? null : { op: "get_profit", params: p };
  }

  // lists by group, item, customer, supplier
  if (has("group")) {
    if (has("due") || has("purchase")) return null;
    if (has("sale")) return has("least") ? std("groups_poor", p, limit) : { op: "get_top_selling", params: { ...p, by: "group", ...limit } };
    if (has("stock") || /\bvalue\b/.test(q)) return std("groups_stock_value", {});
    return null;
  }

  const both = (has("receive") && /\b(payable|payables|dena|deni|dene)\b/.test(q)) || /\blen den\b/.test(q);
  if (both && !has("sale")) return { op: "dues_both" };

  // sales: received and pending, day by day, retail and wholesale, lists
  if (has("sale")) {
    if (has("purchase") || has("supplier")) return null;
    const channel = /\bretail\b/.test(q) ? (/\bwholesale\b/.test(q) ? "" : "retail") : /\bwholesale\b/.test(q) ? "wholesale" : null;
    if (channel !== null) {
      if (has("party") || has("due") || /\b(item|items|product|products)\b/.test(q)) return null;
      if (has("daywise")) return std("daily_retail_wholesale", p);
      return { op: "sales_split", params: { ...p, ...(channel ? { channel } : {}) } };
    }
    if (has("daywise") && !has("item") && !has("party")) return { op: "get_sales_by_day", params: p };
    if (/\b(bill|bills|invoice|invoices|entry|entries|list)\b/.test(q) && !has("party") && !/\b(item|items|product|products)\b/.test(q)) return { op: "get_sales_list", params: p };
    if (has("party") && !has("due") && !/\b(item|items|product|products|kaunsa|kya)\b/.test(q)) return { op: "get_top_selling", params: { ...p, by: "party", ...limit } };
    if (has("due") && has("party")) return null;
    const items = /\b(item|items|product|products|cheez|itemwise|item-wise|kaunsa|kya|which)\b/.test(q) || (has("item") && (has("most") || has("least")));
    if (has("least")) return items || has("stock") || !has("day") ? std("items_least_sold", p, limit) : null;
    if (items || has("most")) return /\bkya\b/.test(q) && !/\b(kya kya|item|items|bika|becha|sold)\b/.test(q) && !has("most") ? { op: "get_sales_summary", params: p } : { op: "get_top_selling", params: { ...p, by: "item", ...limit } };
    return { op: "get_sales_summary", params: p };
  }
  if (/\b(retail|wholesale)\b/.test(q) && !has("due") && !has("purchase") && !has("stock")) return { op: "sales_split", params: { ...p, ...(/\bretail\b/.test(q) && /\bwholesale\b/.test(q) ? {} : { channel: /\bretail\b/.test(q) ? "retail" : "wholesale" }) } };
  if (/\b(retail|wholesale)\b/.test(q)) return null;
  if (/\b(bill|bills|invoice|invoices)\b/.test(q) && !has("purchase") && !has("due") && !has("supplier")) return { op: "get_sales_list", params: p };

  // purchases ("maal aaya" is a purchase too)
  if (has("purchase") || (/\b(maal|samaan|stock)\b/.test(q) && /\b(aaya|aaye|liya|liye|inward)\b/.test(q))) {
    if (has("due") && !/\b(maal|samaan)\b/.test(q)) return periods.length ? null : { op: "get_outstanding", params: { side: "payable" } };
    if (has("daywise") || has("cash") || has("bank") || has("item") && !/\b(maal|samaan)\b/.test(q)) return null;
    if (!has("supplier") && has("party") && /\bne\b.*\b(liya|liye|kharida)\b/.test(q)) return { op: "get_top_selling", params: { ...p, by: "party", ...limit } };
    if (has("supplier") || has("party")) return std("suppliers_purchases", p, limit);
    return { op: "get_purchases", params: p };
  }
  // "kisko maal diya", "kitna maal gaya" is what was sold
  if (/\b(maal|samaan)\b/.test(q) && /\b(gaya|gayi|gaye|diya|diye|bheja|outward)\b/.test(q)) return has("party") ? { op: "get_top_selling", params: { ...p, by: "party", ...limit } } : { op: "get_sales_summary", params: p };

  // customers ("kaun sabse zyada leta hai")
  if (/\b(customer|customers|party|parties)\b/.test(q) && has("most") && !has("due") && !has("money")) return { op: "get_top_selling", params: { ...p, by: "party", ...limit } };

  // "top 10 items"
  if (/\b(item|items|product|products)\b/.test(q) && has("most") && !has("stock") && !has("money")) return { op: "get_top_selling", params: { ...p, by: "item", ...limit } };

  // cash and bank: what came and went, or the balance
  if (has("cash") || has("bank") || /\b(cashflow|cash-flow)\b/.test(q)) {
    if (has("due") || has("party") || has("supplier") || has("daywise")) return null;
    if (has("cash") && has("bank") && /\b(jama|transfer|se|to|from)\b/.test(q)) return null; // moved between the shop's own accounts
    const mode = has("cash") && !has("bank") && !/\bflow\b/.test(q) ? { mode: "cash" } : has("bank") && !has("cash") ? { mode: "bank" } : {};
    if (/\b(flow|cashflow|cash-flow)\b/.test(q) || (has("in") && has("out") && !/\bin hand\b/.test(q))) return { op: "money_flow", params: { ...p, way: "both", ...mode } };
    if (has("in") && !/\b(in hand|in bank|in cash|in account|in upi)\b/.test(q)) return { op: "money_flow", params: { ...p, way: "in", ...mode } };
    if (has("out") && !/\b(ho|bach|khatam)\b/.test(q)) return { op: "money_flow", params: { ...p, way: "out", ...mode } };
    if (/\b(payment|payments)\b/.test(q)) return { op: "money_flow", params: { ...p, way: "both", ...mode } };
    if (has("stock") && !/\b(bacha|bache|left|remaining)\b/.test(q)) return null;
    const now = periods[0] && ("period" in periods[0] ? /^this_/.test(periods[0].period) : periods[0].to === todayStr());
    const day = now ? null : "period" in p ? (p.period === "yesterday" ? addDays(todayStr(), -1) : p.period === "today" ? null : undefined) : "to" in p ? (p.from === p.to ? p.to : undefined) : null;
    if (day === undefined) return null; // a balance is of a moment, not of a month
    return { op: "get_cash_bank", params: { kind: has("cash") && !has("bank") ? "cash" : has("bank") && !has("cash") ? "bank" : "all", ...(day ? { date: day } : {}) } };
  }

  // money in and out as a whole, collections
  if (/\b(collection|collected|vasooli|wasooli|vasuli)\b/.test(q) && !has("daywise")) return has("party") ? null : { op: "get_collections", params: p };
  if (has("money") && !has("due") && !has("daywise") && !has("supplier")) {
    if (/\b(party|parties|customer|customers|kisne|kisko|kaun|who)\b/.test(q)) return has("in") || /\bkisne\b/.test(q) ? { op: "get_money", params: { ...p, type: "receipts" } } : has("out") ? { op: "get_money", params: { ...p, type: "payments" } } : null;
    const i = has("in"), o = has("out");
    if (!i && !o && !/\b(payment|payments|amount)\b/.test(q) && !periods.length) return { op: "get_cash_bank", params: { kind: "all" } }; // "kitna paisa hai"
    if (i && o) return { op: "money_flow", params: { ...p, way: "both" } };
    if (/\b(payment|payments)\b/.test(q)) return i ? { op: "get_collections", params: p } : { op: "get_money", params: { ...p, type: "payments" } };
    if (i) return { op: "get_collections", params: p };
    if (o) return { op: "money_flow", params: { ...p, way: "out" } };
  }
  if (/\b(jama|aaya)\b/.test(q) && !has("stock") && !has("due") && !has("party") && !has("supplier") && !has("daywise")) return { op: "get_collections", params: p };
  if (/\b(receipt|receipts)\b/.test(q)) return { op: "get_money", params: { ...p, type: "receipts" } };
  if (has("money") && has("supplier") && has("out") && !has("due")) return { op: "get_money", params: { ...p, type: "payments" } };

  if (/\b(purane|purana|purani|old)\b/.test(q)) return has("due") && !has("pay") && !periods.length ? std("customers_no_payment_30", {}) : null;
  // dues. "aaj kitna udhaar diya" is what was sold on credit that day, not everything still due
  if (has("due")) {
    if (has("daywise") || (has("stock") && !/\bbaaki\b/.test(q))) return null;
    if (periods.length && !has("pay") && has("party")) return { op: "get_sales_list", params: p };
    if (periods.length && !has("pay")) return { op: "get_sales_summary", params: p };
    return { op: "get_outstanding", params: { side: has("pay") && !/\b(lena|leni|lene|receivable|receivables)\b/.test(q) ? "payable" : "receivable", ...limit } };
  }

  // stock
  if (/\b(low|kam|khatam|reorder|shortage|zero|negative|minus|finished)\b/.test(q) && (has("stock") || has("item"))) return { op: "get_stock", params: { low_only: true } };
  if (has("stock") && /\b(value|worth|kitne ka|kitne ki|cost|rupaye)\b/.test(q)) return { op: "get_stock_value" };
  if (has("stock") && !has("party") && !has("supplier")) return { op: "get_stock" };

  if (/\b(item|items|product|products)\b/.test(q) && /\b(list|show|dikhao|all|sab|total|kitne)\b/.test(q) && !has("party") && !periods.length) return { op: "get_stock" };
  if (periods.length && /^(ka|ki|ke|total|kul|batao|kitna|hai|hua| )+$/.test(q) && /\b(total|kul)\b/.test(q)) return { op: "get_report", params: p };
  if (/\b(report|hisaab|summary)\b/.test(q)) return has("party") || has("supplier") || has("daywise") ? null : { op: "get_report", params: p };
  return null;
}
const std = (key: string, p: Record<string, unknown>, extra: Record<string, unknown> = {}): Pick => ({ op: "standard_report", params: { key, ...p, ...extra } });

// ---------- questions about one party, item or group ----------

/** A question about a named record without a date is about the last 30 days (the answer says so). */
const recent = () => ({ from: addDays(todayStr(), -29), to: todayStr() });
const ref = (key: string, f: Found) => ({ [key]: f.name, ...(f.id ? { [key + "_id"]: f.id } : {}) });

/** `t` keeps the place of the name as "@", so "@ ne diya" and "@ ko diya" can be told apart. */
function partyQuery(t: string, q: string, f: Found, periods: AskedPeriod[]): Pick | null {
  const has = (k: keyof typeof R) => R[k].test(q);
  if (periods.length > 1 || has("not") || has("stock") && !/\b(maal|samaan|saman|baaki)\b/.test(q)) return null;
  // "Rahul ko maal diya": something that happened, being told, not asked
  if (!/\b(kitna|kitni|kitne|kya|kab|kis|kaun|kaunsa|how|what|when|which|did|has|total|batao|dikhao|show|list|last|aakhri|report|details?|statement|sale|sales|purchase|purchases|payment|payments|receipts?|bills?|collection|profit|munafa|margin)\b/.test(q) && /\b(diya|diye|di|liya|liye|li|becha|beche|bheja|bheje|mila|mile|aaya|aaye|kharida|paid|sold|bought)\b/.test(q)) return null;
  const p = periods[0] ?? null;
  const span = p ?? recent();
  const marker = t.match(/@ (?:(?:bhai|bhaiya|ji|sahab|saab|seth) )?(ko|se|ne|ka|ki|ke)\b/)?.[1] ?? null;
  const goods = /\b(maal|samaan|saman|item|items|product|products)\b/.test(q);
  if (/\b(number|phone|mobile|contact)\b/.test(q)) return { op: "search_party", params: { query: f.name } };
  if (has("expense") || has("returns") || has("group") || /\b(retail|wholesale)\b/.test(q)) return null;
  if (has("profit")) return { op: "figures_for", params: { ...ref("party", f), ...span } };
  const buys = /\b(liya|liye|li|leta|lete|becha|beche|bechi|diya|diye|di|bought|buy|sold|sale|sales|bika|gaya|bheja|bheje|kharida|purchase|purchased)\b/.test(q);
  // goods from them: "ABC se maal aaya", "ABC ne maal bheja / diya", "ABC se kitna kharida"
  const fromThem = has("purchase") && marker !== "ne" || (goods && marker === "se") || (goods && marker === "ne" && /\b(diya|diye|bheja|bheje)\b/.test(q)) || (marker === "se" && /\b(liya|liye|kharida)\b/.test(q) && !has("money"));
  const money = has("money") || /\b(receipt|receipts|collection|jama|vasooli)\b/.test(q);
  if (/\b(last|aakhri|kab)\b/.test(q)) {
    if (p) return null;
    const type = fromThem ? "PURCHASE" : money ? (marker === "ko" || /\b(to them|paid to)\b/.test(t) ? "PAYMENT" : "RECEIPT") : marker === "ne" && /\b(diya|diye)\b/.test(q) && !goods ? "RECEIPT" : "SALE";
    return { op: "last_entries", params: { type, ...ref("party", f) } };
  }
  if (/\b(kya|kaunsa|kaun|which|what|items|item|itemwise|item-wise|list)\b/.test(q) && buys && !fromThem && !money && !(marker === "ne" && /\b(diya|diye)\b/.test(q)) && /\b(kya kya|kya|kaunsa|kaun|which|what|item|items|itemwise|item-wise)\b/.test(q)) return { op: "party_items", params: { ...ref("party", f), ...span } };
  if (/\b(statement|ledger|details|detail|len den|lenden)\b/.test(q) || (p && /\b(hisaab|khata|khaata|account|report)\b/.test(q))) return { op: "party_statement", params: { ...ref("party", f), ...(p ?? {}) } };
  if (has("sale") && !fromThem) return { op: "get_sales_list", params: { ...ref("customer", f), ...span } };
  if (/\b(bill|bills|invoice|invoices|entries)\b/.test(q) && !fromThem) return { op: "get_sales_list", params: { ...ref("customer", f), ...span } };
  if (fromThem) return { op: "get_purchases", params: { ...ref("supplier", f), ...span } };
  if (goods && buys) return { op: "get_sales_list", params: { ...ref("customer", f), ...span } };
  // "se kitna lena hai", "ko kitna dena hai", "ka udhaar": the balance (a date with it: only as of now)
  if (/\b(lena|leni|lene|dena|deni|dene|dega|udhaar|baaki|balance|outstanding|due|dues|pending|owe|owes|receivable|payable|karz|hisaab|khata|khaata|account|status)\b/.test(q)) return { op: "get_party_balance", params: ref("party", f) };
  if (marker === "ne" && /\b(liya|liye|li|bought)\b/.test(q)) return { op: "get_sales_list", params: { ...ref("customer", f), ...span } };
  if (money || /\b(diya|diye|aaya|aaye|mila|mile|paid|received|pay|bheja|bheje)\b/.test(q)) {
    const out = marker === "ko" || /\b(to|paid to) @/.test(t) || (/\bpay\b/.test(q) && /\bwe\b/.test(q));
    return { op: "get_money", params: { type: out ? "payments" : "receipts", ...ref("party", f), ...span } };
  }
  return q.split(" ").every((w) => !w || FILLER.test(w)) && !p ? { op: "get_party_balance", params: ref("party", f) } : null;
}

function itemQuery(q: string, f: Found, periods: AskedPeriod[]): Pick | null {
  const has = (k: keyof typeof R) => R[k].test(q);
  if (periods.length > 1 || has("not") || has("due") && !/\bbaaki\b/.test(q) || has("expense") || has("returns") || has("group") || /\b(retail|wholesale)\b/.test(q)) return null;
  const p = periods[0] ?? null;
  const span = p ?? recent();
  if (has("profit")) return { op: "figures_for", params: { ...ref("item", f), ...span } };
  if (/\bkab\b/.test(q)) return null;
  if (/\b(kisne|kisko|who|customer|customers|kinko|kinhone|party|parties|kaun)\b/.test(q) && (has("sale") || has("purchase") || /\b(liya|liye|diya|diye|le)\b/.test(q))) return { op: "item_buyers", params: { ...ref("item", f), ...span } };
  if (/\b(rate|price|daam|cost)\b/.test(q) || /\bkitne (me|mein|ka|ki|ke|main|pe|par)\b/.test(q)) return p ? null : { op: "get_item", params: ref("item", f) };
  if (/\b(movement|aana jaana|in out)\b/.test(q)) return { op: "get_stock_movement", params: { ...ref("item", f), ...span } };
  if (/\b(sale|sales|bikri)\b/.test(q) && !/\b(kitne|how many)\b/.test(q)) return { op: "figures_for", params: { ...ref("item", f), ...span } };
  if (has("sale") || has("purchase") || /\b(aaya|aaye|gaya|gaye|liya|liye|diya|diye)\b/.test(q)) return { op: "get_stock_movement", params: { ...ref("item", f), ...span } };
  if (has("stock") || /\b(hai|hain|available|baaki|value)\b/.test(q)) return { op: "get_stock", params: ref("item", f) };
  return q.split(" ").every((w) => !w || FILLER.test(w)) && !p ? { op: "get_item", params: ref("item", f) } : null;
}

function groupQuery(q: string, f: Found, periods: AskedPeriod[]): Pick | null {
  const has = (k: keyof typeof R) => R[k].test(q);
  if (periods.length > 1 || has("not") || has("due") || has("expense") || has("returns") || has("purchase") || has("party") || /\b(retail|wholesale)\b/.test(q)) return null;
  const span = periods[0] ?? recent();
  if (has("profit") || has("sale")) return { op: "figures_for", params: { ...ref("group", f), ...span } };
  if (/\b(value|worth)\b/.test(q)) return std("groups_stock_value", {});
  if (/\b(low|kam|khatam)\b/.test(q)) return { op: "get_stock", params: { group: f.name, low_only: true } };
  if (has("stock") || /\b(hai|hain|kitna|kitne)\b/.test(q) || !q) return { op: "get_stock", params: { group: f.name } };
  return null;
}

// what an expense is called when the head has another name, or the word is in the note
const HEADS: Record<string, string> = { chai: "tea", tea: "chai", bijli: "electricity", electricity: "bijli", light: "electricity", kiraya: "rent", rent: "kiraya", salary: "tankhwah", tankhwah: "salary", tankha: "salary", pagar: "salary", petrol: "fuel", fuel: "petrol", diesel: "fuel", safar: "travel", travel: "safar", bhada: "freight", freight: "bhada", khana: "food", food: "khana", nashta: "food", mobile: "phone", phone: "mobile", recharge: "mobile", internet: "wifi", wifi: "internet", safai: "cleaning", cleaning: "safai", mazdoori: "labour", labour: "mazdoori", labor: "labour", majduri: "labour", pani: "water", water: "pani", transport: "freight", repair: "repairing" };

// ---------- the whole reading ----------

/** The query that answers a typed message, or null when it isn't fully understood. */
export async function direct(text: string, ctx: { hasDraft: boolean; draftSensitive: boolean; prev?: Previous }): Promise<Query | null> {
  const lang = langOf(text);
  const raw = clean(text);
  if (!raw) return null;
  const talk = yesNoHello(raw, ctx);
  if (talk) return { op: talk, params: {}, lang };

  const names = await shopNames();
  const n = normalise(text);
  if (n.split(" ").length > 25) return null;
  // names with a word that is also a date ("Jan Mohammad") stay names
  const keep = [...names.parties, ...names.items].map((x) => normalise(x.name)).filter((x) => x.includes(" ") && ` ${n} `.includes(` ${x} `));
  const { rest, periods } = takePeriod(n, todayStr(), keep);

  // an entry being described ("Rahul ko 2 Commander bag 850 cash diye"): prepared for Confirm, on its date
  const one = periods.length === 1 ? dayOf(periods[0]) : null;
  const entry = (await entryRoute(raw)) ?? (one ? await entryRoute(rest.replace(/\b(ko|ki) (?=\d)/, "$1 ")) : null);
  if (entry) return { ...entry, params: one && one !== todayStr() ? { ...entry.params, date: one } : entry.params, lang };

  const picked = await question(rest, periods, names, ctx.prev ?? null);
  if (picked) {
    const params = Object.fromEntries(Object.entries(picked.params ?? {}).filter(([, v]) => v !== undefined).map(([k, v]) => [k, NAME_KEYS.has(k) && typeof v === "string" ? asTyped(v, text) : v]));
    return { op: picked.op, params, lang, nowOnly: isNowOnly(picked.op, params, periods) };
  }
  return null;
}

/** "chai ka kharcha", "kharcha chai pe", "expense on tea": the words say what the money was spent on. */
const spentOn = (q: string, said: string) => {
  const w = "(?:kharcha|expense|expenses|spent|spend)", link = "(?:ka|ki|ke|pe|par|mein|me|on|for|of)";
  const x = said.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${x} (?:${link} )?(?:total |kul |kitna |cash |upi |bank )*${w}\\b|\\b${w} (?:kitna )?(?:${link} )?${x}(?= ${link}\\b|$| hua| hai| kitna)`).test(q) && !new RegExp(`\\b${w} kitna ${x}(?: hai| hua)?$`).test(q);
};
const NAME_KEYS = new Set(["party", "customer", "supplier", "item", "query", "note"]);
/** A name as the user wrote it ("Zubair", not "zubair"), when it is in the message. */
function asTyped(said: string, text: string) {
  const i = text.toLowerCase().indexOf(said);
  return i >= 0 && text.toLowerCase().length === text.length ? text.slice(i, i + said.length) : said;
}

/** The one day a period is, or null. */
function dayOf(p: AskedPeriod): string | null {
  if ("period" in p) return p.period === "today" ? todayStr() : p.period === "yesterday" ? addDays(todayStr(), -1) : null;
  return p.from === p.to ? p.from : null;
}
/** A past date was asked, and the operation has no date to give it to. */
function isNowOnly(op: string, params: Record<string, unknown>, periods: AskedPeriod[]) {
  if (!periods.length || params.date || params.from || params.period) return false;
  return periods.some((p) => !("period" in p && p.period === "today") && !("to" in p && p.to === todayStr() && p.from === p.to));
}

async function question(rest: string, periods: AskedPeriod[], names: Names, prev: Previous): Promise<Pick | null> {
  // an entry number: "S-0012", "show P-3"
  const num = rest.match(/^(?:show |check |open |dikhao |bill |entry )?([a-z]{1,3})[- ]?(\d{1,6})(?: dikhao| batao| details| ka detail| kya hai)?$/);
  if (num && /^(s|p|r|py|pay|e|sr|pr|t|de|adj|v)$/.test(num[1])) return { op: "get_entry", params: { number: `${num[1]}-${num[2].padStart(4, "0")}` } };

  const { found, at, words, unknown } = readNames(rest, names);
  // "top 10", "last 5": the number belongs to the question
  const q = words.join(" ").replace(/\bkaun (sa|se|si)\b/g, "kaunsa");
  const loose = unknown.filter((w) => !(/^\d{1,2}$/.test(w) && new RegExp(`\\b(top|last|best|aakhri) ${w}\\b|\\b${w} (top|best|item|items|product|products|customer|customers|party|parties|bill|bills)\\b`).test(q)));

  const again = followOn(q, loose, found, periods, prev);
  if (again) return again;

  const expense = R.expense.test(q);
  if (!found.length) {
    if (!loose.length) return shopQuery(q, periods);
    if (periods.length > 1) return null;
    const said = loose.join(" ");
    const p = periods[0] ?? null;
    // "chai ka kharcha": the head under its other name, or the word in the entries' notes
    if (expense && loose.length <= 3 && spentOn(rest, said) && !R.profit.test(q) && !R.not.test(q)) {
      const other = loose.map((w) => HEADS[w]).find((w) => w && hitsOf(names.categories, w).length === 1);
      const head = other ? hitsOf(names.categories, other)[0] : null;
      const mode = R.cash.test(q) ? { mode: "cash" } : R.bank.test(q) ? { mode: "bank" } : {};
      return { op: "expenses_on", params: { ...(head ? { category: head.name, category_id: head.id } : { note: said }), ...mode, ...(p ?? recent()) } };
    }
    // "electricity bill kitna aaya", "rent kitna diya": a head without the word expense
    if (loose.length === 1 && q.split(" ").every((w) => w === said || FILLER.test(w) || /^(bill|diya|diye|di|aaya|aayi|paid|gaya|bhara|kiya)$/.test(w))) {
      const head = [said, HEADS[said]].map((w) => (w ? hitsOf(names.categories, w) : [])).find((h) => h.length === 1)?.[0];
      if (head) return { op: "expenses_on", params: { category: head.name, category_id: head.id, ...(p ?? recent()) } };
    }
    // a name that isn't in the books, in a question that can only be about one: the query says so and
    // offers the nearest names
    const together = rest.includes(said);
    if (!together || loose.length > 3 || loose.some((w) => /\d/.test(w) && w.length < 5)) return null;
    if (/\b(balance|hisaab|khata|udhaar|baaki|lena|dena|statement|ledger)\b/.test(q) && /\b(ka|ki|ke|se|ko)\b/.test(q)) return { op: "get_party_balance", params: { party: said } };
    if (/\b(stock|rate|price|bacha|bache|bachi)\b/.test(q) && !p) return { op: /\b(rate|price)\b/.test(q) ? "get_item" : "get_stock", params: { item: said } };
    return null;
  }
  if (loose.length) {
    // "Rahul Sharma" when the books only have a Rahul, "commander bag red": a longer name than the one
    // found. The query is asked with the whole name, so it offers the close ones instead of assuming
    if (found.length !== 1 || loose.length > 2 || loose.some((w) => /\d/.test(w))) return null;
    const f = found[0][0];
    const said = [`${f.said} ${loose.join(" ")}`, `${loose.join(" ")} ${f.said}`].find((x) => ` ${rest} `.includes(` ${x} `));
    if (!said || (f.kind !== "party" && f.kind !== "item")) return null;
    const whole: Found = { kind: f.kind, name: said, id: null, said };
    const left = words.filter((w) => !loose.includes(w)).join(" ");
    return f.kind === "party" ? partyQuery(place(rest, [[whole]]), left, whole, periods) : itemQuery(left, whole, periods);
  }

  // the words that say which kind of record a name is, when it fits more than one
  const t = place(rest, found);
  if (found.length === 1) {
    const fits = found[0];
    const order: Kind[] = expense ? ["category", "party", "item", "group"] : /\b(balance|udhaar|hisaab|khata|payment|paisa|lena|dena|number|phone|statement|ledger)\b/.test(q) || /@ (?:\w+ )?(ne|se|ko)\b/.test(t) ? ["party", "item", "group"] : ["item", "group", "party"];
    for (const kind of order) {
      const f = fits.find((x) => x.kind === kind);
      if (!f) continue;
      // several items fit but one group is called just that ("bags ka stock"): the group
      const g = kind === "item" && !f.id ? fits.find((x) => x.kind === "group" && x.id && plural(nk(x.name), nk(x.said))) : null;
      const whole = g ? groupQuery(q, g, periods) : null;
      if (whole) return whole;
      const pick = kind === "category" ? categoryQuery(q, f, periods) : kind === "party" ? partyQuery(t, q, f, periods) : kind === "item" ? itemQuery(q, f, periods) : groupQuery(q, f, periods);
      if (pick) return pick;
    }
    return null;
  }
  // two names of parties side by side are one name the books don't have ("Rahul Sharma" when there is a
  // Rahul and a Sharma Traders): the query offers the close names
  if (found.length === 2 && found.every((x) => x.every((f) => f.kind === "party"))) {
    const [i, j] = at[0] < at[1] ? [0, 1] : [1, 0];
    const said = `${found[i][0].said} ${found[j][0].said}`;
    if (!` ${rest} `.includes(` ${said} `)) return null;
    const f: Found = { kind: "party", name: said, id: null, said };
    return partyQuery(` ${rest} `.replace(` ${said} `, " @ ").trim(), q, f, periods);
  }
  // a party and an item: that item sold to that party
  if (found.length === 2 && periods.length < 2 && !R.not.test(q) && !expense && !R.due.test(q) && !/\b(balance|hisaab|statement|khata|ledger|stock)\b/.test(q)) {
    const party = found.map((x) => x.find((f) => f.kind === "party")), items = found.map((x) => x.find((f) => f.kind === "item"));
    const [a, b] = party[0] && items[1] ? [party[0], items[1]] : party[1] && items[0] ? [party[1], items[0]] : [null, null];
    if (a && b && !/@ se\b/.test(t) && !R.profit.test(q)) return { op: "party_item", params: { ...ref("party", a), ...ref("item", b), ...(periods[0] ?? { from: addDays(todayStr(), -364), to: todayStr() }) } };
  }
  return null;
}

function categoryQuery(q: string, f: Found, periods: AskedPeriod[]): Pick | null {
  if (periods.length > 1 || R.not.test(q) || R.profit.test(q) || R.sale.test(q)) return null;
  const mode = R.cash.test(q) ? { mode: "cash" } : R.bank.test(q) ? { mode: "bank" } : {};
  return { op: "expenses_on", params: { ...ref("category", f), ...mode, ...(periods[0] ?? recent()) } };
}

/** The question with each name written as "@". */
const place = (q: string, found: Found[][]) => found.reduce((t, f) => ` ${t} `.replace(` ${f[0].said} `, " @ ").trim(), q);

/** "aur kal?", "is mahine ka?", "aur Zubair ka?" right after an answer: the same question with the new date or name. */
function followOn(q: string, unknown: string[], found: Found[][], periods: AskedPeriod[], prev: Previous): Pick | null {
  if (unknown.length || !q.split(" ").every((w) => !w || FILLER.test(w))) return null;
  if (!prev || prev.outcome !== "answered" || !Array.isArray(prev.tools) || prev.tools.length !== 1 || prev.at.getTime() < Date.now() - 30 * 60000) return null;
  const last = prev.tools[0] as { name?: string; args?: Record<string, unknown> };
  const op = last.name ? opOf(last.name) : null;
  if (!op || op.kind !== "read" || last.name === "compare") return null;
  const args = { ...(last.args ?? {}) };
  const takes = op.params ?? {};
  if (periods.length === 1 && !found.length) {
    if ("period" in takes) {
      for (const k of ["period", "from", "to"]) delete args[k];
      return { op: last.name!, params: { ...args, ...periods[0] } };
    }
    const day = dayOf(periods[0]);
    return "date" in takes && day ? { op: last.name!, params: { ...args, date: day } } : null;
  }
  // a name instead: only after a question about the same kind of record, and only with "aur" / "and"
  if (!periods.length && found.length === 1 && /\b(aur|and|what about|bhi)\b/.test(q)) {
    for (const f of found[0]) {
      const key = f.kind === "party" ? ["party", "customer", "supplier"].find((k) => k in args) : f.kind in args ? f.kind : undefined;
      if (key) return { op: last.name!, params: { ...args, ...ref(key, f) } };
    }
  }
  return null;
}

// ---------- when nothing fits ----------

/** Questions that do work, close to what was asked: shown as buttons under "I can't answer that yet". */
export async function suggestions(text: string, lang: Lang): Promise<string[]> {
  const { rest } = takePeriod(normalise(text));
  const names = await shopNames();
  const { found } = readNames(rest, names);
  const one = found[0]?.find((f) => f.id) ?? null;
  const T = (en: string, hi: string) => say(lang, en, hi);
  if (one?.kind === "party") return [T(`${one.name} balance`, `${one.name} ka balance`), T(`${one.name} sales this month`, `${one.name} ki is mahine ki sale`), T(`${one.name} statement`, `${one.name} ka statement`)];
  if (one?.kind === "item") return [T(`${one.name} stock`, `${one.name} ka stock`), T(`${one.name} rate`, `${one.name} ka rate`), T(`Who bought ${one.name}`, `${one.name} kisne liya`)];
  const near: string[] = [];
  if (R.sale.test(rest)) near.push(T("Today's sales", "Aaj ki sale"), T("Sales day wise this month", "Is mahine ki sale din wise"), T("Top selling items this month", "Is mahine sabse zyada kya bika"));
  if (R.profit.test(rest)) near.push(T("Profit this month", "Is mahine ka profit"), T("Net profit this month", "Is mahine ka net profit"));
  if (R.expense.test(rest)) near.push(T("Expenses this month", "Is mahine ka kharcha"), T("Expenses by head this month", "Is mahine ka kharcha head wise"));
  if (R.stock.test(rest)) near.push(T("Low stock", "Kam stock"), T("Stock value", "Stock ki value"));
  if (R.due.test(rest)) near.push(T("Total receivable", "Total udhaar kitna hai"), T("Total payable", "Supplier ko kitna dena hai"));
  if (R.purchase.test(rest)) near.push(T("Purchases this month", "Is mahine ki purchase"));
  if (R.cash.test(rest) || R.bank.test(rest) || R.money.test(rest)) near.push(T("Cash balance", "Cash kitna hai"), T("Collection today", "Aaj ka collection"));
  near.push(T("Today's sales", "Aaj ki sale"), T("Cash balance", "Cash kitna hai"), T("Total receivable", "Total udhaar kitna hai"), T("Today's report", "Aaj ki report"));
  return [...new Set(near)].slice(0, 5);
}

/**
 * The question without its particulars, so the same kind of question is counted together:
 * "Rahul ka balance" and "Zubair ka balance" are both "{party} ka balance".
 */
export function shapeOf(text: string, names: Names): string {
  const { rest, periods } = takePeriod(normalise(text));
  const { found } = readNames(rest, names);
  let t = ` ${rest} `;
  for (const f of found) t = t.replace(` ${f[0].said} `, ` {${f[0].kind}} `);
  t = t.replace(/ \d[\d,.-]*(?= )/g, " {number}").trim();
  return `${t}${periods.length ? " {date}".repeat(Math.min(2, periods.length)) : ""}`.trim() || clean(text);
}
