import "server-only";
// Shop Agent usage for the owner: how many messages, how many needed Gemini, tokens, time and the
// estimated cost, from the AiTurn log (one row per message).
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { aiConfig, aiPrices } from "./gemini";

export async function usageSummary(days: number) {
  const since = new Date(Date.now() - days * 86400000);
  const where = { at: { gt: since } };
  const [agg, byRoute, byIntent, daily, recent, voice, errors] = await Promise.all([
    db.aiTurn.aggregate({ where, _count: true, _sum: { aiCalls: true, inTokens: true, outTokens: true, thinkTokens: true, cachedTokens: true, costUsd: true }, _avg: { ms: true } }),
    db.aiTurn.groupBy({ by: ["route"], where, _count: true, _avg: { ms: true } }),
    db.aiTurn.groupBy({ by: ["intent"], where, _count: true, _sum: { costUsd: true }, orderBy: { _count: { intent: "desc" } }, take: 12 }),
    db.$queryRaw<{ day: Date; messages: bigint; ai: bigint; tin: bigint; tout: bigint; cost: Prisma.Decimal | null }[]>`
      SELECT ("at" AT TIME ZONE 'Asia/Kolkata')::date AS day, count(*) AS messages, sum("aiCalls") AS ai, sum("inTokens") AS tin,
             sum("outTokens" + "thinkTokens") AS tout, sum("costUsd") AS cost
      FROM "AiTurn" WHERE "at" > ${since} GROUP BY 1 ORDER BY 1 DESC LIMIT 31`,
    db.aiTurn.findMany({ where, orderBy: { id: "desc" }, take: 40, select: { id: true, at: true, input: true, heard: true, route: true, intent: true, aiCalls: true, inTokens: true, outTokens: true, thinkTokens: true, cachedTokens: true, costUsd: true, ms: true, error: true, userId: true } }),
    db.aiTurn.count({ where: { ...where, input: "voice" } }),
    db.aiTurn.count({ where: { ...where, error: { not: null } } }),
  ]);
  const users = new Map((await db.user.findMany({ where: { id: { in: [...new Set(recent.map((r) => r.userId))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const messages = agg._count;
  const noAi = byRoute.filter((r) => r.route === "rule" || r.route === "followup" || r.route === "learned" || r.route === "query").reduce((t, r) => t + r._count, 0);
  return {
    days,
    model: aiConfig().model,
    prices: aiPrices(),
    messages,
    voice,
    errors,
    noAi,
    aiCalls: agg._sum.aiCalls ?? 0,
    inTokens: agg._sum.inTokens ?? 0,
    outTokens: (agg._sum.outTokens ?? 0) + (agg._sum.thinkTokens ?? 0),
    cachedTokens: agg._sum.cachedTokens ?? 0,
    costUsd: Number(agg._sum.costUsd ?? 0),
    avgMs: Math.round(agg._avg.ms ?? 0),
    byRoute: byRoute.map((r) => ({ route: r.route ?? "old", count: r._count, avgMs: Math.round(r._avg.ms ?? 0) })),
    byIntent: byIntent.map((r) => ({ intent: r.intent ?? "—", count: r._count, cost: Number(r._sum.costUsd ?? 0) })),
    daily: daily.map((d) => ({ day: d.day.toISOString().slice(0, 10), messages: Number(d.messages), ai: Number(d.ai ?? 0), tin: Number(d.tin ?? 0), tout: Number(d.tout ?? 0), cost: Number(d.cost ?? 0) })),
    recent: recent.map((r) => ({ ...r, user: users.get(r.userId) ?? "?", costUsd: Number(r.costUsd) })),
  };
}
