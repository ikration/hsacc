"use server";
// Owner-only controls on the Shop Agent Learning page (see ai/learning.ts).
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { db } from "./db";
import { requireOwner } from "./auth";
import { audit } from "./audit";
import type { FormState } from "./actions";
import { runLearning, approveSuggestion, rejectSuggestion, setCommandActive, LEARN_AUTO_KEY, LOG_DAYS_KEY, LEARN_GAP_KEY, INSTANT_KEY } from "./ai/learning";

const PATH = "/settings/ai-learning";
const idOf = (fd: FormData) => z.coerce.number().int().positive().parse(fd.get("id"));
const fail = (e: unknown): FormState => ({ error: e instanceof z.ZodError ? (e.issues[0]?.message ?? "Please check the form") : e instanceof Error ? e.message : String(e) });

export async function runLearningAction(_: FormState, fd: FormData): Promise<FormState> {
  void fd;
  try {
    const user = await requireOwner();
    const r = await runLearning(user);
    revalidatePath(PATH);
    if (!r.ok) return { error: r.message };
    const run = await db.aiLearnRun.findUniqueOrThrow({ where: { id: r.runId } });
    return {
      ok: `Analysis finished: ${run.analysed} message${run.analysed === 1 ? "" : "s"} in ${run.conversations} conversation${run.conversations === 1 ? "" : "s"}, ${run.patternsNew} new wording${run.patternsNew === 1 ? "" : "s"}, ${run.suggestionsNew} new suggestion${run.suggestionsNew === 1 ? "" : "s"}${run.autoApproved ? `, ${run.autoApproved} approved automatically` : ""}.${run.suggestionsNew ? " Review them below." : " A wording becomes a suggestion once it has needed Gemini twice; questions are also learned straight away as they are asked."}`,
    };
  } catch (e) {
    return fail(e);
  }
}

export async function approveSuggestionAction(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    const c = await approveSuggestion(idOf(fd), user);
    revalidatePath(PATH);
    return { ok: `Approved. "${c.pattern}" now works without AI (version ${c.version}).` };
  } catch (e) {
    return fail(e);
  }
}

export async function rejectSuggestionAction(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    await rejectSuggestion(idOf(fd), user);
    revalidatePath(PATH);
    return { ok: "Rejected." };
  } catch (e) {
    return fail(e);
  }
}

export async function setCommandAction(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    const active = fd.get("active") === "1";
    await setCommandActive(idOf(fd), active, user);
    revalidatePath(PATH);
    return { ok: active ? "Switched on." : "Switched off." };
  } catch (e) {
    return fail(e);
  }
}

export async function saveLearningSettings(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    const auto = fd.get("auto") === "on" ? "1" : "0";
    const instant = fd.get("instant") === "on" ? "1" : "0";
    const days = z.coerce.number({ message: "Enter the number of days" }).int("Enter whole days").min(30, "Keep at least 30 days").max(3650, "At most 3650 days").parse(String(fd.get("days") ?? "").trim() || NaN);
    const gap = z.coerce.number({ message: "Enter the days between runs" }).int("Enter whole days").min(0, "0 or more days").max(90, "At most 90 days").parse(String(fd.get("gap") ?? "").trim() || NaN);
    await db.$transaction(async (tx) => {
      for (const [key, value] of [[LEARN_AUTO_KEY, auto], [LOG_DAYS_KEY, String(days)], [LEARN_GAP_KEY, String(gap)], [INSTANT_KEY, instant]] as const) await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
      await audit(tx, user, "settings", 0, "edit", `Shop Agent learning settings: learn straight away ${instant === "1" ? "on" : "off"}, auto-approve ${auto === "1" ? "on" : "off"}, keep transcripts ${days} days, ${gap} days between runs`, undefined, { [INSTANT_KEY]: instant, [LEARN_AUTO_KEY]: auto, [LOG_DAYS_KEY]: days, [LEARN_GAP_KEY]: gap });
    });
    revalidatePath(PATH);
    return { ok: "Learning settings saved." };
  } catch (e) {
    return fail(e);
  }
}
