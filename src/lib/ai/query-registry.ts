import "server-only";
// The active query registry: approved queries Shop Agent reuses. A question is matched to one by its
// example phrases (the words, roughly spelled, with names and periods taken out), or Gemini picks one
// from the list it is given (op approved_report). Every run is logged.
import { db } from "../db";
import type { CurrentUser } from "../auth";
import { nameKey } from "../quick-add";
import { clean } from "./router";
import { wordsOf } from "./quality";
import { checkSpec, periodInText, resultTable, resultText, runSpec, type QueryPeriod, type QueryResult, type QuerySpec } from "./query-engine";
import { ToolError } from "./data";
import type { ChatTable } from "./chat-table";

export type ActiveQuery = { id: number; key: string; title: string; description: string; spec: QuerySpec; phrases: string[] };
let cache: { at: number; rows: ActiveQuery[] } | null = null;
export const queryChanged = () => {
  cache = null;
};
export async function activeQueries(): Promise<ActiveQuery[]> {
  if (cache && Date.now() - cache.at < 60000) return cache.rows;
  const rows = await db.aiQuery.findMany({ where: { active: true }, orderBy: { id: "asc" }, select: { id: true, key: true, title: true, description: true, spec: true, phrases: true } });
  cache = { at: Date.now(), rows: rows.map((r) => ({ ...r, spec: r.spec as unknown as QuerySpec })) };
  return cache.rows;
}

/** A record named in the message (the longest name found in it), for {party} / {item} / {group}. */
async function nameIn(kind: "party" | "item" | "group", text: string): Promise<string | null> {
  const t = ` ${clean(text)} `;
  const rows =
    kind === "party"
      ? await db.party.findMany({ where: { active: true, mergedIntoId: null }, select: { name: true } })
      : kind === "item"
        ? await db.product.findMany({ where: { active: true }, select: { name: true } })
        : await db.productGroup.findMany({ where: { active: true }, select: { name: true } });
  let best: string | null = null;
  for (const r of rows) {
    const n = clean(r.name);
    if (n.length >= 3 && t.includes(` ${n} `) && (!best || n.length > best.length)) best = r.name;
  }
  if (best) return best;
  const alias = await db.aiAlias.findMany({ where: { kind: kind === "group" ? "none" : kind }, select: { said: true, targetId: true } });
  const key = nameKey(text);
  const hit = alias.find((a) => a.said.length >= 4 && key.includes(a.said));
  if (!hit) return null;
  const rec = kind === "party" ? await db.party.findUnique({ where: { id: hit.targetId }, select: { name: true } }) : await db.product.findUnique({ where: { id: hit.targetId }, select: { name: true } });
  return rec?.name ?? null;
}

const SLOT = /\{(party|item|group|period)\}/g;
const PERIOD_WORDS = /\b(aaj|today|abhi|kal|yesterday|last month|pichhle mahine|pichle mahine|this month|is mahine|is mahina|this week|is hafte|this year|is saal|monthly|weekly)\b/g;

/** How closely a message fits an example phrase: shared words over all words (0 to 1). */
function fit(text: string, phrase: string) {
  const a = wordsOf(text.replace(PERIOD_WORDS, " ")), b = wordsOf(phrase.replace(SLOT, " ").replace(PERIOD_WORDS, " "));
  if (!a.size || !b.size) return 0;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / (a.size + b.size - both);
}

/**
 * The approved query that fits this message, with the names and period taken from it, or null.
 * strict (while AI is off): only a wording very close to one of its phrases, so a question with
 * something else in it isn't answered as if it weren't there.
 */
export async function matchQuery(text: string, strict = false): Promise<{ query: ActiveQuery; values: { party?: string; item?: string; group?: string; period?: QueryPeriod | null } } | null> {
  const list = await activeQueries();
  if (!list.length || !text.trim()) return null;
  let best: { query: ActiveQuery; values: Record<string, unknown>; score: number } | null = null;
  for (const q of list) {
    const values: { party?: string; item?: string; group?: string; period?: QueryPeriod | null } = { period: periodInText(clean(text)) };
    let rest = text;
    let missing = false;
    for (const p of q.spec.params ?? []) {
      const n = await nameIn(p, text);
      if (!n) missing = true;
      else {
        values[p] = n;
        rest = clean(rest).replace(clean(n), " ");
      }
    }
    if (missing) continue;
    for (const ph of q.phrases) {
      const score = fit(rest, ph);
      if (score >= (strict ? 0.85 : 0.6) && (!best || score > best.score)) best = { query: q, values, score };
    }
  }
  return best ? { query: best.query, values: best.values as never } : null;
}

/** Writes one run to the log (and counts it for an approved query). */
export async function logRun(kind: "preview" | "activate" | "agent" | "generate", r: { queryId?: number | null; suggestionId?: number | null; userId?: number | null; ok: boolean; rows?: number; ms?: number; error?: string | null }) {
  await db.aiQueryLog.create({ data: { kind, queryId: r.queryId ?? null, suggestionId: r.suggestionId ?? null, userId: r.userId ?? null, ok: r.ok, rows: r.rows ?? 0, ms: r.ms ?? 0, error: r.error?.slice(0, 500) ?? null } }).catch(() => {});
  if (kind === "agent" && r.queryId && r.ok) await db.aiQuery.update({ where: { id: r.queryId }, data: { uses: { increment: 1 }, lastRunAt: new Date() } }).catch(() => {});
}

/** Runs an approved query for Shop Agent's answer. */
export async function runApproved(user: CurrentUser, key: string, values: { party?: string; item?: string; group?: string; period?: QueryPeriod | null }): Promise<{ reply: string; result: QueryResult; table: ChatTable }> {
  const q = (await activeQueries()).find((x) => x.key === key);
  if (!q) throw new ToolError("That saved query is not active any more.");
  const c = checkSpec(q.spec);
  if (!c.ok || !c.spec) {
    await logRun("agent", { queryId: q.id, userId: user.id, ok: false, error: c.checks.find((x) => !x.ok)?.detail });
    throw new ToolError("This saved query no longer passes its checks; the owner can fix it in the AI Learning Centre.");
  }
  for (const p of c.spec.params ?? []) if (!values[p]) throw new ToolError(`Which ${p}? Please say the name.`);
  try {
    const result = await runSpec(c.spec, values);
    await logRun("agent", { queryId: q.id, userId: user.id, ok: true, rows: result.total, ms: result.ms });
    const title = q.title + (values.party ? ` — ${values.party}` : values.item ? ` — ${values.item}` : values.group ? ` — ${values.group}` : "");
    return { reply: resultText(title, result, c.spec.sort), result, table: resultTable(title, result, c.spec.sort) };
  } catch (e) {
    await logRun("agent", { queryId: q.id, userId: user.id, ok: false, error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}
