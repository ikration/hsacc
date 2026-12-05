"use server";
// Owner-only settings for the Shop Agent's daily AI limit (see ai/limit.ts).
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { db } from "./db";
import { requireOwner } from "./auth";
import { audit } from "./audit";
import { AI_LIMIT_KEY, AI_RESET_KEY, AI_LIMIT_MAX } from "./ai/limit";
import type { FormState } from "./actions";

export async function saveAiLimit(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    const limit = z.coerce
      .number({ message: "Enter a number" })
      .int("Enter a whole number")
      .min(0, "The limit can't be below 0")
      .max(AI_LIMIT_MAX, `At most ${AI_LIMIT_MAX} a day`)
      .parse(String(fd.get("limit") ?? "").trim() || NaN);
    await db.$transaction(async (tx) => {
      const before = await tx.setting.findUnique({ where: { key: AI_LIMIT_KEY } });
      await tx.setting.upsert({ where: { key: AI_LIMIT_KEY }, create: { key: AI_LIMIT_KEY, value: String(limit) }, update: { value: String(limit) } });
      await audit(tx, user, "settings", 0, "edit", `Shop Agent daily AI limit set to ${limit}`, before ? { [AI_LIMIT_KEY]: before.value } : undefined, { [AI_LIMIT_KEY]: limit });
    });
    revalidatePath("/settings/ai-usage");
    return { ok: `Daily AI limit saved: ${limit} a day.` };
  } catch (e) {
    return { error: e instanceof z.ZodError ? (e.issues[0]?.message ?? "Enter a number") : e instanceof Error ? e.message : String(e) };
  }
}

export async function resetAiCount(_: FormState, fd: FormData): Promise<FormState> {
  void fd;
  try {
    const user = await requireOwner();
    const now = new Date().toISOString();
    await db.$transaction(async (tx) => {
      await tx.setting.upsert({ where: { key: AI_RESET_KEY }, create: { key: AI_RESET_KEY, value: now }, update: { value: now } });
      await audit(tx, user, "settings", 0, "edit", "Shop Agent AI count for today reset", undefined, { [AI_RESET_KEY]: now });
    });
    revalidatePath("/settings/ai-usage");
    return { ok: "Today's AI count is reset to 0." };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
