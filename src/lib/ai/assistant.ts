import "server-only";
// Shop Agent: one user message (voice or text) in, one answer out.
//
// The order of work keeps Gemini to the one thing only it can do, understanding free speech:
//   0. the AI switch (switch.ts, off unless the owner turns it on): while it is off, Gemini is never
//      called. Steps 1 and 2 answer from the shop's own queries, and a question they don't fully
//      understand gets an honest "can't answer that yet" with questions that work (route "unanswered");
//   1. a short answer to the assistant's own question ("cash", "850 each", "2") completes the
//      unfinished request kept on the server: no Gemini call (route "followup");
//   2. questions the app understands itself (direct.ts: words and dates, the shop's names, then the
//      predefined query that fits) and yes / no: no Gemini call (route "rule");
//   3. everything else (and every voice message) goes to Gemini once. It gets a short fixed
//      instruction, the list of approved operations (ops.ts), today's date and, when there is one,
//      the unfinished request or the entry on screen. It returns one function call: the operation
//      and the values the user said. It never gets customer or product lists, query results or SQL,
//      and its answer is not sent back to it (route "ai").
// The server then runs the operation: figures come from the portal's own queries and the reply is
// written from them; entries are only prepared (drafts.ts) and saved after the user confirms.
// Every message is logged with how it was routed, the queries run with their filters, time and result,
// and what Gemini cost (AiTurn; the owner reads it in Settings > Question log).
import { z } from "zod";
import type { Content, Part } from "@google/genai";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import type { CurrentUser } from "../auth";
import { todayStr, fmtDateLong } from "../dates";
import { nameKey } from "../quick-add";
import { aiConfig, AiUnavailable, callModel, costUsd, type Usage } from "./gemini";
import * as drafts from "./drafts";
import { ToolError } from "./data";
import { wantsAll } from "./chat-table";
import { OPS, HELP, NeedMore, say, actDeclaration, opLines, paramsFor, isEntry, type ChatTable, type Lang, type Pending } from "./ops";
import { DAY_WISE, SPLIT, clean, followUp, langOf, route } from "./router";
import { direct, suggestions } from "./direct";
import { opOf } from "./direct-ops";
import { aiEnabled } from "./switch";
import { shopNames, takeTrace, withTurn } from "./turn-context";
import { sourceOf, titleOf, type QueryRun } from "./query-info";
import { aiLimitStatus } from "./limit";
import { learnAlias } from "./alias";
import { matchCommand } from "./registry";
import { learnFromAnswer, markBad } from "./learning";
import { canTeach, reaction } from "./quality";
import { activeQueries, matchQuery } from "./query-registry";
import { knowledgeLines, noteInstruction, maybeLearnInBackground } from "./learning-centre";

// the route may run 60 s (maxDuration); the turn stops well before, so the user always gets a reason
const TURN_BUDGET_MS = 50000;
export const RATE_LIMIT = { turns: 40, minutes: 5 };
/** without AI a message costs nothing and takes a fraction of a second: only a runaway screen is stopped */
export const DIRECT_RATE_LIMIT = 150;
/** an unfinished request is kept this long */
const STATE_MINUTES = 30;

/** The one function Gemini calls; 'op' picks from the approved operations (the same every call, so Gemini's cache can reuse it). */
export const TOOLS = [actDeclaration()];

// Fixed, so it is the same text on every call (cheaper: Gemini caches a repeated beginning).
export const SYSTEM = `You turn a shop owner's message (English, Hindi or Hinglish; typed or spoken) into ONE call of act for a shop accounts app. You never answer from your own knowledge: the app looks up every figure and writes the reply.
Rules:
- Call act once, with op = one operation below (twice only when the user clearly asks two different things).
- Fill in only what the user said. Names exactly as spoken, in Roman (English) letters even for Hindi speech (the app finds the record). Numbers as digits. Never invent or work out prices, quantities, totals, balances, stock or payment.
- Periods: use period (today, yesterday, this_week = last 7 days, this_month, last_month) when it fits, otherwise from / to as YYYY-MM-DD from the date given.
- Payment: cash / nakad → cash; UPI, GPay, PhonePe, Paytm, online → upi; bank, NEFT, cheque → bank; udhaar, credit, baad mein → credit; part paid now → partial with paid_amount.
- "Rahul ko 2 bag diye" / "Rahul ne 2 bag liye" = create_sale. "ABC se maal aaya / kharida" = create_purchase. "Rahul ne 5000 diye" = record_receipt. "ABC ko 5000 diye" = record_payment. A question ("Rahul ne kitna liya?", "how much did we sell") is a get_ operation.
- When an unfinished request or an entry on screen is given and the message adds to or changes it, call that same op again with ALL its values: the earlier ones plus the change.
- Sales received / pending → get_sales_summary; date-wise / day-wise → get_sales_by_day; a follow-up on the previous question keeps its op and period.
- Yes / save / haan kar do to the entry on screen → confirm_entry. No / cancel / rehne do → discard_entry.
- If it is unclear what is wanted, call clarify with one short question in the user's language, and options (2-5 short answers to tap) when the answer is one of a few. Greetings, thanks or "what can you do" → chat.
- Always set lang: "hi" for Hindi or Hinglish, "en" for English. For a voice message, put the exact transcript in heard.
Operations (fields; * = needed):
${opLines()}`;

// ---------- input / output ----------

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
  // sent by the apps; no longer forwarded to Gemini (the server keeps the context it needs)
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
  /** how the message was handled: fixed patterns, a follow-up answer, an approved learned phrase, one Gemini call, stopped by the daily AI limit, or no predefined query fits (AI is off) */
  route: "rule" | "followup" | "learned" | "query" | "ai" | "limit" | "unanswered";
  /** answers to the question just asked, shown as buttons (tapping one sends it as the next message) */
  choices: string[];
  /** a list answer as a compact table; when there is one, apps show 'brief' above it instead of 'reply' */
  table: ChatTable | null;
  /** the reply without the lines the table already shows */
  brief: string;
};

/** The buttons for a question the agent asked: the names to pick from, or the ways of paying. */
export function choicesFor(state: Pending | null | undefined): string[] {
  if (!state) return [];
  if (state.choose?.options.length) return state.choose.options.slice(0, 8).map((o) => o.name);
  const want = state.missing?.length === 1 ? state.missing[0] : null;
  if (want === "payment" || want === "account") return ["Cash", "UPI", "Bank"];
  return [];
}

type Call = { op: string; params: Record<string, unknown>; command?: number; nowOnly?: boolean };

// ---------- helpers ----------

/** Ids picked earlier (from a list) stay when Gemini resends the same request with the same names. */
function keepIds(prev: Record<string, unknown>, next: Record<string, unknown>) {
  const out = { ...next };
  const same = (a: unknown, b: unknown) => typeof a === "string" && typeof b === "string" && (nameKey(a) === nameKey(b) || nameKey(a).includes(nameKey(b)) || nameKey(b).includes(nameKey(a)));
  for (const [k, v] of Object.entries(prev)) {
    if (!k.endsWith("_id")) continue;
    const base = k.slice(0, -3);
    if (out[base] === undefined || same(out[base], prev[base])) {
      out[k] = v;
      if (out[base] === undefined) out[base] = prev[base];
    }
  }
  if (Array.isArray(prev.items) && Array.isArray(out.items)) {
    out.items = (out.items as Record<string, unknown>[]).map((l, i) => {
      const old = (prev.items as Record<string, unknown>[])[i];
      return old?.item_id && same(l.item, old.item) ? { ...l, item_id: old.item_id } : l;
    });
  }
  return out;
}

/** The short context Gemini needs: today, and the unfinished request or entry on screen. Nothing else. */
function context(user: CurrentUser, state: Pending | null, pending: Awaited<ReturnType<typeof drafts.pendingDraft>>, last?: string | null) {
  const today = todayStr();
  const lines = [`Today: ${fmtDateLong(today)} (${today}). User role: ${user.role}.`];
  if (last) lines.push(last);
  if (state && (state.missing || state.choose || state.question) && !state.draftId) lines.push(`Unfinished request: ${state.op} ${JSON.stringify(strip(state.params))}${state.missing?.length ? `; still needed: ${state.missing.join(", ")}` : ""}. The assistant asked: "${state.question ?? ""}"`);
  if (pending) {
    if (state?.draftId === pending.id) lines.push(`Entry on screen, not saved yet: ${state.op} ${JSON.stringify(strip(state.params))}.`);
    else lines.push(`An entry is on screen, not saved yet: ${(pending.preview as unknown as drafts.Preview).title}.`);
  }
  return lines.join("\n");
}
/** Ids are the server's business; Gemini sees the names only. */
const strip = (p: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(p).filter(([k]) => !k.endsWith("_id")).map(([k, v]) => [k, Array.isArray(v) ? v.map((x) => (x && typeof x === "object" ? strip(x as Record<string, unknown>) : x)) : v]));

/** The reply for reading aloud: the first lines, without bullets. */
const speakable = (reply: string) =>
  reply
    .split("\n")
    .slice(0, 3)
    .map((l) => l.replace(/^•\s*/, ""))
    .join(". ")
    .replace(/\s+/g, " ")
    .slice(0, 400);

/** One outcome for the message, the most telling first (an entry saved beats a question answered). */
function outcomeOf(list: string[]) {
  for (const o of ["saved", "cancelled", "prepared", "failed", "not_understood", "asked", "limit", "answered"]) if (list.includes(o)) return o;
  return null;
}

/** Anything that looks like a credential is never written to the log. */
export function redact(t: string) {
  return t
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[key removed]")
    .replace(/\b(sk|pk|rk|ghp|gho|xox[abp])[-_][0-9A-Za-z_-]{16,}/g, "[key removed]")
    .replace(/\b(password|passwd|pwd|pass|pin|otp|token|secret|api key|apikey)\b(\s*(is|hai|:|=)?\s*)\S+/gi, "$1$2[removed]")
    .replace(/\b[0-9A-Za-z_-]{32,}\b/g, "[removed]");
}

/** A pick from a "which one?" list teaches the agent what those words mean (alias.ts). */
async function learnPick(state: Pending, done: Record<string, unknown>, userId: number) {
  const field = state.choose!.field;
  const line = field.match(/^item:(\d+)$/);
  const kind = line || field === "item" ? "item" : ["customer", "supplier", "party", "query"].includes(field) ? "party" : null;
  if (!kind) return;
  const said = line ? ((state.params.items as Record<string, unknown>[] | undefined)?.[Number(line[1])]?.item as string | undefined) : (state.params[field] as string | undefined);
  const id = Number(line ? (done.items as Record<string, unknown>[] | undefined)?.[Number(line[1])]?.item_id : done[field + "_id"]);
  const name = state.choose!.options.find((o) => o.id === id)?.name;
  if (typeof said === "string" && name && Number.isInteger(id)) await learnAlias(kind, said, id, name, userId);
}

/** The question just answered (a read, in the last half hour), so "and how much of that was received?" can follow it. */
function previousQuestion(prev: { at: Date; tools: unknown; heard: string | null; outcome: string | null } | null, now: number) {
  if (!prev?.heard || prev.outcome !== "answered" || prev.at.getTime() < now - STATE_MINUTES * 60000 || !Array.isArray(prev.tools) || !prev.tools.length) return null;
  const t = prev.tools[0] as { name?: string; args?: Record<string, unknown> };
  if (!t.name || OPS[t.name]?.kind !== "read") return null;
  return `Previous question: "${prev.heard.slice(0, 200)}" → ${t.name} ${JSON.stringify(t.args ?? {})}`;
}

const SALES_OPS = new Set(["get_sales_summary", "get_sales_by_day"]);
/** A short follow-up asking for received / pending of the sales just shown (no other subject): the same operation and period. */
export function salesSplitFollowUp(text: string, prev: { at: Date; tools: unknown; intent: string | null } | null, now: number): Call | null {
  if (!prev || prev.at.getTime() < now - STATE_MINUTES * 60000 || !Array.isArray(prev.tools)) return null;
  const last = prev.tools[0] as { name?: string; args?: Record<string, unknown> } | undefined;
  if (!last?.name || !SALES_OPS.has(last.name) || prev.tools.length !== 1) return null;
  const t = clean(text);
  if (!t || /\d/.test(t) || t.split(" ").length > 14 || !SPLIT.test(t)) return null;
  // another subject means another question ("Rahul se kitna mila", "purchase kitna baaki")
  if (/\b(purchase|purchases|kharid|supplier|suppliers|stock|maal|expense|expenses|kharcha|profit|munafa|payable|dena)\b/.test(t)) return null;
  // a whole sales question of its own ("aaj ki sale me kitna mila") goes to the rules, with its own period
  if (/\b(sale|sales|bikri)\b/.test(t)) return null;
  if (/\b(se|ne|ko)\b/.test(t) && !/\b(usme|usmein|isme|ismein|jisme|jismein|unme|out of)\b/.test(t)) return null;
  const params = { ...(last.args ?? {}) };
  return { op: DAY_WISE.test(t) ? "get_sales_by_day" : last.name, params };
}

/** The answer once today's AI requests are used up: what still works, and where the owner changes it. */
function limitReply(lang: Lang, limit: number) {
  return lang === "hi"
    ? `Aaj ki AI limit (${limit}) poori ho gayi. Seedhe sawaal aur entries ab bhi chalenge, type karke: "aaj ki sale", "cash kitna hai", "Rahul ka balance", "Commander bag stock", "Rahul ko 2 Commander bag 850 cash". Owner limit ko Settings → Shop Agent usage mein badal ya reset kar sakte hain.`
    : `Today's AI limit (${limit}) is used up. Simple typed questions and entries still work: "today's sales", "cash balance", "Rahul's balance", "Commander bag stock", "sold 2 Commander bag to Rahul at 850 cash". The owner can change or reset the limit in Settings → Shop Agent usage.`;
}

/** The answer when no predefined query fits and AI is off: nothing is guessed. */
const unansweredReply = (lang: Lang) =>
  say(lang, "I can't answer that one yet, so I won't guess. Your question is noted. Try one of these, or ask it another way:", "Iska jawab abhi mere paas nahi hai, isliye andaza nahi lagaunga. Aapka sawaal note kar liya hai. Inmein se kuch poochhiye, ya dusre shabdon mein:");
const noVoiceReply = (lang: Lang) => say(lang, "Voice messages are off for now. Please type the question, or use the microphone on your phone's keyboard.", "Voice message abhi band hai. Sawaal type kijiye, ya phone ke keyboard ka mic use kijiye.");

/** What one query used, for the question log: the values asked for and what they became (dates, names found). */
const filtersOf = (params: Record<string, unknown>, trace: Record<string, unknown>) =>
  Object.fromEntries(Object.entries({ ...strip(params), ...trace }).map(([k, v]) => [k, typeof v === "string" ? redact(v).slice(0, 200) : v]));

// ---------- the turn ----------

/** Runs one user message. Throws AiUnavailable when Gemini is needed and can't answer. */
export const runTurn = (user: CurrentUser, raw: unknown): Promise<TurnResult> => withTurn(() => turn(user, raw));

async function turn(user: CurrentUser, raw: unknown): Promise<TurnResult> {
  const input = turnS.parse(raw);
  if (!input.text && !input.audio) throw new ToolError("Say or type something.");
  const started = Date.now();
  const since = new Date(started - RATE_LIMIT.minutes * 60000);
  // the shop's names are needed by almost every question: read alongside
  if (input.text) shopNames().catch(() => {});
  const [aiOn, recent, pending, prev] = await Promise.all([
    aiEnabled(),
    db.aiTurn.count({ where: { userId: user.id, at: { gt: since } } }),
    drafts.pendingDraft(user, input.conversationId),
    db.aiTurn.findFirst({ where: { userId: user.id, conversationId: input.conversationId }, orderBy: { id: "desc" }, select: { id: true, state: true, seq: true, at: true, heard: true, reply: true, route: true, outcome: true, intent: true, tools: true } }),
  ]);
  if (recent >= (aiOn ? RATE_LIMIT.turns : DIRECT_RATE_LIMIT)) throw new AiUnavailable("Too many messages in a few minutes. Please wait a little and try again.", 429);

  // an unfinished request is only picked up again within STATE_MINUTES
  let state = (prev && prev.at.getTime() > started - STATE_MINUTES * 60000 ? prev.state : null) as Pending | null;
  const seq = (prev?.seq ?? 0) + 1;
  // the entry this state was about was saved or discarded since (e.g. by a tap): forget it
  if (state?.draftId && state.draftId !== pending?.id) state = null;

  const usage: Usage & { calls: number; ms: number } = { calls: 0, prompt: 0, output: 0, thinking: 0, cached: 0, ms: 0 };
  const result: TurnResult = { heard: input.text ?? "", reply: "", speak: "", language: "en-IN", draft: null, saved: null, discarded: null, route: "ai", choices: [], table: null, brief: "" };
  let lang: Lang = input.text ? langOf(input.text) : "en";
  let calls: Call[] = [];
  let nextState: Pending | null = null;
  let error: string | null = null;
  // for the learning log: what came of the message, and whether it changed an entry already on screen
  const outcomes: string[] = [];
  const queries: QueryRun[] = [];
  let corrected = false;
  let draftId: number | null = pending?.id ?? null;
  // the learned phrase that answered the previous message, if any (it is not used again if the user complains)
  const prevCommand = prev?.route === "learned" && Array.isArray(prev.tools) ? Number((prev.tools[0] as { command?: number })?.command) || null : null;
  const plainComplaint = !!(prev && input.text && reaction(prev, { heard: input.text, at: new Date(started) }));

  try {
    // 1 + 2: no Gemini for answers to our own question and for common questions
    if (input.text && !input.audio) {
      if (state && !state.draftId && (state.missing || state.choose)) {
        const done = followUp(input.text, state);
        if (done) {
          calls = [{ op: state.op, params: done }];
          result.route = "followup";
          if (state.choose) await learnPick(state, done, user.id);
        }
      }
      // 1b: "out of which how much received and pending?" right after a sales total: the same sales,
      // now with received and pending (get_sales_summary and get_sales_by_day give both)
      if (!calls.length && !pending) {
        const again = salesSplitFollowUp(input.text, prev, started);
        if (again) {
          calls = [again];
          result.route = "followup";
        }
      }
      // 2a: phrases taught to the app come first: with AI on, wordings a user once had to correct; then
      // the exact phrases and saved queries the owner approved (registry.ts, query-registry.ts)
      const learnedPhrase = async (which: "all" | "corrections" | "approved") => {
        const c = await matchCommand(clean(input.text!), plainComplaint ? prevCommand : null, which);
        if (!c) return;
        calls = [{ op: c.op, params: c.params, command: c.commandId }];
        result.route = "learned";
      };
      const savedQuery = async (strict: boolean) => {
        const q = await matchQuery(input.text!, strict);
        if (!q) return;
        calls = [{ op: "approved_report", params: { key: q.query.key, ...Object.fromEntries(Object.entries(q.values).filter(([, v]) => v)) } }];
        result.route = "query";
      };
      if (aiOn && !calls.length && !pending) await learnedPhrase("corrections");
      if (!calls.length && !pending) await learnedPhrase("approved");
      if (!calls.length && !pending) await savedQuery(true);
      // 2b: the app's own reading of the question (direct.ts), and with AI on the older fixed patterns too
      if (!calls.length) {
        const at = { hasDraft: !!pending, draftSensitive: !!pending?.sensitive, prev };
        const r = (await direct(input.text, at)) ?? (aiOn ? await route(input.text, at) : null);
        if (r) {
          calls = [{ op: r.op, params: r.params, nowOnly: "nowOnly" in r && !!r.nowOnly }];
          lang = r.lang;
          result.route = "rule";
        }
      }
      // 2c: with AI on, phrases it learned by itself and looser matches, before asking Gemini
      if (!calls.length) await learnedPhrase(aiOn ? "all" : "approved");
      if (aiOn && !calls.length && !pending) await savedQuery(false);
    }

    // AI is off and no predefined query fits: say so (never a guess), and offer questions that work
    if (!calls.length && !aiOn) {
      result.route = "unanswered";
      outcomes.push("not_understood");
      result.reply = input.audio ? noVoiceReply(lang) : unansweredReply(lang);
      result.brief = result.reply;
      result.speak = speakable(result.reply);
      result.choices = input.text ? await suggestions(input.text, lang) : [];
      if (state?.draftId && pending?.id === state.draftId) nextState = state;
      return result;
    }

    // the daily AI limit: only messages that need Gemini count, and only they are stopped
    if (!calls.length) {
      const lim = await aiLimitStatus();
      if (lim.used >= lim.limit) {
        result.route = "limit";
        outcomes.push("limit");
        result.reply = limitReply(lang, lim.limit);
        result.brief = result.reply;
        result.speak = speakable(result.reply);
        return result;
      }
    }

    // 3: one Gemini call to pick the operation and fill in what was said
    if (!calls.length) {
      result.route = "ai";
      const [queries, knowledge] = await Promise.all([activeQueries(), knowledgeLines()]);
      const extra = [
        queries.length ? "Saved queries (answer with op approved_report and its key when one fits the question):\n" + queries.slice(0, 30).map((q) => `${q.key}: ${q.title}${q.spec.params?.length ? ` (needs ${q.spec.params.join(", ")})` : ""}`).join("\n") : "",
        knowledge.length ? "How this shop works (from the owner):\n" + knowledge.join("\n") : "",
      ].filter(Boolean);
      const parts: Part[] = [{ text: [context(user, state, pending, previousQuestion(prev, started)), ...extra].join("\n") }];
      if (input.audio) parts.push({ inlineData: { mimeType: input.audio.mimeType, data: input.audio.data } }, { text: "Message: (the voice message above)" });
      if (input.text) parts.push({ text: `Message: ${input.text}` });
      const contents: Content[] = [{ role: "user", parts }];
      const t0 = Date.now();
      const step = await callModel({ system: SYSTEM, contents, tools: TOOLS, deadline: started + TURN_BUDGET_MS });
      usage.ms += Date.now() - t0;
      usage.calls++;
      if (step.usage) for (const k of ["prompt", "output", "thinking", "cached"] as const) usage[k] += step.usage[k];
      const fcs = (step.content.parts ?? []).filter((p) => p.functionCall).map((p) => p.functionCall!);
      const first = (fcs[0]?.args ?? {}) as Record<string, unknown>;
      if (typeof first.heard === "string" && first.heard.trim()) result.heard = first.heard.trim().slice(0, 2000);
      if (first.lang === "hi" || first.lang === "en") lang = first.lang;
      else if (result.heard) lang = langOf(result.heard);
      // at most one entry or confirm / discard per message, plus up to two questions
      let acted = false;
      for (const fc of fcs) {
        const args = (fc.args ?? {}) as Record<string, unknown>;
        // the compact form names the operation in 'op'; the long form (one function per operation) is still understood
        const op = fc.name === "act" ? String(args.op ?? "") : (fc.name ?? "");
        if (!OPS[op]) continue;
        const k = OPS[op].kind;
        if (k === "entry" || k === "action") {
          if (acted) continue;
          acted = true;
        }
        const params = paramsFor(op, args);
        calls.push({ op, params: state && state.op === op ? keepIds(state.params, params) : params });
        if (calls.length >= 3) break;
      }
      if (!calls.length) {
        const text = (step.content.parts ?? []).map((p) => p.text ?? "").join("").trim();
        calls = [{ op: "chat", params: { reply: text } }];
        outcomes.push("not_understood");
      }
    }

    // run the operations on the server
    const ctx = { user, conversationId: input.conversationId, lang };
    const replies: string[] = [];
    // the short form of each reply (a table's head instead of its lines), and buttons an operation offered
    const briefs: string[] = [];
    let offered: string[] = [];
    for (const c of calls) {
      const op = opOf(c.op)!;
      const t0 = Date.now();
      takeTrace();
      const run: QueryRun = { op: c.op, type: op.kind, title: titleOf(c.op, c.params), source: sourceOf(c.op, c.params), filters: {}, rows: null, ms: 0, ok: false };
      queries.push(run);
      try {
        run.ok = true;
        if (c.op === "chat" && !c.params.reply) {
          replies.push(HELP[lang]);
          briefs.push(HELP[lang]);
          continue;
        }
        if (c.op === "confirm_entry" && pending?.sensitive) {
          replies.push(lang === "hi" ? "Is entry ko save karne ke liye Confirm dabaiye." : "Please tap Confirm to save this entry.");
          briefs.push(replies[replies.length - 1]);
          continue;
        }
        const r = await op.run(ctx, c.params);
        run.rows = r.table ? r.table.rows.length + (r.table.more ?? 0) : null;
        if (c.nowOnly) {
          const asOf = say(lang, "(This is the figure now, not on that date.)", "(Ye abhi ka hisaab hai, us tareekh ka nahi.)");
          r.reply += " " + asOf;
          if (r.table) r.table.head += " " + asOf;
        }
        replies.push(r.reply);
        // one table per answer: a second list in the same message stays as text
        if (r.table && !result.table) {
          result.table = r.table;
          briefs.push(r.table.head);
        } else briefs.push(r.reply);
        if (r.choices?.length) {
          offered = r.choices;
          // the next message may be just the tapped answer: keep the question for Gemini's context
          if (c.op === "clarify" && !nextState) nextState = { op: "clarify", params: {}, question: r.reply };
        }
        outcomes.push(c.op === "clarify" ? "not_understood" : r.saved ? (r.saved.status === "SAVED" ? "saved" : "failed") : r.discarded ? "cancelled" : r.draft ? "prepared" : "answered");
        if (r.draft) {
          // a new version of the entry already on screen, for the same operation: the user corrected it
          if (state?.draftId && state.op === c.op && pending?.id === state.draftId) corrected = true;
          draftId = r.draft.draftId;
          result.draft = { id: r.draft.draftId, kind: r.draft.kind, preview: r.draft.preview, sensitive: r.draft.sensitive };
          result.saved = null;
          nextState = { op: c.op, params: c.params, draftId: r.draft.draftId };
        }
        if (r.saved) result.saved = r.saved;
        if (r.discarded) result.discarded = r.discarded;
      } catch (e) {
        run.ok = e instanceof NeedMore;
        run.error = redact(e instanceof Error ? e.message : String(e)).slice(0, 300);
        if (e instanceof NeedMore) {
          replies.push(e.reply);
          briefs.push(e.reply);
          outcomes.push("asked");
          if (isEntry(c.op) || op.kind === "read") nextState = { op: c.op, params: c.params, ...e.info, question: e.reply };
        } else if (e instanceof ToolError || e instanceof z.ZodError) {
          const msg = e instanceof z.ZodError ? (e.issues[0]?.message ?? "Invalid input") : e.message.replace(/\s*(Use|Find them with) find_\w+\.?/g, "").replace(/\s*Ask the user[^.]*\./g, "");
          replies.push(msg);
          briefs.push(msg);
          outcomes.push("failed");
          if (isEntry(c.op)) nextState = { op: c.op, params: c.params, question: msg };
        } else throw e;
      } finally {
        run.ms = Date.now() - t0;
        run.filters = filtersOf(c.params, takeTrace());
      }
    }
    // was this message a reaction to a wrong previous answer? Then the phrase that gave it is
    // counted (and switched off after repeated mistakes), and the earlier wording learns this answer
    const said = input.text ?? result.heard;
    if (prev && said) {
      const intent = calls.map((c) => c.op).join(",");
      const why = reaction(prev, { heard: said, at: new Date(started), route: result.route, intent });
      if (why) {
        try {
          await db.aiTurn.update({ where: { id: prev.id }, data: { quality: "bad", qualityWhy: why.slice(0, 300) } });
          if (prevCommand) await markBad(prevCommand, why, user);
          const answered = calls.length === 1 && outcomes.includes("answered") && !outcomes.includes("not_understood");
          if (aiOn && answered && canTeach(prev, calls[0].op)) await learnFromAnswer(prev.heard!, calls[0].op, calls[0].params, user, { why });
        } catch (e) {
          console.error("ai quality", e);
        }
      }
    }
    // a question Gemini understood is learned at once, so the same wording needs no AI next time
    if (result.route === "ai" && calls.length === 1 && outcomes.includes("answered") && !outcomes.includes("not_understood")) {
      try {
        await learnFromAnswer(input.text ?? result.heard, calls[0].op, calls[0].params, user);
      } catch (e) {
        console.error("ai learn", e);
      }
    }
    result.reply = replies.filter(Boolean).join("\n\n") || HELP[lang];
    result.brief = result.table ? briefs.filter(Boolean).join("\n\n") : result.reply;
    // "show all" / "sab dikhao": the list comes already open
    if (result.table?.show && wantsAll(input.text ?? result.heard)) delete result.table.show;
    // read aloud: the short form (a table is read as its head line, not row by row)
    result.speak = speakable(result.brief);
    result.language = /[ऀ-ॿ]/.test(result.reply) ? "hi-IN" : "en-IN";
    // a question in between keeps the entry on screen open for corrections
    if (!nextState && state?.draftId && pending?.id === state.draftId && !result.saved && !result.discarded) nextState = state;
    if (!result.draft) result.choices = offered.length ? offered : choicesFor(nextState);
    return result;
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    throw e;
  } finally {
    const cost = costUsd(usage);
    const logged = await db.aiTurn
      .create({
        data: {
          userId: user.id,
          conversationId: input.conversationId,
          input: input.audio ? "voice" : "text",
          heard: redact(result.heard).slice(0, 2000) || null,
          reply: redact(result.reply).slice(0, 4000) || null,
          tools: calls.map((c) => ({ name: c.op, args: strip(c.params), ...(c.command ? { command: c.command } : {}) })) as Prisma.InputJsonValue,
          error,
          query: queries as unknown as Prisma.InputJsonValue,
          queryMs: queries.length ? queries.reduce((t, q) => t + q.ms, 0) : null,
          model: usage.calls ? aiConfig().model : null,
          ms: Date.now() - started,
          route: result.route,
          intent: calls.map((c) => c.op).join(",").slice(0, 200) || null,
          aiCalls: usage.calls,
          inTokens: usage.prompt,
          outTokens: usage.output,
          thinkTokens: usage.thinking,
          cachedTokens: usage.cached,
          costUsd: new Prisma.Decimal(cost.toFixed(6)),
          aiMs: usage.ms,
          state: (nextState ?? Prisma.DbNull) as Prisma.InputJsonValue,
          seq,
          outcome: error ? "error" : outcomeOf(outcomes),
          corrected,
          draftId,
          view: result.table || result.choices.length ? ({ ...(result.table ? { table: result.table, brief: result.brief } : {}), ...(result.choices.length ? { choices: result.choices } : {}) } as Prisma.InputJsonValue) : Prisma.DbNull,
        },
      })
      .catch((e) => {
        console.error("ai log", e);
        return null;
      });
    // an instruction about how the shop works ("always show wholesale separately") is kept as
    // proposed knowledge for the owner to approve; the learning centre's background work is started
    // after the answer when it is due (it never delays the reply)
    try {
      if (logged && input.text) await noteInstruction(input.text, logged.id, user);
      if (aiOn) maybeLearnInBackground();
    } catch (e) {
      console.error("ai centre", e);
    }
  }
}
