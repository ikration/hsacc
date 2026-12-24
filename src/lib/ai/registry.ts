// The database command registry: approved phrases ("{item} ka stock batao", "aaj ki sale batao")
// that run an existing operation directly, without Gemini. Phrases come from the learning engine
// (learning.ts) and only become active once the owner approves them (or, if switched on, after they
// pass validation). They can only point to operations that already exist in ops.ts, and entries
// they start are still only prepared for Confirm, with the same permissions as any other message.
import { db } from "../db";
import { nameKey } from "../quick-add";
import { fuzzyScore } from "./match";
import { OPS } from "./ops";

/** Names a placeholder can stand for, and what kind of record it must be. */
export const NAME_SLOTS: Record<string, "party" | "item" | "category" | "text"> = { party: "party", customer: "party", supplier: "party", item: "item", category: "category", query: "text" };
export const NUM_SLOTS = new Set(["amount", "number"]);
/** Operations a learned phrase may never start: confirming, cancelling and other sensitive steps. */
export const NOT_LEARNABLE = new Set(["confirm_entry", "discard_entry", "cancel_entry", "stock_adjustment", "save_party", "create_item", "clarify", "chat", "day_end_sale", "create_return", "record_transfer", "create_sale", "create_purchase"]);
export const learnable = (op: string) => !!OPS[op] && !NOT_LEARNABLE.has(op);

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A phrase as a regular expression, with its placeholders in order. Null if it isn't a usable phrase. */
export function compile(pattern: string): { re: RegExp; slots: string[] } | null {
  const slots: string[] = [];
  let src = "";
  let last = 0;
  for (const m of pattern.matchAll(/\{([a-z_]+)\}/g)) {
    const slot = m[1];
    if (!(slot in NAME_SLOTS) && !NUM_SLOTS.has(slot)) return null;
    src += esc(pattern.slice(last, m.index));
    src += slot === "amount" ? "(\\d+(?:\\.\\d+)?)" : slot === "number" ? "([a-z]{1,3}[- ]?\\d{1,6})" : "(.+?)";
    slots.push(slot);
    last = m.index! + m[0].length;
  }
  src += esc(pattern.slice(last));
  // a phrase needs real words besides its placeholders, or it would match almost anything
  const words = pattern.replace(/\{[a-z_]+\}/g, " ").trim().split(/\s+/).filter((w) => w.length > 1);
  if (words.length < 2 || pattern.length > 200) return null;
  try {
    return { re: new RegExp(`^${src}$`), slots };
  } catch {
    return null;
  }
}

/** The values a phrase pulls out of a message, or null if it doesn't fit. */
export function parseWith(pattern: string, text: string): Record<string, unknown> | null {
  const c = compile(pattern);
  if (!c) return null;
  const m = text.match(c.re);
  if (!m) return null;
  const out: Record<string, unknown> = {};
  c.slots.forEach((slot, i) => {
    const v = m[i + 1].trim();
    out[slot] = slot === "amount" ? Number(v) : slot === "number" ? v.replace(/^([a-z]+)[- ]?(\d+)$/, (_, a: string, d: string) => `${a}-${d.padStart(4, "0")}`) : v;
  });
  return out;
}

type Active = { id: number; pattern: string; op: string; params: Record<string, unknown>; source: string };
let cache: { at: number; rows: Active[] } | null = null;
/** Forget the cached registry (after an approval, rollback or switch-off). */
export const registryChanged = () => {
  cache = null;
};
async function activeCommands(): Promise<Active[]> {
  if (cache && Date.now() - cache.at < 60000) return cache.rows;
  const rows = await db.aiCommand.findMany({ where: { active: true }, select: { id: true, pattern: true, op: true, params: true, source: true }, orderBy: { id: "asc" } });
  cache = { at: Date.now(), rows: rows.map((r) => ({ ...r, params: (r.params ?? {}) as Record<string, unknown> })) };
  return cache.rows;
}

/** A name in a phrase must be a real record (roughly spelled is fine), or the phrase doesn't apply. */
async function namesExist(values: Record<string, unknown>) {
  for (const [slot, v] of Object.entries(values)) {
    const kind = NAME_SLOTS[slot];
    if (!kind || kind === "text") continue;
    const rows =
      kind === "party"
        ? await db.party.findMany({ where: { active: true, mergedIntoId: null }, select: { id: true, name: true } })
        : kind === "item"
          ? await db.product.findMany({ where: { active: true }, select: { id: true, name: true } })
          : await db.expenseCategory.findMany({ select: { id: true, name: true } });
    const alias = kind !== "category" ? await db.aiAlias.findUnique({ where: { kind_said: { kind, said: nameKey(String(v)) } } }) : null;
    // the words must name a record closely (all of them found in it), not just share a word with one
    const said = String(v);
    if (!alias && !rows.some((r) => nameKey(r.name).includes(nameKey(said)) || fuzzyScore(r.name, said) >= 70)) return false;
  }
  return true;
}

/**
 * An approved phrase that fits this message: the operation and its values, or null. `which`:
 * only the wordings a user corrected, or (while AI is off) only the phrases the owner approved or typed.
 */
export async function matchCommand(cleanText: string, skip?: number | null, which: "all" | "corrections" | "approved" = "all"): Promise<{ commandId: number; op: string; params: Record<string, unknown> } | null> {
  if (!cleanText) return null;
  for (const c of await activeCommands()) {
    if (!learnable(c.op) || c.id === skip || (which === "corrections" && c.source !== "corrected") || (which === "approved" && c.source !== "learned" && c.source !== "manual")) continue;
    const vals = parseWith(c.pattern, cleanText);
    if (!vals) continue;
    if (!(await namesExist(vals))) continue;
    await db.aiCommand.update({ where: { id: c.id }, data: { uses: { increment: 1 }, lastUsedAt: new Date() } }).catch(() => {});
    return { commandId: c.id, op: c.op, params: { ...c.params, ...vals } };
  }
  return null;
}
