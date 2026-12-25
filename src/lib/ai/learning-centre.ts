import "server-only";
// The AI Learning Centre's engine. In the background (after a Shop Agent answer, at most every few
// hours, never delaying the reply) it:
//   1. studies the new messages (ai/learning.ts: patterns, answers that looked wrong, phrase fixes);
//   2. tries the shop-useful queries below on the real data and proposes the ones that find something,
//      ranked by how often similar questions were asked;
//   3. sends the questions Shop Agent couldn't answer (only those, with the list of datasets, never
//      the data) to Gemini once, which proposes a query definition for each; every proposal is checked
//      and tried on the real data before it is shown.
// Nothing proposed is used until the owner approves it (Approve & Activate). Instructions the owner
// gives in chat about how the shop works become proposed knowledge, also used only once approved.
import { createHash } from "crypto";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import type { CurrentUser } from "../auth";
import { audit } from "../audit";
import { callModel, geminiReady } from "./gemini";
import { clean } from "./router";
import { wordsOf } from "./quality";
import { runLearning } from "./learning";
import { DATASETS, catalogText, checkSpec, datasetOf, describeSpec, runSpec, type Check, type QueryResult, type QuerySpec } from "./query-engine";
import { logRun, queryChanged } from "./query-registry";
import { aiEnabled } from "./switch";
import { CATALOG, type Template } from "./catalog";
export { CATALOG };

// ---------- knowledge ----------

const INSTRUCTION = /\b(remember|yaad rakh|yaad rakhna|hamesha|always|never|kabhi mat|kabhi bhi mat|from now on|aage se|ab se|isko .* samjho|matlab hai|means)\b/;

/** Approved knowledge, as lines for Shop Agent's context (short). */
export async function knowledgeLines(): Promise<string[]> {
  const rows = await db.aiKnowledge.findMany({ where: { status: "active" }, orderBy: { id: "asc" }, take: 15, select: { text: true } });
  return rows.map((r) => "- " + r.text.slice(0, 200));
}

/** A chat message that tells how the shop works becomes proposed knowledge (owner approves it). */
export async function noteInstruction(text: string, turnId: number, user: CurrentUser) {
  const t = clean(text);
  if (t.split(" ").length < 4 || !INSTRUCTION.test(t) || user.role !== "OWNER") return;
  if (await db.aiKnowledge.findFirst({ where: { text } })) return;
  await db.aiKnowledge.create({ data: { text: text.trim().slice(0, 500), status: "pending", source: "chat", turnId, createdById: user.id } });
}

// ---------- the shop-useful queries (catalog.ts) tried on the real data ----------

/** A definition's fingerprint: the same query is never proposed twice. */
export const fingerprint = (spec: QuerySpec) => createHash("sha1").update(JSON.stringify(checkSpec(spec).spec ?? spec)).digest("hex").slice(0, 20);

/** A sample for review: the first rows of a run, small enough to store. */
export const sampleOf = (r: QueryResult) => ({ columns: r.columns, rows: r.rows.slice(0, 10), total: r.total, period: r.period });

/** How many recent questions resemble a query's phrases (it was asked, in other words). */
function askedCount(phrases: string[], questions: string[]) {
  const ph = phrases.map((p) => wordsOf(p.replace(/\{\w+\}/g, " ")));
  let c = 0;
  for (const q of questions) {
    const w = wordsOf(q);
    if (!w.size) continue;
    if (ph.some((p) => [...p].filter((x) => w.has(x)).length / Math.max(1, Math.min(p.size, w.size)) >= 0.6)) c++;
  }
  return c;
}

const modulesOf = (spec: QuerySpec) => datasetOf(spec.dataset)?.modules ?? [];

/** Tries the catalogue on the real data and proposes the useful queries not proposed or active yet. */
async function fromCatalog(user: CurrentUser, max: number) {
  const known = new Set((await db.aiQuerySuggestion.findMany({ select: { dedupeKey: true } })).map((s) => s.dedupeKey));
  const activeKeys = new Set((await db.aiQuery.findMany({ select: { spec: true } })).map((q) => fingerprint(q.spec as unknown as QuerySpec)));
  const questions = (await db.aiTurn.findMany({ where: { heard: { not: null }, at: { gt: new Date(Date.now() - 90 * 86400000) } }, orderBy: { id: "desc" }, take: 2000, select: { heard: true } })).map((t) => t.heard!);
  const found: { t: Template; r: QueryResult; why: string; confidence: number; key: string }[] = [];
  for (const t of CATALOG) {
    const key = fingerprint(t.spec);
    if (known.has(key) || activeKeys.has(key)) continue;
    try {
      const r = await runSpec(checkSpec(t.spec).spec!, {});
      const why = t.why(r);
      if (!why) continue;
      const asked = askedCount(t.phrases, questions);
      found.push({ t, r, key, why: why + (asked ? ` Similar questions were asked ${asked} time${asked === 1 ? "" : "s"}.` : ""), confidence: Math.min(95, 55 + (r.total >= 3 ? 10 : 0) + Math.min(30, asked * 10)) });
    } catch (e) {
      await logRun("generate", { userId: user.id, ok: false, error: `${t.key}: ${e instanceof Error ? e.message : String(e)}` });
    }
  }
  found.sort((a, b) => b.confidence - a.confidence);
  let created = 0;
  for (const f of found.slice(0, max)) {
    await db.aiQuerySuggestion.create({ data: { dedupeKey: f.key, title: f.t.title, description: f.t.description, why: f.why, modules: modulesOf(f.t.spec), spec: f.t.spec as unknown as Prisma.InputJsonValue, phrases: f.t.phrases, confidence: f.confidence, source: "data", sample: sampleOf(f.r) as unknown as Prisma.InputJsonValue, sampleAt: new Date() } }).then(() => created++).catch(() => {});
  }
  return created;
}

/** Questions Shop Agent couldn't answer well since `since`: distinct wordings, newest first. */
async function missedQuestions(since: Date) {
  const turns = await db.aiTurn.findMany({
    where: { at: { gt: since }, heard: { not: null }, OR: [{ quality: "bad" }, { outcome: { in: ["not_understood", "failed"] } }, { intent: { in: ["chat", "clarify"] } }] },
    orderBy: { id: "desc" },
    take: 200,
    select: { heard: true },
  });
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of turns) {
    const k = clean(t.heard!);
    if (k.split(" ").length < 3 || seen.has(k) || /\b(hi|hello|thanks|thank you|shukriya)\b/.test(k)) continue;
    seen.add(k);
    out.push(t.heard!.slice(0, 200));
  }
  return out.slice(0, 8);
}

const PROPOSE_SYSTEM = `You design read-only report queries for a shop's accounting app. You get questions the shop's assistant could not answer and the list of datasets with their fields. For each question that one dataset can answer, propose one query definition (JSON) using ONLY the listed datasets and fields. Definition: {"dataset": key, "period": one of today|yesterday|this_week|last_7_days|this_month|last_month|last_30_days|last_90_days|this_year|last_365_days or "{period}" to take it from the question, "filters": [{"field","op": eq|ne|gt|gte|lt|lte|contains|empty|not_empty|true|false,"value"}], "groupBy": [field], "metrics": [{"fn": sum|count|avg|min|max|pct_of,"field","of" (pct_of only),"as": snake_case,"label"}], "columns": [field] (only without groupBy), "sort": [{"field","dir": asc|desc}], "limit": 1-50, "params": ["party"|"item"|"group"] when the question names a specific one (use "{party}" etc. as the filter value)}. Skip questions that are entries (sales to record, payments made) or need data not listed. Write titles and descriptions in plain English.`;

/** Asks Gemini once to propose query definitions for questions that weren't answered; checks and tries each. */
async function fromQuestions(user: CurrentUser, since: Date) {
  if (!(await aiEnabled())) return { created: 0, asked: 0, note: "AI is switched off." };
  if (!geminiReady()) return { created: 0, asked: 0, note: "Gemini is not set up." };
  const qs = await missedQuestions(since);
  if (!qs.length) return { created: 0, asked: 0, note: "No unanswered questions." };
  const step = await callModel({
    system: PROPOSE_SYSTEM,
    contents: [{ role: "user", parts: [{ text: `Datasets:\n${catalogText()}\n\nQuestions:\n${qs.map((q, i) => `${i + 1}. ${q}`).join("\n")}` }] }],
    tools: [
      {
        name: "propose_queries",
        description: "Proposed query definitions, one per answerable question.",
        parametersJsonSchema: {
          type: "object",
          properties: {
            items: {
              type: "array",
              items: {
                type: "object",
                properties: { question: { type: "string" }, title: { type: "string" }, description: { type: "string" }, spec_json: { type: "string", description: "The definition as JSON" }, phrases: { type: "array", items: { type: "string" }, description: "2-4 ways the shop owner might ask this (Hinglish or English), with {party}/{item}/{group} for names" } },
                required: ["question", "title", "spec_json"],
              },
            },
          },
          required: ["items"],
        },
      },
    ],
    deadline: Date.now() + 45000,
    maxOutputTokens: 4000,
  });
  const call = (step.content.parts ?? []).find((p) => p.functionCall?.name === "propose_queries")?.functionCall;
  const items = ((call?.args as { items?: unknown[] } | undefined)?.items ?? []) as { question?: string; title?: string; description?: string; spec_json?: string; phrases?: string[] }[];
  let created = 0;
  for (const it of items.slice(0, 8)) {
    let spec: unknown;
    try {
      spec = JSON.parse(String(it.spec_json ?? ""));
    } catch {
      continue;
    }
    const c = checkSpec(spec);
    if (!c.ok || !c.spec) {
      await logRun("generate", { userId: user.id, ok: false, error: `Proposal for "${it.question}" failed checks: ${c.checks.find((x) => !x.ok)?.detail}` });
      continue;
    }
    const key = fingerprint(c.spec);
    if (await db.aiQuerySuggestion.findUnique({ where: { dedupeKey: key } })) continue;
    if ((await db.aiQuery.findMany({ select: { spec: true } })).some((q) => fingerprint(q.spec as unknown as QuerySpec) === key)) continue;
    let sample: QueryResult | null = null;
    try {
      sample = c.spec.params?.length ? null : await runSpec(c.spec, {});
    } catch (e) {
      await logRun("generate", { userId: user.id, ok: false, error: e instanceof Error ? e.message : String(e) });
      continue;
    }
    const phrases = [...new Set([it.question!, ...(it.phrases ?? [])].filter(Boolean).map((p) => String(p).slice(0, 120)))].slice(0, 6);
    await db.aiQuerySuggestion
      .create({ data: { dedupeKey: key, title: String(it.title).slice(0, 120), description: String(it.description ?? it.title).slice(0, 400), why: `Asked "${it.question}" and Shop Agent couldn't answer it properly; this query answers it from ${datasetOf(c.spec.dataset)!.label.toLowerCase()}.`, modules: modulesOf(c.spec), spec: c.spec as unknown as Prisma.InputJsonValue, phrases, confidence: 70, source: "questions", sample: sample ? (sampleOf(sample) as unknown as Prisma.InputJsonValue) : Prisma.DbNull, sampleAt: sample ? new Date() : null } })
      .then(() => created++)
      .catch(() => {});
  }
  return { created, asked: qs.length, note: `${items.length} proposed for ${qs.length} questions.` };
}

// ---------- background work ----------

const LAST_KEY = "aiCentreLastRun";
const RUNNING_KEY = "aiCentreRunning";
export const CENTRE_EVERY_HOURS = 6;

/** The owner, acting for the automatic work (for the audit trail). */
async function systemUser(): Promise<CurrentUser | null> {
  const o = await db.user.findFirst({ where: { role: "OWNER", active: true }, orderBy: { id: "asc" }, select: { id: true, username: true } });
  return o ? { id: o.id, name: "Shop Agent (automatic)", username: o.username, role: "OWNER" } : null;
}

export async function centreStatus() {
  const rows = await db.setting.findMany({ where: { key: { in: [LAST_KEY, RUNNING_KEY] } } });
  const val = (k: string) => rows.find((r) => r.key === k)?.value;
  const last = val(LAST_KEY) ? (JSON.parse(val(LAST_KEY)!) as { at: string; created: number; fromQuestions: number; analysed: number; note: string }) : null;
  const running = val(RUNNING_KEY) && Date.now() - new Date(val(RUNNING_KEY)!).getTime() < 5 * 60000 ? new Date(val(RUNNING_KEY)!) : null;
  return { last, running, due: !running && (!last || Date.now() - new Date(last.at).getTime() > CENTRE_EVERY_HOURS * 3600000) };
}

/** One background pass: study new messages, then propose queries. Safe to call often (one at a time). */
export async function runCentre(opts: { force?: boolean } = {}) {
  const st = await centreStatus();
  if (st.running || (!opts.force && !st.due)) return null;
  const startedAt = new Date();
  // the lock: a row written only if no other pass started in the last 5 minutes
  const got = await db.$executeRaw`INSERT INTO "Setting" ("key", "value") VALUES (${RUNNING_KEY}, ${startedAt.toISOString()}) ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value" WHERE "Setting"."value"::timestamptz < now() - interval '5 minutes'`;
  if (!got) return null;
  const user = await systemUser();
  try {
    if (!user) return null;
    const since = st.last ? new Date(st.last.at) : new Date(Date.now() - 30 * 86400000);
    let analysed = 0;
    const r = await runLearning(user).catch(() => null);
    if (r?.ok) analysed = (await db.aiLearnRun.findUnique({ where: { id: r.runId } }))?.analysed ?? 0;
    const created = await fromCatalog(user, 6);
    const q = await fromQuestions(user, since).catch((e) => ({ created: 0, asked: 0, note: `Gemini proposal failed: ${e instanceof Error ? e.message : String(e)}` }));
    const out = { at: new Date().toISOString(), created, fromQuestions: q.created, analysed, note: q.note };
    await db.setting.upsert({ where: { key: LAST_KEY }, create: { key: LAST_KEY, value: JSON.stringify(out) }, update: { value: JSON.stringify(out) } });
    await logRun("generate", { userId: user.id, ok: true, rows: created + q.created, ms: Date.now() - startedAt.getTime() });
    return out;
  } catch (e) {
    await logRun("generate", { userId: user?.id, ok: false, error: e instanceof Error ? e.message : String(e), ms: Date.now() - startedAt.getTime() });
    return null;
  } finally {
    await db.setting.deleteMany({ where: { key: RUNNING_KEY } });
  }
}

/** Starts the background pass after the response has been sent, when it is due. */
export function maybeLearnInBackground() {
  if (process.env.VITEST) return;
  void (async () => {
    if (!(await aiEnabled())) return; // AI is switched off: no learning in the background
    if (!(await centreStatus()).due) return;
    try {
      const { after } = await import("next/server");
      after(() => runCentre().then(() => {}));
    } catch {
      // outside a request (scripts): run it now, without waiting
      runCentre().catch(() => {});
    }
  })().catch(() => {});
}

// ---------- review: preview, edit, approve & activate, reject ----------

export type Review = { ok: boolean; checks: Check[]; sample: ReturnType<typeof sampleOf> | null; logic: string; error?: string };

/** Checks a definition and tries it on the real data (with names for {party}/{item} if it needs them). */
export async function tryQuery(spec: unknown, values: { party?: string; item?: string; group?: string } = {}): Promise<Review> {
  const c = checkSpec(spec);
  if (!c.ok || !c.spec) return { ok: false, checks: c.checks, sample: null, logic: "" };
  const logic = describeSpec(c.spec);
  const need = (c.spec.params ?? []).filter((p) => !values[p]);
  if (need.length) {
    // a real record to test with: the first one the books have
    for (const p of need) {
      const rec = p === "party" ? await db.party.findFirst({ where: { active: true, mergedIntoId: null }, orderBy: { id: "asc" } }) : p === "item" ? await db.product.findFirst({ where: { active: true }, orderBy: { id: "asc" } }) : await db.productGroup.findFirst({ where: { active: true }, orderBy: { id: "asc" } });
      if (rec) values[p] = rec.name;
    }
  }
  try {
    const r = await runSpec(c.spec, values);
    const checks = [...c.checks, { name: "Test run on the shop's data", ok: true, detail: `${r.total} row${r.total === 1 ? "" : "s"} in ${r.ms} ms${Object.keys(values).length ? ` (tested with ${Object.entries(values).map(([k, v]) => `${k} = ${v}`).join(", ")})` : ""}.` }];
    return { ok: true, checks, sample: sampleOf(r), logic };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, checks: [...c.checks, { name: "Test run on the shop's data", ok: false, detail: msg }], sample: null, logic, error: msg };
  }
}

export async function previewSuggestion(id: number, user: CurrentUser) {
  const s = await db.aiQuerySuggestion.findUniqueOrThrow({ where: { id } });
  const r = await tryQuery(s.spec);
  await logRun("preview", { suggestionId: id, userId: user.id, ok: r.ok, rows: r.sample?.total ?? 0, error: r.error ?? (r.ok ? null : r.checks.find((c) => !c.ok)?.detail) });
  if (r.sample) await db.aiQuerySuggestion.update({ where: { id }, data: { sample: r.sample as unknown as Prisma.InputJsonValue, sampleAt: new Date() } });
  return r;
}

const keyOf = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 40) || "query";

/** Approve & Activate: check, test on the real data, save to the active registry, use at once. */
export async function activateSuggestion(id: number, user: CurrentUser) {
  if (user.role !== "OWNER") throw new Error("Only the owner can activate queries.");
  const s = await db.aiQuerySuggestion.findUniqueOrThrow({ where: { id } });
  if (s.status !== "pending") throw new Error("This suggestion was already decided.");
  const r = await tryQuery(s.spec);
  const checks: Check[] = [...r.checks, { name: "Permissions", ok: true, detail: "Owner approval; Shop Agent runs it for logged-in users with the same read access as its other answers." }];
  await logRun("activate", { suggestionId: id, userId: user.id, ok: r.ok, rows: r.sample?.total ?? 0, error: r.ok ? null : checks.find((c) => !c.ok)?.detail });
  if (!r.ok) return { ok: false as const, checks, sample: r.sample, logic: r.logic };
  let key = keyOf(s.title);
  for (let i = 2; await db.aiQuery.findUnique({ where: { key } }); i++) key = `${keyOf(s.title)}_${i}`;
  const q = await db.$transaction(async (tx) => {
    const q = await tx.aiQuery.create({ data: { key, title: s.title, description: s.description, modules: s.modules, spec: checkSpec(s.spec).spec as unknown as Prisma.InputJsonValue, phrases: s.phrases, suggestionId: s.id, createdById: user.id } });
    await tx.aiQuerySuggestion.update({ where: { id }, data: { status: "approved", queryId: q.id, decidedById: user.id, decidedAt: new Date(), sample: r.sample as unknown as Prisma.InputJsonValue, sampleAt: new Date() } });
    await audit(tx, user, "ai-query", q.id, "create", `AI Learning Centre: query activated: ${s.title}`, undefined, { key, spec: q.spec, phrases: s.phrases });
    return q;
  });
  queryChanged();
  return { ok: true as const, checks, sample: r.sample, logic: r.logic, query: q };
}

export async function rejectQuerySuggestion(id: number, user: CurrentUser) {
  const s = await db.aiQuerySuggestion.findUniqueOrThrow({ where: { id } });
  if (s.status !== "pending") throw new Error("This suggestion was already decided.");
  await db.$transaction(async (tx) => {
    await tx.aiQuerySuggestion.update({ where: { id }, data: { status: "rejected", decidedById: user.id, decidedAt: new Date() } });
    await audit(tx, user, "ai-query", 0, "edit", `AI Learning Centre: suggestion rejected: ${s.title}`);
  });
}

export type QueryEdit = { title: string; description: string; phrases: string[]; spec: unknown };

/** Edits a pending suggestion: the definition is checked and tried again before it is saved. */
export async function editSuggestion(id: number, e: QueryEdit, user: CurrentUser) {
  const s = await db.aiQuerySuggestion.findUniqueOrThrow({ where: { id } });
  if (s.status !== "pending") throw new Error("Only pending suggestions can be edited here.");
  const r = await tryQuery(e.spec);
  if (!r.ok) return r;
  const spec = checkSpec(e.spec).spec!;
  const key = fingerprint(spec);
  const clash = await db.aiQuerySuggestion.findUnique({ where: { dedupeKey: key } });
  if (clash && clash.id !== id) return { ...r, ok: false, checks: [...r.checks, { name: "Not a duplicate", ok: false, detail: `The same query is already suggestion "${clash.title}".` }] };
  await db.aiQuerySuggestion.update({ where: { id }, data: { title: e.title, description: e.description, phrases: e.phrases, spec: spec as unknown as Prisma.InputJsonValue, modules: modulesOf(spec), dedupeKey: key, sample: r.sample as unknown as Prisma.InputJsonValue, sampleAt: new Date() } });
  await logRun("preview", { suggestionId: id, userId: user.id, ok: true, rows: r.sample?.total ?? 0 });
  return r;
}

/** Edits an active query (a new version; the change is in History with the old definition). */
export async function editQuery(id: number, e: QueryEdit, user: CurrentUser) {
  const q = await db.aiQuery.findUniqueOrThrow({ where: { id } });
  const r = await tryQuery(e.spec);
  if (!r.ok) return r;
  const spec = checkSpec(e.spec).spec!;
  await db.$transaction(async (tx) => {
    await tx.aiQuery.update({ where: { id }, data: { title: e.title, description: e.description, phrases: e.phrases, spec: spec as unknown as Prisma.InputJsonValue, modules: modulesOf(spec), version: { increment: 1 } } });
    await audit(tx, user, "ai-query", id, "edit", `AI Learning Centre: query edited: ${e.title} (v${q.version + 1})`, { title: q.title, spec: q.spec, phrases: q.phrases }, { title: e.title, spec, phrases: e.phrases });
  });
  queryChanged();
  return r;
}

export async function setQueryActive(id: number, active: boolean, user: CurrentUser) {
  const q = await db.aiQuery.update({ where: { id }, data: { active, ...(active ? { activatedAt: new Date() } : {}) } });
  await db.$transaction(async (tx) => audit(tx, user, "ai-query", id, "edit", `AI Learning Centre: query ${active ? "reactivated" : "deactivated"}: ${q.title}`));
  queryChanged();
}

export async function previewQuery(id: number, user: CurrentUser) {
  const q = await db.aiQuery.findUniqueOrThrow({ where: { id } });
  const r = await tryQuery(q.spec);
  await logRun("preview", { queryId: id, userId: user.id, ok: r.ok, rows: r.sample?.total ?? 0, error: r.error });
  return r;
}

export const datasetsForHelp = () => DATASETS.map((d) => ({ key: d.key, label: d.label, about: d.about, period: d.period, fields: d.fields }));
