import "server-only";
// The question log for the owner (Settings > Question log): every question asked in Shop Agent, the
// predefined query that answered it with its filters, time, result and success, and what the questions
// have in common. Read from AiTurn (one row per message); nothing here changes anything.
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { addDays, toDate, todayStr } from "../dates";
import { shapeOf } from "./direct";
import { shopNames } from "./turn-context";
import { titleOf, type QueryRun } from "./query-info";

export const STATUSES = ["answered", "unanswered", "failed", "asked", "entry"] as const;
export type Status = (typeof STATUSES)[number];
export const STATUS_LABEL: Record<Status, string> = { answered: "Answered", unanswered: "Not answered", failed: "Failed", asked: "Asked back", entry: "Entry" };

const WHERE: Record<Status, Prisma.AiTurnWhereInput> = {
  answered: { outcome: "answered", error: null },
  unanswered: { outcome: { in: ["not_understood", "limit"] } },
  failed: { OR: [{ outcome: { in: ["failed", "error"] } }, { error: { not: null } }] },
  asked: { outcome: "asked" },
  entry: { outcome: { in: ["prepared", "saved", "cancelled"] } },
};
export function statusOf(t: { outcome: string | null; error: string | null }): Status {
  if (t.error || t.outcome === "failed" || t.outcome === "error") return "failed";
  if (t.outcome === "not_understood" || t.outcome === "limit") return "unanswered";
  if (t.outcome === "asked") return "asked";
  if (t.outcome === "prepared" || t.outcome === "saved" || t.outcome === "cancelled") return "entry";
  return "answered";
}

export type LogFilter = { days: number; status?: Status; op?: string; q?: string };
export function readFilter(sp: Record<string, string | undefined>): LogFilter {
  const days = Number(sp.days);
  return {
    days: [1, 7, 30, 90, 365].includes(days) ? days : 30,
    status: STATUSES.find((s) => s === sp.status),
    op: /^[a-z_]{1,40}$/.test(sp.op ?? "") ? sp.op : undefined,
    q: sp.q?.trim().slice(0, 80) || undefined,
  };
}
/** From midnight in India, so "Today" is the shop's day. */
const sinceOf = (days: number) => new Date(toDate(addDays(todayStr(), -(days - 1))).getTime() - 330 * 60000);
function whereOf(f: LogFilter): Prisma.AiTurnWhereInput {
  return {
    at: { gte: sinceOf(f.days) },
    AND: [f.status ? WHERE[f.status] : {}, f.op ? { intent: { contains: f.op } } : {}, f.q ? { heard: { contains: f.q, mode: "insensitive" } } : {}],
  };
}

const SELECT = { id: true, at: true, userId: true, input: true, heard: true, reply: true, route: true, intent: true, outcome: true, error: true, ms: true, queryMs: true, query: true, tools: true, aiCalls: true } satisfies Prisma.AiTurnSelect;
type Row = Prisma.AiTurnGetPayload<{ select: typeof SELECT }>;

/** The queries of a message (older messages, from before this log, only know the operation). */
export const runsOf = (t: Pick<Row, "query" | "tools">): QueryRun[] => {
  if (Array.isArray(t.query)) return t.query as unknown as QueryRun[];
  if (!Array.isArray(t.tools)) return [];
  return (t.tools as { name?: string; args?: Record<string, unknown> }[]).filter((x) => x.name).map((x) => ({ op: x.name!, type: "", title: titleOf(x.name!, x.args), source: "", filters: x.args ?? {}, rows: null, ms: 0, ok: true }));
};
const ORDER = ["from", "to"];
export const filterText = (f: Record<string, unknown>): string =>
  Object.entries(f)
    // stored JSON loses its order: dates read "from, to", after the rest
    .sort(([a], [b]) => ORDER.indexOf(a) - ORDER.indexOf(b))
    .filter(([k, v]) => v !== null && v !== undefined && v !== "" && k !== "period" && k !== "key")
    .map(([k, v]) => `${k.replace(/_/g, " ")}: ${typeof v === "object" ? (Array.isArray(v) ? `${v.length} lines` : filterText(v as Record<string, unknown>)) : String(v)}`)
    .join(", ");

async function usersOf(rows: { userId: number }[]) {
  return new Map((await db.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.userId))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
}

export async function questionList(f: LogFilter, page: number, take: number) {
  const where = whereOf(f);
  const [total, rows] = await Promise.all([db.aiTurn.count({ where }), db.aiTurn.findMany({ where, orderBy: { id: "desc" }, skip: (page - 1) * take, take, select: SELECT })]);
  const users = await usersOf(rows);
  return { total, rows: rows.map((r) => ({ ...r, user: users.get(r.userId) ?? "?", status: statusOf(r), runs: runsOf(r) })) };
}

const ANALYSED = 5000;
/** What was asked: how often, how fast, how well, and which questions no query answers yet. */
export async function questionAnalysis(f: LogFilter) {
  const rows = await db.aiTurn.findMany({ where: whereOf({ ...f, status: undefined }), orderBy: { id: "desc" }, take: ANALYSED, select: { id: true, at: true, heard: true, intent: true, outcome: true, error: true, ms: true, query: true, tools: true, route: true } });
  const names = await shopNames();
  // each distinct wording is read once
  const seen = new Map<string, string>();
  const shape = (heard: string) => {
    const k = heard.trim().toLowerCase();
    let s = seen.get(k);
    if (s === undefined) seen.set(k, (s = seen.size < 1500 ? shapeOf(heard, names) : k));
    return s;
  };
  const count: Record<Status, number> = { answered: 0, unanswered: 0, failed: 0, asked: 0, entry: 0 };
  type Group = { key: string; count: number; ms: number; last: Date; example: string; title: string; failed: number };
  const types = new Map<string, Group>(), wordings = new Map<string, Group>(), gaps = new Map<string, Group>();
  const put = (m: Map<string, Group>, key: string, r: (typeof rows)[number], title: string, bad: boolean) => {
    const g = m.get(key) ?? { key, count: 0, ms: 0, last: r.at, example: r.heard ?? "", title, failed: 0 };
    g.count++;
    g.ms += r.ms ?? 0;
    if (bad) g.failed++;
    m.set(key, g);
  };
  for (const r of rows) {
    const st = statusOf(r);
    count[st]++;
    const runs = runsOf(r).filter((x) => x.type !== "meta" && x.op !== "chat" && x.op !== "clarify");
    for (const q of runs) put(types, q.title, r, q.title, !q.ok);
    if (!r.heard) continue;
    if (st === "unanswered") put(gaps, shape(r.heard), r, "", true);
    else if (st !== "entry" && runs.length) put(wordings, shape(r.heard), r, runs.map((x) => x.title).join(", "), st === "failed");
  }
  const top = (m: Map<string, Group>, n: number) => [...m.values()].sort((a, b) => b.count - a.count || b.last.getTime() - a.last.getTime()).slice(0, n).map((g) => ({ ...g, avgMs: Math.round(g.ms / g.count) }));
  const times = rows.map((r) => r.ms ?? 0).sort((a, b) => a - b);
  const asked = rows.length - count.entry;
  return {
    total: rows.length,
    capped: rows.length === ANALYSED,
    count,
    answeredPct: asked ? Math.round(((count.answered + count.asked) / asked) * 100) : null,
    avgMs: times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : 0,
    p95Ms: times.length ? times[Math.min(times.length - 1, Math.floor(times.length * 0.95))] : 0,
    types: top(types, 15),
    wordings: top(wordings, 15),
    gaps: top(gaps, 20),
    slowest: [...rows].filter((r) => r.heard).sort((a, b) => (b.ms ?? 0) - (a.ms ?? 0)).slice(0, 5).map((r) => ({ id: r.id, heard: r.heard!, ms: r.ms ?? 0, at: r.at, title: runsOf(r).map((x) => x.title).join(", ") })),
  };
}

const cell = (v: unknown) => {
  // a leading = + - @ would run as a formula when the file is opened in Excel
  const s = String(v ?? "").replace(/^([=+\-@\t\r])/, "'$1");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** The log as a CSV file, newest first (at most 20,000 rows). */
export async function questionCsv(f: LogFilter): Promise<string> {
  const { rows } = await questionList(f, 1, 20000);
  const head = ["Time (India)", "User", "Typed / voice", "Question", "Query", "Query type", "Tables", "Filters", "Rows", "Query ms", "Total ms", "Status", "Error", "Answer"];
  const out = rows.map((r) => [
    r.at.toLocaleString("sv-SE", { timeZone: "Asia/Kolkata" }),
    r.user,
    r.input,
    r.heard,
    r.runs.map((q) => q.title).join("; "),
    r.runs.map((q) => q.op).join("; "),
    [...new Set(r.runs.map((q) => q.source).filter(Boolean))].join("; "),
    r.runs.map((q) => filterText(q.filters)).filter(Boolean).join("; "),
    r.runs.map((q) => q.rows).filter((x) => x != null).join("; "),
    r.queryMs,
    r.ms,
    STATUS_LABEL[r.status],
    r.error ?? r.runs.map((q) => q.error).filter(Boolean).join("; "),
    r.reply,
  ]);
  return "\ufeff" + [head, ...out].map((l) => l.map(cell).join(",")).join("\r\n") + "\r\n";
}
