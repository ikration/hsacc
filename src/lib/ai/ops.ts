import "server-only";
// Shop Agent's approved operations: the only things it can do. Each one has a name, a short
// description and a parameter schema (what Gemini, or the fixed-pattern router, fills in), and a
// handler on the server that does the work with the portal's own code:
//
//   - read operations call the fixed queries in data.ts (the same calculations the reports use) and
//     write the answer from the figures themselves: no second Gemini call, nothing estimated;
//   - entry operations turn spoken names into real records (parties, items, accounts, groups) with
//     the same fuzzy search the app uses, ask when something is missing or matches more than one
//     record, and then call the prepare_* functions in drafts.ts, which check everything again,
//     work out the totals and store a draft. Nothing is saved until the user confirms;
//   - confirm / discard act on the draft waiting in this conversation.
//
// Gemini never sees SQL, table names, ids, customer or product lists, or query results. It only
// picks an operation from this list and fills in what the user said.
import type { FunctionDeclaration } from "@google/genai";
import { db } from "../db";
import type { CurrentUser } from "../auth";
import { addDays, isDateStr, monthStart, todayStr } from "../dates";
import { nameKey } from "../quick-add";
import { fuzzyScore, looseSimilarity, numbersFit } from "./match";
import { note, shopNames, taught } from "./turn-context";
import { canEdit, VIEW_ONLY } from "../roles";
import * as data from "./data";
import * as drafts from "./drafts";
import { ToolError, rank } from "./data";
import { chatTable, hiddenRows, type ChatTable } from "./chat-table";
export type { ChatTable };

export type Lang = "en" | "hi";
export type OpCtx = { user: CurrentUser; conversationId: string; lang: Lang };
type P = Record<string, unknown>;

/** An unfinished request, kept on the server so the next message can complete it without repeating everything. */
export type Pending = {
  op: string;
  params: P;
  /** what is still needed, e.g. ["payment"] or ["price"] */
  missing?: string[];
  /** several records matched a name: the user picks one (field is e.g. "customer" or "item:0") */
  choose?: { field: string; options: { id: number; name: string }[] };
  /** the draft this request produced (so a correction can resend the whole entry) */
  draftId?: number;
  /** the question the assistant asked */
  question?: string;
};

export type OpResult = {
  reply: string;
  draft?: drafts.Prepared;
  saved?: drafts.DraftResult;
  discarded?: number;
  pending?: Pending;
  /** list answers: the same figures as a compact table (the reply keeps the text form) */
  table?: ChatTable;
  /** answers to a question the agent asked, shown as buttons */
  choices?: string[];
};

/** Something is missing or unclear: ask the user, and remember the request for the next message. */
export class NeedMore extends Error {
  constructor(
    public reply: string,
    public info: Pick<Pending, "missing" | "choose"> = {},
  ) {
    super(reply);
  }
}

// ---------- words and numbers ----------

export const say = (lang: Lang, en: string, hi: string) => (lang === "hi" ? hi : en);
const fmt = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
export const inr = (x: number | null | undefined) => (x == null ? "—" : (x < 0 ? "−₹" : "₹") + fmt.format(Math.abs(x)));
export const qty = (x: number, unit?: string | null) => `${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 }).format(x)}${unit ? " " + unit : ""}`;
export const dmy = (s: string) => s.split("-").reverse().join("-");
const list = (rows: string[]) => rows.map((r) => "• " + r).join("\n");
/** An answer that is a list: the text reply (head + bullet lines) and the same rows as a compact table. */
export const tabled = (head: string, columns: [string, boolean?][], rows: string[][], total = rows.length, show = 10): OpResult => {
  const t = chatTable(head.replace(/:$/, ""), columns, rows, total, show);
  const lines = t.rows.slice(0, t.show ?? t.rows.length).map(([first, ...rest]) => first + (rest.some((v) => v && v !== "—") ? ": " + rest.filter((v) => v && v !== "—").join(" · ") : ""));
  const hidden = hiddenRows(t);
  return { reply: head + "\n" + list(lines) + (hidden ? `\n…and ${hidden} more` : ""), table: t };
};
export const wholeInr = (x: number | null | undefined) => (x == null ? "—" : (x < 0 ? "−₹" : "₹") + new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(Math.abs(x)));
export const str = (v: unknown) => (typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim());
const num = (v: unknown) => {
  if (v === undefined || v === null || v === "") return null;
  const x = typeof v === "number" ? v : Number(String(v).replace(/[,₹\s]|rs\.?|rupees?|rupaye/gi, ""));
  return Number.isFinite(x) ? x : null;
};

// ---------- periods ----------

export const PERIODS = ["today", "yesterday", "this_week", "this_month", "last_month"] as const;
export type Period = { from: string; to: string; en: string; hi: string };
export function periodOf(p: P): Period {
  const r = periodAsked(p);
  note({ from: r.from, to: r.to });
  return r;
}
function periodAsked(p: P): Period {
  const today = todayStr();
  const lastEnd = addDays(monthStart(today), -1);
  switch (p.period) {
    case "yesterday": {
      const y = addDays(today, -1);
      return { from: y, to: y, en: "yesterday", hi: "kal" };
    }
    case "this_week":
      return { from: addDays(today, -6), to: today, en: "in the last 7 days", hi: "pichhle 7 din mein" };
    case "this_month":
      return { from: monthStart(today), to: today, en: "this month", hi: "is mahine" };
    case "last_month":
      return { from: monthStart(lastEnd), to: lastEnd, en: "last month", hi: "pichhle mahine" };
  }
  if (isDateStr(p.from) || isDateStr(p.to)) {
    const r = data.range(p);
    if (r.from === r.to) return r.from === today ? { ...r, en: "today", hi: "aaj" } : { ...r, en: `on ${dmy(r.from)}`, hi: `${dmy(r.from)} ko` };
    if (r.to === today && r.from === addDays(today, -29)) return { ...r, en: "in the last 30 days", hi: "pichhle 30 din mein" };
    return { ...r, en: `from ${dmy(r.from)} to ${dmy(r.to)}`, hi: `${dmy(r.from)} se ${dmy(r.to)} tak` };
  }
  return { from: today, to: today, en: "today", hi: "aaj" };
}
export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ---------- turning spoken names into records ----------

type Rec = { id: number; name: string; extra?: string | null };

/** One record for a spoken name, or a question: none found, or several close matches to pick from. */
function pickOne<T extends Rec>(rows: T[], said: string, field: string, what: { en: string; hi: string }, lang: Lang): T {
  const hits = rank(rows, said, 5);
  const exact = hits.filter((h) => nameKey(h.name) === nameKey(said));
  if (exact.length === 1) return exact[0];
  // one match is taken only when the name is clearly it (what was said is in it, or spelled roughly);
  // sharing one word with it ("Rahul Sharma" when the books only have "Rahul Verma") is asked about below
  const sure = (r: T) => numbersFit(r.name, said) && (nameKey(r.name).includes(nameKey(said)) || fuzzyScore(r.name, said) >= 60);
  if (hits.length === 1 && sure(hits[0])) return hits[0];
  if (hits.length < 2) {
    // nothing close enough: offer the nearest names, if any, rather than a dead end
    const near = hits.length ? hits : rows
      .map((r) => ({ r, s: looseSimilarity(r.name, said) }))
      .filter((x) => x.s >= 0.35)
      .sort((a, b) => b.s - a.s)
      .slice(0, 3)
      .map((x) => x.r);
    if (near.length)
      throw new NeedMore(
        say(lang, `I couldn't find "${said}". Did you mean:`, `"${said}" nahi mila. Kya aapka matlab:`) + "\n" + near.map((o, i) => `${i + 1}. ${o.name}${o.extra ? ` (${o.extra})` : ""}`).join("\n"),
        { choose: { field, options: near.map((o) => ({ id: o.id, name: o.name })) } },
      );
    throw new NeedMore(say(lang, `I couldn't find "${said}" in ${what.en}s. Please check the name.`, `"${said}" naam ka ${what.hi} nahi mila. Naam check kar ke batayein.`), { missing: [field] });
  }
  const opts = (exact.length > 1 ? exact : hits).slice(0, 4);
  throw new NeedMore(
    say(lang, `Which ${what.en}?`, `Kaun sa ${what.hi}?`) + "\n" + opts.map((o, i) => `${i + 1}. ${o.name}${o.extra ? ` (${o.extra})` : ""}`).join("\n"),
    { choose: { field, options: opts.map((o) => ({ id: o.id, name: o.name })) } },
  );
}

const PARTY_WORD = { customer: { en: "customer", hi: "customer" }, supplier: { en: "supplier", hi: "supplier" }, party: { en: "party", hi: "party" } } as const;

export async function party(p: P, key: "customer" | "supplier" | "party", lang: Lang, required: boolean) {
  const id = Number(p[key + "_id"]);
  if (Number.isInteger(id) && id > 0) {
    const r = await db.party.findFirst({ where: { id, mergedIntoId: null }, select: { id: true, name: true } });
    if (r) {
      note({ [key]: r.name });
      return r;
    }
  }
  const said = str(p[key]);
  if (!said) {
    if (!required) return null;
    throw new NeedMore(say(lang, `Which ${PARTY_WORD[key].en}? Please say the name.`, `Kis ${PARTY_WORD[key].hi} ka? Naam batayein.`), { missing: [key] });
  }
  const names = await shopNames();
  const all = names.parties;
  const found = (r: { id: number; name: string }) => {
    note({ [key]: r.name });
    return r;
  };
  const digits = said.replace(/\D/g, "");
  if (digits.length >= 5) {
    const byPhone = all.filter((x) => [x.phone, x.whatsapp].some((ph) => ph && ph.replace(/\D/g, "").includes(digits)));
    if (byPhone.length === 1) return found(byPhone[0]);
  }
  const id2 = taught(names, "party", said);
  const known = id2 && all.find((x) => x.id === id2);
  if (known) return found(known);
  return found(pickOne(all.map((x) => ({ ...x, extra: x.town })), said, key, PARTY_WORD[key], lang));
}

export async function item(said: string, id: unknown, field: string, lang: Lang) {
  const n = Number(id);
  if (Number.isInteger(n) && n > 0) {
    const r = await db.product.findUnique({ where: { id: n }, select: { id: true, name: true, unit: true } });
    if (r) {
      note({ item: r.name });
      return r;
    }
  }
  if (!said) throw new NeedMore(say(lang, "Which item?", "Kaun sa item?"), { missing: [field] });
  const names = await shopNames();
  const all = names.items;
  const found = (r: { id: number; name: string; unit: string }) => {
    note({ item: r.name });
    return r;
  };
  const byCode = all.filter((x) => x.code && x.code.toLowerCase() === said.toLowerCase());
  if (byCode.length === 1) return found(byCode[0]);
  const id2 = taught(names, "item", said);
  const known = id2 && all.find((x) => x.id === id2);
  if (known) return found(known);
  return found(pickOne(all.map((x) => ({ ...x, extra: x.group })), said, field, { en: "item", hi: "item" }, lang));
}

const METHOD: Record<string, ("CASH" | "BANK" | "UPI")[]> = { cash: ["CASH"], upi: ["UPI", "BANK"], bank: ["BANK", "UPI"], card: ["BANK", "UPI"], cheque: ["BANK"] };

/** The shop account for how money moved: an account name, or cash / UPI / bank (asks when more than one fits). */
async function account(p: P, key: string, method: string, lang: Lang) {
  const id = Number(p[key + "_id"]);
  const accounts = await db.account.findMany({ where: { active: true }, select: { id: true, name: true, type: true }, orderBy: { id: "asc" } });
  const byId = accounts.find((a) => a.id === id);
  if (byId) return byId;
  const said = str(p[key]);
  if (said) return pickOne(accounts, said, key, { en: "account", hi: "account" }, lang);
  const types = METHOD[method];
  if (!types) throw new NeedMore(say(lang, "How was it paid: cash, UPI or bank?", "Payment kaise hua: cash, UPI ya bank?"), { missing: [key] });
  for (const t of types) {
    const fit = accounts.filter((a) => a.type === t);
    if (fit.length === 1) return fit[0];
    if (fit.length > 1)
      throw new NeedMore(say(lang, "Which account?", "Kaun sa account?") + "\n" + fit.map((a, i) => `${i + 1}. ${a.name}`).join("\n"), { choose: { field: key, options: fit.map((a) => ({ id: a.id, name: a.name })) } });
  }
  throw new NeedMore(say(lang, `There is no ${method} account in the shop's accounts. Which account was it?`, `${method} ka koi account nahi hai. Kaun sa account tha?`), { missing: [key] });
}

export async function named(model: "productGroup" | "expenseCategory", p: P, key: string, what: { en: string; hi: string }, lang: Lang) {
  const names = await shopNames();
  const rows: Rec[] = model === "productGroup" ? names.groups : names.categories;
  const id = Number(p[key + "_id"]);
  const byId = rows.find((r) => r.id === id);
  if (byId) return byId;
  const said = str(p[key]);
  if (!said) {
    if (model === "productGroup" && rows.length === 1) return rows[0];
    throw new NeedMore(say(lang, `Which ${what.en}? ` + rows.slice(0, 6).map((r) => r.name).join(", "), `Kaun sa ${what.hi}? ` + rows.slice(0, 6).map((r) => r.name).join(", ")), { choose: { field: key, options: rows.slice(0, 6).map((r) => ({ id: r.id, name: r.name })) } });
  }
  return pickOne(rows, said, key, what, lang);
}

function need(v: unknown, field: string, ask: { en: string; hi: string }, lang: Lang) {
  if (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)) throw new NeedMore(say(lang, ask.en, ask.hi), { missing: [field] });
}
function editor(ctx: OpCtx) {
  if (!canEdit(ctx.user.role)) throw new ToolError(VIEW_ONLY);
}

/** How a sale / purchase was paid: full (cash / UPI / bank), credit, or part paid. Never assumed. */
async function settle(p: P, ctx: OpCtx, side: "in" | "out") {
  const lang = ctx.lang;
  const method = str(p.payment).toLowerCase();
  need(method, "payment", side === "in" ? { en: "How did they pay: cash, UPI, or on credit (udhaar)?", hi: "Payment kaise mila: cash, UPI ya udhaar?" } : { en: "How was it paid: cash, UPI, bank, or on credit?", hi: "Payment kaise kiya: cash, UPI, bank ya udhaar?" }, lang);
  if (method === "credit") return { mode: "none" as const, amount: undefined, accountId: undefined };
  if (method === "partial") {
    const amount = num(p.paid_amount);
    if (amount == null || amount <= 0) throw new NeedMore(say(lang, side === "in" ? "How much was received now?" : "How much was paid now?", side === "in" ? "Abhi kitna mila?" : "Abhi kitna diya?"), { missing: ["paid_amount"] });
    const by = str(p.paid_by).toLowerCase();
    const acc = await account(p, "account", by, lang);
    return { mode: "partial" as const, amount, accountId: acc.id };
  }
  const acc = await account(p, "account", method, lang);
  return { mode: "full" as const, amount: undefined, accountId: acc.id };
}

type LineIn = { item?: unknown; item_id?: unknown; qty?: unknown; price?: unknown; reason?: unknown };
/** Item lines with real product ids. Quantity and (when needed) price must have been said. */
async function lines(p: P, ctx: OpCtx, opts: { price: "sale" | "purchase" | false; signed?: boolean }) {
  const lang = ctx.lang;
  const raw = (Array.isArray(p.items) ? p.items : []) as LineIn[];
  need(raw, "items", { en: "Which items, how many, and at what price?", hi: "Kaun se items, kitne, aur kis rate pe?" }, lang);
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const l = raw[i];
    const it = await item(str(l.item), l.item_id, `item:${i}`, lang);
    const q = num(l.qty);
    if (q == null || q === 0 || (!opts.signed && q < 0)) throw new NeedMore(say(lang, `How many ${it.name}?`, `${it.name} kitne?`), { missing: ["qty"] });
    let rate: number | undefined;
    if (opts.price) {
      const r = num(l.price);
      if (r == null || r < 0) {
        const hint = (await data.findItems({ query: it.name, id: it.id })).matches.find((m) => m.productId === it.id);
        const last = opts.price === "sale" ? hint?.lastSalePrice : hint?.lastPurchasePrice;
        throw new NeedMore(
          say(lang, `What price for ${it.name}?${last ? ` Last time it was ${inr(last)}.` : ""}`, `${it.name} ka rate kya hai?${last ? ` Pichhli baar ${inr(last)} tha.` : ""}`),
          { missing: ["price"] },
        );
      }
      rate = r;
    }
    out.push({ productId: it.id, qty: q, rate, reason: str(l.reason) || undefined });
  }
  return out;
}

/** The answer for a prepared entry: what it is, the total the app worked out, and how to save it. */
function preparedReply(d: drafts.Prepared, lang: Lang) {
  const pv = d.preview;
  const who = pv.fields[0]?.[1];
  const total = pv.totals?.find((t) => t[0] === "Total")?.[1] ?? pv.fields.find((f) => f[0] === "Amount")?.[1];
  const head = `${pv.title}${who ? " – " + who : ""}${total ? ", total " + total : ""}`;
  if (d.sensitive) return say(lang, `${head}. Please check it and tap Confirm to save.`, `${head}. Check karke Confirm dabaiye.`);
  return say(lang, `${head}. Please check it, then tap Confirm or say "save".`, `${head}. Check kar lijiye, phir Confirm dabaiye ya "save" boliye.`);
}

// ---------- the operations ----------

export type Op = {
  kind: "read" | "entry" | "action" | "meta";
  description: string;
  params?: Record<string, unknown>;
  required?: string[];
  run: (ctx: OpCtx, p: P) => Promise<OpResult>;
};

export const s = (description: string) => ({ type: "string", description });
const n = (description: string) => ({ type: "number", description });
export const e = (values: string[], description?: string) => ({ type: "string", enum: values, ...(description ? { description } : {}) });
export const period = {
  period: e([...PERIODS], "Use when it fits; otherwise from/to."),
  from: s("YYYY-MM-DD"),
  to: s("YYYY-MM-DD"),
};
const itemsP = (withPrice: boolean) => ({
  type: "array",
  items: { type: "object", properties: { item: s("Item name as said"), qty: n("Quantity"), ...(withPrice ? { price: n("Price per unit as said") } : {}) }, required: ["item"] },
});
const payP = {
  payment: e(["cash", "upi", "bank", "card", "credit", "partial"], "How it was paid, only as said. credit = udhaar / nothing paid now."),
  paid_amount: n("Amount paid now, only for partial"),
  paid_by: e(["cash", "upi", "bank"], "For partial: how the part was paid"),
  account: s("Account name, only if the user named one"),
};

export const OPS: Record<string, Op> = {
  // ----- sales -----
  get_sales_summary: {
    kind: "read",
    description: "Sales total for a period: received (cash, bank/UPI), pending (udhaar), returns, gross profit.",
    params: period,
    async run(ctx, p) {
      const pr = periodOf(p);
      const r = await data.salesReport(pr);
      const L = ctx.lang;
      const parts = [say(L, `Cash ${inr(r.receivedCash)}, bank/UPI ${inr(r.receivedBankUpi)}, credit ${inr(r.onCredit)}.`, `Cash ${inr(r.receivedCash)}, bank/UPI ${inr(r.receivedBankUpi)}, udhaar ${inr(r.onCredit)}.`)];
      if (r.salesReturns) parts.push(say(L, `Returns ${inr(r.salesReturns)}.`, `Returns ${inr(r.salesReturns)}.`));
      if (r.profit.onSalesWithCost) parts.push(r.profit.complete ? say(L, `Gross profit ${inr(r.profit.grossProfit)}.`, `Gross profit ${inr(r.profit.grossProfit)}.`) : say(L, `Gross profit ${inr(r.profit.grossProfit)} (incomplete: ${inr(r.profit.salesWithoutCost)} of sales have no cost entered).`, `Gross profit ${inr(r.profit.grossProfit)} (adhoora: ${inr(r.profit.salesWithoutCost)} ki sale ka cost nahi dala).`));
      // received with these sales and what is still pending on them (sold on udhaar)
      const received = (r.receivedCash ?? 0) + (r.receivedBankUpi ?? 0);
      const head = say(L, `Sales ${pr.en}: ${inr(r.totalSales)} (${r.entries} entries). Received ${inr(received)}, pending ${inr(r.onCredit)}.`, `${cap(pr.hi)} ki sale ${inr(r.totalSales)} hui (${r.entries} entries). Mila ${inr(received)}, baaki ${inr(r.onCredit)}.`);
      const extra = parts.slice(1).join(" ");
      const t = tabled(head, [[say(L, "Sales", "Sale")], ["Amount", true]], [
        [say(L, "Received cash", "Mila cash"), inr(r.receivedCash)],
        [say(L, "Received bank/UPI", "Mila bank/UPI"), inr(r.receivedBankUpi)],
        [say(L, "Pending (udhaar)", "Baaki (udhaar)"), inr(r.onCredit)],
      ]);
      if (t.table && extra) t.table.head += " " + extra;
      return { ...t, reply: head + (extra ? " " + extra : "") + t.reply.slice(head.length) };
    },
  },
  get_sales_by_day: {
    kind: "read",
    description: "Sales day by day: each day's sales, received, pending.",
    params: period,
    async run(ctx, p) {
      const pr = p.period || p.from || p.to ? periodOf(p) : periodOf({ period: "this_week" });
      const r = await data.salesByDay(pr);
      if (!r.days.length) return { reply: say(ctx.lang, `No sales ${pr.en}.`, `${cap(pr.hi)} koi sale nahi hui.`) };
      const tot = (k: "sales" | "received" | "pending") => r.days.reduce((a, d) => a + (d[k] ?? 0), 0);
      const head = say(ctx.lang, `Sales ${pr.en}, day by day: ${inr(tot("sales"))}, received ${inr(tot("received"))}, pending ${inr(tot("pending"))}.`, `${cap(pr.hi)} ki din-wise sale: ${inr(tot("sales"))}, mila ${inr(tot("received"))}, baaki ${inr(tot("pending"))}.`);
      const day = (s: string) => new Date(s + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
      return tabled(head, [["Date"], [say(ctx.lang, "Sales", "Sale"), true], [say(ctx.lang, "Received", "Mila"), true], [say(ctx.lang, "Pending", "Baaki"), true]], r.days.map((d) => [day(d.date), wholeInr(d.sales), wholeInr(d.received), wholeInr(d.pending)]));
    },
  },
  get_sales_list: {
    kind: "read",
    description: "List of sales in a period, optionally for one customer: count, total, unpaid, latest entries.",
    params: { ...period, customer: s("Customer name (optional)") },
    async run(ctx, p) {
      const pr = periodOf(p);
      const c = await party(p, "customer", ctx.lang, false);
      const r = await data.listSales({ ...pr, partyId: c?.id, limit: 5 });
      return voucherReply(ctx.lang, say(ctx.lang, "Sales", "Sales"), pr, c?.name, r);
    },
  },
  get_top_selling: {
    kind: "read",
    description: "Best sellers in a period by sales value: items, groups or customers.",
    params: { ...period, by: e(["item", "group", "party"]), limit: n("How many, default 5") },
    async run(ctx, p) {
      const pr = periodOf(p);
      const r = await data.topSelling({ ...pr, by: p.by, limit: 50 });
      const show = Math.min(10, Number(p.limit) || 10);
      if (!r.rows.length) return { reply: say(ctx.lang, `No sales ${pr.en}.`, `${cap(pr.hi)} koi sale nahi hui.`) };
      const hasQty = r.rows.some((x) => "qty" in x && x.qty);
      const label = p.by === "group" ? "Group" : p.by === "party" ? "Customer" : "Item";
      return tabled(say(ctx.lang, `Top sellers ${pr.en}:`, `${cap(pr.hi)} ke top sellers:`), hasQty ? [[label], ["Sales", true], ["Qty", true]] : [[label], ["Sales", true]], r.rows.map((x) => (hasQty ? [x.name, inr(x.sales), "qty" in x && x.qty ? qty(x.qty, x.unit as string | null) : "—"] : [x.name, inr(x.sales)])), r.rows.length, show);
    },
  },

  // ----- purchases -----
  get_purchases: {
    kind: "read",
    description: "Purchases in a period, optionally from one supplier: count, total, unpaid, latest entries.",
    params: { ...period, supplier: s("Supplier name (optional)") },
    async run(ctx, p) {
      const pr = periodOf(p);
      const c = await party(p, "supplier", ctx.lang, false);
      const r = await data.listPurchases({ ...pr, partyId: c?.id, limit: 5 });
      return voucherReply(ctx.lang, say(ctx.lang, "Purchases", "Purchase"), pr, c?.name, r);
    },
  },

  // ----- money -----
  get_cash_bank: {
    kind: "read",
    description: "Cash / bank / UPI balances now (or at the end of a date).",
    params: { kind: e(["cash", "bank", "all"]), date: s("YYYY-MM-DD (optional)") },
    async run(ctx, p) {
      const r = await data.cashBank({ date: p.date });
      const kind = p.kind === "cash" || p.kind === "bank" ? p.kind : "all";
      const rows = r.accounts.filter((a) => kind === "all" || (kind === "cash" ? a.type === "CASH" : a.type !== "CASH"));
      const total = kind === "cash" ? r.cashTotal : kind === "bank" ? r.bankAndUpiTotal : (r.cashTotal ?? 0) + (r.bankAndUpiTotal ?? 0);
      const head = kind === "cash" ? say(ctx.lang, `Cash in hand: ${inr(total)}.`, `Cash mein ${inr(total)} hai.`) : kind === "bank" ? say(ctx.lang, `Bank / UPI balance: ${inr(total)}.`, `Bank / UPI mein ${inr(total)} hai.`) : say(ctx.lang, `Cash ${inr(r.cashTotal)}, bank / UPI ${inr(r.bankAndUpiTotal)}.`, `Cash ${inr(r.cashTotal)}, bank / UPI ${inr(r.bankAndUpiTotal)}.`);
      return rows.length > 1 ? tabled(head, [["Account"], ["Balance", true]], rows.map((a) => [a.name, inr(a.balance)])) : { reply: head };
    },
  },
  get_collections: {
    kind: "read",
    description: "Money collected in a period: received with sales plus receipts from parties.",
    params: period,
    async run(ctx, p) {
      const pr = periodOf(p);
      const [sr, rc] = await Promise.all([data.salesReport(pr), data.moneyReport({ ...pr, type: "RECEIPT" })]);
      const total = (sr.receivedCash ?? 0) + (sr.receivedBankUpi ?? 0) + (rc.total ?? 0);
      return tabled(say(ctx.lang, `Collected ${pr.en}: ${inr(total)}.`, `${cap(pr.hi)} ${inr(total)} collection hua.`), [[say(ctx.lang, "From", "Kahan se")], ["Amount", true]], [
        [say(ctx.lang, "Sales, cash", "Sale, cash"), inr(sr.receivedCash)],
        [say(ctx.lang, "Sales, bank/UPI", "Sale, bank/UPI"), inr(sr.receivedBankUpi)],
        [say(ctx.lang, `Receipts (${rc.entries})`, `Receipts (${rc.entries})`), inr(rc.total)],
      ]);
    },
  },
  get_money: {
    kind: "read",
    description: "Receipts (money received from parties), payments (paid to parties) or expenses in a period.",
    params: { ...period, type: e(["receipts", "payments", "expenses"]), party: s("Party name (optional)") },
    required: ["type"],
    async run(ctx, p) {
      const pr = periodOf(p);
      const type = p.type === "payments" ? "PAYMENT" : p.type === "expenses" ? "EXPENSE" : "RECEIPT";
      const who = type === "EXPENSE" ? null : await party(p, "party", ctx.lang, false);
      const r = await data.moneyReport({ ...pr, type, partyId: who?.id });
      // what a party paid at the counter is on the sale itself, not a receipt: said beside it
      const atSale = who && type === "RECEIPT" ? ((await data.listSales({ ...pr, partyId: who.id, limit: 1 })).paidAtTheTime ?? 0) : 0;
      const word = type === "RECEIPT" ? say(ctx.lang, "Receipts", "Receipts") : type === "PAYMENT" ? say(ctx.lang, "Payments", "Payments") : say(ctx.lang, "Expenses", "Kharche");
      const head = say(ctx.lang, `${word}${who ? ` (${who.name})` : ""} ${pr.en}: ${inr(r.total ?? 0)} (${r.entries} entries).${atSale > 0 ? ` Paid with sale bills: ${inr(atSale)}.` : ""}`, `${cap(pr.hi)} ${word}${who ? ` (${who.name})` : ""}: ${inr(r.total ?? 0)} (${r.entries} entries).${atSale > 0 ? ` Sale ke saath diya: ${inr(atSale)}.` : ""}`);
      return r.latest.length ? tabled(head, [["No."], [type === "EXPENSE" ? say(ctx.lang, "Account", "Account") : "Party"], ["Amount", true]], r.latest.slice(0, 5).map((v) => [v.number, (v.party ?? v.account ?? "—") as string, inr(v.amount)])) : { reply: head };
    },
  },
  get_outstanding: {
    kind: "read",
    description: "Receivable (In: money to come in from parties) or Payable (Out: money the shop has to pay): total and the biggest.",
    params: { side: e(["receivable", "payable"]), limit: n("How many, default 5") },
    async run(ctx, p) {
      const side = p.side === "payable" ? "pay" : "receive";
      const r = await data.outstanding({ side, limit: 200 });
      const word = side === "receive" ? "Receivable (In)" : "Payable (Out)";
      if (!r.parties) return { reply: say(ctx.lang, `${word}: nothing.`, `${word}: kuch nahi.`) };
      return tabled(say(ctx.lang, `${word}: ${inr(r.total)} from ${r.parties} parties.`, `${word}: ${inr(r.total)}, ${r.parties} parties.`), [["Party"], ["Amount", true]], r.top.map((x) => [x.name, inr(x.amount)]), r.parties, Math.min(10, Number(p.limit) || 10));
    },
  },
  get_party_balance: {
    kind: "read",
    description: "One customer's / supplier's balance: Receivable (In), Payable (Out), net, last activity.",
    params: { party: s("Party name or mobile as said") },
    required: ["party"],
    async run(ctx, p) {
      const who = (await party(p, "party", ctx.lang, true))!;
      const r = await data.partyBalance({ partyId: who.id, statement: false });
      const net = r.net ?? 0;
      const netText = net > 0 ? say(ctx.lang, `Net Receivable (In) ${inr(net)}.`, `Net Receivable (In) ${inr(net)}.`) : net < 0 ? say(ctx.lang, `Net Payable (Out) ${inr(-net)}.`, `Net Payable (Out) ${inr(-net)}.`) : say(ctx.lang, "Settled, nothing due.", "Hisaab barabar hai.");
      const both = r.toReceive && r.toPay ? say(ctx.lang, ` (Receivable ${inr(r.toReceive)}, Payable ${inr(r.toPay)})`, ` (Receivable ${inr(r.toReceive)}, Payable ${inr(r.toPay)})`) : "";
      return { reply: `${r.party}: ${netText}${both}${r.lastActivity ? say(ctx.lang, ` Last entry ${dmy(String(r.lastActivity))}.`, ` Aakhri entry ${dmy(String(r.lastActivity))}.`) : ""}` };
    },
  },
  search_party: {
    kind: "read",
    description: "Find customers / suppliers by name or mobile.",
    params: { query: s("Name or mobile") },
    required: ["query"],
    async run(ctx, p) {
      const r = await data.findParties({ query: p.query });
      if (!r.matches.length) return { reply: say(ctx.lang, `No party matches "${str(p.query)}".`, `"${str(p.query)}" naam ki koi party nahi mili.`) };
      const bal = (m: (typeof r.matches)[number]) => (m.toReceive ? `In ${wholeInr(m.toReceive)}` : m.toPay ? `Out ${wholeInr(m.toPay)}` : "—");
      return tabled(say(ctx.lang, `Parties matching "${str(p.query)}":`, `"${str(p.query)}" se milti parties:`), [["Party"], ["Mobile"], ["Balance", true]], r.matches.map((m) => [`${m.name}${m.town ? ` (${m.town})` : ""}`, m.phone ?? "—", bal(m)]), r.matches.length, 6);
    },
  },

  // ----- stock -----
  get_stock: {
    kind: "read",
    description: "Stock in hand: one item, a group, or only items at / below their low-stock level.",
    params: { item: s("Item name (optional)"), group: s("Group name (optional)"), low_only: { type: "boolean" } },
    async run(ctx, p) {
      if (str(p.item)) {
        const it = await item(str(p.item), p.item_id, "item", ctx.lang);
        const r = await data.getStock({ id: it.id });
        const row = r.items.find((x) => x.name === it.name) ?? r.items[0];
        if (!row) return { reply: say(ctx.lang, `No stock record for ${it.name}.`, `${it.name} ka stock record nahi hai.`) };
        return { reply: say(ctx.lang, `${row.name}: ${qty(row.qty, row.unit)} in stock${row.value ? ` (value ${inr(row.value)})` : ""}.${row.negative ? " Stock is below zero: please check." : row.low ? " Low stock." : ""}`, `${row.name}: ${qty(row.qty, row.unit)} stock mein hai${row.value ? ` (value ${inr(row.value)})` : ""}.${row.negative ? " Stock zero se kam hai, check karein." : row.low ? " Stock kam hai." : ""}`) };
      }
      const r = await data.getStock({ group: p.group, lowOnly: !!p.low_only, limit: 200 });
      if (!r.items.length) return { reply: p.low_only ? say(ctx.lang, "No item is low on stock.", "Koi item kam stock mein nahi hai.") : say(ctx.lang, "No items found.", "Koi item nahi mila.") };
      const head = p.low_only ? say(ctx.lang, `${r.count} items low on stock:`, `${r.count} items ka stock kam hai:`) : say(ctx.lang, `Stock (${r.count} items):`, `Stock (${r.count} items):`);
      return tabled(head, [["Item"], ["Stock", true]], r.items.map((x) => [x.name, qty(x.qty, x.unit)]), Math.max(r.count ?? 0, r.items.length));
    },
  },
  get_stock_movement: {
    kind: "read",
    description: "One item's stock movement in a period: purchased, sold, adjusted, closing.",
    params: { item: s("Item name"), ...period },
    required: ["item"],
    async run(ctx, p) {
      const it = await item(str(p.item), p.item_id, "item", ctx.lang);
      const pr = p.period || p.from || p.to ? periodOf(p) : { from: addDays(todayStr(), -29), to: todayStr(), en: "in the last 30 days", hi: "pichhle 30 din mein" };
      const r = await data.stockMovement({ query: it.name, id: it.id, from: pr.from, to: pr.to });
      const days = "days" in r && r.days ? r.days : [];
      const sum = (k: "purchased" | "sold" | "adjusted") => ("totals" in r && r.totals ? r.totals[k] : 0);
      const closing = days.length ? days[days.length - 1].closing : null;
      return { reply: say(ctx.lang, `${it.name} ${pr.en}: purchased ${qty(sum("purchased"))}, sold ${qty(sum("sold"))}, adjusted ${qty(sum("adjusted"))}${closing != null ? `, closing ${qty(closing, it.unit)}` : ""}.`, `${it.name} ${pr.hi}: kharida ${qty(sum("purchased"))}, becha ${qty(sum("sold"))}, adjust ${qty(sum("adjusted"))}${closing != null ? `, bacha ${qty(closing, it.unit)}` : ""}.`) };
    },
  },
  get_stock_value: {
    kind: "read",
    description: "Total stock value now, by group.",
    async run(ctx) {
      const r = await data.stockValue();
      const head = say(ctx.lang, `Stock value: ${inr(r.total)}.`, `Stock ki value ${inr(r.total)} hai.`);
      return r.byGroup.length > 1 ? tabled(head, [["Group"], ["Value", true]], r.byGroup.map((g) => [g.group, wholeInr(g.value)]), r.byGroup.length, 8) : { reply: head };
    },
  },
  get_item: {
    kind: "read",
    description: "One item's details: group, stock, last sale and purchase price.",
    params: { item: s("Item name or code") },
    required: ["item"],
    async run(ctx, p) {
      const it = await item(str(p.item), p.item_id, "item", ctx.lang);
      const m = (await data.findItems({ query: it.name, id: it.id })).matches.find((x) => x.productId === it.id);
      if (!m) return { reply: it.name };
      return { reply: `${m.name} (${m.group}): ${say(ctx.lang, `stock ${qty(m.stockQty, m.unit)}, last sold at ${inr(m.lastSalePrice)}, last bought at ${inr(m.lastPurchasePrice)}.`, `stock ${qty(m.stockQty, m.unit)}, pichhli sale ${inr(m.lastSalePrice)}, pichhli kharid ${inr(m.lastPurchasePrice)}.`)}` };
    },
  },

  approved_report: {
    kind: "read",
    description: "Run an approved saved query from the list in the context (key), with a party, item, group or period if the question names one.",
    params: { key: s("Saved query key from the list"), party: s("Party name, if the query needs one"), item: s("Item name, if the query needs one"), group: s("Group name, if the query needs one"), period: e([...PERIODS]) },
    required: ["key"],
    async run(ctx, p) {
      const { runApproved } = await import("./query-registry");
      const { reply, table } = await runApproved(ctx.user, str(p.key), { party: str(p.party) || undefined, item: str(p.item) || undefined, group: str(p.group) || undefined, period: (str(p.period) || null) as never });
      return table.rows.length ? { reply, table } : { reply };
    },
  },

  // ----- reports -----
  get_profit: {
    kind: "read",
    description: "Gross profit and margin for a period (from costs entered on sales).",
    params: period,
    async run(ctx, p) {
      const pr = periodOf(p);
      const r = await data.profitReport(pr);
      const base = say(ctx.lang, `Gross profit ${pr.en}: ${inr(r.grossProfit)} on sales of ${inr(r.salesWithCostEntered)}${r.marginPct != null ? ` (margin ${r.marginPct}%)` : ""}.`, `${cap(pr.hi)} gross profit ${inr(r.grossProfit)}, ${inr(r.salesWithCostEntered)} ki sale par${r.marginPct != null ? ` (margin ${r.marginPct}%)` : ""}.`);
      return { reply: r.complete ? base : base + say(ctx.lang, ` Incomplete: ${inr(r.salesPendingCost)} of sales have no cost entered. Expenses are not deducted.`, ` Adhoora: ${inr(r.salesPendingCost)} ki sale ka cost nahi dala. Kharche nahi ghataye.`) };
    },
  },
  get_report: {
    kind: "read",
    description: "Summary report for a period (daily or monthly): sales, purchases, receipts, payments, expenses, gross profit, cash and bank now.",
    params: period,
    async run(ctx, p) {
      const pr = periodOf(p);
      const [sr, pu, rc, py, ex, cb] = await Promise.all([data.salesReport(pr), data.listPurchases({ ...pr, limit: 1 }), data.moneyReport({ ...pr, type: "RECEIPT" }), data.moneyReport({ ...pr, type: "PAYMENT" }), data.moneyReport({ ...pr, type: "EXPENSE" }), data.cashBank({})]);
      const L = ctx.lang;
      return {
        reply:
          say(L, `Report ${pr.en}:`, `${cap(pr.hi)} ki report:`) +
          "\n" +
          list([
            `${say(L, "Sales", "Sale")}: ${inr(sr.totalSales)} (${sr.entries})`,
            `${say(L, "Purchases", "Purchase")}: ${inr(pu.total)} (${pu.entries})`,
            `${say(L, "Receipts", "Receipts")}: ${inr(rc.total)}`,
            `${say(L, "Payments", "Payments")}: ${inr(py.total)}`,
            `${say(L, "Expenses", "Kharche")}: ${inr(ex.total)}`,
            `${say(L, "Gross profit", "Gross profit")}: ${inr(sr.profit.grossProfit)}${sr.profit.complete ? "" : say(L, " (incomplete)", " (adhoora)")}`,
            `${say(L, "Cash now", "Abhi cash")}: ${inr(cb.cashTotal)} · ${say(L, "Bank/UPI now", "Abhi bank/UPI")}: ${inr(cb.bankAndUpiTotal)}`,
          ]),
      };
    },
  },
  get_entry: {
    kind: "read",
    description: "One entry by its number (S-0012, P-0003, R-0001 …).",
    params: { number: s("Entry number") },
    required: ["number"],
    async run(ctx, p) {
      const r = await data.findEntry({ number: p.number });
      if (!("number" in r) || !r.number) return { reply: say(ctx.lang, `No entry numbered ${str(p.number).toUpperCase()}.`, `${str(p.number).toUpperCase()} number ki koi entry nahi mili.`) };
      const lines = (r.lines ?? []).slice(0, 6).map((l) => ("qty" in l && l.qty != null ? `${l.item}: ${qty(l.qty as number, (l as { unit?: string }).unit)} × ${inr((l as { rate?: number | null }).rate ?? null)} = ${inr(l.amount)}` : `${l.item}: ${inr(l.amount)}`));
      return { reply: `${r.number} · ${r.type} · ${dmy(r.date)}${r.party ? ` · ${r.party}` : ""}\n${say(ctx.lang, "Amount", "Amount")} ${inr(r.amount)} · ${r.status}${lines.length ? "\n" + list(lines) : ""}` };
    },
  },

  // ----- entries (prepared for the user to confirm; nothing is saved here) -----
  create_sale: {
    kind: "entry",
    description: "Prepare a sale (customer optional for a fully paid walk-in sale).",
    params: { customer: s("Customer name"), items: itemsP(true), ...payP, discount: n("Discount ₹ on the bill"), freight: n("Freight ₹"), channel: e(["retail", "wholesale"]), date: s("YYYY-MM-DD, only if not today"), note: s("Remarks") },
    async run(ctx, p) {
      editor(ctx);
      const c = await party(p, "customer", ctx.lang, p.channel === "wholesale");
      const ls = await lines(p, ctx, { price: "sale" });
      const pay = await settle(p, ctx, "in");
      if (pay.mode !== "full" && !c) throw new NeedMore(say(ctx.lang, "For a credit sale I need the customer's name. Who is it?", "Udhaar sale ke liye customer ka naam chahiye. Kaun hai?"), { missing: ["customer"] });
      const d = await drafts.prepareSale(ctx, { partyId: c?.id, channel: p.channel === "wholesale" ? "WHOLESALE" : "RETAIL", lines: ls.map(({ productId, qty, rate }) => ({ productId, qty, rate })), discount: p.discount, freight: p.freight, payment: pay.mode, received: pay.amount, accountId: pay.accountId, date: p.date, note: p.note });
      return { reply: preparedReply(d, ctx.lang), draft: d };
    },
  },
  create_purchase: {
    kind: "entry",
    description: "Prepare a purchase (stock in) from a supplier.",
    params: { supplier: s("Supplier name"), items: itemsP(true), ...payP, freight: n("Freight ₹"), bill_no: s("Supplier's bill number"), date: s("YYYY-MM-DD, only if not today"), note: s("Remarks") },
    async run(ctx, p) {
      editor(ctx);
      const sup = await party(p, "supplier", ctx.lang, false);
      const ls = await lines(p, ctx, { price: "purchase" });
      const pay = await settle(p, ctx, "out");
      if (pay.mode !== "full" && !sup) throw new NeedMore(say(ctx.lang, "For a credit purchase I need the supplier's name. Who is it?", "Udhaar purchase ke liye supplier ka naam chahiye. Kaun hai?"), { missing: ["supplier"] });
      const d = await drafts.preparePurchase(ctx, { partyId: sup?.id, lines: ls.map(({ productId, qty, rate }) => ({ productId, qty, rate })), freight: p.freight, payment: pay.mode, paid: pay.amount, accountId: pay.accountId, billNo: p.bill_no, date: p.date, note: p.note });
      return { reply: preparedReply(d, ctx.lang), draft: d };
    },
  },
  record_receipt: {
    kind: "entry",
    description: "Prepare money received from a party (e.g. a customer paying dues). Not for money taken with a sale.",
    params: { party: s("Who paid"), amount: n("Amount ₹"), payment: e(["cash", "upi", "bank", "card", "cheque"]), account: s("Account name if named"), reference: s("Cheque / UPI ref"), date: s("YYYY-MM-DD, only if not today"), note: s("Remarks") },
    run: (ctx, p) => money("RECEIPT", ctx, p),
  },
  record_payment: {
    kind: "entry",
    description: "Prepare money paid to a party (e.g. paying a supplier).",
    params: { party: s("Who was paid"), amount: n("Amount ₹"), payment: e(["cash", "upi", "bank", "card", "cheque"]), account: s("Account name if named"), reference: s("Cheque / UPI ref"), date: s("YYYY-MM-DD, only if not today"), note: s("Remarks") },
    run: (ctx, p) => money("PAYMENT", ctx, p),
  },
  record_expense: {
    kind: "entry",
    description: "Prepare a shop expense (rent, tea, electricity …).",
    params: { category: s("Expense category as said"), amount: n("Amount ₹"), payment: e(["cash", "upi", "bank", "card"]), account: s("Account name if named"), date: s("YYYY-MM-DD, only if not today"), note: s("What it was for") },
    async run(ctx, p) {
      editor(ctx);
      const cat = await named("expenseCategory", p, "category", { en: "expense category", hi: "kharche ki category" }, ctx.lang);
      const amount = num(p.amount);
      need(amount, "amount", { en: "How much was it?", hi: "Kitne ka tha?" }, ctx.lang);
      need(str(p.payment) || str(p.account) || p.account_id, "payment", { en: "Paid how: cash, UPI or bank?", hi: "Kaise diya: cash, UPI ya bank?" }, ctx.lang);
      const acc = await account(p, "account", str(p.payment).toLowerCase(), ctx.lang);
      const d = await drafts.prepareExpense(ctx, { categoryId: cat.id, amount, accountId: acc.id, date: p.date, note: p.note });
      return { reply: preparedReply(d, ctx.lang), draft: d };
    },
  },
  record_transfer: {
    kind: "entry",
    description: "Prepare moving money between the shop's own accounts (e.g. cash deposited in bank).",
    params: { from_account: s("From: account name, or cash / bank / upi"), to_account: s("To: account name, or cash / bank / upi"), amount: n("Amount ₹"), date: s("YYYY-MM-DD, only if not today"), note: s("Remarks") },
    async run(ctx, p) {
      editor(ctx);
      const amount = num(p.amount);
      need(amount, "amount", { en: "How much?", hi: "Kitna?" }, ctx.lang);
      const side = async (key: string) => {
        const said = str(p[key]).toLowerCase();
        need(said || p[key + "_id"], key, key === "from_account" ? { en: "From which account?", hi: "Kis account se?" } : { en: "Into which account?", hi: "Kis account mein?" }, ctx.lang);
        return METHOD[said] ? account({ [key + "_id"]: p[key + "_id"] }, key, said, ctx.lang) : account(p, key, "", ctx.lang);
      };
      const from = await side("from_account");
      const to = await side("to_account");
      const d = await drafts.prepareTransfer(ctx, { fromAccountId: from.id, toAccountId: to.id, amount, date: p.date, note: p.note });
      return { reply: preparedReply(d, ctx.lang), draft: d };
    },
  },
  day_end_sale: {
    kind: "entry",
    description: "Prepare the whole day's counter sales as one total: sales, margin, the bank/UPI part (rest is cash).",
    params: { group: s("Group name"), sales: n("Day's total sales ₹"), margin_pct: n("Margin %"), margin_amount: n("Or margin ₹"), bank_amount: n("Received in bank/UPI ₹"), bank_account: s("That account's name"), date: s("YYYY-MM-DD, only if not today") },
    async run(ctx, p) {
      editor(ctx);
      const g = await named("productGroup", p, "group", { en: "group", hi: "group" }, ctx.lang);
      need(num(p.sales), "sales", { en: "What were the day's total sales?", hi: "Din ki total sale kitni thi?" }, ctx.lang);
      const bankAmt = num(p.bank_amount) ?? 0;
      const bank = bankAmt > 0 ? await account(p, "bank_account", "upi", ctx.lang) : null;
      const d = await drafts.prepareDayEnd(ctx, { groupId: g.id, sales: num(p.sales), marginPct: p.margin_pct, marginAmount: p.margin_amount, bankAmount: bankAmt, bankAccountId: bank?.id, date: p.date });
      return { reply: preparedReply(d, ctx.lang), draft: d };
    },
  },
  create_return: {
    kind: "entry",
    description: "Prepare a sales return (goods back from a customer) or purchase return (goods back to a supplier) against a bill number.",
    params: { kind: e(["sale", "purchase"]), bill_number: s("Original bill number, e.g. S-0012"), items: { type: "array", items: { type: "object", properties: { item: s("Item"), qty: n("Quantity") }, required: ["item"] } }, refund: e(["cash", "account"], "cash = money given back now; account = adjusted in the party's balance"), payment: e(["cash", "upi", "bank"], "For a cash refund: how"), date: s("YYYY-MM-DD, only if not today"), note: s("Reason") },
    async run(ctx, p) {
      editor(ctx);
      need(str(p.bill_number), "bill_number", { en: "Which bill is it against? Please give the bill number.", hi: "Kis bill ka return hai? Bill number batayein." }, ctx.lang);
      need(str(p.refund), "refund", { en: "Give the money back now (cash), or adjust it in their account?", hi: "Paise abhi wapas (cash) ya unke account mein adjust?" }, ctx.lang);
      const items = Array.isArray(p.items) && p.items.length ? await lines(p, ctx, { price: false }) : undefined;
      const acc = p.refund === "cash" ? await account(p, "account", str(p.payment).toLowerCase() || "cash", ctx.lang) : null;
      const d = await drafts.prepareReturn(ctx, { kind: p.kind === "purchase" ? "PURCHASE" : "SALE", billNumber: p.bill_number, items: items?.map(({ productId, qty }) => ({ productId, qty })), refund: p.refund, accountId: acc?.id, date: p.date, note: p.note });
      return { reply: preparedReply(d, ctx.lang), draft: d };
    },
  },
  save_party: {
    kind: "entry",
    description: "Prepare a new customer / supplier, or changes to an existing one (give 'existing').",
    params: { existing: s("Name of the existing party to change (leave out for a new one)"), name: s("Name"), role: e(["customer", "supplier", "both"]), phone: s("Mobile"), whatsapp: s("WhatsApp"), town: s("Town"), address: s("Address"), opening_balance: n("Opening balance ₹ (owner only)"), opening_side: e(["receivable", "payable"]) },
    async run(ctx, p) {
      editor(ctx);
      const ex = str(p.existing) || p.existing_id ? await party({ party: p.existing, party_id: p.existing_id }, "party", ctx.lang, true) : null;
      if (!ex) need(str(p.name), "name", { en: "What is the name?", hi: "Naam kya hai?" }, ctx.lang);
      const role = p.role === "supplier" ? "SUPPLIER" : p.role === "both" ? "BOTH" : p.role === "customer" ? "CUSTOMER" : undefined;
      const d = await drafts.prepareParty(ctx, { partyId: ex?.id, name: p.name || undefined, role, phone: p.phone, whatsapp: p.whatsapp, town: p.town, address: p.address, openingBalance: p.opening_balance, openingSide: p.opening_side === "payable" ? "WE_OWE" : "THEY_OWE" });
      return { reply: preparedReply(d, ctx.lang), draft: d };
    },
  },
  create_item: {
    kind: "entry",
    description: "Prepare a new item (product).",
    params: { name: s("Item name"), group: s("Group name"), unit: s("pcs, dzn, kg … (default pcs)"), sale_price: n("Usual sale price"), purchase_price: n("Usual purchase price") },
    async run(ctx, p) {
      editor(ctx);
      need(str(p.name), "name", { en: "What is the item called?", hi: "Item ka naam kya hai?" }, ctx.lang);
      const g = await named("productGroup", p, "group", { en: "group", hi: "group" }, ctx.lang);
      const d = await drafts.prepareItem(ctx, { name: p.name, groupId: g.id, unit: p.unit, salePrice: p.sale_price, purchasePrice: p.purchase_price });
      return { reply: preparedReply(d, ctx.lang), draft: d };
    },
  },
  stock_adjustment: {
    kind: "entry",
    description: "Prepare a stock adjustment (damaged, missing, found, counted). Needs a tap on Confirm.",
    params: { items: { type: "array", items: { type: "object", properties: { item: s("Item"), qty: n("+ to add, − to remove"), reason: s("Reason") }, required: ["item", "qty"] } }, date: s("YYYY-MM-DD, only if not today"), note: s("Remarks") },
    async run(ctx, p) {
      editor(ctx);
      const ls = await lines(p, ctx, { price: false, signed: true });
      const d = await drafts.prepareAdjustment(ctx, { lines: ls.map((l) => ({ productId: l.productId, qty: l.qty, reason: l.reason ?? str(p.note) ?? "Adjustment" })), date: p.date, note: p.note });
      return { reply: preparedReply(d, ctx.lang), draft: d };
    },
  },
  cancel_entry: {
    kind: "entry",
    description: "Prepare cancelling an existing entry (owner only). Needs a tap on Confirm.",
    params: { number: s("Entry number"), reason: s("Reason") },
    async run(ctx, p) {
      editor(ctx);
      need(str(p.number), "number", { en: "Which entry number?", hi: "Kaun si entry (number)?" }, ctx.lang);
      need(str(p.reason), "reason", { en: "Why is it being cancelled?", hi: "Cancel kyun karna hai?" }, ctx.lang);
      const d = await drafts.prepareCancel(ctx, { number: p.number, reason: p.reason });
      return { reply: preparedReply(d, ctx.lang), draft: d };
    },
  },

  // ----- the entry waiting for confirmation -----
  confirm_entry: {
    kind: "action",
    description: "Save the entry waiting for confirmation, ONLY when the user clearly says yes / save / haan kar do to it.",
    async run(ctx) {
      const d = await drafts.pendingDraft(ctx.user, ctx.conversationId);
      if (!d) return { reply: say(ctx.lang, "There is no entry waiting to be saved.", "Save karne ke liye koi entry nahi hai.") };
      const r = await drafts.confirmDraft(ctx.user, d.id, "voice");
      return { reply: r.message, saved: r };
    },
  },
  discard_entry: {
    kind: "action",
    description: "Throw away the entry waiting for confirmation (cancel / no / rehne do).",
    async run(ctx) {
      const d = await drafts.pendingDraft(ctx.user, ctx.conversationId);
      if (!d) return { reply: say(ctx.lang, "Nothing was waiting.", "Koi entry pending nahi thi.") };
      await drafts.cancelDraft(ctx.user, d.id);
      return { reply: say(ctx.lang, "Discarded. Nothing was saved.", "Hata diya. Kuch save nahi hua."), discarded: d.id };
    },
  },

  // ----- talk -----
  clarify: {
    kind: "meta",
    description: "Ask one short question when it is unclear what the user wants.",
    params: { question: s("The question, in the user's language"), options: { type: "array", items: { type: "string" }, description: "2 to 5 short answers the user can tap" } },
    required: ["question"],
    async run(ctx, p) {
      const reply = str(p.question).slice(0, 300) || say(ctx.lang, "Sorry, could you say that again?", "Maaf kijiye, dobara bolenge?");
      const choices = optionList(p.options);
      return choices.length >= 2 ? { reply, choices } : { reply };
    },
  },
  chat: {
    kind: "meta",
    description: "Greetings, thanks, or 'what can you do'. One short sentence.",
    params: { reply: s("Short reply in the user's language") },
    required: ["reply"],
    async run(ctx, p) {
      return { reply: str(p.reply).slice(0, 300) || HELP[ctx.lang] };
    },
  },
};

export const HELP: Record<Lang, string> = {
  en: 'I can make sales, purchases, receipts, payments and expenses for you to confirm, and answer questions like "today\'s sales", "cash balance", "Rahul\'s balance" or "Commander bag stock".',
  hi: 'Main sale, purchase, receipt, payment aur kharche ki entry bana sakta hoon (aap confirm karein), aur "aaj ki sale", "cash kitna hai", "Rahul ka balance", "Commander bag ka stock" jaise sawalon ka jawab de sakta hoon.',
};

async function money(type: "RECEIPT" | "PAYMENT", ctx: OpCtx, p: P): Promise<OpResult> {
  editor(ctx);
  const who = (await party(p, "party", ctx.lang, true))!;
  const amount = num(p.amount);
  need(amount && amount > 0 ? amount : null, "amount", { en: "How much?", hi: "Kitne rupaye?" }, ctx.lang);
  need(str(p.payment) || str(p.account) || p.account_id, "payment", type === "RECEIPT" ? { en: "Received how: cash, UPI or bank?", hi: "Kaise mila: cash, UPI ya bank?" } : { en: "Paid how: cash, UPI or bank?", hi: "Kaise diya: cash, UPI ya bank?" }, ctx.lang);
  const acc = await account(p, "account", str(p.payment).toLowerCase(), ctx.lang);
  const d = await drafts.prepareMoney(ctx, { type, partyId: who.id, amount, accountId: acc.id, reference: p.reference, date: p.date, note: p.note });
  return { reply: preparedReply(d, ctx.lang), draft: d };
}

function voucherReply(lang: Lang, word: string, pr: Period, who: string | undefined, r: Awaited<ReturnType<typeof data.listSales>>): OpResult {
  const head = say(lang, `${word}${who ? ` (${who})` : ""} ${pr.en}: ${r.entries} entries, ${inr(r.total)}${r.unpaid ? `, unpaid ${inr(r.unpaid)}` : ""}.`, `${cap(pr.hi)} ${word}${who ? ` (${who})` : ""}: ${r.entries} entries, ${inr(r.total)}${r.unpaid ? `, baaki ${inr(r.unpaid)}` : ""}.`);
  if (!r.latest.length) return { reply: head };
  return tabled(head, who ? [["No."], ["Amount", true], ["Status"]] : [["No."], ["Party"], ["Amount", true], ["Status"]], r.latest.map((v) => (who ? [v.number, inr(v.amount), String(v.status)] : [v.number, (v.party ?? "—") as string, inr(v.amount), String(v.status)])));
}

/** Answers offered as buttons: short, distinct, at most five. */
export function optionList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) {
    const t = str(x).slice(0, 40);
    if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.slice(0, 5);
}

// ---------- for Gemini ----------

export const isEntry = (op: string) => OPS[op]?.kind === "entry";

// ---------- the compact form sent to Gemini ----------
// One function, "act", whose 'op' names the operation, instead of one declaration per operation:
// the parameters operations share (party, items, amount, payment, period …) are declared once, and
// each operation is one short line in the instruction. About a third of the tokens of the long form.

type Schema = { type?: string; enum?: string[]; description?: string; items?: Schema; properties?: Record<string, Schema>; required?: string[] };
// short hints for the shared fields (the operation lines say which fields each operation takes)
const HINT: Record<string, string> = {
  period: "or from/to",
  from: "YYYY-MM-DD",
  to: "YYYY-MM-DD",
  date: "YYYY-MM-DD, only if not today",
  payment: "only as said; credit = udhaar",
  paid_amount: "for partial",
  paid_by: "for partial",
  account: "only if named",
  items: "item as said, qty, price per unit as said",
  qty: "+ add, − remove for stock_adjustment",
  kind: "cash/bank/all for get_cash_bank; sale/purchase for create_return",
  refund: "cash = money back now; account = adjusted in balance",
  existing: "save_party: name of the party to change",
  question: "clarify: one short question in the user's language",
  options: "clarify: 2-5 short answers to tap, when the answer is one of a few",
  reply: "chat: one short sentence",
};

/** The shared parameters of every operation, merged into one schema (enums joined). */
function mergedParams(): Record<string, Schema> {
  const out: Record<string, Schema> = {};
  const merge = (a: Schema | undefined, b: Schema): Schema => {
    if (!a) return structuredClone(b);
    const m: Schema = { ...a };
    if (a.enum && b.enum) m.enum = [...new Set([...a.enum, ...b.enum])];
    if (a.items && b.items) m.items = merge(a.items, b.items);
    if (a.properties && b.properties) m.properties = Object.fromEntries([...new Set([...Object.keys(a.properties), ...Object.keys(b.properties)])].map((k) => [k, merge(a.properties![k], b.properties![k] ?? a.properties![k])]));
    return m;
  };
  for (const op of Object.values(OPS)) for (const [k, v] of Object.entries(op.params ?? {})) out[k] = merge(out[k], v as Schema);
  const slim = (x: Schema, key: string): Schema => {
    const r: Schema = { type: x.type };
    if (x.enum) r.enum = x.enum;
    if (HINT[key]) r.description = HINT[key];
    if (x.items) r.items = slim(x.items, "");
    if (x.properties) {
      r.properties = Object.fromEntries(Object.entries(x.properties).map(([k, v]) => [k, slim(v, k)]));
      r.required = ["item"];
    }
    return r;
  };
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, slim(v, k)]));
}

/** The single function Gemini calls. */
export function actDeclaration(): FunctionDeclaration {
  return {
    name: "act",
    description: "Run one operation of the shop app with the values the user said.",
    parametersJsonSchema: {
      type: "object",
      properties: { op: { type: "string", enum: Object.keys(OPS) }, lang: e(["en", "hi"], "hi = Hindi or Hinglish"), heard: s("voice: exact transcript"), ...mergedParams() },
      required: ["op", "lang"],
    },
  };
}

/** One line per operation for the instruction: name(fields, * = needed): what it does. */
export function opLines(): string {
  return Object.entries(OPS)
    .map(([name, op]) => {
      const req = new Set(op.required ?? []);
      const f = Object.keys(op.params ?? {}).filter((k) => !(k in period) || k === "period").map((k) => (req.has(k) ? k + "*" : k));
      return `${name}(${f.join(",")}): ${op.description}`;
    })
    .join("\n");
}

/** The parameters an operation takes, from a compact call (drops anything that belongs to other operations). */
export function paramsFor(op: string, args: Record<string, unknown>): Record<string, unknown> {
  const keys = new Set(Object.keys(OPS[op]?.params ?? {}));
  return Object.fromEntries(Object.entries(args).filter(([k, v]) => keys.has(k) && v !== null && v !== ""));
}
