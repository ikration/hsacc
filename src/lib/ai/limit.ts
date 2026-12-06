// Daily limit on Shop Agent messages that need Gemini (shop-wide, Indian time).
// Messages the app answers itself (fixed patterns and follow-up answers) are free and never count.
// The owner changes the number, or resets today's count, under Settings > Shop Agent usage.
import { db } from "../db";
import { todayStr } from "../dates";

export const AI_LIMIT_KEY = "aiDailyLimit";
export const AI_RESET_KEY = "aiLimitResetAt";
export const AI_LIMIT_DEFAULT = 20;
export const AI_LIMIT_MAX = 10000;

export type AiLimit = { limit: number; used: number; left: number; resetAt: Date | null; since: Date };

/** Today's Gemini messages against the limit. Counting starts at midnight India time, or at the last reset if later. */
export async function aiLimitStatus(): Promise<AiLimit> {
  const rows = await db.setting.findMany({ where: { key: { in: [AI_LIMIT_KEY, AI_RESET_KEY] } } });
  const val = (k: string) => rows.find((r) => r.key === k)?.value;
  const n = Number(val(AI_LIMIT_KEY));
  const limit = val(AI_LIMIT_KEY) !== undefined && Number.isInteger(n) && n >= 0 ? Math.min(n, AI_LIMIT_MAX) : AI_LIMIT_DEFAULT;
  const reset = val(AI_RESET_KEY) ? new Date(val(AI_RESET_KEY)!) : null;
  const resetAt = reset && !isNaN(reset.getTime()) ? reset : null;
  const midnight = new Date(`${todayStr()}T00:00:00+05:30`);
  const since = resetAt && resetAt > midnight ? resetAt : midnight;
  const used = await db.aiTurn.count({ where: { aiCalls: { gt: 0 }, at: { gte: since } } });
  return { limit, used, left: Math.max(0, limit - used), resetAt, since };
}
