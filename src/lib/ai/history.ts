import "server-only";
// Shop Agent chat history: every message is already kept in the log (AiTurn, one row per message and
// answer), so past chats are read back from there, for the person who had them. Entries the agent
// prepared come back with their current state (saved, discarded, still waiting for Confirm).
import { db } from "../db";
import type { CurrentUser } from "../auth";
import { DRAFT_MINUTES, type Preview } from "./drafts";
import { choicesFor } from "./assistant";
import type { ChatTable, Pending } from "./ops";

export type ChatSummary = { id: string; title: string; at: string; messages: number };
export type ChatDraft = { id: number; kind: string; preview: Preview; sensitive: boolean; state: "open" | "saving" | "saved" | "failed" | "cancelled" | "replaced"; reference: string | null; voucherId: number | null };
export type ChatMessage = { role: "user" | "assistant"; text: string; voice?: boolean; at: string; draft?: ChatDraft; table?: ChatTable; brief?: string; choices?: string[] };
type View = { table?: ChatTable; brief?: string; choices?: string[] };

/** The person's latest chats, newest first. */
export async function listChats(user: CurrentUser, take = 40): Promise<ChatSummary[]> {
  const groups = await db.aiTurn.groupBy({ by: ["conversationId"], where: { userId: user.id }, _max: { at: true }, _min: { id: true }, _count: true, orderBy: { _max: { at: "desc" } }, take });
  if (!groups.length) return [];
  const firsts = await db.aiTurn.findMany({ where: { id: { in: groups.map((g) => g._min.id!) } }, select: { conversationId: true, heard: true, input: true } });
  const first = new Map(firsts.map((f) => [f.conversationId, f]));
  return groups.map((g) => {
    const f = first.get(g.conversationId);
    return { id: g.conversationId, title: (f?.heard ?? "").slice(0, 80) || (f?.input === "voice" ? "Voice note" : "Chat"), at: g._max.at!.toISOString(), messages: g._count };
  });
}

const STATE: Record<string, ChatDraft["state"]> = { SAVED: "saved", SAVING: "saving", FAILED: "failed", CANCELLED: "cancelled", SUPERSEDED: "replaced", EXPIRED: "cancelled" };

/** One chat, in order, with the buttons for its last question (if it is still open). */
export async function loadChat(user: CurrentUser, conversationId: string): Promise<{ id: string; messages: ChatMessage[]; choices: string[] }> {
  const turns = await db.aiTurn.findMany({ where: { userId: user.id, conversationId }, orderBy: { id: "asc" }, take: 200, select: { heard: true, reply: true, input: true, at: true, outcome: true, draftId: true, state: true, error: true, view: true } });
  const ids = [...new Set(turns.filter((t) => t.outcome === "prepared" && t.draftId).map((t) => t.draftId!))];
  const drafts = new Map((await db.aiDraft.findMany({ where: { id: { in: ids }, userId: user.id } })).map((d) => [d.id, d]));
  const shown = new Set<number>();
  const messages: ChatMessage[] = [];
  for (const t of turns) {
    messages.push({ role: "user", text: t.heard ?? (t.input === "voice" ? "(voice note)" : ""), voice: t.input === "voice", at: t.at.toISOString() });
    if (!t.reply && !t.error) continue;
    const d = t.outcome === "prepared" && t.draftId ? drafts.get(t.draftId) : undefined;
    let draft: ChatDraft | undefined;
    if (d && !shown.has(d.id)) {
      shown.add(d.id);
      const open = d.status === "PREPARED" && d.createdAt.getTime() > Date.now() - DRAFT_MINUTES * 60000;
      draft = { id: d.id, kind: d.kind, preview: d.preview as unknown as Preview, sensitive: d.sensitive, state: open ? "open" : d.status === "PREPARED" ? "cancelled" : (STATE[d.status] ?? "failed"), reference: d.reference, voucherId: d.voucherId };
    }
    const v = (t.view ?? {}) as View;
    messages.push({ role: "assistant", text: t.reply ?? "Something went wrong with this message.", at: t.at.toISOString(), ...(draft ? { draft } : {}), ...(v.table ? { table: v.table, brief: v.brief } : {}), ...(v.choices?.length ? { choices: v.choices } : {}) });
  }
  const last = turns[turns.length - 1];
  const fresh = last && last.at.getTime() > Date.now() - 30 * 60000;
  return { id: conversationId, messages, choices: fresh ? (((last.view ?? {}) as View).choices ?? choicesFor(last.state as Pending | null)) : [] };
}
