import "server-only";
// The AI assistant's conversation: one user message (voice or text) in, one answer out.
//
// Gemini only gets the functions below. Read functions return figures from the portal's own
// calculations; prepare_* functions only create a draft (nothing is saved); confirm_entry saves the
// draft waiting in this conversation, and only when the user clearly said yes to it. The model never
// gets SQL, other users' drafts, or any way to change data except through these functions.
import { z } from "zod";
import type { Content, FunctionDeclaration, Part } from "@google/genai";
import { db } from "../db";
import type { CurrentUser } from "../auth";
import { addDays, monthStart, todayStr, fmtDateLong } from "../dates";
import { getSettings } from "../settings";
import { canEdit } from "../roles";
import { aiConfig, AiUnavailable, callModel } from "./gemini";
import * as data from "./data";
import * as drafts from "./drafts";
import { ToolError } from "./data";

const MAX_STEPS = 8;
// the route may run 60 s (maxDuration); the turn stops well before, so the user always gets a reason
const TURN_BUDGET_MS = 50000;
export const RATE_LIMIT = { turns: 40, minutes: 5 };

// ---------- function declarations ----------

const str = (description: string) => ({ type: "string", description });
const numP = (description: string) => ({ type: "number", description });
const intP = (description: string) => ({ type: "integer", description });
const dateP = (what = "Date") => str(`${what}, YYYY-MM-DD. Leave out for today.`);
const range = { from: dateP("First day"), to: dateP("Last day") };
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });
const fn = (name: string, description: string, params = obj({})): FunctionDeclaration => ({ name, description, parametersJsonSchema: params });

const lineItems = (priceNote: string) => ({
  type: "array",
  description: "One line per item.",
  items: obj({ productId: intP("productId from find_items"), qty: numP("Quantity as said"), rate: numP(priceNote) }, ["productId", "qty", "rate"]),
});
const payment = { type: "string", enum: ["full", "partial", "none"], description: "full = paid in full now, partial = part paid now (give the amount), none = nothing paid now (on credit). Only what the user said." };

export const TOOLS: FunctionDeclaration[] = [
  fn("respond", "Your answer to the user. Call it exactly once, last, after any other functions.", obj({
    heard: str("What the user said in their latest message, written out exactly (a transcript when it was voice; for text, repeat it)."),
    reply: str("Your answer to show on screen. Short and clear. Use ₹ and Indian number format (₹1,70,000). Same language as the user (English, Hindi or Hinglish in Latin letters)."),
    speak: str("The same answer for reading aloud: one or two short sentences, no tables or symbols other than ₹. Use Devanagari when the language is Hindi."),
    language: { type: "string", enum: ["en-IN", "hi-IN"], description: "Language of 'speak'." },
  }, ["heard", "reply", "speak", "language"])),

  // --- look up ---
  fn("find_items", "Search items (products) by name or code. Returns productId, group, unit, stock in hand and the last sale / purchase price (history, not a price to use).", obj({ query: str("Item name as said, e.g. 'green commander bag'") }, ["query"])),
  fn("find_parties", "Search customers / suppliers (parties) by name or mobile. Returns partyId, role, receivable (In) and payable (Out).", obj({ query: str("Name or mobile number") }, ["query"])),
  fn("party_balance", "One party's balance (receivable (In), payable (Out)), totals and latest statement lines. Give from/to for a period.", obj({ partyId: intP("partyId"), ...range }, ["partyId"])),
  fn("outstanding", "Largest Receivable (In) (side=receive) or Payable (Out) (side=pay) balances.", obj({ side: { type: "string", enum: ["receive", "pay"] }, limit: intP("How many, default 10") }, ["side"])),
  fn("get_stock", "Stock in hand by item. query: an item name; group: a group name; lowOnly: only items at or below their low-stock level.", obj({ query: str("Item name (optional)"), group: str("Group name (optional)"), lowOnly: { type: "boolean" } })),
  fn("stock_movement", "Day-by-day stock of one item: opening, purchased, adjusted, sold, closing.", obj({ query: str("Item name"), ...range }, ["query"])),
  fn("stock_value", "Total stock value now, by group."),
  fn("sales_report", "Sales totals for a period: retail, wholesale, cash, bank/UPI, credit, returns, profit on costed sales. from=to=today for today.", obj(range)),
  fn("top_selling", "Best-selling items, groups or parties in a period, by sales value.", obj({ ...range, by: { type: "string", enum: ["item", "group", "party"] }, limit: intP("How many, default 5") })),
  fn("profit_report", "Gross profit and margin for a period, from the costs entered on sales. Says when it is incomplete.", obj(range)),
  fn("list_sales", "Sales in a period (optionally one party): count, total, unpaid and the latest entries.", obj({ ...range, partyId: intP("Only this party (optional)"), limit: intP("How many entries, default 10") })),
  fn("list_purchases", "Purchases in a period (optionally one supplier): count, total, unpaid and the latest entries.", obj({ ...range, partyId: intP("Only this party (optional)"), limit: intP("How many entries, default 10") })),
  fn("money_report", "Receipts (money received from parties), payments (to parties) or expenses in a period.", obj({ ...range, type: { type: "string", enum: ["RECEIPT", "PAYMENT", "EXPENSE"] }, partyId: intP("Only this party (optional)") }, ["type"])),
  fn("cash_bank", "Balance of every cash / bank / UPI account now, or at the end of a date.", obj({ date: str("YYYY-MM-DD (optional; default now)") })),
  fn("find_entry", "One entry by its number (S-0012, P-0003, R-0001, SR-0001 ...): party, items, amounts, status.", obj({ number: str("Entry number") }, ["number"])),

  // --- prepare (nothing is saved until the user confirms) ---
  fn("prepare_sale", "Prepare a sale for the user to check. Nothing is saved. Item-wise: reduces item stock when saved.", obj({
    partyId: intP("Customer's partyId (leave out for a walk-in customer who paid in full)"),
    channel: { type: "string", enum: ["RETAIL", "WHOLESALE"], description: "Default RETAIL. WHOLESALE only when the user says wholesale." },
    lines: lineItems("Selling price per unit as the user said it"),
    discount: numP("Discount in rupees on the whole bill (optional)"),
    freight: numP("Freight / transport charged (optional)"),
    payment,
    received: numP("Amount received now, only for payment=partial"),
    accountId: intP("Account the money went into (cash / bank / UPI), when anything was received"),
    date: dateP(),
    note: str("Remarks (optional)"),
  }, ["lines", "payment"])),
  fn("prepare_purchase", "Prepare a purchase (stock in) for the user to check. Nothing is saved.", obj({
    partyId: intP("Supplier's partyId"),
    lines: lineItems("Purchase price per unit as the user said it"),
    freight: numP("Freight / transport (optional)"),
    payment,
    paid: numP("Amount paid now, only for payment=partial"),
    accountId: intP("Account the money was paid from, when anything was paid"),
    billNo: str("Supplier's bill number (optional)"),
    date: dateP(),
    note: str("Remarks (optional)"),
  }, ["lines", "payment"])),
  fn("prepare_money", "Prepare money received from a party (RECEIPT, e.g. a customer paying their dues) or paid to a party (PAYMENT, e.g. paying a supplier). Not for money taken with a sale itself.", obj({
    type: { type: "string", enum: ["RECEIPT", "PAYMENT"] },
    partyId: intP("partyId"),
    amount: numP("Amount in rupees"),
    accountId: intP("Cash / bank / UPI account"),
    reference: str("Cheque / UPI reference (optional)"),
    date: dateP(),
    note: str("Remarks (optional)"),
  }, ["type", "partyId", "amount", "accountId"])),
  fn("prepare_expense", "Prepare a shop expense (rent, tea, electricity ...).", obj({ categoryId: intP("Expense category id from the list"), amount: numP("Amount"), accountId: intP("Paid from"), date: dateP(), note: str("What it was for") }, ["categoryId", "amount", "accountId"])),
  fn("prepare_transfer", "Prepare moving money between the shop's own accounts (e.g. cash deposited in bank).", obj({ fromAccountId: intP("From"), toAccountId: intP("To"), amount: numP("Amount"), date: dateP(), note: str("Remarks (optional)") }, ["fromAccountId", "toAccountId", "amount"])),
  fn("prepare_day_end_sale", "Prepare the whole day's retail counter sales as one total (when each sale isn't written down): sales, margin, bank/UPI part; the rest is cash.", obj({ groupId: intP("Group from the list"), sales: numP("The day's total sales"), marginPct: numP("Margin % of sales"), marginAmount: numP("Or margin in rupees"), bankAmount: numP("Received in bank / UPI (optional)"), bankAccountId: intP("That bank / UPI account"), date: dateP() }, ["groupId", "sales"])),
  fn("prepare_return", "Prepare a sales return (goods back from a customer) or purchase return (goods back to a supplier) against a bill.", obj({
    kind: { type: "string", enum: ["SALE", "PURCHASE"] },
    billNumber: str("Number of the original sale / purchase, e.g. S-0012"),
    items: { type: "array", description: "Items and quantities returned; leave out to return everything left on the bill.", items: obj({ productId: intP("productId"), qty: numP("Quantity") }, ["productId", "qty"]) },
    refund: { type: "string", enum: ["cash", "account"], description: "cash = money given back now (cash/bank); account = adjusted in the party's balance" },
    accountId: intP("Account for a cash refund"),
    date: dateP(),
    note: str("Reason (optional)"),
  }, ["kind", "billNumber", "refund"])),
  fn("prepare_party", "Prepare a new customer / supplier, or changes to an existing one (give partyId). Opening balance: owner only.", obj({
    partyId: intP("Existing party to update (leave out for a new one)"),
    name: str("Name"),
    role: { type: "string", enum: ["CUSTOMER", "SUPPLIER", "BOTH"] },
    phone: str("Mobile"),
    whatsapp: str("WhatsApp"),
    town: str("Town"),
    address: str("Address"),
    contactPerson: str("Contact person"),
    notes: str("Notes"),
    openingBalance: numP("Opening balance (owner only)"),
    openingSide: { type: "string", enum: ["THEY_OWE", "WE_OWE"] },
  })),
  fn("prepare_item", "Prepare a new item (product). It needs a group.", obj({ name: str("Item name"), groupId: intP("Group id from the list"), unit: str("Unit, e.g. pcs, dzn, kg (default pcs)"), salePrice: numP("Usual sale price (optional)"), purchasePrice: numP("Usual purchase price (optional)") }, ["name", "groupId"])),
  fn("prepare_stock_adjustment", "Prepare a stock adjustment (damaged, missing, found, counted). Sensitive: needs a tap on Confirm.", obj({
    lines: { type: "array", items: obj({ productId: intP("productId"), qty: numP("+ to add, − to remove"), reason: str("Reason") }, ["productId", "qty", "reason"]) },
    date: dateP(),
    note: str("Remarks (optional)"),
  }, ["lines"])),
  fn("prepare_cancel_entry", "Prepare cancelling an existing entry (owner only). Sensitive: needs a tap on Confirm.", obj({ number: str("Entry number"), reason: str("Reason") }, ["number", "reason"])),

  fn("confirm_entry", "Save the entry that is waiting for confirmation, ONLY when the user's latest message clearly says yes / save it / haan kar do to that entry. Never on your own. Sensitive entries can't be confirmed this way."),
  fn("discard_entry", "Throw away the entry waiting for confirmation, when the user says cancel / no / rehne do."),
];

// ---------- instructions ----------

async function systemPrompt(user: CurrentUser, pending: Awaited<ReturnType<typeof drafts.pendingDraft>>) {
  const today = todayStr();
  const [settings, accounts, groups, cats] = await Promise.all([
    getSettings(),
    db.account.findMany({ where: { active: true }, select: { id: true, name: true, type: true }, orderBy: { id: "asc" } }),
    db.productGroup.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    db.expenseCategory.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const lastMonthEnd = addDays(monthStart(today), -1);
  const editor = canEdit(user.role);
  return `You are the shop assistant inside the "${settings.shopName}" accounts app (India, currency INR). The user talks to you by voice or text in English, Hindi or Hinglish. You help with daily entries and answer questions about the business, using ONLY the functions given.

Today is ${fmtDateLong(today)} (${today}). Yesterday: ${addDays(today, -1)}. This month: ${monthStart(today)} to ${today}. Last month: ${monthStart(lastMonthEnd)} to ${lastMonthEnd}. This week: ${addDays(today, -6)} to ${today}.
Signed in: ${user.name}, role ${user.role}${editor ? "" : " (VIEW ONLY: may ask questions but can't prepare or save any entry)"}${user.role === "OWNER" ? "" : ". Only the owner can cancel entries or set opening balances"}.

Accounts (accountId: name, type): ${accounts.map((a) => `${a.id}: ${a.name} (${a.type})`).join("; ") || "none"}.
Groups (groupId: name): ${groups.map((g) => `${g.id}: ${g.name}`).join("; ") || "none"}.
Expense categories (categoryId: name): ${cats.map((c) => `${c.id}: ${c.name}`).join("; ") || "none"}.
Payment words: cash / nakad → the CASH account; UPI, GPay, PhonePe, Paytm, online → a UPI account (or a bank account if there is no UPI account); bank, cheque, NEFT → a BANK account. If more than one account fits and the user didn't say which, ask.

How to work:
1. Every turn ends with exactly one call to respond. Put the exact words the user said in 'heard'.
2. Questions about the business: call the read functions and answer from their results only. Never make up or estimate a figure. If a result says profit is incomplete or a value is estimated, say so in a few words. Keep numbers exact, in ₹ with Indian commas.
3. Entries (sale, purchase, receipt, payment, expense, transfer, day-end total, return, party, item, stock adjustment, cancel): first find the party and the items with find_parties / find_items. Use the ids they return; never invent ids.
   - If a name matches several records or none, ask the user which one (list up to 3 names). If an item is not found, say so and offer to add it as a new item (prepare_item needs the group).
   - Ask only for what is missing and needed: the item, quantity, price, the party when there is credit, and how it was paid. Ask one short question at a time. Never ask again for something already said in this conversation.
   - Never invent or assume a price, quantity, party, or payment. The last price from find_items is history: you may mention it ("last time ₹850, same?") but use it only if the user agrees.
   - Never assume money was received or paid. If the user didn't say, ask "How did they pay: cash, UPI, or on credit (udhaar)?" "Payment cash mein mil gaya" = full, in cash. "Udhaar", "baad mein dega", "credit" = none.
   - When you have everything, call the prepare_ function. Do not add totals yourself; the app works them out and shows the preview. Then in respond, say in one or two sentences what you prepared (party, items, total from the preview, payment) and ask "Shall I save it?".
   - If a prepare_ function returns an error, fix it or ask the user. Never say an entry is ready when prepare failed.
4. Corrections ("quantity teen kar do", "price 800 hai", "make it UPI"): call the same prepare_ function again with the full corrected entry. It replaces the one shown.
5. Saving: only the user decides. When the user's latest message clearly says yes / save / haan / theek hai kar do to the entry waiting, call confirm_entry. Report exactly what it returns: if it says SAVED, give the entry number; if it says it failed, give the reason. Never say saved unless confirm_entry returned SAVED. If the user says no / cancel, call discard_entry.
6. A request for information is not an entry: "how much did Rahul buy" is a question, "Rahul ne 2 bag liye" is an entry.
7. Be brief and friendly, like a helpful shop assistant. Reply in the user's language and style (Hinglish in Latin letters for Hinglish). For balances say "Receivable (In)" (money that will come in to the shop) and "Payable (Out)" (money the shop has to pay), never "owe", "to receive" or "to pay".
${pending ? `\nEntry waiting for confirmation in this conversation (not saved yet), draft ${pending.id}, ${pending.kind}${pending.sensitive ? ", SENSITIVE (needs a tap on Confirm)" : ""}${pending.status === "FAILED" ? `, last save FAILED: ${pending.error}` : ""}:\n${JSON.stringify({ preview: pending.preview, input: pending.payload })}\nIf the user corrects it, call its prepare_ function again with the whole entry and the change.` : "\nNo entry is waiting for confirmation."}`;
}

// ---------- the turn ----------

export const turnS = z.object({
  conversationId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/, "Missing conversation id; please reopen the assistant."),
  text: z.string().trim().max(2000).optional().nullable(),
  audio: z
    .object({
      mimeType: z.enum(["audio/wav", "audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/aac"]),
      // base64; about 60 seconds of 16 kHz mono WAV at most
      data: z.string().max(3_000_000, "That recording is too long. Please keep it under a minute.").regex(/^[A-Za-z0-9+/=]+$/, "The recording could not be read."),
    })
    .optional()
    .nullable(),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(2000) })).max(20).default([]),
});
export type TurnInput = z.infer<typeof turnS>;

export type TurnResult = {
  heard: string;
  reply: string;
  speak: string;
  language: "en-IN" | "hi-IN";
  /** the entry prepared in this turn, waiting for Confirm */
  draft: { id: number; kind: string; preview: drafts.Preview; sensitive: boolean } | null;
  /** an entry saved (or tried) in this turn because the user said yes */
  saved: drafts.DraftResult | null;
  /** the entry discarded in this turn */
  discarded: number | null;
};

type ToolLog = { name: string; args: unknown; ok: boolean; error?: string };

const READ: Record<string, (a: Record<string, unknown>) => Promise<unknown>> = {
  find_items: data.findItems,
  find_parties: data.findParties,
  party_balance: data.partyBalance,
  outstanding: data.outstanding,
  get_stock: data.getStock,
  stock_movement: data.stockMovement,
  stock_value: () => data.stockValue(),
  sales_report: data.salesReport,
  top_selling: data.topSelling,
  profit_report: data.profitReport,
  list_sales: data.listSales,
  list_purchases: data.listPurchases,
  money_report: data.moneyReport,
  cash_bank: data.cashBank,
  find_entry: data.findEntry,
};
type PrepareFn = (ctx: { user: CurrentUser; conversationId: string }, a: Record<string, unknown>) => Promise<drafts.Prepared>;
const PREPARE: Record<string, PrepareFn> = {
  prepare_sale: drafts.prepareSale,
  prepare_purchase: drafts.preparePurchase,
  prepare_money: drafts.prepareMoney,
  prepare_expense: drafts.prepareExpense,
  prepare_transfer: drafts.prepareTransfer,
  prepare_day_end_sale: drafts.prepareDayEnd,
  prepare_return: drafts.prepareReturn,
  prepare_party: drafts.prepareParty,
  prepare_item: drafts.prepareItem,
  prepare_stock_adjustment: drafts.prepareAdjustment,
  prepare_cancel_entry: drafts.prepareCancel,
};

const clip = (v: unknown, max = 12000) => {
  const s = JSON.stringify(v);
  return s.length <= max ? v : { truncated: true, text: s.slice(0, max) };
};

/** Runs one user message through Gemini and the tools. Throws AiUnavailable when Gemini can't answer. */
export async function runTurn(user: CurrentUser, raw: unknown): Promise<TurnResult> {
  const input = turnS.parse(raw);
  if (!input.text && !input.audio) throw new ToolError("Say or type something.");
  const started = Date.now();
  const since = new Date(started - RATE_LIMIT.minutes * 60000);
  // the rate check, the waiting entry and the prompt's lookups all at once (each is a trip to the database)
  const [recent, pending] = await Promise.all([db.aiTurn.count({ where: { userId: user.id, at: { gt: since } } }), drafts.pendingDraft(user, input.conversationId)]);
  if (recent >= RATE_LIMIT.turns) throw new AiUnavailable("Too many messages in a few minutes. Please wait a little and try again.", 429);

  const log: ToolLog[] = [];
  const result: TurnResult = { heard: input.text ?? "", reply: "", speak: "", language: "en-IN", draft: null, saved: null, discarded: null };
  const ctx = { user, conversationId: input.conversationId };
  let error: string | null = null;
  try {
    const system = await systemPrompt(user, pending);
    const contents: Content[] = input.history.map((h) => ({ role: h.role === "user" ? "user" : "model", parts: [{ text: h.text }] }));
    const now: Part[] = [];
    if (input.audio) now.push({ inlineData: { mimeType: input.audio.mimeType, data: input.audio.data } }, { text: "(Voice message above. Transcribe it into 'heard' and act on it.)" });
    if (input.text) now.push({ text: input.text });
    contents.push({ role: "user", parts: now });

    for (let step = 0; step < MAX_STEPS; step++) {
      if (Date.now() - started > TURN_BUDGET_MS) throw new AiUnavailable("The AI took too long to answer. Please try again.", 504);
      const { content } = await callModel({ system, contents, tools: TOOLS, deadline: started + TURN_BUDGET_MS });
      contents.push(content);
      const calls = (content.parts ?? []).filter((p) => p.functionCall).map((p) => p.functionCall!);
      if (!calls.length) {
        // a plain text answer (should not happen with mode ANY): show it
        result.reply = (content.parts ?? []).map((p) => p.text ?? "").join("").trim();
        result.speak = result.reply;
        break;
      }
      const respond = calls.find((c) => c.name === "respond");
      const one = async (c: (typeof calls)[number]): Promise<Part> => {
        const args = (c.args ?? {}) as Record<string, unknown>;
        let response: Record<string, unknown>;
        try {
          response = { result: clip(await runTool(c.name ?? "", args, ctx, result)) };
          log.push({ name: c.name ?? "", args, ok: true });
        } catch (e) {
          if (!(e instanceof ToolError)) console.error("ai tool", c.name, e);
          const msg = e instanceof ToolError || e instanceof z.ZodError ? (e instanceof z.ZodError ? e.issues[0]?.message ?? "Invalid input" : e.message) : "That lookup failed on the server.";
          response = { error: msg };
          log.push({ name: c.name ?? "", args, ok: false, error: msg });
        }
        return { functionResponse: { id: c.id, name: c.name, response } };
      };
      // lookups only read, so several run at once; anything that prepares, saves or discards runs one by one, in order
      const work = calls.filter((c) => c.name !== "respond");
      const reads = await Promise.all(work.map((c) => (READ[c.name ?? ""] ? one(c) : null)));
      const answers: Part[] = [];
      for (let i = 0; i < work.length; i++) answers.push(reads[i] ?? (await one(work[i])));
      if (respond) {
        const a = (respond.args ?? {}) as Record<string, unknown>;
        result.heard = String(a.heard ?? result.heard ?? "").slice(0, 2000);
        result.reply = String(a.reply ?? "").slice(0, 4000);
        result.speak = String(a.speak ?? a.reply ?? "").slice(0, 1000);
        result.language = a.language === "hi-IN" ? "hi-IN" : "en-IN";
        // respond came together with other calls: their results are already applied
        break;
      }
      contents.push({ role: "user", parts: answers });
    }
    if (!result.reply) {
      result.reply = "Sorry, I couldn't finish that. Please say it again, a little differently.";
      result.speak = result.reply;
    }
    // what the app did wins over what the model says: never show "saved" unless it was
    if (result.saved && result.saved.status !== "SAVED" && /save[d]?|ho gaya|ho gayi|created/i.test(result.reply) && !/not saved|nahi/i.test(result.reply)) {
      result.reply = result.saved.message;
      result.speak = result.saved.message;
    }
    return result;
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    throw e;
  } finally {
    await db.aiTurn
      .create({ data: { userId: user.id, conversationId: input.conversationId, input: input.audio ? "voice" : "text", heard: result.heard.slice(0, 2000) || null, reply: result.reply.slice(0, 4000) || null, tools: log as never, error, model: aiConfig().model, ms: Date.now() - started } })
      .catch((e) => console.error("ai log", e));
  }
}

async function runTool(name: string, args: Record<string, unknown>, ctx: { user: CurrentUser; conversationId: string }, result: TurnResult) {
  if (READ[name]) return READ[name](args);
  if (PREPARE[name]) {
    const p = await PREPARE[name](ctx, args);
    result.draft = { id: p.draftId, kind: p.kind, preview: p.preview, sensitive: p.sensitive };
    result.saved = null;
    return { prepared: true, draftId: p.draftId, preview: p.preview, sensitive: p.sensitive, next: p.sensitive ? "Show it and ask the user to tap Confirm." : "Show it and ask the user to confirm." };
  }
  if (name === "confirm_entry") {
    const d = await drafts.pendingDraft(ctx.user, ctx.conversationId);
    if (!d) throw new ToolError("There is no entry waiting for confirmation.");
    if (result.draft && result.draft.id === d.id) throw new ToolError("The user has not seen this entry yet. Show it first and ask.");
    const r = await drafts.confirmDraft(ctx.user, d.id, "voice");
    result.saved = r;
    return r;
  }
  if (name === "discard_entry") {
    const d = await drafts.pendingDraft(ctx.user, ctx.conversationId);
    if (!d) return { message: "Nothing was waiting." };
    const r = await drafts.cancelDraft(ctx.user, d.id);
    result.discarded = d.id;
    if (result.draft?.id === d.id) result.draft = null;
    return r;
  }
  throw new ToolError(`Unknown function ${name}.`);
}
