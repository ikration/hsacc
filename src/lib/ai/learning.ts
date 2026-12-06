// Shop Agent learning: every 15 days (at most) the owner runs "Analyse & Improve Shop Agent". It reads
// the messages logged since the last successful run (AiTurn), groups them into phrase patterns
// ("{item} ka stock batao" → get_stock), counts how often each needed Gemini, failed, was corrected
// or cancelled, and proposes approved phrases for the command registry (registry.ts) where that
// would save Gemini calls. Every proposal is checked against the real past messages before anyone
// sees it, and only becomes active once approved (or, if the owner switches it on, automatically
// after it passes every check). Nothing here writes SQL or touches financial records: the learning
// tables are the only ones written, and figures always come from the books, never from the log.
import { Prisma } from "@prisma/client";
import { db } from "../db";
import type { CurrentUser } from "../auth";
import { audit } from "../audit";
import { nameKey } from "../quick-add";
import { OPS } from "./ops";
import { clean, route } from "./router";
import { NAME_SLOTS, compile, learnable, parseWith, registryChanged } from "./registry";
import { canTeach, judge, reaction } from "./quality";

/** The comparison window on the page (days). */
export const LEARN_DAYS = 15;
/** Minimum days between successful runs: a setting, 0 (no wait) while the shop is still trying it out; 15 later. */
export const LEARN_GAP_KEY = "aiLearnGapDays";
export const LEARN_GAP_DEFAULT = 0;
export async function learnGapDays() {
  const v = Number((await db.setting.findUnique({ where: { key: LEARN_GAP_KEY } }))?.value);
  return Number.isInteger(v) && v >= 0 && v <= 90 ? v : LEARN_GAP_DEFAULT;
}
/** A run that hasn't finished after this long is treated as failed, so a retry is possible. */
const STALE_MINUTES = 3; // a run takes seconds; the page may run at most 60 s
export const LEARN_AUTO_KEY = "aiLearnAuto";
export const LOG_DAYS_KEY = "aiLogDays";
export const LOG_DAYS_DEFAULT = 365;

const DAY = 86400000;

// ---------- eligibility ----------

export async function learningStatus(now = new Date()) {
  const [lastSuccess, running, lastFailed, gap] = await Promise.all([
    db.aiLearnRun.findFirst({ where: { status: "success" }, orderBy: { finishedAt: "desc" } }),
    db.aiLearnRun.findFirst({ where: { status: "running" }, orderBy: { id: "desc" } }),
    db.aiLearnRun.findFirst({ where: { status: "failed" }, orderBy: { id: "desc" } }),
    learnGapDays(),
  ]);
  const nextEligibleAt = lastSuccess?.finishedAt && gap > 0 ? new Date(lastSuccess.finishedAt.getTime() + gap * DAY) : null;
  const stale = running && running.startedAt.getTime() < now.getTime() - STALE_MINUTES * 60000;
  const newTurns = await db.aiTurn.count({ where: { id: { gt: lastSuccess?.toTurnId ?? 0 } } });
  return {
    lastSuccess,
    running: running && !stale ? running : null,
    lastFailed: lastFailed && (!lastSuccess || lastFailed.id > lastSuccess.id) ? lastFailed : null,
    nextEligibleAt,
    eligible: (!nextEligibleAt || nextEligibleAt <= now) && !(running && !stale) && newTurns > 0,
    due: !nextEligibleAt || nextEligibleAt <= now,
    gap,
    newTurns,
  };
}

export type RunResult = { ok: true; runId: number } | { ok: false; reason: "not_due" | "running" | "failed"; message: string; nextEligibleAt?: Date | null; runId?: number };

/**
 * Runs one learning cycle if one is due. Checked here on the server: the minimum gap between
 * successful runs (a setting, 0 for now), never two at the same time, only messages not analysed
 * before, and one run per period (a failed run can be retried and does not move the date on).
 */
export async function runLearning(user: CurrentUser, now = new Date()): Promise<RunResult> {
  // a run left "running" (e.g. the server stopped) is closed as failed so it can be retried
  await db.aiLearnRun.updateMany({ where: { status: "running", startedAt: { lt: new Date(now.getTime() - STALE_MINUTES * 60000) } }, data: { status: "failed", lock: null, finishedAt: now, error: "Stopped before finishing (timed out)." } });
  const st = await learningStatus(now);
  if (st.running) return { ok: false, reason: "running", message: "A learning run is already in progress. Please wait for it to finish." };
  if (!st.due) return { ok: false, reason: "not_due", message: `The next learning run is allowed from ${fmt(st.nextEligibleAt!)}.`, nextEligibleAt: st.nextEligibleAt };
  if (!st.newTurns) return { ok: false, reason: "not_due", message: "There are no new messages since the last analysis." };

  // one run per period: the key names the last successful run this one follows
  const cycleKey = `after-${st.lastSuccess?.id ?? 0}`;
  if (await db.aiLearnRun.findFirst({ where: { cycleKey, status: "success" } })) return { ok: false, reason: "not_due", message: "This period has already been analysed.", nextEligibleAt: st.nextEligibleAt };

  let run;
  try {
    run = await db.aiLearnRun.create({ data: { cycleKey, lock: "running", startedById: user.id, fromTurnId: st.lastSuccess?.toTurnId ?? 0, startedAt: now } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { ok: false, reason: "running", message: "A learning run is already in progress. Please wait for it to finish." };
    throw e;
  }
  try {
    const out = await analyse(run.id, run.fromTurnId, user, now);
    const finishedAt = new Date();
    await db.$transaction(async (tx) => {
      await tx.aiLearnRun.update({ where: { id: run.id }, data: { ...out, status: "success", lock: null, finishedAt, nextEligibleAt: new Date(finishedAt.getTime() + st.gap * DAY) } });
      await audit(tx, user, "ai-learning", run.id, "create", `Shop Agent learning run: ${out.analysed} messages analysed, ${out.suggestionsNew} new suggestions`, undefined, { analysed: out.analysed, suggestionsNew: out.suggestionsNew, autoApproved: out.autoApproved });
    });
    return { ok: true, runId: run.id };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await db.$transaction(async (tx) => {
      await tx.aiLearnRun.update({ where: { id: run.id }, data: { status: "failed", lock: null, finishedAt: new Date(), error: msg.slice(0, 500) } });
      await audit(tx, user, "ai-learning", run.id, "create", `Shop Agent learning run failed: ${msg.slice(0, 200)}`);
    });
    return { ok: false, reason: "failed", message: `The learning run failed: ${msg}. Nothing was changed; you can try again.`, runId: run.id };
  }
}

const fmt = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

// ---------- patterns ----------

type Turn = { id: number; conversationId: string; route: string | null; intent: string | null; heard: string | null; reply: string | null; tools: unknown; outcome: string | null; corrected: boolean; draftId: number | null; at: Date };

/**
 * A message as a reusable phrase: the names and amounts the operation used become placeholders, and
 * the other values (period, side …) are what the remaining words mean. Null when it can't be
 * generalised safely (dates, item lists, a name Gemini spelled differently from what was said).
 */
export function templatize(text: string, args: Record<string, unknown>): { pattern: string; fixed: Record<string, unknown> } | null {
  let pat = ` ${clean(text)} `;
  if (pat.trim().split(" ").length > 12) return null;
  const fixed: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (k.endsWith("_id") || v === null || v === undefined || v === "") continue;
    if (Array.isArray(v) || (typeof v === "object" && v !== null) || k === "from" || k === "to" || k === "date" || k === "note" || k === "reference") return null;
    if (k in NAME_SLOTS) {
      const said = clean(String(v));
      if (!said || !pat.includes(` ${said} `)) return null;
      pat = pat.replace(` ${said} `, ` {${k}} `);
    } else if (k === "amount") {
      const re = new RegExp(` ${String(v).replace(".", "\\.")}(?:\\.0+)? `);
      if (!re.test(pat)) return null;
      pat = pat.replace(re, " {amount} ");
    } else if (k === "number") {
      const m = pat.match(/ ([a-z]{1,3})[- ]?(\d{1,6}) /);
      if (!m) return null;
      pat = pat.replace(m[0], " {number} ");
    } else fixed[k] = v;
  }
  pat = pat.trim();
  if (/\d/.test(pat.replace(/\{[a-z_]+\}/g, ""))) return null; // a number the operation didn't use
  return { pattern: pat, fixed };
}

const argsOf = (tools: unknown): { op: string; args: Record<string, unknown> } | null => {
  if (!Array.isArray(tools) || tools.length !== 1) return null;
  const t = tools[0] as { name?: string; args?: Record<string, unknown> };
  return t?.name && OPS[t.name] ? { op: t.name, args: t.args ?? {} } : null;
};

type Check = { name: string; ok: boolean; detail: string };
const REGISTRY_CHECK = "No clash with the active registry";

/** Wrong answers through one learned phrase before it switches itself off. */
export const BAD_LIMIT = 2;

/** A learned phrase gave an answer that looked wrong: counted, and switched off at BAD_LIMIT. Returns true if switched off. */
export async function markBad(commandId: number, why: string, user: CurrentUser, times = 1): Promise<boolean> {
  const c = await db.aiCommand.update({ where: { id: commandId }, data: { bad: { increment: times } } }).catch(() => null);
  if (!c || !c.active || c.bad < BAD_LIMIT) return false;
  await db.$transaction(async (tx) => {
    await tx.aiCommand.update({ where: { id: c.id }, data: { active: false, retiredAt: new Date() } });
    await audit(tx, user, "ai-command", c.id, "edit", `Shop Agent phrase switched off after ${c.bad} wrong answers: "${c.pattern}" → ${c.op} (v${c.version}). Last: ${why}`.slice(0, 500));
  });
  registryChanged();
  return true;
}

/** The checks a proposed phrase must pass before it can be approved. */
export async function validate(pattern: string, op: string, fixed: Record<string, unknown>, examples: { text: string; args: Record<string, unknown> }[], others: { text: string; op: string }[]) {
  const checks: Check[] = [];
  const kind = OPS[op]?.kind;
  checks.push({ name: "Uses an existing operation that may be learned", ok: learnable(op), detail: learnable(op) ? op : `${op} can't be started by a learned phrase (it needs a tap or more detail).` });
  const c = compile(pattern);
  checks.push({ name: "Phrase is specific enough", ok: !!c, detail: c ? "Has its own words besides the names." : "Too short or only names; it would match almost anything." });
  let readsAll = !!c;
  const misses: string[] = [];
  if (c)
    for (const ex of examples) {
      const vals = parseWith(pattern, clean(ex.text));
      const same =
        !!vals &&
        Object.entries(vals).every(([k, v]) => {
          const g = ex.args[k];
          return typeof v === "number" ? Number(g) === v : g != null && nameKey(String(g)) === nameKey(String(v));
        }) &&
        Object.entries(fixed).every(([k, v]) => JSON.stringify(ex.args[k]) === JSON.stringify(v));
      if (!same) {
        readsAll = false;
        misses.push(ex.text);
      }
    }
  checks.push({ name: "Reads every past example the same way Gemini did", ok: readsAll, detail: readsAll ? `${examples.length} example(s) checked.` : `Differs on: ${misses.slice(0, 2).join(" | ")}` });
  const clash = c ? others.filter((o) => o.op !== op && c.re.test(clean(o.text))) : [];
  checks.push({ name: "Doesn't catch other instructions", ok: !clash.length, detail: clash.length ? `Would also catch "${clash[0].text}" (${clash[0].op}).` : "No clash with other past messages." });
  const active = await db.aiCommand.findFirst({ where: { pattern, active: true } });
  checks.push({ name: REGISTRY_CHECK, ok: !active || active.op === op, detail: active ? `Already active for ${active.op}.` : "Not in the registry yet." });
  checks.push({ name: "Keeps financial controls", ok: true, detail: kind === "read" ? "Only reads figures from the books." : "Only prepares an entry; it still needs Confirm and the user's permissions." });
  return { ok: checks.every((x) => x.ok), checks };
}

async function analyse(runId: number, fromTurnId: number, user: CurrentUser, now: Date) {
  const turns: Turn[] = await db.aiTurn.findMany({
    where: { id: { gt: fromTurnId } },
    orderBy: { id: "asc" },
    select: { id: true, conversationId: true, route: true, intent: true, heard: true, reply: true, tools: true, outcome: true, corrected: true, draftId: true, at: true },
  });
  const toTurnId = turns.length ? turns[turns.length - 1].id : fromTurnId;
  const draftIds = [...new Set(turns.map((t) => t.draftId).filter((x): x is number => x != null))];
  const draftStatus = new Map((await db.aiDraft.findMany({ where: { id: { in: draftIds } }, select: { id: true, status: true } })).map((d) => [d.id, d.status]));

  // group the messages into phrase patterns
  type Group = { pattern: string; op: string; total: number; viaAi: number; viaRules: number; failed: number; corrected: number; cancelled: number; examples: { text: string; args: Record<string, unknown> }[]; fixed: Map<string, number>; keys: Set<string>; first: Date; last: Date };
  const groups = new Map<string, Group>();
  const all: { text: string; op: string }[] = [];
  const notUnderstood = new Map<string, { count: number; examples: string[] }>();
  const opCount = new Map<string, { total: number; ai: number }>();
  for (const t of turns) {
    const a = argsOf(t.tools);
    const text = (t.heard ?? "").trim();
    if (t.intent) {
      const o = opCount.get(t.intent) ?? { total: 0, ai: 0 };
      o.total++;
      if (t.route === "ai") o.ai++;
      opCount.set(t.intent, o);
    }
    if (text && (t.outcome === "not_understood" || (t.route === "ai" && !a))) {
      const key = clean(text).replace(/\d+(\.\d+)?/g, "{n}");
      const g = notUnderstood.get(key) ?? { count: 0, examples: [] };
      g.count++;
      if (g.examples.length < 5 && !g.examples.includes(text)) g.examples.push(text);
      notUnderstood.set(key, g);
    }
    if (!a || !text || t.route === "followup" || t.route === "limit") continue;
    all.push({ text, op: a.op });
    const tp = templatize(text, a.args);
    if (!tp) continue;
    const key = `${a.op}\u0000${tp.pattern}`;
    const g: Group = groups.get(key) ?? { pattern: tp.pattern, op: a.op, total: 0, viaAi: 0, viaRules: 0, failed: 0, corrected: 0, cancelled: 0, examples: [], fixed: new Map(), keys: new Set(), first: t.at, last: t.at };
    g.total++;
    if (t.route === "ai") g.viaAi++;
    else g.viaRules++;
    if (t.outcome === "failed" || t.outcome === "error") g.failed++;
    if (t.corrected) g.corrected++;
    if (t.draftId && draftStatus.get(t.draftId) === "DISCARDED") g.cancelled++;
    if (g.examples.length < 5 && !g.examples.some((e) => e.text === text)) g.examples.push({ text, args: a.args });
    const fk = JSON.stringify(tp.fixed);
    g.fixed.set(fk, (g.fixed.get(fk) ?? 0) + 1);
    Object.keys(a.args).forEach((k) => g.keys.add(k));
    g.last = t.at;
    groups.set(key, g);
  }

  // keep the counts across runs (one row per pattern and operation), in a few batched queries
  type Ex = { text: string; args: Record<string, unknown> };
  type Merged = { g: Group; fixed: Record<string, unknown>; total: number; viaAi: number; failed: number; corrected: number; examples: Ex[] };
  const list = [...groups.values()];
  const existingRows = list.length ? await db.aiLearnPattern.findMany({ where: { pattern: { in: [...new Set(list.map((g) => g.pattern))] } } }) : [];
  const existing = new Map(existingRows.map((r) => [`${r.op}\u0000${r.pattern}`, r]));
  let patternsNew = 0, patternsUpdated = 0;
  const touched: Merged[] = [];
  const creates: Prisma.AiLearnPatternCreateManyInput[] = [];
  const updates: Prisma.PrismaPromise<unknown>[] = [];
  for (const g of list) {
    const fixed = JSON.parse([...g.fixed.entries()].sort((x, y) => y[1] - x[1])[0][0]) as Record<string, unknown>;
    const old = existing.get(`${g.op}\u0000${g.pattern}`);
    const examples = [...((old?.examples as Ex[] | undefined) ?? []), ...g.examples].filter((e, i, arr) => arr.findIndex((x) => x.text === e.text) === i).slice(-5);
    if (old) {
      patternsUpdated++;
      updates.push(
        db.aiLearnPattern.update({
          where: { id: old.id },
          data: { total: { increment: g.total }, viaAi: { increment: g.viaAi }, viaRules: { increment: g.viaRules }, failed: { increment: g.failed }, corrected: { increment: g.corrected }, cancelled: { increment: g.cancelled }, examples: examples as Prisma.InputJsonValue, paramKeys: [...new Set([...((old.paramKeys as string[]) ?? []), ...g.keys])], lastSeenAt: g.last, lastRunId: runId },
        }),
      );
    } else {
      patternsNew++;
      creates.push({ pattern: g.pattern, op: g.op, total: g.total, viaAi: g.viaAi, viaRules: g.viaRules, failed: g.failed, corrected: g.corrected, cancelled: g.cancelled, examples: examples as Prisma.InputJsonValue, paramKeys: [...g.keys], firstSeenAt: g.first, lastSeenAt: g.last, lastRunId: runId });
    }
    touched.push({ g, fixed, total: (old?.total ?? 0) + g.total, viaAi: (old?.viaAi ?? 0) + g.viaAi, failed: (old?.failed ?? 0) + g.failed, corrected: (old?.corrected ?? 0) + g.corrected, examples });
  }
  if (creates.length) await db.aiLearnPattern.createMany({ data: creates, skipDuplicates: true });
  for (let i = 0; i < updates.length; i += 100) await db.$transaction(updates.slice(i, i + 100));

  // proposals: phrases that keep needing Gemini for an operation the app already has
  const auto = (await db.setting.findUnique({ where: { key: LEARN_AUTO_KEY } }))?.value === "1";
  let suggestionsNew = 0, autoApproved = 0;
  const kept = touched.filter((p) => p.viaAi >= 2 && learnable(p.g.op)).sort((a, b) => b.viaAi - a.viaAi).slice(0, 40);
  for (const p of kept) {
    const { g, fixed } = p;
    const examples = p.examples;
    // already answered by the app's fixed patterns or an active phrase: nothing to add
    const r = await route(examples[0].text, { hasDraft: false, draftSensitive: false });
    if (r?.op === g.op) continue;
    if (await db.aiCommand.findFirst({ where: { pattern: g.pattern, op: g.op, active: true } })) continue;
    const validation = await validate(g.pattern, g.op, fixed, examples, all);
    const params = fixed as Prisma.InputJsonValue;
    const benefit = `About ${p.viaAi} Gemini call${p.viaAi === 1 ? "" : "s"} so far would have been answered without AI (${g.viaAi} in this period).`;
    const reason = `Asked ${p.total} time${p.total === 1 ? "" : "s"} in this wording; ${p.viaAi} needed Gemini${p.corrected ? `, ${p.corrected} corrected` : ""}${p.failed ? `, ${p.failed} failed` : ""}.`;
    const existing = await db.aiSuggestion.findUnique({ where: { kind_pattern_op: { kind: "command", pattern: g.pattern, op: g.op } } });
    if (existing && existing.status !== "pending") continue; // decided before: not asked again
    const s = existing
      ? await db.aiSuggestion.update({ where: { id: existing.id }, data: { count: p.viaAi, examples: examples.map((e) => e.text), params, validation, reason, benefit, lastRunId: runId } })
      : await db.aiSuggestion.create({ data: { kind: "command", pattern: g.pattern, op: g.op, params, examples: examples.map((e) => e.text), count: p.viaAi, reason, benefit, validation, firstRunId: runId, lastRunId: runId } });
    if (!existing) suggestionsNew++;
    if (auto && validation.ok && OPS[g.op].kind === "read" && p.viaAi >= 3) {
      await approveSuggestion(s.id, user, "auto");
      autoApproved++;
    }
  }

  // instructions Gemini couldn't map to any operation: these need a code change, said plainly
  for (const [key, g] of [...notUnderstood].filter(([, x]) => x.count >= 2).sort((x, y) => y[1].count - x[1].count).slice(0, 20)) {
    const existing = await db.aiSuggestion.findUnique({ where: { kind_pattern_op: { kind: "needs_code", pattern: key, op: "-" } } });
    if (existing && existing.status !== "pending") continue;
    const data = { count: (existing?.count ?? 0) + g.count, examples: g.examples, lastRunId: runId, reason: `Asked ${g.count} time${g.count === 1 ? "" : "s"} in this period and not understood.`, benefit: "Needs a new operation in the app (a code change); learning alone can't add one.", validation: { ok: false, checks: [{ name: "Needs a code change", ok: false, detail: "No existing operation does this." }] } };
    if (existing) await db.aiSuggestion.update({ where: { id: existing.id }, data });
    else {
      await db.aiSuggestion.create({ data: { kind: "needs_code", pattern: key, op: "-", ...data, firstRunId: runId } });
      suggestionsNew++;
    }
  }

  const quality = await judgeAnswers(runId, turns, user);

  // retention: old transcripts are blanked (counts and outcomes are kept)
  const days = Number((await db.setting.findUnique({ where: { key: LOG_DAYS_KEY } }))?.value ?? LOG_DAYS_DEFAULT);
  if (Number.isInteger(days) && days >= 30) await db.aiTurn.updateMany({ where: { at: { lt: new Date(now.getTime() - days * DAY) }, heard: { not: null } }, data: { heard: null, reply: null } });

  const names = await db.aiAlias.findMany({ orderBy: [{ uses: "desc" }, { at: "desc" }], take: 10 });
  const conversations = new Set(turns.map((t) => t.conversationId)).size;
  const summary = {
    topOps: [...opCount.entries()].sort((a, b) => b[1].total - a[1].total).slice(0, 10).map(([op, v]) => ({ op, total: v.total, ai: v.ai })),
    topPhrases: [...groups.values()].sort((a, b) => b.total - a.total).slice(0, 10).map((g) => ({ pattern: g.pattern, op: g.op, total: g.total, ai: g.viaAi })),
    aiMessages: turns.filter((t) => t.route === "ai").length,
    noAiMessages: turns.filter((t) => t.route === "rule" || t.route === "followup" || t.route === "learned").length,
    notUnderstood: [...notUnderstood.values()].reduce((s, g) => s + g.count, 0),
    corrected: turns.filter((t) => t.corrected).length,
    cancelled: turns.filter((t) => t.draftId && draftStatus.get(t.draftId) === "DISCARDED").length,
    quality: quality.counts,
    badAnswers: quality.bad,
    switchedOff: quality.switchedOff,
    corrections: quality.corrections,
    nameVariations: names.map((n) => ({ kind: n.kind, said: n.said, targetId: n.targetId, uses: n.uses })),
  };
  return { toTurnId, analysed: turns.length, conversations, patternsNew, patternsUpdated, suggestionsNew: suggestionsNew + quality.suggestionsNew, autoApproved: autoApproved + quality.corrections.filter((c) => c.saved).length, summary: summary as Prisma.InputJsonValue };
}

/**
 * Compares what was asked with what was answered, for every message: each answer is judged from what
 * happened next (quality.ts) and the verdict is kept on the message. Learned phrases that failed are
 * counted and switched off after repeated mistakes, and when a wrong answer was followed by a
 * rephrase that worked, the original wording is taught that answer (straight away for questions if
 * instant learning is on, otherwise as a suggestion to approve).
 */
async function judgeAnswers(runId: number, turns: Turn[], user: CurrentUser) {
  const byConv = new Map<string, Turn[]>();
  for (const t of turns) byConv.set(t.conversationId, [...(byConv.get(t.conversationId) ?? []), t]);
  const verdicts = new Map<string, number[]>();
  const counts = { good: 0, bad: 0, empty: 0 };
  const bad: { heard: string; reply: string; why: string; route: string | null; asked: string | null; next: string | null; nextOp: string | null; at: string }[] = [];
  const failedCmd = new Map<number, number>();
  const pairs: { prev: Turn; next: Turn; why: string }[] = [];
  for (const list of byConv.values())
    for (let i = 0; i < list.length; i++) {
      const t = list[i], next = list[i + 1] ?? null;
      if (t.route === "limit" || !t.heard) continue;
      const j = judge(t, next);
      counts[j.quality]++;
      const k = `${j.quality}\u0000${j.why}`;
      verdicts.set(k, [...(verdicts.get(k) ?? []), t.id]);
      if (j.quality !== "bad") continue;
      if (bad.length < 30) bad.push({ heard: t.heard, reply: (t.reply ?? "").slice(0, 240), why: j.why, route: t.route, asked: t.intent, next: next?.heard ?? null, nextOp: next?.intent ?? null, at: t.at.toISOString() });
      // a phrase whose answer failed outright (complaints were already counted as they happened)
      const cmd = t.route === "learned" && Array.isArray(t.tools) ? Number((t.tools[0] as { command?: number })?.command) || null : null;
      if (cmd && (t.outcome === "failed" || t.outcome === "error")) failedCmd.set(cmd, (failedCmd.get(cmd) ?? 0) + 1);
      if (next && next.outcome === "answered" && argsOf(next.tools) && canTeach(t, argsOf(next.tools)!.op) && reaction(t, next)) pairs.push({ prev: t, next, why: j.why });
    }
  const writes = [...verdicts].map(([k, ids]) => {
    const [q, why] = k.split("\u0000");
    return db.aiTurn.updateMany({ where: { id: { in: ids } }, data: { quality: q, qualityWhy: why } });
  });
  if (writes.length) await db.$transaction(writes);

  const switchedOff: { pattern: string; op: string; bad: number }[] = [];
  for (const [id, n] of failedCmd)
    if (await markBad(id, "The answer failed.", user, n)) {
      const c = await db.aiCommand.findUnique({ where: { id } });
      if (c) switchedOff.push({ pattern: c.pattern, op: c.op, bad: c.bad });
    }
  // phrases switched off as complaints came in (since the last run) are listed too
  const since = turns[0]?.at;
  if (since)
    for (const c of await db.aiCommand.findMany({ where: { active: false, bad: { gte: BAD_LIMIT }, retiredAt: { gte: since } }, take: 20 }))
      if (!switchedOff.some((x) => x.pattern === c.pattern && x.op === c.op)) switchedOff.push({ pattern: c.pattern, op: c.op, bad: c.bad });

  // teach the original wording what worked after rephrasing
  const instant = (await db.setting.findUnique({ where: { key: INSTANT_KEY } }))?.value !== "0";
  const corrections: { said: string; op: string; why: string; saved: boolean; pattern: string | null }[] = [];
  let suggestionsNew = 0;
  for (const { prev, next, why } of pairs.slice(0, 20)) {
    const a = argsOf(next.tools)!;
    const tp = templatize(prev.heard!, a.args);
    if (!tp || !learnable(a.op)) continue;
    if (await db.aiCommand.findFirst({ where: { pattern: tp.pattern, op: a.op, active: true } })) continue; // already taught
    const saved = instant && OPS[a.op].kind === "read" ? (await learnFromAnswer(prev.heard!, a.op, a.args, user, { why })) != null : false;
    if (!saved) {
      const existing = await db.aiSuggestion.findUnique({ where: { kind_pattern_op: { kind: "command", pattern: tp.pattern, op: a.op } } });
      if (existing && existing.status !== "pending") continue;
      const validation = await validate(tp.pattern, a.op, tp.fixed, [{ text: prev.heard!, args: a.args }], []);
      const data = { params: tp.fixed as Prisma.InputJsonValue, examples: [prev.heard!], validation, reason: `Answered wrongly (${why}); after rephrasing as "${next.heard}", ${a.op} worked.`, benefit: "This wording gets the right answer next time, without AI." };
      if (existing) await db.aiSuggestion.update({ where: { id: existing.id }, data: { ...data, count: existing.count + 1, lastRunId: runId } });
      else {
        await db.aiSuggestion.create({ data: { kind: "command", pattern: tp.pattern, op: a.op, count: 1, firstRunId: runId, lastRunId: runId, ...data } });
        suggestionsNew++;
      }
    }
    corrections.push({ said: prev.heard!, op: a.op, why, saved, pattern: tp.pattern });
  }
  return { counts, bad, switchedOff, corrections, suggestionsNew };
}

// ---------- learning straight away ----------

/** On by default: a question Gemini understood is saved at once as a phrase, so the same wording needs no AI next time. */
export const INSTANT_KEY = "aiInstantLearn";

/**
 * Called after Gemini understood a typed or spoken question and the app answered it. If the wording
 * can be generalised safely and passes every check, it goes into the registry at once (source
 * "auto"), so the next time the same wording (with any item, party …) is answered without Gemini.
 * Only questions (read operations) are learned this way; entries wait for the owner's review.
 */
export async function learnFromAnswer(text: string, op: string, args: Record<string, unknown>, user: CurrentUser, fix?: { why: string }): Promise<number | null> {
  if (!text || !learnable(op) || OPS[op].kind !== "read") return null;
  const tp = templatize(text, args);
  if (!tp) return null;
  const [setting, active] = await Promise.all([db.setting.findUnique({ where: { key: INSTANT_KEY } }), db.aiCommand.findFirst({ where: { pattern: tp.pattern, active: true } })]);
  // a correction replaces a phrase that gave the wrong kind of answer; otherwise an active phrase is kept
  if (setting?.value === "0" || (active && (!fix || active.op === op))) return null;
  // the recent messages Gemini handled, to make sure the phrase catches nothing else
  const recent = await db.aiTurn.findMany({ where: { route: "ai", heard: { not: null } }, orderBy: { id: "desc" }, take: 300, select: { heard: true, tools: true } });
  const others = recent.map((r) => ({ text: r.heard!, op: argsOf(r.tools)?.op ?? "" })).filter((o) => o.op);
  const v = await validate(tp.pattern, op, tp.fixed, [{ text, args }], others);
  if (!v.checks.every((c) => c.ok || (fix && c.name === REGISTRY_CHECK))) return null;
  const reason = fix ? `Answered wrongly (${fix.why}); after rephrasing, ${op} worked. Saved straight away.` : "Understood by Gemini and answered; saved straight away.";
  const cmd = await db.$transaction(async (tx) => {
    const prev = await tx.aiCommand.findFirst({ where: { pattern: tp.pattern }, orderBy: { version: "desc" } });
    if (active) {
      await tx.aiCommand.update({ where: { id: active.id }, data: { active: false, retiredAt: new Date() } });
      await audit(tx, user, "ai-command", active.id, "edit", `Shop Agent phrase replaced after a wrong answer: "${active.pattern}" → ${active.op} (v${active.version})`);
    }
    const sug = await tx.aiSuggestion.upsert({
      where: { kind_pattern_op: { kind: "command", pattern: tp.pattern, op } },
      create: { kind: "command", pattern: tp.pattern, op, params: tp.fixed as Prisma.InputJsonValue, examples: [text], count: 1, reason, benefit: "The same wording is now answered without AI.", validation: v, status: "auto", firstRunId: 0, lastRunId: 0, decidedById: user.id, decidedAt: new Date() },
      update: { status: "auto", validation: v, reason, decidedById: user.id, decidedAt: new Date() },
    });
    const c = await tx.aiCommand.create({ data: { pattern: tp.pattern, op, params: tp.fixed as Prisma.InputJsonValue, version: (prev?.version ?? 0) + 1, source: fix ? "corrected" : "auto", suggestionId: sug.id, createdById: user.id } });
    await tx.aiSuggestion.update({ where: { id: sug.id }, data: { commandId: c.id } });
    await audit(tx, user, "ai-command", c.id, "create", `Shop Agent ${fix ? "corrected" : "learned"} a phrase: "${tp.pattern}" → ${op} (v${c.version})`, undefined, { pattern: c.pattern, op, params: tp.fixed, example: text, ...(fix ? { why: fix.why } : {}) });
    return c;
  });
  registryChanged();
  return cmd.id;
}

// ---------- decisions and the registry ----------

/** Approves a phrase: it becomes the active registry version for that wording (the old one is kept, switched off). */
export async function approveSuggestion(id: number, user: CurrentUser, source: "learned" | "auto" = "learned") {
  const s = await db.aiSuggestion.findUniqueOrThrow({ where: { id } });
  if (s.kind !== "command") throw new Error("This suggestion needs a code change; it can't be approved here.");
  if (s.status !== "pending") throw new Error("This suggestion was already decided.");
  // checked again at approval time, against the registry as it is now
  const v = await validate(s.pattern, s.op, s.params as Record<string, unknown>, ((s.examples as string[]) ?? []).map((text) => ({ text, args: { ...(s.params as Record<string, unknown>), ...(parseWith(s.pattern, clean(text)) ?? {}) } })), []);
  // approving replaces the active version for this wording, so that clash alone doesn't block it
  const failed = v.checks.find((c) => !c.ok && c.name !== REGISTRY_CHECK);
  if (failed) throw new Error(`It no longer passes the checks: ${failed.detail}`);
  const cmd = await db.$transaction(async (tx) => {
    const prev = await tx.aiCommand.findFirst({ where: { pattern: s.pattern }, orderBy: { version: "desc" } });
    await tx.aiCommand.updateMany({ where: { pattern: s.pattern, active: true }, data: { active: false, retiredAt: new Date() } });
    const c = await tx.aiCommand.create({ data: { pattern: s.pattern, op: s.op, params: s.params as Prisma.InputJsonValue, version: (prev?.version ?? 0) + 1, source, suggestionId: s.id, createdById: user.id } });
    await tx.aiSuggestion.update({ where: { id }, data: { status: source === "auto" ? "auto" : "approved", decidedById: user.id, decidedAt: new Date(), commandId: c.id, validation: v } });
    await audit(tx, user, "ai-command", c.id, "create", `Shop Agent phrase ${source === "auto" ? "auto-approved" : "approved"}: "${s.pattern}" → ${s.op} (v${c.version})`, prev ? { pattern: prev.pattern, op: prev.op, version: prev.version } : undefined, { pattern: c.pattern, op: c.op, version: c.version, params: c.params });
    return c;
  });
  registryChanged();
  return cmd;
}

export async function rejectSuggestion(id: number, user: CurrentUser) {
  const s = await db.aiSuggestion.findUniqueOrThrow({ where: { id } });
  if (s.status !== "pending") throw new Error("This suggestion was already decided.");
  await db.$transaction(async (tx) => {
    await tx.aiSuggestion.update({ where: { id }, data: { status: "rejected", decidedById: user.id, decidedAt: new Date() } });
    await audit(tx, user, "ai-command", 0, "edit", `Shop Agent suggestion rejected: "${s.pattern}" → ${s.op}`);
  });
}

/** Switches a registry phrase off, or back on (rollback: the version switched on replaces any other active version of that wording). */
export async function setCommandActive(id: number, active: boolean, user: CurrentUser) {
  const c = await db.aiCommand.findUniqueOrThrow({ where: { id } });
  await db.$transaction(async (tx) => {
    if (active) await tx.aiCommand.updateMany({ where: { pattern: c.pattern, active: true, id: { not: id } }, data: { active: false, retiredAt: new Date() } });
    await tx.aiCommand.update({ where: { id }, data: { active, retiredAt: active ? null : new Date() } });
    await audit(tx, user, "ai-command", id, "edit", `Shop Agent phrase ${active ? "switched on (rollback)" : "switched off"}: "${c.pattern}" → ${c.op} (v${c.version})`);
  });
  registryChanged();
}

// ---------- measuring ----------

/** Measured figures for the last 15 days against the 15 before, plus what pending proposals would save (projected). */
export async function learningStats(now = new Date()) {
  const win = async (from: Date, to: Date) => {
    const where = { at: { gte: from, lt: to } };
    const [agg, byRoute, failed, corrected] = await Promise.all([
      db.aiTurn.aggregate({ where, _count: true, _sum: { aiCalls: true, inTokens: true, outTokens: true, thinkTokens: true, costUsd: true, ms: true, aiMs: true }, _avg: { ms: true } }),
      db.aiTurn.groupBy({ by: ["route"], where, _count: true }),
      db.aiTurn.count({ where: { ...where, outcome: { in: ["not_understood", "failed", "error"] } } }),
      db.aiTurn.count({ where: { ...where, corrected: true } }),
    ]);
    const n = agg._count;
    const by = (r: string) => byRoute.find((x) => x.route === r)?._count ?? 0;
    return {
      messages: n,
      aiCalls: agg._sum.aiCalls ?? 0,
      inTokens: agg._sum.inTokens ?? 0,
      outTokens: (agg._sum.outTokens ?? 0) + (agg._sum.thinkTokens ?? 0),
      costUsd: Number(agg._sum.costUsd ?? 0),
      noAi: by("rule") + by("followup") + by("learned"),
      learned: by("learned"),
      failed,
      corrected,
      avgMs: Math.round(agg._avg.ms ?? 0),
      avgBackendMs: n ? Math.round(((agg._sum.ms ?? 0) - (agg._sum.aiMs ?? 0)) / n) : 0,
    };
  };
  const t = now.getTime();
  const [current, previous, totals, convs, aiAgg, learnedAll, pending] = await Promise.all([
    win(new Date(t - LEARN_DAYS * DAY), now),
    win(new Date(t - 2 * LEARN_DAYS * DAY), new Date(t - LEARN_DAYS * DAY)),
    db.aiTurn.count(),
    db.aiTurn.findMany({ distinct: ["conversationId"], select: { conversationId: true } }),
    db.aiTurn.aggregate({ where: { route: "ai" }, _count: true, _sum: { costUsd: true, inTokens: true, outTokens: true, thinkTokens: true } }),
    db.aiTurn.count({ where: { route: "learned" } }),
    db.aiSuggestion.findMany({ where: { status: "pending", kind: "command" }, select: { count: true, validation: true } }),
  ]);
  const perAi = aiAgg._count ? Number(aiAgg._sum.costUsd ?? 0) / aiAgg._count : 0;
  const tokensPerAi = aiAgg._count ? Math.round(((aiAgg._sum.inTokens ?? 0) + (aiAgg._sum.outTokens ?? 0) + (aiAgg._sum.thinkTokens ?? 0)) / aiAgg._count) : 0;
  const projectedCalls = pending.filter((p) => (p.validation as { ok?: boolean })?.ok).reduce((s, p) => s + p.count, 0);
  return {
    totals: { messages: totals, conversations: convs.length },
    current,
    previous,
    // measured: messages actually answered by an approved learned phrase (each would otherwise have been a Gemini call)
    measured: { learnedMessages: learnedAll, costPerAiMessage: perAi, tokensPerAiMessage: tokensPerAi, costAvoided: learnedAll * perAi },
    // projected: if the pending, validated proposals were approved (based on how often they needed Gemini so far)
    projected: { calls: projectedCalls, tokens: projectedCalls * tokensPerAi, cost: projectedCalls * perAi },
  };
}
