"use server";
// Owner-only controls of the AI Learning Centre (see ai/learning-centre.ts).
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { db } from "./db";
import { requireOwner } from "./auth";
import { audit } from "./audit";
import type { FormState } from "./actions";
import { activateSuggestion, editQuery, editSuggestion, previewQuery, previewSuggestion, rejectQuerySuggestion, runCentre, setQueryActive, type Review } from "./ai/learning-centre";

const PATH = "/ai-learning-centre";
const id = z.coerce.number().int().positive();
const fail = (e: unknown) => (e instanceof z.ZodError ? (e.issues[0]?.message ?? "Please check the form") : e instanceof Error ? e.message : String(e));
export type CentreResult = { ok: boolean; message: string; review?: Review };

export async function previewSuggestionAction(sid: number): Promise<CentreResult> {
  try {
    const user = await requireOwner();
    const r = await previewSuggestion(id.parse(sid), user);
    revalidatePath(PATH);
    return { ok: r.ok, message: r.ok ? `Ran on your data: ${r.sample?.total ?? 0} row(s).` : `Can't run: ${r.checks.find((c) => !c.ok)?.detail}`, review: r };
  } catch (e) {
    return { ok: false, message: fail(e) };
  }
}

export async function activateSuggestionAction(sid: number): Promise<CentreResult> {
  try {
    const user = await requireOwner();
    const r = await activateSuggestion(id.parse(sid), user);
    revalidatePath(PATH);
    return r.ok
      ? { ok: true, message: `Activated as "${r.query.title}". Shop Agent uses it from now on for questions like this.`, review: { ok: true, checks: r.checks, sample: r.sample, logic: r.logic } }
      : { ok: false, message: `Not activated: ${r.checks.find((c) => !c.ok)?.detail}`, review: { ok: false, checks: r.checks, sample: r.sample, logic: r.logic } };
  } catch (e) {
    return { ok: false, message: fail(e) };
  }
}

export async function rejectSuggestionAction(sid: number): Promise<CentreResult> {
  try {
    const user = await requireOwner();
    await rejectQuerySuggestion(id.parse(sid), user);
    revalidatePath(PATH);
    return { ok: true, message: "Rejected. It won't be suggested again." };
  } catch (e) {
    return { ok: false, message: fail(e) };
  }
}

const editS = z.object({
  title: z.string().trim().min(3, "Give it a title").max(120),
  description: z.string().trim().max(400),
  phrases: z.string().max(2000),
  spec: z.string().min(2, "The definition is empty").max(8000),
});

/** Saves an edited suggestion ("suggestion") or active query ("query"), after checking and trying it. */
export async function saveQueryEditAction(kind: "suggestion" | "query", qid: number, form: { title: string; description: string; phrases: string; spec: string }): Promise<CentreResult> {
  try {
    const user = await requireOwner();
    const f = editS.parse(form);
    let spec: unknown;
    try {
      spec = JSON.parse(f.spec);
    } catch {
      return { ok: false, message: "The definition is not valid JSON." };
    }
    const e = { title: f.title, description: f.description, phrases: f.phrases.split("\n").map((p) => p.trim()).filter(Boolean).slice(0, 10), spec };
    const r = kind === "suggestion" ? await editSuggestion(id.parse(qid), e, user) : await editQuery(id.parse(qid), e, user);
    revalidatePath(PATH);
    return { ok: r.ok, message: r.ok ? "Saved and tested on your data." : `Not saved: ${r.checks.find((c) => !c.ok)?.detail}`, review: r };
  } catch (e) {
    return { ok: false, message: fail(e) };
  }
}

export async function previewQueryAction(qid: number): Promise<CentreResult> {
  try {
    const user = await requireOwner();
    const r = await previewQuery(id.parse(qid), user);
    return { ok: r.ok, message: r.ok ? `Ran on your data: ${r.sample?.total ?? 0} row(s).` : `Can't run: ${r.checks.find((c) => !c.ok)?.detail}`, review: r };
  } catch (e) {
    return { ok: false, message: fail(e) };
  }
}

export async function setQueryActiveAction(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    await setQueryActive(id.parse(fd.get("id")), fd.get("active") === "1", user);
    revalidatePath(PATH);
    return { ok: fd.get("active") === "1" ? "Reactivated." : "Deactivated. Shop Agent won't use it until you reactivate it." };
  } catch (e) {
    return { error: fail(e) };
  }
}

export async function addKnowledgeAction(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    const text = z.string().trim().min(5, "Write the rule").max(500).parse(fd.get("text"));
    const k = await db.aiKnowledge.create({ data: { text, status: "active", source: "owner", createdById: user.id, decidedAt: new Date() } });
    await db.$transaction(async (tx) => audit(tx, user, "ai-knowledge", k.id, "create", `AI Learning Centre: knowledge added: ${text.slice(0, 200)}`));
    revalidatePath(PATH);
    return { ok: "Saved. Shop Agent keeps it in mind from the next message." };
  } catch (e) {
    return { error: fail(e) };
  }
}

export async function setKnowledgeAction(_: FormState, fd: FormData): Promise<FormState> {
  try {
    const user = await requireOwner();
    const status = z.enum(["active", "off"]).parse(fd.get("status"));
    const k = await db.aiKnowledge.update({ where: { id: id.parse(fd.get("id")) }, data: { status, decidedAt: new Date() } });
    await db.$transaction(async (tx) => audit(tx, user, "ai-knowledge", k.id, "edit", `AI Learning Centre: knowledge ${status === "active" ? "approved" : "switched off"}: ${k.text.slice(0, 200)}`));
    revalidatePath(PATH);
    return { ok: status === "active" ? "Approved." : "Switched off." };
  } catch (e) {
    return { error: fail(e) };
  }
}

/** Looks for new suggestions now, instead of waiting for the background pass. */
export async function generateNowAction(_: FormState, fd: FormData): Promise<FormState> {
  void fd;
  try {
    await requireOwner();
    const r = await runCentre({ force: true });
    revalidatePath(PATH);
    if (!r) return { error: "A check is already running. Please wait a minute." };
    const n = r.created + r.fromQuestions;
    return { ok: n ? `${n} new suggestion${n === 1 ? "" : "s"} (${r.created} from your shop's data, ${r.fromQuestions} from questions Shop Agent couldn't answer).` : `No new suggestions: everything useful is already suggested or active. ${r.note}` };
  } catch (e) {
    return { error: fail(e) };
  }
}
